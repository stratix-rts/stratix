/**
 * 串行受控集成管线的公共契约与报告格式。
 *
 * 任务 agent 只产出各自分支；只有本管线可以创建集成分支并执行 merge。
 * Node/git 实现位于 integration-pipeline-node.ts，调用方不依赖 child_process。
 */

export type IntegrationPipelineStatus = 'succeeded' | 'conflict' | 'test_failed' | 'failed';
export type IntegrationConflictStrategy = 'ours' | 'theirs';

export interface IntegrationPipelineInput {
  /** 报告、worktree 与默认集成分支名共用的安全 id。 */
  readonly integrationId: string;
  /** 只读源检出；其 HEAD 与工作区在集成前后必须完全一致。 */
  readonly sourceCwd: string;
  /** 必须位于源检出之外，避免报告/锁文件改变主检出 status。 */
  readonly dataDir: string;
  /** 缺省 HEAD；创建集成 worktree 前固定为 commit，不 fetch/pull、不改 base 分支。 */
  readonly baseRef?: string;
  /** 要合并的本地任务分支，严格按数组顺序串行处理。 */
  readonly branches: readonly string[];
  /** 缺省 stratix/integration/<integrationId>；绝不能复用 base 分支。 */
  readonly integrationBranch?: string;
  /** 全部合并完成后按顺序执行；至少一条，任一非零退出即停止并判失败。 */
  readonly testCommands: readonly string[];
  /** 逐冲突文件的显式解决方式；未列出的冲突文件会使管线立即 abort。 */
  readonly conflictResolutions?: Readonly<Record<string, IntegrationConflictStrategy>>;
  /**
   * 预置目录登记（@since task_1798177939438_15）：merge 带入的命中条目在落集成合并提交前
   * 从索引与工作树剔除（台账在对应合并记录的 output 留痕）。
   * 缺省不传 ⇒ merge 保持既有 `--no-ff --no-edit` 原样，全链路行为逐字不变。
   */
  readonly presetPaths?: readonly string[];
}

export interface IntegrationSourceSnapshot {
  readonly head: string;
  readonly status: string;
}

export interface IntegrationMergeRecord {
  readonly branch: string;
  readonly sourceCommit?: string;
  readonly headBefore?: string;
  readonly headAfter?: string;
  readonly status: 'merged' | 'conflict' | 'failed' | 'skipped';
  readonly output?: string;
  readonly conflictFiles?: readonly string[];
  readonly conflictStatus?: string;
  readonly resolution?: string;
}

export interface IntegrationTestRecord {
  readonly command: string;
  readonly status: 'passed' | 'failed';
  readonly exitCode: number;
  readonly timedOut: boolean;
  readonly durationMs: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface IntegrationPipelineReport {
  readonly version: 1;
  readonly integrationId: string;
  readonly status: IntegrationPipelineStatus;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly sourceRoot: string | null;
  readonly sourceBefore: IntegrationSourceSnapshot | null;
  readonly sourceAfter: IntegrationSourceSnapshot | null;
  readonly sourceUnchanged: boolean | null;
  readonly baseRef: string;
  readonly baseCommit: string | null;
  readonly integrationBranch: string;
  readonly headCommit: string | null;
  readonly worktree: string;
  readonly merges: readonly IntegrationMergeRecord[];
  readonly tests: readonly IntegrationTestRecord[];
  readonly errors: readonly string[];
  readonly remainingRisks: readonly string[];
  readonly reportJsonPath: string;
  readonly reportMarkdownPath: string;
}

export interface IntegrationPipeline {
  run(input: IntegrationPipelineInput): Promise<IntegrationPipelineReport>;
}

function codeBlock(text: string): string {
  // 缩进代码块不要求转义输出里可能存在的三个反引号。
  return text.length > 0 ? text.split(/\r?\n/).map((line) => `    ${line}`).join('\n') : '    （无输出）';
}

/** 人读报告与 JSON 同时落盘；冲突、解决、测试原始输出均不省略。 */
export function renderIntegrationReport(report: IntegrationPipelineReport): string {
  const lines: string[] = [
    `# 集成报告：${report.integrationId}`,
    '',
    `- 状态：**${report.status}**`,
    `- 开始：${report.startedAt}`,
    `- 结束：${report.endedAt}`,
    `- 源检出：${report.sourceRoot ?? '未解析'}`,
    `- base：${report.baseRef} → ${report.baseCommit ?? '未解析'}`,
    `- 集成分支：${report.integrationBranch}`,
    `- 最终 HEAD：${report.headCommit ?? '无'}`,
    `- 独立 worktree：${report.worktree}`,
    `- 主检出保持不变：${report.sourceUnchanged === null ? '未验证' : report.sourceUnchanged ? '是' : '否'}`,
    '',
    '## 合并记录',
    '',
  ];
  for (const merge of report.merges) {
    lines.push(`### ${merge.branch}：${merge.status}`, '');
    if (merge.sourceCommit) lines.push(`- 分支 commit：${merge.sourceCommit}`);
    if (merge.headBefore) lines.push(`- 合并前 HEAD：${merge.headBefore}`);
    if (merge.headAfter) lines.push(`- 合并后 HEAD：${merge.headAfter}`);
    if (merge.conflictFiles && merge.conflictFiles.length > 0) {
      lines.push(`- 冲突点：${merge.conflictFiles.join('、')}`);
    }
    lines.push(`- 解决方式：${merge.resolution ?? '无需解决'}`, '');
    if (merge.conflictStatus !== undefined) {
      lines.push('冲突时 git status：', '', codeBlock(merge.conflictStatus), '');
    }
    if (merge.output) lines.push('git 输出：', '', codeBlock(merge.output), '');
  }
  if (report.merges.length === 0) lines.push('（尚未开始合并）', '');

  lines.push('## 集成测试', '');
  for (const test of report.tests) {
    lines.push(
      `### ${test.command}`,
      '',
      `- 结果：${test.status}`,
      `- 退出码：${test.exitCode}`,
      `- 超时：${test.timedOut ? '是' : '否'}`,
      `- 耗时：${test.durationMs}ms`,
      '',
      'stdout：',
      '',
      codeBlock(test.stdout),
      '',
      'stderr：',
      '',
      codeBlock(test.stderr),
      ''
    );
  }
  if (report.tests.length === 0) lines.push('（未执行；合并段未全部成功或入口提前失败）', '');

  lines.push('## 主检出保护', '');
  for (const [label, snapshot] of [
    ['集成前', report.sourceBefore],
    ['集成后', report.sourceAfter],
  ] as const) {
    lines.push(`${label} HEAD：${snapshot?.head ?? '未读取'}`, '', `${label} status：`, '',
      codeBlock(snapshot?.status ?? ''), '');
  }

  lines.push('## 错误', '');
  if (report.errors.length === 0) lines.push('- 无');
  else for (const error of report.errors) lines.push(`- ${error}`);
  lines.push('', '## 剩余风险', '');
  if (report.remainingRisks.length === 0) lines.push('- 无');
  else for (const risk of report.remainingRisks) lines.push(`- ${risk}`);
  lines.push('');
  return lines.join('\n');
}
