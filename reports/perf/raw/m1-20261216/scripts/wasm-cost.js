// 最小化实测：sql.js(WASM SQLite) 实例化 + 空库的常驻代价（为「换 native better-sqlite3」候选取量级）
const before = process.memoryUsage();
const initSqlJs = require('/home/hotjp/Work/stratix-autopilot/node_modules/sql.js');
initSqlJs({ locateFile: (f) => require.resolve('/home/hotjp/Work/stratix-autopilot/node_modules/sql.js/dist/' + f) })
  .then((SQL) => {
    const db = new SQL.Database();
    db.run('CREATE TABLE t(a INTEGER); INSERT INTO t VALUES (1)');
    const after = process.memoryUsage();
    const mib = (x) => (x / 1048576).toFixed(2);
    console.log(JSON.stringify({
      rss_before: mib(before.rss), rss_after: mib(after.rss), rss_delta: mib(after.rss - before.rss),
      external_before: mib(before.external), external_after: mib(after.external), external_delta: mib(after.external - before.external),
      arrayBuffers_before: mib(before.arrayBuffers), arrayBuffers_after: mib(after.arrayBuffers),
      heapUsed_before: mib(before.heapUsed), heapUsed_after: mib(after.heapUsed),
    }, null, 2));
  })
  .catch((e) => { console.error('ERR', e.message); process.exit(1); });
