import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * `stratix start --detach` 守卫（task_1798338269483_15 · 性能瘦身#4 R2）。
 *
 * 口径（对齐 start-gateway-verified.test.mjs 的「只读源码锚点」风格）：
 *   · 源码锚点用例只 readFileSync bin/stratix.js 做文本断言 —— 不 import（import 会真的
 *     执行 main() 路由），不 spawn gateway（真机三连验证由任务战报与 perf 证据落盘承担）。
 *   · 运行时用例只打「快速拒绝」面（未知旗标 / 无 start 子命令的 --detach）—— 这两条
 *     在 require gateway 入口之前就退出，秒级返回、零端口占用。
 *   · 现状契约锚点：默认（无旗标）前台路径的 STANDALONE_MODE / require 同进程加载、
 *     demo 分支的 SIGINT/SIGTERM 转发、doctor/pipeline 的 exec 替换退出码语义 ——
 *     逐条锚定原文，防止后续改动把前台行为顺手改坏。
 */

const CLI_PATH = fileURLToPath(new URL('../../bin/stratix.js', import.meta.url));
const CLI_SOURCE = readFileSync(CLI_PATH, 'utf8');

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));

function runCli(args) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 15_000,
  });
}

test('--detach 走 :128 白名单式解析（通用旗标循环按子命令放行 + start 分支白名单）', () => {
  assert.match(
    CLI_SOURCE,
    /flag === '--detach' && first === 'start'/,
    '通用旗标循环必须只对 start 子命令放行 --detach（其余子命令仍拒绝）'
  );
  assert.match(
    CLI_SOURCE,
    /flag !== '--detach'/,
    'start 分支内必须保留白名单式校验：未知旗标仍退出码 1 拒绝'
  );
});

test('--detach 实装：detached + unref + pid 落数据目录 gateway.pid', () => {
  assert.match(CLI_SOURCE, /detached:\s*true/, 'spawn 必须 detached:true');
  assert.match(CLI_SOURCE, /child\.unref\(\)/, 'spawn 后必须 unref 让壳进程可退');
  assert.match(CLI_SOURCE, /['"]gateway\.pid['"]/, 'pid 文件名必须是数据目录下的 gateway.pid');
  assert.match(CLI_SOURCE, /STRATIX_DATA_DIR/, 'dataDir 解析须认 STRATIX_DATA_DIR（gateway 同口径）');
  assert.match(CLI_SOURCE, /DATA_DIR/, 'dataDir 解析须认 DATA_DIR（cwd 相对，gateway 同口径）');
  assert.match(CLI_SOURCE, /XDG_DATA_HOME/, 'dataDir 解析须落 XDG 缺省（gateway 同口径）');
});

test('EADDRINUSE 友好提示：错误链识别 + pid 文件线索（前台与 detach 双路）', () => {
  assert.match(CLI_SOURCE, /function eaddrinuseHint\(/, '前台路径须有 EADDRINUSE 识别函数');
  assert.match(CLI_SOURCE, /code === 'EADDRINUSE'/, '须按 code===EADDRINUSE 识别（含 cause 链）');
  assert.match(CLI_SOURCE, /gateway\.pid 若存在且进程活着/, '提示须给 pid 文件线索');
  assert.match(CLI_SOURCE, /readLivePid\(/, 'detach 路径须有起前 pid 活实例检查');
  assert.match(CLI_SOURCE, /不重复拉起/, 'detach 撞活实例须拒绝并给线索');
});

test('现状契约锚点：默认前台路径、信号转发、退出码语义逐字保持', () => {
  // start 前台路径：同进程 require 加载（7e9057bd 压壳后的现状形态）
  assert.match(CLI_SOURCE, /process\.env\.STANDALONE_MODE = 'true';/, '前台 start 必须保留 STANDALONE_MODE=true');
  assert.match(CLI_SOURCE, /require\(entry\);/, '前台 start 必须保留同进程 require 加载');
  // demo 分支：SIGINT/SIGTERM 转发（现状契约）
  assert.match(CLI_SOURCE, /process\.once\('SIGINT', \(\) => forward\('SIGINT'\)\);/, 'demo 的 SIGINT 转发不得变');
  assert.match(CLI_SOURCE, /process\.once\('SIGTERM', \(\) => forward\('SIGTERM'\)\);/, 'demo 的 SIGTERM 转发不得变');
  // doctor / pipeline：exec 替换退出码语义（现状契约）
  const exitForwardCount = (CLI_SOURCE.match(/child\.on\('exit', \(code, signal\) => \{/g) || []).length;
  assert.ok(exitForwardCount >= 2, `doctor/pipeline 的退出码转发须保留（实测 ${exitForwardCount} 处，须 ≥2）`);
  // usage 文案同步一行（不改既有段落语义）
  assert.match(CLI_SOURCE, /--detach 后台运行/, 'usage 须含 --detach 一行说明');
});

test('运行时：start 未知旗标在 require gateway 之前被拒（退出码 1）', () => {
  const r = runCli(['start', '--wat']);
  assert.equal(r.status, 1, `未知旗标应退出 1，实得 ${r.status}`);
  assert.match(r.stderr, /未知选项「--wat」/, 'stderr 须点名未知旗标');
});

test('运行时：--detach 不配 start 子命令时按既有口径拒绝（退出码 1）', () => {
  const r = runCli(['--detach']);
  assert.equal(r.status, 1, `游离 --detach 应退出 1，实得 ${r.status}`);
  assert.match(r.stderr, /未知选项「--detach」/, '游离 --detach 须按既有未知选项口径拒绝');
});
