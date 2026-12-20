#!/usr/bin/env node
/**
 * 文件职责：**复现夹具生成器** —— 在 dist/ 里注入「旧时代孤儿 map」。
 *
 * 场景（SPEC mission_1797736736583_10 §1 的实证）：
 *   发版重启切 sha 后，dist 里留着上一时代的产物，其中包含**没有宿主产物**的
 *   `*.d.ts.map` / `*.js.map`（宿主 .js/.d.ts 早已被剪掉或从未在本轮构建里生成）。
 *   旧口径下 verify 的 classify 把「不认识的路径」按面树前缀兜底判成 stratix-world
 *   ⇒ 孤儿 map 被算成「产物面仍有 world 归属文件」⇒ verify 误红 ⇒ 重启脚本快速失败。
 *
 * 用法：
 *   node reports/ops/evidence-orphan-map/make-orphan-maps.mjs            # 注入（默认 30 个源文件）
 *   node reports/ops/evidence-orphan-map/make-orphan-maps.mjs --count 60 # 注入 60 个
 *   node reports/ops/evidence-orphan-map/make-orphan-maps.mjs --clean    # 清掉注入的孤儿 map
 *
 * 注入规则：取 manifest 里 **world 归属**、且落在面树内的源码路径，
 *   为每个源文件生成两个 map（`x.d.ts.map` + `x.js.map`），
 *   **不生成宿主**（.js / .d.ts）⇒ 这就是「无宿主的孤儿 map」。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const MANIFEST = path.join(ROOT, 'scripts/repo-split/manifest.json');
const FACE_TREES = ['src/hud/', 'src/world/', 'src/electron/', 'src/app/main/', 'src/app/dev/', 'src/app/demo/', 'src/app/fx/'];

const args = process.argv.slice(2);
const count = Number(args[args.indexOf('--count') + 1]) || 30;
const clean = args.includes('--clean');
/**
 * --lifecycle 模式：注入「有宿主的 map」，用来验**宿主被剪 ⇒ map 同剪 / 宿主留着 ⇒ map 留着**：
 *   ① chat-history 的两个 map —— 宿主（chat-history.js/.d.ts）每次构建都被剪（面产物、运行期无引用）
 *      ⇒ 它的 map 必须**同趟**被剪；
 *   ② 服务端入口 index.js 的 map —— 宿主是运行期必需产物 ⇒ map 必须**留着**。
 */
const lifecycle = args.includes('--lifecycle');

const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
const world = manifest.files
  .filter((f) => f.ownership === 'stratix-world')
  .map((f) => f.path)
  // why 去掉 src/electron/：dist/electron 是**桌面构建面**的产物区，
  //   backend-face.mjs 的 listDistFiles 明确跳过它（不属于后端构建面区）⇒ 不该往那儿注入。
  .filter((p) => FACE_TREES.some((prefix) => p.startsWith(prefix)) && !p.startsWith('src/electron/'));

function mapPathsFor(srcPath) {
  const stem = srcPath.replace(/^src\//, 'dist/').replace(/\.ts$/, '');
  return [`${stem}.d.ts.map`, `${stem}.js.map`];
}

if (clean) {
  let removed = 0;
  for (const srcPath of world) {
    for (const map of mapPathsFor(srcPath)) {
      const abs = path.join(ROOT, map);
      if (fs.existsSync(abs)) {
        fs.rmSync(abs);
        removed += 1;
      }
    }
  }
  console.log(`已清理注入的孤儿 map：${removed} 个`);
  process.exit(0);
}

if (lifecycle) {
  const targets = [
    'dist/app/services/persistence/chat-history.js.map',
    'dist/app/services/persistence/chat-history.d.ts.map',
    'dist/stratix-gateway/index.js.map',
  ];
  for (const rel of targets) {
    const abs = path.join(ROOT, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, JSON.stringify({ version: 3, sources: [], names: [], mappings: '' }));
  }
  console.log(
    `已注入「有宿主的 map」${targets.length} 个：chat-history 的 2 个（宿主每次构建都被剪 ⇒ map 应同剪）+ ` +
      'stratix-gateway/index.js.map（宿主是运行期必需产物 ⇒ map 应留着）',
  );
  process.exit(0);
}

let injected = 0;
for (const srcPath of world.slice(0, count)) {
  for (const map of mapPathsFor(srcPath)) {
    const abs = path.join(ROOT, map);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, JSON.stringify({ version: 3, sources: [srcPath], names: [], mappings: '' }));
    injected += 1;
  }
}
console.log(`已注入孤儿 map：${injected} 个（对应 world 源文件 ${Math.min(count, world.length)} 个，宿主产物一律不生成）`);
