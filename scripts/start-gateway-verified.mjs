#!/usr/bin/env node
/**
 * task_238：发布启动器 —— 自动驾驶切换 master 后用它替代裸 tsx 启动。
 *
 * 事故（4c093207 发布）：checkout 切新 commit 后直接 tsx，`@stratix/task-engine`
 * 的 exports 指向 dist，dist 还是旧构建 → 「health 新 commit + 运行包旧代码」。
 * 本启动器把构建与 stale 检查硬编码进启动序列，任一步失败即非零退出、绝不起服务：
 *
 *   ① npm run build:task-engine   构建 workspace 包（含写 dist 指纹清单）
 *   ② write-dist-manifest --check 对 freshly 构建的 dist 再核对一次（防构建链漂移：
 *      清单缺失 / 指纹不一致 / 不可读都算失败）
 *   ③ node scripts/check-python-selftests.mjs   python 派单自测（task_1797440603134_10）：
 *      scripts/tests/*.py 与 scripts/__tests__/*.py 全套件跑（直跑 + `python3 -m unittest`
 *      模块两种形态），任一红 ⇒ 非零退出 ⇒ **不起服务**（红自测不得发版）
 *   ④ spawn node dist/stratix-gateway/index.js（stdio / 环境变量 / 信号透传，argv 原样续接）
 *
 * task_1797549487579_12（启动链去壳，mission_1797549465200_22）：④ 从「tsx 直跑
 * src/stratix-gateway/index.ts」切到「node 直跑 dist」。收益：进程树里不再有 tsx loader
 * 与 esbuild service 常驻（RSS 基线 2026-12-18：npm 53,948 + verified 44,072 + tsx 52,246 +
 * esbuild 16,160 kB ≈ 97 MiB 壳层，去壳后 npm+verified 仍可留，tsx/esbuild 两层拿掉）。
 * 三道门语义不变：照旧先构建校验与 dist 指纹对账，指纹不符拒启；且门②通过后追加
 * dist 入口在位检查（build 清单只对账 task-engine 的 dist，gateway 自己的 dist 缺文件
 * 不归它管 —— 启动器在这儿兜住，缺入口同样拒启）。
 *
 * 零 npm 依赖（node: 内置模块 + 仓库现有命令）。其余包如何纳入指纹门禁由
 * docs/POST-RELEASE-VERIFICATION.md 说明；python 自测门禁同文档「python 自测门禁」一节。
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';

function runStep(step, command, args, abortNote = '不得带旧 dist 启动，中止。') {
  console.log(`[start:verified] ${step}：${[command, ...args].join(' ')}`);
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', env: process.env });
  if (result.status !== 0 || result.error) {
    const reason = result.error ? result.error.message : `exit=${result.status}`;
    console.error(`[start:verified] ${step} 失败（${reason}）：${abortNote}`);
    process.exit(result.status ?? 1);
  }
}

runStep('① 构建 task-engine', npmBin, ['run', 'build:task-engine']);
runStep(
  '② dist stale 检查',
  process.execPath,
  [path.join(root, 'packages', 'task-engine', 'scripts', 'write-dist-manifest.mjs'), '--check']
);
// ③ python 自测门禁（task_1797440603134_10）：红 ⇒ 非零退出 ⇒ 绝不起服务。
//    报告落 <dataDir>/artifacts/release-acceptance/python-selftests-<时间戳>.md（可读明细；
//    task_1797502190252_3：dataDir = STRATIX_DATA_DIR，未设或不可写回退 os.tmpdir()，不落仓库树）。
runStep(
  '③ python 自测',
  process.execPath,
  [path.join(root, 'scripts', 'check-python-selftests.mjs')],
  'python 自测红，不得起服务，不得发版，中止。'
);

console.log('[start:verified] 构建指纹核实 + python 自测通过，启动 gateway…');
// `--gates-only`：只跑门禁不起服务（发版前自检 / 取证演练用）。它**不能让红变绿** ——
// 三道门照样跑、照样非零退出，只是跑完不 spawn 服务。
const argv = process.argv.slice(2);
const gatesOnly = argv.includes('--gates-only');
const passThrough = argv.filter((arg) => arg !== '--gates-only');
if (gatesOnly) {
  console.log('[start:verified] --gates-only：门禁全绿，按要求不起服务。');
  process.exit(0);
}
// gateway dist 入口（task_1797549487579_12 去壳）：node 直跑编译产物，进程树里
// 不再有 tsx loader 与 esbuild service 常驻。
const gatewayDistEntry = path.join(root, 'dist', 'stratix-gateway', 'index.js');
const entryReady = existsSync(gatewayDistEntry);
if (!entryReady) {
  console.error(
    `[start:verified] gateway dist 入口缺失（${gatewayDistEntry}）：` +
      'task-engine 的指纹门只对账 task-engine 自己的 dist，gateway 的 dist 缺入口不归它管；' +
      '先 npm run build:backend 生成 dist 再启动，中止。'
  );
  process.exit(1);
}
console.log(`[start:verified] gateway dist 入口在位：${gatewayDistEntry}`);
const child = spawn(process.execPath, [gatewayDistEntry, ...passThrough], {
  cwd: root,
  stdio: 'inherit',
  env: process.env,
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    child.kill(signal);
  });
}
child.on('exit', (code, signal) => {
  process.exit(code ?? (signal ? 1 : 0));
});
