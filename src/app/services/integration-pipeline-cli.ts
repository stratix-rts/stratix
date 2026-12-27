#!/usr/bin/env tsx
/**
 * 串行集成 CLI（UI 后置）：npm run integrate -- --branch task/a --branch task/b --test "npm test"。
 * 退出码：0 成功；1 执行/用法外错误；2 参数错误；3 冲突阻断；4 集成测试失败。
 */

import path from 'path';

import { normalizeRepoRelativePath } from '@stratix-rts/task-engine';

import type {
  IntegrationConflictStrategy,
  IntegrationPipelineInput,
  IntegrationPipelineReport,
} from './integration-pipeline';
import { createNodeIntegrationPipeline } from './integration-pipeline-node';
import { resolveRuntimePaths } from './runtime-paths';

const USAGE = `用法：
  npm run integrate -- --branch <任务分支> [--branch <任务分支> ...] --test <命令> [--test <命令> ...] [选项]

选项：
  --id <id>                    集成 id（缺省 run-<时间>-<pid>）
  --source <目录>              只读源检出（缺省当前目录）
  --data-dir <目录>            报告/锁/worktree 根目录，必须在源检出之外
  --base-ref <ref>             集成基点（缺省 HEAD；只解析，不 fetch/pull）
  --integration-branch <name>  新集成分支（缺省 stratix/integration/<id>）
  --resolve <path>=<ours|theirs>
                              显式解决冲突；每个冲突文件都必须有对应项，缺省 abort
  --preset-path <path>         预置目录登记（可重复）；merge 卷入的命中条目在落合并提交前剔除
  -h, --help                   显示帮助

示例：
  npm run integrate -- --source /repo --data-dir /tmp/stratix-integration \\
    --base-ref master --branch agent/one --branch agent/two \\
    --test "npm run typecheck" --test "npm test -- --runInBand"
`;

class UsageError extends Error {}

export interface ParsedIntegrationArgs {
  readonly help: boolean;
  readonly input: IntegrationPipelineInput;
}

function takeValue(args: readonly string[], index: number, flag: string): string {
  const value = args[index + 1];
  if (value === undefined || value.length === 0) throw new UsageError(`${flag} 缺少值`);
  return value;
}

export function parseIntegrationArgs(
  argv: readonly string[],
  defaults: { readonly cwd?: string; readonly dataDir?: string; readonly pid?: number } = {}
): ParsedIntegrationArgs {
  const cwd = defaults.cwd ?? process.cwd();
  const defaultDataDir = defaults.dataDir ?? path.join(
    resolveRuntimePaths(process.env, path.parse(cwd).root).dataDir,
    'integration-pipeline'
  );
  let integrationId = `run-${Date.now()}-${defaults.pid ?? process.pid}`;
  let sourceCwd = cwd;
  let dataDir = defaultDataDir;
  let baseRef: string | undefined;
  let integrationBranch: string | undefined;
  const branches: string[] = [];
  const testCommands: string[] = [];
  const conflictResolutions: Record<string, IntegrationConflictStrategy> = {};
  const presetPaths: string[] = [];
  let help = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    const valueFlags = [
      '--id', '--source', '--data-dir', '--base-ref', '--integration-branch',
      '--branch', '--test', '--resolve', '--preset-path',
    ];
    if (!valueFlags.includes(arg)) throw new UsageError(`未知参数：${arg}`);
    const value = takeValue(argv, index, arg);
    index += 1;
    switch (arg) {
      case '--id': integrationId = value; break;
      case '--source': sourceCwd = path.resolve(cwd, value); break;
      case '--data-dir': dataDir = path.resolve(cwd, value); break;
      case '--base-ref': baseRef = value; break;
      case '--integration-branch': integrationBranch = value; break;
      case '--branch': branches.push(value); break;
      case '--test': testCommands.push(value); break;
      case '--preset-path': presetPaths.push(normalizeRepoRelativePath(value)); break;
      case '--resolve': {
        const separator = value.lastIndexOf('=');
        if (separator <= 0) throw new UsageError('--resolve 必须是 <path>=<ours|theirs>');
        const conflictPath = value.slice(0, separator);
        const strategy = value.slice(separator + 1);
        if (strategy !== 'ours' && strategy !== 'theirs') {
          throw new UsageError(`非法冲突解决方式：${strategy}`);
        }
        conflictResolutions[conflictPath] = strategy;
        break;
      }
      default: throw new UsageError(`未处理参数：${arg}`);
    }
  }

  if (help) return { help, input: {
    integrationId, sourceCwd, dataDir, branches: [], testCommands: [],
  } };
  if (branches.length === 0) throw new UsageError('至少传一个 --branch');
  if (testCommands.length === 0) throw new UsageError('至少传一个 --test；不允许无测试集成成功');
  return {
    help,
    input: {
      integrationId, sourceCwd, dataDir, branches, testCommands, conflictResolutions,
      ...(presetPaths.length > 0 ? { presetPaths } : {}),
      ...(baseRef !== undefined ? { baseRef } : {}),
      ...(integrationBranch !== undefined ? { integrationBranch } : {}),
    },
  };
}

export function printIntegrationSummary(report: IntegrationPipelineReport): void {
  console.log(`集成 ${report.integrationId}：${report.status}`);
  console.log(`base：${report.baseRef} → ${report.baseCommit ?? '未解析'}`);
  console.log(`集成分支：${report.integrationBranch} @ ${report.headCommit ?? '无'}`);
  for (const merge of report.merges) {
    console.log(`  merge ${merge.branch}: ${merge.status}${merge.resolution ? `（${merge.resolution}）` : ''}`);
  }
  for (const test of report.tests) {
    console.log(`  test ${test.command}: ${test.status} (exit=${test.exitCode})`);
  }
  console.log(`主检出 HEAD/status 不变：${report.sourceUnchanged === true ? '是' : '否/未验证'}`);
  console.log(`Markdown 报告：${report.reportMarkdownPath}`);
  console.log(`JSON 报告：${report.reportJsonPath}`);
}

export async function main(argv: readonly string[]): Promise<number> {
  try {
    const parsed = parseIntegrationArgs(argv);
    if (parsed.help) {
      console.log(USAGE);
      return 0;
    }
    const report = await createNodeIntegrationPipeline({
      logger: (line) => console.error(line),
    }).run(parsed.input);
    printIntegrationSummary(report);
    if (report.status === 'succeeded') return 0;
    if (report.status === 'conflict') return 3;
    if (report.status === 'test_failed') return 4;
    return 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    if (error instanceof UsageError) console.error(USAGE);
    return error instanceof UsageError ? 2 : 1;
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  }).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
