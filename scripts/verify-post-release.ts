import {
  DEFAULT_REQUIRED_TOOLS,
  runPostReleaseVerification,
  type PostReleaseAudit,
} from '../src/stratix-gateway/service/post-release-verification';

interface CliOptions {
  mcpUrl: string;
  expectedCommit: string;
  taskId: string;
  auditFile: string;
  requiredTools: string[];
}

function takeValue(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (!value || value.startsWith('--')) throw new Error(`${flag} 缺少值`);
  return value;
}

function parseArgs(argv: readonly string[]): CliOptions {
  const values = new Map<string, string>();
  const requiredTools: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '--required-tool') {
      requiredTools.push(takeValue(argv, index, flag));
      index += 1;
      continue;
    }
    if (!['--mcp-url', '--expected-commit', '--task-id', '--audit-file'].includes(flag)) {
      throw new Error(`未知参数：${flag}`);
    }
    if (values.has(flag)) throw new Error(`${flag} 不得重复`);
    values.set(flag, takeValue(argv, index, flag));
    index += 1;
  }

  const mcpUrl = values.get('--mcp-url');
  const expectedCommit = values.get('--expected-commit');
  const taskId = values.get('--task-id');
  const auditFile = values.get('--audit-file');
  if (!mcpUrl || !expectedCommit || !taskId || !auditFile) {
    throw new Error('必填：--mcp-url、--expected-commit、--task-id、--audit-file');
  }
  if (!/^[0-9a-f]{40}$/i.test(expectedCommit)) {
    throw new Error('--expected-commit 必须是完整 40 位 hex');
  }
  if (requiredTools.some((name) => name.trim().length === 0)) {
    throw new Error('--required-tool 不得为空');
  }
  return {
    mcpUrl,
    expectedCommit,
    taskId,
    auditFile,
    requiredTools: requiredTools.length > 0 ? requiredTools : [...DEFAULT_REQUIRED_TOOLS],
  };
}

async function main(): Promise<void> {
  let audit: PostReleaseAudit;
  let auditFile = '(未记录路径)';
  try {
    const options = parseArgs(process.argv.slice(2));
    auditFile = options.auditFile;
    audit = await runPostReleaseVerification(options);
  } catch (error) {
    console.error(`发布后核实失败：${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
    return;
  }

  if (!audit.ok) {
    console.error(`发布后核实失败；审计：${auditFile}`);
    for (const check of audit.checks.filter((item) => !item.ok)) {
      console.error(`[${check.name}] ${check.detail}`);
    }
    process.exitCode = 1;
    return;
  }
  console.log(`发布后核实通过；审计：${auditFile}`);
}

void main();
