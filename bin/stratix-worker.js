#!/usr/bin/env node
'use strict';
/**
 * `stratix-worker` —— worker 面自举层 CLI 骨架（S1）。
 *
 * 设计依据：docs/design/mcp-surface-final-spec.md §3 / §4.1 / §4.4 / §4.5。
 *   - worker 通道纯 CLI，永不接触 MCP（§3 铁律）；
 *   - 自举层恰好五动词：pull / progress / ask / done / fail（§4.1）；
 *   - help 即能力边界：顶层 --help 输出恰好五动词 + version + 能力边界声明（§4.4）；
 *   - version / help 双形态：--version|-v 与 version 子命令等价、--help|-h 与 help 子命令等价（§4.5）。
 *
 * 本单（S1）只交骨架：五动词为**占位实现**（真接线在 S4 —— 走服务端 worker handler），
 * 要求 help / version / 能力边界正确。占位动词一律向 stderr 说明未接线并退出非零，
 * 不假装成功（退出码 4 = 动词占位未接线；0 = help/version 正常输出）。
 *
 * 禁止事项：
 *   1. 在这里写业务逻辑 —— 真接线落在 S4 的服务端 worker handler，本文件只做路由与自举面文案；
 *   2. 往 --help 里塞五动词与 version 之外的能力（serve/doctor/board 属运维面，worker 面不存在）；
 *   3. 依赖任何 npm 依赖 —— 纯 Node 内置模块（与 bin/stratix-mcp.js 同纪律）。
 */

const fs = require('node:fs');
const path = require('node:path');

const WORKER_FACE = 'worker';

/** 自举层五动词（§4.1）—— help 文案与路由共用这一份，防两处漂移。 */
const VERBS = Object.freeze(['pull', 'progress', 'ask', 'done', 'fail']);

function readPackageVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    return typeof pkg.version === 'string' && pkg.version.length > 0 ? pkg.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

const VERSION = readPackageVersion();

/**
 * 顶层 --help：恰好五动词 + version + 能力边界声明（§4.4：help 即能力边界）。
 * 每个动词在本文案里恰好出现一次；serve/doctor/board 等运维面命令不出现。
 */
const HELP_TEXT = [
  'stratix-worker — worker 面（自举层五动词）',
  '',
  '用法：',
  '  stratix-worker <动词> [参数]',
  '',
  '动词：',
  '  pull       领单：认领任务，打印任务全文与 worktree 路径',
  '  progress   心跳 + 进度合一（干活中随手落，失败不阻塞）',
  '  ask        提问并阻塞等答复（返回 askId）',
  '  done       完成：交验收',
  '  fail       失败：报因退出',
  '',
  '版本：',
  '  --version | -v | version   显示版本号',
  '',
  '--help 的输出即你的全部能力；没列出的命令不属于你。',
  '',
].join('\n');

const VERSION_TEXT = `stratix-worker ${VERSION} (${WORKER_FACE} face)\n`;

function writeOut(text) {
  process.stdout.write(text);
}

function writeErr(text) {
  process.stderr.write(text);
}

/** 占位动词：S1 不接线，如实报「未接线」并退出 4（不假装成功）。 */
function runPlaceholderVerb(verb) {
  writeErr(
    `stratix-worker: 动词「${verb}」是占位骨架（S1），真接线在 S4 落地 —— 本进程未连服务、未执行任何动作。\n` +
      '  用 stratix-worker --help 查看当前能力面。\n',
  );
  process.exit(4);
}

function rejectUnknown(token) {
  writeErr(
    `stratix-worker: 「${token}」不在能力面里 —— --help 的输出即你的全部能力；没列出的命令不属于你。\n`,
  );
  process.exit(2);
}

function main(argv) {
  const args = argv.slice(2);

  // 双形态判定（§4.5）：flag 形态（--help/-h、--version/-v）在任意位置生效；
  // 子命令形态（help / version）取第一个非 flag 词。
  if (args.includes('--help') || args.includes('-h')) {
    writeOut(HELP_TEXT);
    return;
  }
  if (args.includes('--version') || args.includes('-v')) {
    writeOut(VERSION_TEXT);
    return;
  }
  const first = args.find((token) => !token.startsWith('-'));
  if (first === undefined) {
    // 裸调用（零参数）：自举第一跳就是看 help（§4.5 冷启动入口），回顶层帮助。
    writeOut(HELP_TEXT);
    return;
  }
  if (first === 'help') {
    writeOut(HELP_TEXT);
    return;
  }
  if (first === 'version') {
    writeOut(VERSION_TEXT);
    return;
  }
  if (VERBS.includes(first)) {
    runPlaceholderVerb(first);
    return;
  }
  rejectUnknown(first);
}

// 只在「被 node 直接执行」时自举（bin/stratix-mcp.js 同款口径）；被测试 require 时不副作用，
// 常量与路由经 module.exports 供文本/行为断言（--help 输出与 HELP_TEXT 同一事实源，防断言漂移）。
if (require.main === module) {
  main(process.argv);
}

module.exports = { VERBS, HELP_TEXT, VERSION_TEXT, VERSION, main };
