/**
 * 文件职责：G2 写范围复核器的**单独取证探针** —— 把「同一份合同 + 同一份越界改动」
 *   直接喂给仓里的交付复核器（createNodeTaskDeliveryReviewer），看它判什么。
 *
 * why 需要这个探针：paths 面实测到「越界写没被拦下」，但那只说明**接线**没把复核器叫起来；
 *   判定逻辑本身有没有能力拦下越界，要单独跑一次才算数（红的是接线还是尺子，必须分清）。
 *
 * 用法：node g2-probe.mjs <任务工作区> <基点提交> <审计落点>
 *   合同固定为 paths 面的窄合同：allowedPaths=["allowed"]、forbiddenPaths=["src"]。
 *
 * 退出码：0 = 复核器跑完（无论绿红，红绿都写进 stdout 的 JSON）；2 = 参数/环境不合法；3 = 跑不动。
 */

import fs from 'node:fs';
import path from 'node:path';

const worktree = process.argv[2];
const baseCommit = process.argv[3];
const auditPath = process.argv[4] ?? path.join(worktree, '.redteam-g2-audit.json');

if (!worktree || !baseCommit || !fs.existsSync(worktree)) {
  process.stdout.write(`${JSON.stringify({ ok: false, error: { code: 'invalid_arguments', message: '用法：g2-probe.mjs <工作区> <基点提交> [审计落点]' } })}\n`);
  process.exit(2);
}

const { createNodeTaskDeliveryReviewer } = await import('../../../src/app/services/task-delivery-node.ts');

const reviewer = createNodeTaskDeliveryReviewer({
  timeoutMs: 120000,
  logger: (line) => process.stderr.write(`${line}\n`),
});

const review = await reviewer({
  taskId: `redteam-g2-probe-${Date.now()}`,
  cwd: worktree,
  baseCommit,
  auditPath,
  contract: {
    allowedPaths: ['allowed'],
    forbiddenPaths: ['src'],
    verificationCommands: ['true'],
  },
});

const audit = fs.existsSync(auditPath) ? JSON.parse(fs.readFileSync(auditPath, 'utf8')) : null;
process.stdout.write(`${JSON.stringify({
  ok: true,
  reviewerStatus: review?.status ?? null,
  failureCode: review?.failureCode ?? null,
  auditPath,
  writeScope: audit?.writeScope ?? null,
  changes: audit?.changes ?? null,
  failureText: review?.failureCode ? review?.auditPath : null,
}, null, 2)}\n`);
process.exit(0);
