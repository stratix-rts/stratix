# jest 全量失败定性 · 环境 A/B 实证（task_1797678922719_3）

## 结论

全量 jest 的 10 个失败套件为**存量/环境性失败**，与本单改动面零因果：

1. **7 个套件「jest worker 被 SIGTERM 杀」**（hud ×4 / architecture-laws / schemas /
   character-creation-regression-entry）：
   - run1（`--maxWorkers=1 --ci`）与 run2（`--workerIdleMemoryLimit=1500MB --logHeapUsage`）
     同型失败，被杀 pid 序几乎一致（44/289/5295/…），隔离复跑 16 秒内即被杀 ⇒ 非长跑堆积；
   - **物理 A/B**：把 4 个改动文件全部换回 HEAD 内容（pack-server / smoke-server-pack /
     npm-publish-verify / publish.yml），`src/architecture/__tests__/architecture-laws.test.ts`
     仍失败（`Test suite failed to run: worker terminated SIGTERM`，`Tests: 0 total`），
     跑完即恢复本单改动 ⇒ 与改动**无关**（试验时刻 20:07:08-20:07:17）；
   - 本机 swap 已耗 22G / free 34G（`free -g` 实测），重型 fixture 套件在本环境被系统性回收。
2. **3 个套件 EROFS**（vite-watch-ignores / sandbox-whitelist / minimax-sandbox-writable）：
   - `node_modules` 在本 worktree 是**只读 bind mount**（`findmnt`：
     `/@home/hotjp/Work/stratix-autopilot/node_modules … ro,nosuid,nodev`，实测
     `touch node_modules/.probe` → EROFS；磁盘本身 1.7T 可用，非空间问题）；
   - vite-watch 探针要 rmdir `node_modules/.vite/deps`、沙箱白名单要写 HOME 缓存 ⇒ 环境必败。

## 与本单相关的契约套件

`tests/contract/server-pack-smoke-args.test.ts`（唯一引用 scripts/ 的套件，tests 只读）：
首轮 4 败（用法行文案被钉死为 `--tarball` 开头）⇒ 返修 `smoke-server-pack.mjs` 用法行
（钉死子串保留，`--public` 旗标改尾注说明）⇒ 单套件复跑 **5/5 过**（run2 全量亦过）。

## 数字对照

| 跑次 | 命令 | 结果 |
|---|---|---|
| run1 | `npx jest --maxWorkers=1 --ci` | 14559 过 / 9 败 / 20 跳（日志 `jest-full-run1-env-issues.txt`） |
| run2 | `+ --workerIdleMemoryLimit=1500MB --logHeapUsage` | 14600 过 / 9 败 / 20 跳（日志 `jest-full.txt`） |
| 隔离 | 3 个失败套件单独复跑 | 8 败 / 13 过，同报错签名（`jest-isolation-ab.txt`） |
| 物理 A/B | 改动换回 HEAD 后跑 architecture-laws | 仍败（worker SIGTERM）⇒ 存量失败 |
