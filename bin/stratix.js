#!/usr/bin/env node
'use strict';
/**
 * `stratix` CLI 薄壳入口（npm 发包准备单：bin 入口）。
 *
 *   stratix doctor  → scripts/doctor.mjs（同 `npm run doctor`）
 *   stratix start   → dist/stratix-gateway/index.js（同 `npm start` 的同一事实源）
 *   stratix demo    → scripts/dev.mjs 的 demo 机制（`npm run demo` =
 *                     `node scripts/dev.mjs --electron --demo`；本壳走 headless 面
 *                     `--demo`，映射同一 demo 事实源，与 `npm run demo` 的差异在报告写明）
 *   stratix pipeline → scripts/mission-pipeline.mjs（有序任务管线三件 MCP 工具的 transport 壳，
 *                     @since task_1798220727984_47）
 *
 * 原则：薄壳不做业务，只做子命令路由 + 环境校验 + 参数校验；
 *       逻辑与语义全部在既有事实源里（doctor.mjs / dist/stratix-gateway / scripts/dev.mjs）。
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');

function readPackageJson() {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  } catch {
    return null;
  }
}

function usage() {
  process.stdout.write(`stratix — 本地多 Agent 工作台（Workbench）命令行入口

用法：
  stratix <子命令>

子命令：
  doctor   环境自检（Node/npm/依赖/端口/目录），同 npm run doctor
  start    启动 Stratix Gateway 服务（headless），同 npm start；
           端口与数据目录用环境变量覆盖：PORT / WS_PORT / STRATIX_DATA_DIR / STRATIX_LOG_DIR
  demo     无凭据离线演示（隔离数据 + 离线 CLI，headless 面），同 npm run demo 的 --demo 机制
  pipeline 有序任务管线：list / get / create / advance（走 MCP 工具面，STRATIX_MCP_URL 可覆盖端点）
  -h --help        显示本帮助
  -V --version     显示版本号

未知子命令将以退出码 1 拒绝。
`);
}

function main() {
  const argv = process.argv.slice(2);
  const first = argv.find((a) => !a.startsWith('-'));
  for (const flag of argv) {
    if (flag === '-h' || flag === '--help') {
      usage();
      return;
    }
    if (flag === '-V' || flag === '--version') {
      const pkg = readPackageJson();
      process.stdout.write(`${pkg && pkg.version ? pkg.version : '0.0.0'}\n`);
      return;
    }
    if (flag.startsWith('-') && flag !== '-') {
      process.stderr.write(`stratix：未知选项「${flag}」（可用：-h/--help、-V/--version）\n`);
      process.exit(1);
    }
  }

  const command = first;
  if (!command) {
    usage();
    process.stderr.write('stratix：缺子命令（doctor | start | demo | pipeline）\n');
    process.exit(1);
  }

  if (command === 'doctor') {
    const entry = path.join(root, 'scripts', 'doctor.mjs');
    if (!fs.existsSync(entry)) {
      process.stderr.write(`stratix：找不到 ${entry} —— 请在仓库内运行，或重装本包（files 白名单缺 scripts/）\n`);
      process.exit(1);
    }
    const extra = argv.filter((a) => a !== command);
    // exec 替换：doctor 的退出码即本壳的退出码
    const child = spawn(process.execPath, [entry, ...extra], { stdio: 'inherit' });
    child.on('exit', (code, signal) => {
      if (signal) process.kill(process.pid, signal);
      else process.exit(code ?? 1);
    });
    return;
  }

  if (command === 'pipeline') {
    const entry = path.join(root, 'scripts', 'mission-pipeline.mjs');
    if (!fs.existsSync(entry)) {
      process.stderr.write(`stratix：找不到 ${entry} —— 请在仓库内运行，或重装本包（files 白名单缺 scripts/）\n`);
      process.exit(1);
    }
    const extra = argv.filter((a) => a !== command);
    // exec 替换：pipeline 的退出码即本壳的退出码（0 成功 / 1 工具报错 / 2 用法错误）。
    const child = spawn(process.execPath, [entry, ...extra], { stdio: 'inherit' });
    child.on('exit', (code, signal) => {
      if (signal) process.kill(process.pid, signal);
      else process.exit(code ?? 1);
    });
    return;
  }

  if (command === 'start') {
    const entry = path.join(root, 'dist', 'stratix-gateway', 'index.js');
    if (!fs.existsSync(entry)) {
      process.stderr.write(`stratix：找不到 ${entry} —— 服务端产物缺失，请先 npm run build:backend 后重装/重打包\n`);
      process.exit(1);
    }
    process.env.STANDALONE_MODE = 'true';
    require(entry);
    return;
  }

  if (command === 'demo') {
    const entry = path.join(root, 'scripts', 'dev.mjs');
    if (!fs.existsSync(entry)) {
      process.stderr.write(`stratix：找不到 ${entry} —— dev 启动器缺失，请重装本包（files 白名单缺 scripts/）\n`);
      process.exit(1);
    }
    const extra = argv.filter((a) => a !== command);
    for (const arg of extra) {
      if (arg.startsWith('-') && !['--electron', '--headless'].includes(arg)) {
        process.stderr.write(`stratix demo：参数校验占位——当前只接受无参或 --electron（收到「${arg}」）\n`);
        process.exit(1);
      }
    }
    // 默认 headless 面（backend+frontend）；传 --electron 时与 npm run demo 完全同物
    const launchArgs = [...new Set([...extra, '--demo'])];
    const child = spawn(process.execPath, [entry, ...launchArgs], { stdio: 'inherit' });
    const forward = (signal) => {
      try { child.kill(signal); } catch { /* already exited */ }
    };
    process.once('SIGINT', () => forward('SIGINT'));
    process.once('SIGTERM', () => forward('SIGTERM'));
    child.on('exit', (code, signal) => {
      if (signal) process.kill(process.pid, signal);
      else process.exit(code ?? 1);
    });
    return;
  }

  process.stderr.write(`stratix：未知子命令「${command}」（可用：doctor | start | demo | pipeline；-h 看帮助）\n`);
  process.exit(1);
}

main();
