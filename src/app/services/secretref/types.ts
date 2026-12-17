/**
 * 文件职责：**SecretRef（凭据引用）**的类型与结果形状（@since task_1797532214727_9 · AGENT-COMPAT §8 P1-2）。
 *
 * ============ 为什么要有 SecretRef（问题陈述）============
 * 现状（2026-12-18 基线）：现网凭据只有 **env 间接**一层 ——
 *   dsh 自声明路由的 `apiKeyEnv` 只认**环境变量名**，值由 dsh 运行时从进程环境解析。
 *   于是「凭据放在文件里 / 在系统钥匙串里 / 要跑一条命令取」这三类部署姿势**表达不出来**。
 * P1-2 的口径：把「凭据在哪」抽象成一个**判别联合**（SecretRef），
 *   由**一个**解析服务按 kind 取值；取到的值只允许流向**驱动进程环境**这一个最小通道。
 *
 * ============ 四个 kind（判别字段 = `kind`）============
 *   - `env`   ：环境变量名。**现状形状**（逐字兼容）：值由子进程自己从继承的环境解析
 *               ⇒ Stratix 既不解析它、也不注入它（零行为变更）。
 *   - `file`  ：文件**首行**（trim 后）= 值。
 *   - `exec`  ：跑一条命令，取 **stdout**（trim 后）= 值；**有超时**，超时报错不悬挂。
 *   - `store` ：可插拔的凭据存储后端（Linux libsecret 等）；
 *               **能力不在就明确报「capability 缺失」**，不猜、不静默降级。
 *
 * ============ 硬红线（凭据值不许流去的地方）============
 *   凭据**值**只允许出现在两处：① 解析服务的返回值；② 驱动进程的环境变量（子进程自己读）。
 *   **不许**进 argv（命令行会进 `ps` / 审计日志）、**不许**进日志、**不许**进回执、
 *   **不许**进事件序列化。
 *   ⇒ 本模块的错误文案**绝不回显凭据值**，也不回显 exec 的 stdout / stderr。
 *
 * @since task_1797532214727_9
 */

/** SecretRef 的 kind（判别联合的判别字段）。 */
export type SecretRefKind = 'env' | 'file' | 'exec' | 'store';

/** `env` 形状：环境变量名（值由子进程自己从继承的环境解析 —— 现状形状，逐字兼容）。 */
export interface EnvSecretRef {
  readonly kind: 'env';
  /** 环境变量名。 */
  readonly name: string;
}

/** `file` 形状：文件首行 = 值。 */
export interface FileSecretRef {
  readonly kind: 'file';
  /**
   * 文件路径。
   * **相对路径的基准写死为「解析服务的工作目录」**（缺省 `process.cwd()`，可注入覆盖）——
   * 不按「端点配置文件所在目录」也不按「子进程 cwd」解析：那两个基准会随部署姿势漂移，
   * 同一份配置在不同机器上解析到不同文件 ⇒ 凭据来源必须是**可预测**的。
   */
  readonly path: string;
  /**
   * 注入子进程时用的**环境变量名**（通道名）。
   * 缺省 = 由 {@link ./index.ts 的 secretRefTargetEnv} 合成（确定性）。
   */
  readonly targetEnv?: string;
}

/** `exec` 形状：跑一条命令，stdout = 值。 */
export interface ExecSecretRef {
  readonly kind: 'exec';
  /** 要跑的命令（**不经 shell**：直接 execFile，参数逐个给）。 */
  readonly command: string;
  /** 命令参数（逐个 argv 元素；不进 shell、不拼串）。 */
  readonly args?: readonly string[];
  /** 超时（ms）；缺省走解析服务的缺省超时；上限有界（见 resolve.ts）。 */
  readonly timeoutMs?: number;
  /** 注入子进程时用的环境变量名（通道名）。 */
  readonly targetEnv?: string;
}

/** `store` 形状：可插拔凭据存储后端里的一个键。 */
export interface StoreSecretRef {
  readonly kind: 'store';
  /** 后端内的键（后端自定义语义，如 libsecret 的 service 名）。 */
  readonly key: string;
  /** 后端 id；缺省 = 注册表里的缺省后端。 */
  readonly provider?: string;
  /** 注入子进程时用的环境变量名（通道名）。 */
  readonly targetEnv?: string;
}

/** SecretRef：凭据的**引用**（不是凭据值本身）。 */
export type SecretRef = EnvSecretRef | FileSecretRef | ExecSecretRef | StoreSecretRef;

/**
 * 解析失败的**结构化**错误码。
 *
 * why 要结构化码（不只是一句话）：上层要按「能力缺失」与「取不到值」分别处置 ——
 *   `capability_unavailable` 是**部署问题**（补装后端 / 注册 provider），
 *   `not_found` 是**配置问题**（键写错 / 文件没挂上），两者不该混成同一句。
 */
export type SecretRefErrorCode =
  /** 引用形状不合法（kind 不认识 / 字段缺失 / 类型不对）。 */
  | 'invalid_ref'
  /** 来源不存在（环境变量没设 / 文件不存在 / 后端里没这个键）。 */
  | 'not_found'
  /** 取到了但内容为空（空串 / 只有空白）—— 凭据必须非空。 */
  | 'empty_value'
  /** 文件读不动（权限 / IO 错误）。 */
  | 'read_failed'
  /** 取值命令失败（非 0 退出 / 拉不起来）。 */
  | 'exec_failed'
  /** 取值命令超时（**已杀掉子进程**，不悬挂）。 */
  | 'exec_timeout'
  /** 能力缺失（store 后端没注册 / 后端不可用）。 */
  | 'capability_unavailable';

/**
 * 解析失败的结构化错误。
 *
 * **message 的纪律**：只许含 kind / 规则 / 非敏感标识（环境变量名、文件路径、后端 id 与键）；
 * **绝不**含凭据值、绝不含 exec 的 stdout / stderr —— 错误文案会进日志，日志会进工单。
 */
export interface SecretRefError {
  readonly code: SecretRefErrorCode;
  readonly message: string;
}

/** 解析结果：要么给出值，要么给一句**不含凭据值**的结构化错误。 */
export type SecretRefResolution =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly error: SecretRefError };

/**
 * 取值命令的请求（`exec` 形状 / libsecret 后端都走它）。
 *
 * why 把「跑命令」抽成一个口：**可插拔** —— 真机用 child_process，测试注入假执行器
 * （测试**不真读用户凭据**）；超时与杀进程的口径只有一处实现。
 */
export interface SecretRefExecRequest {
  /** 命令（**不经 shell**）。 */
  readonly command: string;
  /** 参数（逐个 argv 元素）。 */
  readonly args: readonly string[];
  /** 超时（ms）；执行器必须在这个上限内**杀掉**子进程并返回 `exec_timeout`（不悬挂）。 */
  readonly timeoutMs: number;
}

/**
 * 取值命令的结果。
 *
 * why 失败分支**不带 stdout / stderr**：命令的输出里就是凭据本身 ——
 *   失败文案会进日志 ⇒ 失败结果里绝不能带输出内容。
 */
export type SecretRefExecResult =
  | { readonly ok: true; readonly stdout: string }
  | {
      readonly ok: false;
      readonly code: 'exec_failed' | 'exec_timeout';
      /** 退出码（拉不起来时为 null）。 */
      readonly exitCode: number | null;
    };
