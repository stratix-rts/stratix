#!/usr/bin/env node
/**
 * 文件职责：npm publish 前的 tarball 核对器（npm 发包准备单）。
 *
 * 用途：publish workflow（.github/workflows/publish.yml）在 pack 之后、publish 之前跑；
 *       本地 dry-run 验证同一入口（publish 步骤参数核对落到同一事实源）。
 *       task_1797678922719_3 起，核对对象 = `pack-server.mjs --public` 产出的公开包
 *       `stratix` tarball（包名 / bin / MIT / repository / engines / 非 private）。
 *
 * 核对项（任一不成立即非零退出）：
 *   1. 必含文件：bin 入口 / gateway 产物 / 两个内嵌包产物 / package.json / README / LICENSE；
 *   2. 禁含文件：src/**、vendor/**、任何 .env*、dist/_*（工作产物）、reports/**、tests/**、node_modules/**；
 *   3. bin/stratix.js 在 tarball 里带执行位（npm i -g 后 .bin 软链可执行的前提）；
 *   4. 解出的 package.json：name/version/bin.stratix/files 白名单关键项齐全；
 *      scripts 无 preinstall/postinstall（供应链安全面）；
 *   5. 打印等效 publish 命令与前置条件清单（token / provenance 权限 / tag 形态）——
 *      供报告与 workflow 审阅逐项核对（dry-run 级验证的「参数正确」证据）。
 *
 * 用法：node scripts/npm-publish-verify.mjs --tarball dist/_pack/stratix-0.1.0.tgz
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const args = process.argv.slice(2);
function argValue(flag, fallback) {
  const index = args.indexOf(flag);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}

const USAGE_LINE = '用法：node scripts/npm-publish-verify.mjs --tarball <stratix-x.y.z.tgz>';
const tarballArg = argValue('--tarball', '');
if (!tarballArg) {
  console.error(`${USAGE_LINE}\n[npm-publish-verify] --tarball 缺参`);
  process.exit(2);
}
const tarball = path.resolve(tarballArg);
if (!fs.existsSync(tarball) || !tarball.endsWith('.tgz')) {
  console.error(`${USAGE_LINE}\n[npm-publish-verify] --tarball 不存在或后缀非 .tgz：${tarball}`);
  process.exit(2);
}

const problems = [];
const entries = execFileSync('tar', ['-tzf', tarball], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  .split('\n')
  .filter(Boolean);

/* 1. 必含 */
const REQUIRED = [
  'package/bin/stratix.js',
  'package/dist/stratix-gateway/index.js',
  'package/packages/task-engine/dist/cjs/index.js',
  'package/packages/contracts/dist/cjs/index.js',
  'package/package.json',
  'package/README.md',
  'package/LICENSE',
];
for (const required of REQUIRED) {
  if (!entries.includes(required)) problems.push(`必含缺失：${required}`);
}

/* 2. 禁含（源码树 / vendor / 秘密面 / 工作产物面） */
const FORBIDDEN_TESTS = [
  [/^package\/src\//, '源码树不入包（files 白名单外）'],
  [/^package\/vendor\//, 'vendor 不入包'],
  [/^package\/bin\/stratix-service\.js$/, '内部包 bin（stratix-service）不许漏进公开包（双包边界）'],
  [/^package\/pack-manifest\.json$/, '公开包不带内部包的打包清单（双包边界）'],
  [/^package\/(dist\/_pack|dist\/_tools|dist\/_[^/]*\.(json|txt|log))$/, '本单工作产物不入包'],
  [/^package\/reports\//, 'reports 不入包'],
  [/^package\/tests?\//, 'tests 不入包'],
  [/^package\/node_modules\//, 'node_modules 不入包'],
  [/(^|\/)\.env([.\w-]*)?$/, '.env* 一律不入包（secrets 面）'],
];
for (const entry of entries) {
  for (const [pattern, reason] of FORBIDDEN_TESTS) {
    if (pattern.test(entry)) problems.push(`禁含命中：${entry}（${reason}）`);
  }
}

/* 3. bin 执行位 */
const binModes = execFileSync('tar', ['-tvzf', tarball, 'package/bin/stratix.js'], {
  encoding: 'utf8',
  maxBuffer: 1024 * 1024,
}).trim().split('\n');
if (!binModes.some((line) => /^[-d][r-][w-]x/.test(line.slice(0, 4)))) {
  problems.push(`bin/stratix.js 缺执行位（tar 权限位：${binModes.map((l) => l.slice(0, 10)).join(',')}）`);
}

/* 4. 解出 package.json 核对 */
const pkgJson = execFileSync('tar', ['-xzf', tarball, '-O', 'package/package.json'], {
  encoding: 'utf8',
  maxBuffer: 8 * 1024 * 1024,
});
const pkg = JSON.parse(pkgJson);
if (pkg.name !== 'stratix') problems.push(`package.json name 应为 stratix，实为 ${pkg.name}`);
if (!/^\d+\.\d+\.\d+/.test(String(pkg.version ?? ''))) problems.push(`package.json version 非法：${pkg.version}`);
if (pkg.bin?.stratix !== 'bin/stratix.js') problems.push(`package.json bin.stratix 应为 bin/stratix.js，实为 ${JSON.stringify(pkg.bin)}`);
const filesList = Array.isArray(pkg.files) ? pkg.files : [];
for (const requiredEntry of ['bin/stratix.js', 'dist/']) {
  if (!filesList.includes(requiredEntry)) problems.push(`package.json files 白名单缺 ${requiredEntry}`);
}
for (const hook of ['preinstall', 'postinstall']) {
  if (pkg.scripts && pkg.scripts[hook]) problems.push(`package.json scripts.${hook} 不允许存在（供应链安全面）`);
}
/* 公开发布合同面（task_1797678922719_3）：元数据齐备 + 非 private。 */
if (pkg.private === true) problems.push('package.json private 不能为 true（公开包要能被 npm publish）');
if (pkg.license !== 'MIT') problems.push(`package.json license 应为 MIT，实为 ${JSON.stringify(pkg.license)}`);
if (!pkg.repository || (typeof pkg.repository === 'object' ? !pkg.repository.url : typeof pkg.repository !== 'string')) {
  problems.push(`package.json repository 缺失或非法：${JSON.stringify(pkg.repository)}`);
}
if (!pkg.engines?.node || !pkg.engines?.npm) problems.push(`package.json engines 缺 node/npm：${JSON.stringify(pkg.engines)}`);
if (typeof pkg.dependencies !== 'object' || Object.keys(pkg.dependencies ?? {}).length === 0) {
  problems.push('package.json dependencies 为空（pack --public 从 require 闭包推导，不应为空）');
}

/* 5. publish 参数核对清单（dry-run 级证据：与 workflow 逐字对应） */
const version = pkg.version;
console.log('='.repeat(64));
console.log('publish 步骤参数核对（workflow 与本机同一口径）');
console.log('='.repeat(64));
console.log(`tarball          : ${tarball}（${fs.statSync(tarball).size} bytes, ${entries.length} entries）`);
console.log(`真实 publish 命令: npm publish ${path.basename(tarball)} --provenance`);
console.log(`dry-run 同参核对 : npm publish ${path.basename(tarball)} --provenance --dry-run`);
console.log('前置条件清单:');
console.log('  - secrets.NPM_TOKEN 已配置（automation token，包名 stratix）');
console.log('  - workflow permissions 含 id-token: write（--provenance 的 OIDC 要求）');
console.log('  - 触发形态 git tag v*（npm publish 不带 --tag，默认 latest）');
console.log('  - registry: https://registry.npmjs.org（setup-node registry-url 写入 runner .npmrc）');

if (problems.length > 0) {
  console.error(`\n[npm-publish-verify] 核对失败（${problems.length} 项）：`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
console.log(`\n[npm-publish-verify] 全部核对通过：必含 ${REQUIRED.length} 项 / 禁含规则 ${FORBIDDEN_TESTS.length} 条 / bin 执行位 / package.json 字段`);
