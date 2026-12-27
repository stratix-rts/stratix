/**
 * 文件职责：**交付门禁表**（SAC C07，DESIGN §8.2 G1 / §8.5）—— 按 kind 的门禁清单、保护路径、
 *   本部署的缺省表与配置校验。core 纯逻辑：只回答「这份配置合不合法、这个 kind 该跑哪些门禁、
 *   改动清单碰没碰保护路径」；怎么把命令跑起来、证据落到哪，归 app 层 delivery-gate-service。
 * 输入：配置原文（unknown，先过校验）、任务 kind、改动文件清单。
 * 输出：GateTableConfig / 校验结论 / 按 kind 的门禁清单 / 保护路径命中。
 * 禁止事项：
 *   1. 在这里跑命令 / 读文件 —— core 零 IO（铁律 LAW-2）；执行编排（仍不含 IO）在 gate-executor.ts；
 *   2. 把 worker 可控的文本拼进命令 —— 命令只来自配置文件与 delivery 合同；改动文件清单经
 *      环境变量与 NUL 分隔清单文件交给命令（防注入边界，见 docs/SAC-GATES.md）；
 *   3. 新增任务相位 —— 门禁结果只落 pipeline 字段（stage / lastGateRun / risk / riskEscalated）；
 *   4. 校验放宽 —— weight 必须 0–1、timeout 必须正且封顶、kind 不在注入词表里整份配置判废。
 *
 * @since SAC C07（门禁执行器、保护路径、返修轮）。
 */

import {
  matchesPathPrefix,
  normalizeRepoRelativePath,
  type TaskDeliveryContract,
  type TaskRisk,
} from '@stratix-rts/task-engine';

/** 一条门禁：名字（证据与失败摘要里的标识）、命令、是否必过、权重（仅记录）与超时。 */
export interface GateSpec {
  readonly name: string;
  readonly command: string;
  readonly required: boolean;
  /** 权重（0–1，仅记录进得分，不参与裁决）；缺省按 DEFAULT_GATE_WEIGHT 计。 */
  readonly weight?: number;
  /** 单条门禁的超时（毫秒）；缺省 DEFAULT_GATE_TIMEOUT_MS，到点 kill。 */
  readonly timeoutMs?: number;
}

/** 门禁表配置：`gates` 按 kind 一份清单；`protectedPaths` 是保护路径前缀清单。 */
export interface GateTableConfig {
  readonly gates: Readonly<Record<string, readonly GateSpec[]>>;
  readonly protectedPaths: readonly string[];
}

/** 单条门禁的缺省超时：10 分钟（SPEC 点名 600000）。 */
export const DEFAULT_GATE_TIMEOUT_MS = 600_000;
/** 单条门禁超时的硬上限：30 分钟（配置给了更大的按它截）。 */
export const MAX_GATE_TIMEOUT_MS = 30 * 60_000;
/** 门禁缺省权重（weight 没给时按 1 计入得分分母）。 */
export const DEFAULT_GATE_WEIGHT = 1;
/** 每条日志尾部的码点预算（SPEC 点名 ≤ 4000 字）。 */
export const GATE_LOG_TAIL_CODE_POINTS = 4000;
/** 一个 kind 最多几张门禁、一份配置最多几个 kind、保护路径最多几条（有界数据，性能纪律）。 */
export const MAX_GATES_PER_KIND = 32;
export const MAX_GATE_KINDS = 64;
export const MAX_PROTECTED_PATHS = 256;
/** 名字与命令的码点上限（名字进摘要与回执；命令是配置作者写的一行 shell）。 */
export const MAX_GATE_NAME_CODE_POINTS = 120;
export const MAX_GATE_COMMAND_CODE_POINTS = 4000;

/** 本部署缺省表的 kind 键（SPEC 点名三个；code-full 集成时用，本切片只定义不跑）。 */
export const DEFAULT_GATE_KINDS = ['code-light', 'code-full', 'docs-only'] as const;
export type DefaultGateKind = (typeof DEFAULT_GATE_KINDS)[number];

/**
 * code-light 的门禁（缺省表本体）：typecheck×3 + eslint（改动文件）+ 定向 jest（架构守卫）。
 * 改动文件清单不进命令行（防 worker 借文件名注入）：执行器把它写成换行分隔的清单文件，
 * 命令经 `SAC_CHANGED_FILES_FILE` 环境变量拿到路径，`xargs -0` 按 NUL 切成 argv 逐条传给
 * eslint —— 文件名无论含什么字符都不经 shell 展开。
 * eslint 只收**存在着的** `.ts/.tsx/.js/.mjs/.cjs`（R3-05）：改动清单是 `git diff --name-only`
 * 的全部文件、含 .md / .json（eslint 报 parsing error）与已删 / 改名的文件（eslint 报
 * no matching pattern、退出 2），都要在这里滤掉；滤完一条不剩时 `xargs -r` 直接跳过，
 * eslint 一次都不跑、该门禁按通过计。
 */
export const CODE_LIGHT_GATES: readonly GateSpec[] = [
  { name: 'typecheck', command: 'npm run typecheck', required: true },
  { name: 'typecheck:app', command: 'npm run typecheck:app', required: true },
  { name: 'typecheck:tests', command: 'npm run typecheck:tests', required: true },
  {
    name: 'eslint-changed',
    command: [
      'tr "\\n" "\\0" < "$SAC_CHANGED_FILES_FILE"',
      // 扩展名白名单（-z 按 NUL 分记录，$ 钉记录尾）。
      "grep -zE '\\.(ts|tsx|js|mjs|cjs)$'",
      // 存在性过滤：清单里的已删 / 改名文件不交给 eslint（否则 eslint 退出 2）。
      "{ while IFS= read -r -d '' f; do [ -f \"$f\" ] && printf '%s\\0' \"$f\"; done; }",
      // 没有可 lint 文件时 -r 让 eslint 一条都不跑（退出 0 = 通过）。
      'xargs -0 -r npx eslint',
    ].join(' | '),
    required: true,
  },
  { name: 'jest-arch', command: 'npx jest src/architecture --runInBand', required: true },
];

/**
 * docs-only 的链接检查（node 单行脚本；命令经 bash -lc 跑，脚本里只用双引号，避免 shell 单引号嵌套）：
 *   读改动清单文件里的 .md，抽出 `](…)` 相对链接，目标不存在 ⇒ 非零退出（R3-05）：
 *   - 目标按**所在文件目录**解析（`path.resolve(path.dirname(f), target)`）——子目录文档里的
 *     相对链接不再按 cwd（仓库根）误判断链；绝对路径与 `..` 由 resolve 一并处理；
 *   - 清单里已删除 / 改名的 .md 直接跳过（不再 readFileSync 抛 ENOENT 挂整条门禁）。
 *   http(s) / mailto / 页内锚点不算断链；没有改动 Markdown ⇒ 循环空转，原样通过。
 */
export const DEFAULT_MD_LINK_CHECK_COMMAND = [
  "node -e 'const fs=require(\"fs\"),path=require(\"path\");",
  'const files=fs.readFileSync(process.env.SAC_CHANGED_FILES_FILE,"utf8")',
  '.split("\\n").filter((f)=>f.length>0&&f.endsWith(".md"));',
  'let bad=0;',
  'for(const f of files){',
  'if(!fs.existsSync(f))continue;',
  'const text=fs.readFileSync(f,"utf8");',
  'for(const m of text.matchAll(/\\]\\(([^)\\s]+)\\)/g)){',
  'const link=m[1];',
  'if(/^(https?:|mailto:|#)/.test(link))continue;',
  'const target=link.split("#")[0];',
  'if(target.length>0&&!fs.existsSync(path.resolve(path.dirname(f),target))){console.log("断链 "+f+" -> "+link);bad=1;}',
  '}}',
  "process.exit(bad)'",
].join('');

/**
 * 本部署的缺省门禁表（SPEC 点名）：code-light 见上；code-full = code-light + 全量 jest
 * （集成门禁 G2 用，本切片只定义不跑）；docs-only = 行尾空白 + 相对链接检查。
 */
export const DEFAULT_GATE_TABLE: Readonly<Record<DefaultGateKind, readonly GateSpec[]>> = {
  'code-light': CODE_LIGHT_GATES,
  'code-full': [...CODE_LIGHT_GATES, { name: 'jest-full', command: 'npx jest --maxWorkers=4', required: true }],
  'docs-only': [
    { name: 'diff-whitespace', command: 'git diff --check "$SAC_BASE_COMMIT"..HEAD', required: true },
    { name: 'md-links', command: DEFAULT_MD_LINK_CHECK_COMMAND, required: true },
  ],
};

/**
 * 本部署的缺省保护路径（DESIGN §8.5 的口径落到本仓）：CI 配置、锁文件、引擎核心、
 * 总线契约面与人类专用评价文件。配置文件给了 protectedPaths 就整体替换这一份。
 */
export const DEFAULT_PROTECTED_PATHS: readonly string[] = [
  '.github',
  'package-lock.json',
  'packages/task-engine/src',
  'src/core/types.ts',
  'docs/rubric',
];

/** 缺省配置：缺省表 + 缺省保护路径（配置文件缺席 / 坏文件降级时生效）。 */
export function defaultGateTableConfig(): GateTableConfig {
  return {
    gates: { ...DEFAULT_GATE_TABLE },
    protectedPaths: [...DEFAULT_PROTECTED_PATHS],
  };
}

/** 校验结论：ok 带规范化后的配置；不 ok 带逐条问题（人读，进降级日志）。 */
export type GateTableConfigValidation =
  | { readonly ok: true; readonly config: GateTableConfig }
  | { readonly ok: false; readonly problems: readonly string[] };

function codePointLength(text: string): number {
  return [...text].length;
}

/** 单条门禁的形状校验结论：规范化后的条目，或问题清单。 */
type GateSpecInspection = { readonly spec: GateSpec } | { readonly problems: readonly string[] };

function inspectGateSpec(input: unknown, where: string): GateSpecInspection {
  if (typeof input !== 'object' || input === null) return { problems: [`${where}不是对象`] };
  const raw = input as Record<string, unknown>;
  const problems: string[] = [];
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (name.length === 0) problems.push(`${where} 的 name 必须是非空字符串`);
  else if (codePointLength(name) > MAX_GATE_NAME_CODE_POINTS) {
    problems.push(`${where} 的 name 超过 ${MAX_GATE_NAME_CODE_POINTS} 码点`);
  }
  const command = typeof raw.command === 'string' ? raw.command.trim() : '';
  if (command.length === 0) problems.push(`${where} 的 command 必须是非空字符串（命令不能为空）`);
  else if (codePointLength(command) > MAX_GATE_COMMAND_CODE_POINTS) {
    problems.push(`${where} 的 command 超过 ${MAX_GATE_COMMAND_CODE_POINTS} 码点`);
  }
  if (typeof raw.required !== 'boolean') problems.push(`${where} 的 required 必须是布尔`);
  let weight: number | undefined;
  if (raw.weight !== undefined) {
    if (typeof raw.weight !== 'number' || !Number.isFinite(raw.weight) || raw.weight < 0 || raw.weight > 1) {
      problems.push(`${where} 的 weight 必须是 0–1 的数`);
    } else {
      weight = raw.weight;
    }
  }
  let timeoutMs: number | undefined;
  if (raw.timeoutMs !== undefined) {
    if (
      typeof raw.timeoutMs !== 'number' || !Number.isFinite(raw.timeoutMs) ||
      raw.timeoutMs < 1 || raw.timeoutMs > MAX_GATE_TIMEOUT_MS
    ) {
      problems.push(`${where} 的 timeoutMs 必须是 1–${MAX_GATE_TIMEOUT_MS} 毫秒`);
    } else {
      timeoutMs = raw.timeoutMs;
    }
  }
  if (problems.length > 0) return { problems };
  return {
    spec: {
      name,
      command,
      required: raw.required as boolean,
      ...(weight !== undefined ? { weight } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    },
  };
}

/**
 * 校验一份门禁表配置（unknown → GateTableConfig）。
 *   - gates / protectedPaths 两个键都可缺省：缺 gates 按空表（所有 kind 落到 delivery 合同的验证命令）；
 *     缺 protectedPaths 按缺省保护路径（部署只配门禁时不会顺手把保护路径清空）；
 *   - `knownKinds`（端口注入，DESIGN §5.1 的词表 kind 集合）：给了就要求 gates 的每个键都在集合里，
 *     不给（缺省接线）只查形状 —— 键名合不合法由部署自己的词表说了算；
 *   - 任何一处不合法 ⇒ 整份判废（调用方降级为缺省配置），不做「能救一半救一半」的局部修复。
 */
export function validateGateTableConfig(
  input: unknown,
  options?: { readonly knownKinds?: readonly string[] },
): GateTableConfigValidation {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { ok: false, problems: ['配置必须是对象'] };
  }
  const raw = input as Record<string, unknown>;
  const problems: string[] = [];

  const gates: Record<string, readonly GateSpec[]> = {};
  if (raw.gates !== undefined) {
    if (typeof raw.gates !== 'object' || raw.gates === null || Array.isArray(raw.gates)) {
      problems.push('gates 必须是「kind → 门禁清单」的对象');
    } else {
      const rawGates = raw.gates as Record<string, unknown>;
      const kinds = Object.keys(rawGates);
      if (kinds.length > MAX_GATE_KINDS) {
        problems.push(`gates 的 kind 超过 ${MAX_GATE_KINDS} 个`);
      }
      const known = options?.knownKinds;
      if (known !== undefined && known.length > 0) {
        const knownSet = new Set(known);
        for (const kind of kinds) {
          if (!knownSet.has(kind)) problems.push(`gates 的 kind「${kind}」不在词表 kind 集合里`);
        }
      }
      for (const kind of kinds) {
        const entries = rawGates[kind];
        const where = `gates["${kind}"]`;
        if (!Array.isArray(entries)) {
          problems.push(`${where} 必须是数组`);
          continue;
        }
        if (entries.length > MAX_GATES_PER_KIND) {
          problems.push(`${where} 超过 ${MAX_GATES_PER_KIND} 条门禁`);
        }
        const specs: GateSpec[] = [];
        const seenNames = new Set<string>();
        entries.slice(0, MAX_GATES_PER_KIND).forEach((entry, index) => {
          const inspected = inspectGateSpec(entry, `${where}[${index}]`);
          if ('problems' in inspected) {
            problems.push(...inspected.problems);
            return;
          }
          const spec = inspected.spec;
          if (seenNames.has(spec.name)) {
            problems.push(`${where}[${index}] 的 name「${spec.name}」与前面重名`);
            return;
          }
          seenNames.add(spec.name);
          specs.push(spec);
        });
        if (specs.length > 0) gates[kind] = specs;
      }
    }
  }

  let protectedPaths: string[] = [...DEFAULT_PROTECTED_PATHS];
  if (raw.protectedPaths !== undefined) {
    if (!Array.isArray(raw.protectedPaths)) {
      problems.push('protectedPaths 必须是字符串数组');
    } else if (raw.protectedPaths.length > MAX_PROTECTED_PATHS) {
      problems.push(`protectedPaths 超过 ${MAX_PROTECTED_PATHS} 条`);
    } else {
      const normalized: string[] = [];
      raw.protectedPaths.forEach((entry, index) => {
        if (typeof entry !== 'string') {
          problems.push(`protectedPaths[${index}] 必须是字符串`);
          return;
        }
        try {
          normalized.push(normalizeRepoRelativePath(entry));
        } catch (error) {
          problems.push(
            `protectedPaths[${index}] 不合法：${error instanceof Error ? error.message : String(error)}`
          );
        }
      });
      if (problems.length === 0) protectedPaths = [...new Set(normalized)].sort();
    }
  }

  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, config: { gates, protectedPaths } };
}

/** 这个 kind 有没有配门禁表；没有回 null（调用方落到 delivery 合同的验证命令）。 */
export function gatesForKind(
  config: GateTableConfig,
  kind: string | null | undefined,
): readonly GateSpec[] | null {
  if (kind === null || kind === undefined || kind.length === 0) return null;
  return config.gates[kind] ?? null;
}

/** delivery 合同的验证命令 → 门禁清单（全为 required，权重缺省；SPEC 点名的落法）。 */
export function gatesFromDeliveryContract(contract: TaskDeliveryContract): readonly GateSpec[] {
  return contract.verificationCommands.map((command, index) => ({
    name: `verification:${index + 1}`,
    command,
    required: true,
  }));
}

/**
 * 保护路径前缀命中：候选与前缀全等，或以前缀 + `/` 开头（与写范围审计同一把尺）。
 * @since task_1797456478581_3 导出：G2 写范围消费层把受保护路径命中重分类为升档时，
 *   用**同一把尺**做精确逐条重分类（不许另造第二套前缀判定）。
 * @since task-engine-extract-s2：**实现**下沉到任务域包 @stratix-rts/task-engine
 *   （packages/task-engine/src/delivery-gates.ts）—— 本文件改为原样再导出：
 *   写范围审计（G2）、run 工具面判定、保护路径命中三处从此是**同一处**定义，
 *   判定逻辑逐字未动。
 */
export { matchesPathPrefix } from '@stratix-rts/task-engine';

/** 改动清单里命中保护路径的条目（去重排序；空 = 没碰到）。 */
export function findProtectedPathHits(
  changed: readonly string[],
  protectedPaths: readonly string[],
): readonly string[] {
  const hits = changed.filter((candidate) => protectedPaths.some((prefix) => matchesPathPrefix(candidate, prefix)));
  return [...new Set(hits)].sort();
}

/** 风险类的档位序（低 → 高）。 */
const TASK_RISK_ORDER: Readonly<Record<TaskRisk, number>> = {
  low: 0,
  medium: 1,
  high: 2,
  critical: 3,
};

/** 取风险类里更高的那一档。 */
export function maxTaskRisk(a: TaskRisk, b: TaskRisk): TaskRisk {
  return TASK_RISK_ORDER[a] >= TASK_RISK_ORDER[b] ? a : b;
}

/** 保护路径升档（DESIGN §8.5）：改动碰到 protectedPaths ⇒ 至少升到 high。 */
export function raiseRiskToHigh(risk: TaskRisk | undefined): TaskRisk {
  return maxTaskRisk(risk ?? 'low', 'high');
}
