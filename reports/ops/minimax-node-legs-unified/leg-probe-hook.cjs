/**
 * 两腿探针（node hook）—— @since task_1797724261162_19。
 *
 * 用途：用 `NODE_OPTIONS=--require <本文件>` 挂进**每一个** node 进程（含 npx 腿、
 *   mcode bin 腿），把「这一腿解析到哪颗 node / 哪个 ABI / 原生模块能不能加载」落到日志。
 *
 * why 要探原生模块：better-sqlite3 的 `.node` 是**按 ABI 编译**的（不是 NAPI）
 *   ⇒ 「两腿是不是同一颗 node」最终要看 ABI 与模块能不能加载。
 *   注意：只 `require('better-sqlite3')` **不会**加载 `.node`（v12 的 addon 是惰性 require 的）
 *   ⇒ 必须真的建一个内存库才会加载 ⇒ 这里显式 `new Database(':memory:')`。
 *
 * 环境变量：
 *   - LEG_PROBE_LOG：追加写的日志路径（每行一个 JSON 记录）。
 *   - STRATIX_PROBE_NATIVE：原生模块包目录（缺省 = 本机 npx 缓存里的 better-sqlite3）。
 */

const fs = require('fs');

const NATIVE_PACKAGE =
  process.env.STRATIX_PROBE_NATIVE ??
  '/home/hotjp/.npm/_npx/8b417379897a03ba/node_modules/better-sqlite3';

const record = {
  version: process.version,
  abi: process.versions.modules,
  execPath: process.execPath,
  argv1: process.argv[1] || '',
};

try {
  const Database = require(NATIVE_PACKAGE);
  const db = new Database(':memory:');
  db.exec('create table t(a)');
  record.native = 'load-ok';
} catch (error) {
  record.native =
    'load-fail: ' + String((error && error.message) || error).split('\n').slice(0, 3).join(' | ');
}

try {
  fs.appendFileSync(process.env.LEG_PROBE_LOG, JSON.stringify(record) + '\n');
} catch (error) {
  /* 探针写不进去就算了 —— 不许因为探针失败影响被测进程 */
}
