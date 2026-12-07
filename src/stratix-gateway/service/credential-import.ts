/**
 * 文件职责：**systemd 凭据目录 → 进程环境**的导入口（task_219 R1b）——
 *   把 `LoadCredential=NAME:<0600 文件>` 挂进来的只读凭据目录读进 service 进程的环境变量。
 *
 * 输入：CREDENTIALS_DIRECTORY 环境变量指向的目录（systemd 注入）+ 目录项文件（内容 = 凭据值）。
 * 输出：导入结果（**只有名字，没有值**）+ 若干行不含值的告警日志。
 *
 * ============ 为什么是这个形状（供给侧的最后一公里）============
 * CLI worker（claude / kimi / dsh …）的凭据是 CLI 自己从**进程环境**里读的
 *   （dsh 的模型端点配置只写一个环境变量名 `apiKeyEnv`，值运行时从环境解析；
 *   缺了就 `MISSING_CREDENTIAL` 如实失败）。子进程的环境 = `{ ...process.env, ...options.env }`
 *   （见 src/app/services/cli-transport/node-process.ts）。
 * 所以「Stratix 不碰密钥值」的供给方式只有一种：**service 进程的环境里有这个变量**。
 *
 * why 不是别的两条路（都不落明文）：
 *   - `systemd-run -E NAME=value` / `Environment=`：值会出现在 unit 属性里
 *     （`systemctl show -p Environment` 一眼看到）—— 落明文；
 *   - `EnvironmentFile=`：要在磁盘上再放一份 `NAME=value` 的明文副本；
 *   - `LoadCredential=NAME:<0600 文件>`（**本单采用**）：unit 属性里只有路径；
 *     service 进程内 `$CREDENTIALS_DIRECTORY/NAME` 是一个只读文件，内容是值。
 *
 * 注意：`ImportCredential=` **不是**「导入成环境变量」的意思（它只是转发 service manager
 *   自己收到的凭据）—— 所以「把 $CREDENTIALS_DIRECTORY/* 读进 process.env」这一步必须由
 *   gateway 自己做，就是本模块。
 *
 * 禁止事项：
 *   1. **任何日志里出现凭据值** —— 日志只写名字、目录路径、错误消息；
 *   2. 跟随符号链接 —— 凭据目录是 systemd 挂进来的只读目录，里面出现链接就是异常；
 *   3. 覆盖已有环境变量 —— 显式环境（`.env` / 启动参数 / 部署配置）优先；
 *   4. 因为凭据读不到就让 gateway 起不来 —— 凭据是增强，不是启动前提。
 */

import fs from 'fs';
import path from 'path';

/** systemd 凭据目录的环境变量名（LoadCredential= 之后由 systemd 设进 service 进程）。 */
export const CREDENTIALS_DIRECTORY_ENV_VAR = 'CREDENTIALS_DIRECTORY';

/** 可当环境变量名的凭据名。 */
export const CREDENTIAL_ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * 跳过某个目录项的原因。
 *
 * `empty`：文件读出来**没有得到可用值**（内容为空，或读不出来 —— 两种都意味着
 * 「这个凭据没法用」，日志里会把两种情形分开说）。
 */
export type CredentialSkipReason = 'already-set' | 'invalid-name' | 'not-regular-file' | 'empty';

export interface CredentialImportDeps {
  /** 目标环境（缺省 process.env —— 传同一个对象，导入即写回）。 */
  readonly env?: Record<string, string | undefined>;
  /** 列目录项的名字（缺省 fs.readdirSync）。 */
  readonly listEntries?: (directory: string) => readonly string[];
  /** 判定「普通文件」（缺省 fs.lstatSync(p).isFile()，不跟随符号链接）。 */
  readonly isRegularFile?: (file: string) => boolean;
  /** 读文件内容（缺省 fs.readFileSync(p, 'utf8')）。 */
  readonly readFile?: (file: string) => string;
  /** 日志口（缺省不记日志）。 */
  readonly logger?: (line: string) => void;
}

export interface CredentialImportResult {
  /** 成功导入的凭据名（= 环境变量名；只有名字，没有值）。 */
  readonly imported: readonly string[];
  readonly skipped: readonly { readonly name: string; readonly reason: CredentialSkipReason }[];
  /** 本次读的目录；没配 CREDENTIALS_DIRECTORY ⇒ null。 */
  readonly directory: string | null;
}

/**
 * 去掉末尾**恰好一个**换行。
 *
 * why：编辑器保存时会补一个行尾换行，那个换行不是凭据值的一部分；
 *   但值**内部**的换行必须原样保留（多行 PEM / JSON 之类的凭据）。
 * why 连 `\r` 一起去：CRLF 行尾（Windows 编辑器 / 某些工具链）留下的 `\r` 同样不是值的一部分。
 */
function stripOneTrailingNewline(content: string): string {
  if (!content.endsWith('\n')) return content;
  const withoutLf = content.slice(0, -1);
  return withoutLf.endsWith('\r') ? withoutLf.slice(0, -1) : withoutLf;
}

/**
 * 把 systemd 凭据目录里的凭据导入进程环境。
 *
 * 规则（逐条对应单测）：
 *   1. 没配 CREDENTIALS_DIRECTORY ⇒ 什么都不做（不做任何 IO、不记日志）——
 *      没配 systemd 凭据的部署，行为与今天逐字节相同；
 *   2. 目录读不了 ⇒ 记一行告警、返回空结果，**不抛**（凭据是增强，不该让 gateway 起不来）；
 *   3. 逐项处理：非法名 / 非普通文件 / 已有同名变量 / 没有可用值 ⇒ 跳过并告警；
 *      否则写进环境变量并记「已导入」。
 */
export function importCredentialDirectory(deps: CredentialImportDeps = {}): CredentialImportResult {
  const env: Record<string, string | undefined> = deps.env ?? process.env;
  const log = deps.logger;

  const configured = env[CREDENTIALS_DIRECTORY_ENV_VAR];
  if (typeof configured !== 'string' || configured.trim() === '') {
    // 规则 1：没配 ⇒ 不做任何 IO、不记日志。
    return { imported: [], skipped: [], directory: null };
  }
  const directory = configured.trim();

  const listEntries =
    deps.listEntries ?? ((target: string): readonly string[] => fs.readdirSync(target));
  const isRegularFile =
    deps.isRegularFile ??
    ((file: string): boolean => {
      try {
        // lstat 不跟随符号链接 —— 凭据目录里出现链接就是异常，不能被当成真凭据读。
        return fs.lstatSync(file).isFile();
      } catch {
        return false;
      }
    });
  const readFile = deps.readFile ?? ((file: string): string => fs.readFileSync(file, 'utf8'));

  let entries: readonly string[];
  try {
    entries = listEntries(directory);
  } catch (error) {
    // 规则 2：目录读不了（不存在 / 无权限）—— 如实说出来，但不抛。
    log?.(
      `[credentials] 凭据目录不可读：${directory}（${error instanceof Error ? error.message : String(error)}）`
    );
    return { imported: [], skipped: [], directory };
  }

  const imported: string[] = [];
  const skipped: { readonly name: string; readonly reason: CredentialSkipReason }[] = [];

  // 规则 5：按目录项字典序处理 ⇒ imported 顺序确定（同一次导入可复现）。
  for (const name of [...entries].sort()) {
    if (!CREDENTIAL_ENV_NAME_PATTERN.test(name)) {
      skipped.push({ name, reason: 'invalid-name' });
      log?.(`[credentials] 凭据「${name}」不是合法环境变量名，已跳过`);
      continue;
    }

    const file = path.join(directory, name);
    if (!isRegularFile(file)) {
      skipped.push({ name, reason: 'not-regular-file' });
      log?.(`[credentials] 凭据「${name}」不是普通文件（符号链接或目录），已跳过`);
      continue;
    }

    if (env[name] !== undefined) {
      skipped.push({ name, reason: 'already-set' });
      log?.(`[credentials] 环境里已有同名变量「${name}」，显式环境优先，不覆盖`);
      continue;
    }

    let raw: string;
    try {
      raw = readFile(file);
    } catch (error) {
      // 读不出来 = 没有可用值（同 empty 桶），但日志把两种情形分开说。
      skipped.push({ name, reason: 'empty' });
      log?.(
        `[credentials] 凭据「${name}」读取失败（${error instanceof Error ? error.message : String(error)}），已跳过`
      );
      continue;
    }

    const value = stripOneTrailingNewline(raw);
    if (value.length === 0) {
      skipped.push({ name, reason: 'empty' });
      log?.(`[credentials] 凭据「${name}」内容为空，已跳过`);
      continue;
    }

    env[name] = value;
    imported.push(name);
    log?.(`[credentials] 已导入凭据「${name}」`);
  }

  return { imported, skipped, directory };
}

/**
 * 生产入口：把 systemd 凭据目录导入**当前进程**的环境（供 CLI 子进程继承）。
 *
 * why 单独一个入口：`importCredentialDirectory` 是可注入依赖的纯函数（便于单测），
 *   生产路径固定用 process.env + console.log。
 */
export function importSystemdCredentials(): CredentialImportResult {
  return importCredentialDirectory({
    env: process.env,
    logger: (line: string) => console.log(line),
  });
}
