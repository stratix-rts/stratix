/**
 * vite watch 探针与 jest 消费者的**共享契约**（task_1798002811788_1 抽出）。
 *
 * ★ why 抽成独立文件：
 *   `vite-watch-probe.ts` 一被 import 就会跑 main()（它是「可执行探针」）；
 *   jest 消费者只想要排除表 / 结果形状 / 长度上限 —— 直接 import 探针文件
 *   会**顺带起一个 vite dev server**。抽成纯模块，两边共享同一份
 *   排除表、interface、上限常量，不再各自抄一份漂移。
 *
 * ★ why 长度上限是**显式报错**而不是截断（R1 的教训，task_1797981093189_19）：
 *   探针 outcome 实测可达 219,244 码点（泄漏树被爬进 watch 表的规模）。
 *   这个规模上任何「默默砍掉只留头部」都会让 jest 侧 parse 出一份**缺胳膊少腿的假结论**
 *   ——而且看起来还能 parse 成功，最具欺骗性。所以这里**不截断**：
 *   超上限就**显式 throw**（带实测码点与上限），让探针进程 exit 1，
 *   把「泄漏树被爬进 watch 表」这件事炸到台面上，逼着去上游根治。
 */

/**
 * 探针 outcome 序列化后的**码点上限**。
 *
 * 怎么定的：R1 实测泄漏树规模下 outcome ≈ 219,244 码点 ⇒ 上限必须**低于**该观测值才有防御意义；
 * 干净仓库的 outcome 实测 ≈ 2 万码点级 ⇒ 200,000 留有约一个数量级的余量，不会误伤正常跑。
 */
export const PROBE_OUTCOME_MAX_CODEPOINTS = 200_000;

/**
 * **泄漏判定域**：这些路径（相对仓库根，posix 风格）下一个监听目录都不许有。
 *
 * 前三条是 task_213 R3 的原始排除（LPC 素材本体 / 上游素材定义 / 上游浅克隆缓存）；
 * 后四条是**同族临时 / 产物目录**（task_1798002811788_1 新增）——
 * 它们都是工具链生成的瞬态目录（jest 残留副本、覆盖率报告、e2e 报告、e2e 原始结果），
 * 里面没有任何需要 HMR 的东西，被爬进 watch 表就是事故（R1 的 ENOSPC 同源）。
 *
 * ★ 注意判定域 ≠ 布防域：探针只往 `PLANT_ROOTS` 里放探针目录；
 *   判定域扩大只影响 `leaked` 的扫描范围（真有泄漏残留就**抓出来**，而不是瞒报）。
 */
export const EXCLUDED_ROOTS = [
  'assets/spritesheets',
  'assets/sheet_definitions',
  'temp/lpc-upstream',
  '.tmp-repro',
  'coverage',
  'playwright-report',
  'test-results',
] as const;

/**
 * **探针布防域**：探针会在这些路径下真实创建 `__vite_watch_probe__` 目录再验证「没被监听」。
 *
 * ★ 为什么 `.tmp-repro` 及同族**只进判定域、不进布防域**：
 *   它们是**生成目录**（存在与否取决于上一轮跑过什么），不像 `assets/spritesheets`
 *   那样是「装素材才有的稳定路径」——往里布防等于**自己制造要防的泄漏**，
 *   干净仓库也会凭空红。所以对同族目录的正确姿势是「真有残留 ⇒ leaked 抓出来显式红」，
 *   而不是「没有残留也造一个出来」。
 */
export const PLANT_ROOTS = [
  'assets/spritesheets',
  'assets/sheet_definitions',
  'temp/lpc-upstream',
] as const;

/** 探针结果（给 jest 断言用）。 */
export interface ProbeOutcome {
  /** 仓库相对路径的监听目录（posix 风格）。 */
  readonly watchedDirs: readonly string[];
  /** 落在判定域（EXCLUDED_ROOTS）里、却仍被监听的目录（**必须为空**）。 */
  readonly leaked: readonly string[];
  /** 代码目录是否仍在监听（**必须为 true** —— 不能把 HMR 一起关掉）。 */
  readonly srcWatched: boolean;
  /** vite 解析后 `server.watch.ignored` 的全部内容。 */
  readonly ignored: readonly string[];
  /** vite 解析后的 `publicDir`（绝对路径）—— 必须仍是 assets（动它就打断素材服务）。 */
  readonly publicDir: string;
  /** vite 解析后的 `base`。 */
  readonly base: string;
  /** vite 解析后的 dev server 代理表。 */
  readonly proxy: Readonly<Record<string, unknown>>;
  /** 探针目录在**探测当时**是否真的存在（存在 ⇒ 结论不是「目录压根没建」的空结论）。 */
  readonly probesExisted: readonly boolean[];
  /** 进程当前的 inotify watch 数（对象级证据，不靠目录计数推测）。 */
  readonly inotifyWatches: number;
  /** watcher 报错（ENOSPC 等）—— 非空即失败。 */
  readonly watcherErrors: readonly string[];
}

/** 结果标记行前缀（jest 侧按它找结论行）。 */
export const PROBE_OUTCOME_MARKER = '__VITE_WATCH_PROBE__';

/** 结果标记行的识别正则（行首=标记前缀；jest 侧按它找结论行）。 */
export const PROBE_OUTCOME_LINE_RE = new RegExp(`^${PROBE_OUTCOME_MARKER}`);

/**
 * 把 outcome 组装成「标记行 + 换行」；**超过码点上限就显式 throw，绝不静默截断**。
 *
 * @throws 长度超 `PROBE_OUTCOME_MAX_CODEPOINTS` 时，错误信息带**实测码点**与**上限值**。
 */
export function buildProbeOutcomeLine(outcome: Readonly<ProbeOutcome>): string {
  const line = `${PROBE_OUTCOME_MARKER}${JSON.stringify(outcome)}`;
  const codepoints = [...line].length;
  if (codepoints > PROBE_OUTCOME_MAX_CODEPOINTS) {
    throw new Error(
      `探针结果汇出超长：实测 ${codepoints} 码点，上限 ${PROBE_OUTCOME_MAX_CODEPOINTS} 码点` +
        `（这个规模意味着有泄漏树被爬进了 watch 表）。` +
        `守卫选择显式报错而不是静默截断：截断会让 jest 侧 parse 出一份看似成功的假结论。` +
        `请先查泄漏源：临时 / 产物目录（如 .tmp-repro 整树）是否被 chokidar 爬入 —— ` +
        `根治点在 vite.config.ts 的 server.watch.ignored（或在跑探针前清掉泄漏残留）。`,
    );
  }
  return `${line}\n`;
}
