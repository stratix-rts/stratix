# 缺口账本 K1：账本存储（脱敏事件 + JSONL 只追加 + Top N 聚合）

- 任务：`mission_1796653799589_22` K1（只做存储，不接线）
- 分支：`autopilot/mission-gap-ledger-k1-store`（基线 `b101bcfe`）
- 执行模型：MiniMax-M3.1-Flash（Harness 标识；未读到更强标识）
- 起止（`date -u +"%Y-%m-%dT%H:%M:%SZ"`）：2026-12-07T23:02:47Z → 2026-12-07T23:04:45Z

## 改了哪些文件（全部新增，未改任何既有文件）

| 文件 | 说明 |
|------|------|
| `src/app/services/gap-ledger.ts` | 纯逻辑（零 IO）：脱敏、序列化、解析、聚合。**从参考目录逐字节复制，一个字符未改**。 |
| `src/app/services/persistence/gap-ledger-node.ts` | Node 落盘：`<dataDir>/gap-ledger.jsonl` 只追加 + 读回聚合。**从参考目录逐字节复制，一个字符未改**。 |
| `src/app/__tests__/gap-ledger.test.ts` | 纯逻辑测试（脱敏 / 序列化 / 解析 / 聚合共 17 条用例）。 |
| `src/app/__tests__/persistence/gap-ledger-node.test.ts` | 落盘测试（不存在 / 记 4 条 / 重启仍在 / 只追加 / 读失败不吞 / 写失败不抛，共 6 条用例）。 |
| `reports/weak-model/mission_gap_ledger_k1.md` | 本报告。 |

复制来源：`/home/hotjp/Work/stratix-autopilot-data/dispatch-specs/mission-gap-ledger-k1-src/`（`cp` 原样落盘，未编辑）。
本单**不接** MCP / core / gateway（那是 K2 / K3）。

## 验收命令的真实输出摘要

### 0. 运行时

```
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" node -v
v23.11.1
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" npm -v
10.9.2
```

### 1. Jest（先红一次，修正 import 后全绿）

```
$ npx jest src/app/__tests__/gap-ledger.test.ts src/app/__tests__/persistence/gap-ledger-node.test.ts src/architecture --runInBand
Test Suites: 6 passed, 6 total
Tests:       51 passed, 51 total
Snapshots:   0 total
Time:        5.442 s
```

首次运行失败过一次：`src/app/__tests__/persistence/gap-ledger-node.test.ts` 的相对路径写错一层（`../../../services/...` → 应为 `../../services/...`），ts-jest 报 `TS2307: Cannot find module`；修正路径后同一条命令全绿。**没有删用例、没有放宽断言。**

### 2. 类型门禁

```
$ npm run typecheck        # tsc --noEmit，无输出、退出码 0
$ npm run typecheck:app    # tsc -p tsconfig.app.json --noEmit，无输出、退出码 0
$ npm run typecheck:tests  # tsc -p tsconfig.test.json --noEmit，无输出、退出码 0
```

（三条都会先跑 `build:task-engine`，输出 `[task-engine dist] 清单已写入 ... fingerprint=96c09f5c... files=9`；该产物在 gitignore 内，`git status` 干净。）

### 3. ESLint（只列源码文件）

```
$ npx eslint --max-warnings 0 src/app/services/gap-ledger.ts src/app/services/persistence/gap-ledger-node.ts
eslint exit=0
```

（无输出即通过；测试文件按本仓 `ignorePatterns` 不列——列进去会被判死。）

### 4. 空白检查

```
$ git diff --check
diff-check exit=0
```

## 偏差与自裁

1. **偏差：无功能性偏差。** 两个源码文件按合同逐字节复制，未做任何改动；测试按合同列出的分支逐条覆盖（脱敏不记正文 / 值取舍 / tool-code / surface / instance_id / at / args 空与数组 / 序列化 / 解析（含 truncatedTail 与三类坏行）/ 聚合（计数、排序、样例上限、limit 上限与回落、实例过滤、file 透传）/ 落盘六条）。
2. **自裁 — 「写失败不抛」那条**：环境 `id -u` = `1000`（非 root），故 `chmod 0o444` 后 `appendFileSync` 确实 `EACCES`，该用例走的是真断言路径而非 root 跳过分支；断言覆盖 `ok=false`、`error` 含文件路径、`warn` 被调用一次、随后的 `summary()` 不抛错且 `last_write_error` 非 `null`。`finally` 里先 `chmod 0o644` 再 `rmSync`。
3. **自裁 — 「只追加」那条**：用「末尾追加一段没有换行的半行」模拟写入中途被杀；断言 `summary()` 不抛错、条目数不变、`file.truncated_tail === true`，且文件全文 `readFileSync` 前后逐字相同（即读口没有回写/截断）。
4. **自裁 — 未验证的部分**：本单**未接线**，所以「MCP 拒绝口 / 副驾摘要 / 界面命令拒绝口」的行为不在本单范围，也没写代码去调它；账本文件真实路径只由 `createNodeGapLedger({ dataDir })` 的单元测试覆盖，没有真实 gateway 进程写过它。
5. **自裁 — 首次 Jest 红**：见上，纯路径笔误，已修；未触碰用例内容或断言强度。
6. 未 push、未开 PR、未 merge / rebase / amend；只在本 worktree 内新增 5 个文件并提交一个 commit。
