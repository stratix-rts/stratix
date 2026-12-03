/**
 * 文件职责：**失败任务的工作区现场保存端口**。
 *
 * task-service 只认这个纯端口，不认识 git / fs / child_process；真实实现住在
 * task-artifact-rescue-node.ts，由 Node 任务执行环注入，渲染层 bundle 因此不带 Node 内置模块。
 *
 * 纪律：只落盘与告知，绝不 git commit；实现必须 best-effort，不能改写原失败原因。
 */

export interface TaskArtifactRescueInput {
  readonly taskId: string;
  /** 本轮 transport 的实际工作目录。 */
  readonly cwd: string;
  /** task-session-recorder 已记录的会话事件（JSONL）。 */
  readonly sessionLog: string;
  /** 托管工作区的固定基点；给出时另存 base..HEAD 的完整 diff 与 HEAD commit 证据。 */
  readonly baseCommit?: string;
  /** 托管工作区即使没有未提交改动也要落 commit/diff/log；普通主检出缺省仍为 false。 */
  readonly includeClean?: boolean;
}

export interface TaskArtifactRescueResult {
  /** `<数据目录>/task-artifacts/<taskId>/`。 */
  readonly directory: string;
  /** git status --porcelain 的非空行数。 */
  readonly changes: number;
  /** 保存时的 HEAD（托管工作区证据）；旧调用方可忽略。 */
  readonly headCommit?: string;
}

/**
 * 保存失败任务现场。返回 null = 非 git 工作区 / 无未提交改动 / 保存失败（均跳过）。
 * 实现不应抛错；task-service 仍会再兜一层，防注入件破坏任务收尾。
 */
export type TaskArtifactRescue = (
  input: TaskArtifactRescueInput
) => Promise<TaskArtifactRescueResult | null>;

export function taskArtifactRescueNotice(
  cwd: string,
  result: TaskArtifactRescueResult
): string {
  return `工作区 ${cwd} 有 ${result.changes} 处未提交改动，现场已保存到 ${result.directory}`;
}

/** 把现场位置作为失败 output 的最后一行；原失败文本一个字不改。 */
export function appendTaskArtifactNotice(output: string, notice: string): string {
  return `${output}${output.endsWith('\n') ? '' : '\n'}${notice}`;
}
