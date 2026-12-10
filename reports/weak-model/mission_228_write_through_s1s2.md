# mission_228 写穿 S1+S2：service storage 角色写端口 + 组合根写穿包装

（砌墨接单。S1 存储端口 + S2 组合根写穿 + core 建档归属盖章。）

## 改了哪些文件（每处一句）

| 文件 | 改了什么 |
| --- | --- |
| `src/stratix-gateway/service/storage.ts` | `ServiceStorage` 增可选端口 `upsertCharacters?: (records) => number`；实现 = `ensureGameSaveTables` → 新增 `guardCharacterRecord`（坏形状拒入）→ `filterCharactersWithinCapacity` → DAO `upsertCharacters`；坏形状 / 超容量拒入且不抛（只记一行警告），返回实际写入条数。翻译只用 `character-record.ts` 的那一对，**没有抄第二份**。 |
| `src/stratix-gateway/service/stratix-service.ts` | `character` 包装层从「只包 deleteCharacter」扩到 create / updateName / updatePersona / updateAppearance / updateContextEnabled 五条：调 base → `result.ok` → `characterViewToRecord(view, createdAt)` → `storage.upsertCharacters([record])`，**每次只 upsert 那一个 id**；`createdAt` 用包装层自己的首见时刻 Map；storage 缺席 ⇒ 整层退回 `characterBase`（与今天逐字相同）。 |
| `src/core/character/manager.ts` | `createCharacter` 构造视图时按口径 1 盖 `current.activeInstanceId`（缺省 / null ⇒ 不带这个键，行落 NULL ⇒ 读侧 COALESCE 归默认沙盒）。 |
| `src/stratix-gateway/service/__tests__/storage.test.ts` | 增 3 个用例（新端口落库 + 读回 / 坏形状拒入 / 超容量拒入 + 老行改档照写）+ 一个 `countRowsWhere` 计数小工具。 |
| `src/stratix-gateway/service/__tests__/character-write-through.test.ts` | 新建：真 SQLite + 真 runtime + 总线命令，4 个用例（五条写命令立即查库 / 被拒不落库 / storage 缺席不报错 / 多副本不串写）。 |
| `src/core/__tests__/character.test.ts` | **未改**（见「偏差与自裁」第 2 条）。 |

## 基线与终轮

| | 套数 | 条数 | 退出码 |
| --- | --- | --- | --- |
| 基线（落盘前，未改任何源码） | 114 | 1451 | 0 |
| 终轮（变异还原后、提交前） | **115** | **1458** | **0** |

## 验收命令（终轮真实输出）

运行时（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`）：

```
node -v → v23.11.1
npm -v  → 10.9.2
```

| # | 命令 | 结果 |
| --- | --- | --- |
| 1 | `npx jest --runInBand src/stratix-gateway/service/__tests__ src/core/__tests__ src/app/__tests__/persistence` | `Test Suites: 115 passed, 115 total` / `Tests: 1458 passed, 1458 total` / `Snapshots: 0 total` / `Time: 17.897 s` / EXIT=0 |
| 2 | `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | 三条各自 EXIT=0（typecheck / typecheck:app / typecheck:tests 全绿） |
| 3 | `npx eslint --max-warnings 0 src/stratix-gateway/service/storage.ts src/stratix-gateway/service/stratix-service.ts src/core/character/manager.ts` | 无输出，EXIT=0 |
| 4 | `git diff --check` | 无输出，EXIT=0 |

## 变异抽检（两处，均已 `cp` 备份 → 改 → 跑第 1 条 → `cp` 还原 → `cmp` 确认一致）

| # | 变异 | 结果 |
| --- | --- | --- |
| ① | 去掉 B 里「`result.ok` 才写库」的门（`stratix-service.ts` 第 360 行） | 红 **1** 条：`✕ 写命令被 core 拒 ⇒ 不落库`（`expect(rowOf(characterId)).toBeUndefined()` 收到一整行）。`Test Suites: 1 failed, 114 passed` / `Tests: 1 failed, 1457 passed`。**红在断言，不是编译失败**；还原后 `cmp` 一致。 |
| ② | 去掉 A 的容量过滤（`storage.ts`：`accepted` 不再取自 `filterCharactersWithinCapacity`） | 红 **1** 条：`✕ 容量守门：新行超每副本上限拒入（老行改档照写）`（`expect(...).toBe(0)` 收到 `1`）。`Test Suites: 1 failed, 114 passed` / `Tests: 1 failed, 1457 passed`。**红在断言，不是编译失败**；还原后 `cmp` 一致。 |

两次变异各自只打红**目标那一条**用例，其余 1457 条全绿。

## 未做（留后续片）

- **model 列**（调研 §3(f)）：库无列 / 快照无键 / 翻译不带，本片按父会话口径不做。
- **`grantExperience` 写穿**：不在本片范围。
- **Atlas 调动写穿**（§3(e)）：`atlas-agent-move-service.ts` 直接 `setState` 改归属，不经 manager 包装层 ⇒ 需在 `boot.ts:677-684` 单独接一次。
- **启动顺序 / 「库为准」**（§3(d)）：按口径 2，`boot.ts` 与 `world-restore.ts` **一个字没动**。
- 全量 Jest（全仓 524 套）未跑；本片只跑合同指定的第 1 条范围。

## 偏差与自裁

1. **`result.ok` 的门收在一处共享 helper**（`writeThroughCharacter`）而不是五条命令各写一个 `if` —— 这样变异 ① 才是「删一行就能编译通过」的改动（若五条各写 `if (result.ok) { … result.character … }`，去掉判断会直接编译失败，验不出断言红）。行为口径与合同一致。
2. **`src/core/__tests__/character.test.ts` 没改**：口径 1 说「若该文件里有断言钉住『新建视图不带 instanceId』，按新行为改那一条」。实查该文件**没有**任何 `instanceId` 断言（`grep -n instanceId` 无命中），`src/core/__tests__` 全体在终轮也全绿 ⇒ 没有需要改的断言，**不存在放宽门禁**。
3. **`guardCharacterRecord` 导出了**：合同没要求导出。理由是本文件既有三个守卫（`guardTaskRecord` / `guardChatMessage` / `guardExpEvent`）全部导出（供写 API 路由复用同一口径），新守卫跟同一约定，避免日后接线时再改一次签名。
4. **`ensureGameSaveTables` 放在坏形状守卫之前**：合同写的顺序是 ensure → 容量过滤 → upsert，我把形状守卫插在 ensure 与容量过滤之间（先建表兜底，再筛形状）。理由：守卫拒入时也会先让表就位，测试里 `SELECT COUNT(*) FROM characters` 不会因老库缺表而炸。
5. **第 4 个用例的「切到 A 读不到」断言写成 `not.toContain` 而不是 `toEqual([])`**：本文件共用一个库，A 名下已有第 1 个用例落的行；断言的语义（**B 的那一行不在 A 的读结果里**）没变。另补了一段「在 A 里改 B 的角色名 ⇒ 归属仍是 B、A 的行一条没被碰」。

## 交付

- 施工中途 Stratix 自动往工作区打了一条 `31800d4d chore(stratix): WIP task_1796721363610_12`（17:31:05 +0800），把本片的 5 个源码 / 测试文件收进了提交 —— **不是我提交的**，按铁律没有 rebase / amend 去动它。终轮四条验收是在这条提交之后跑的（09:32:40Z），所以报告里的数字对应的正是已入库的这份内容。本报告文件是随后单独提交的第 2 条。
- 只在当前 worktree（分支 `autopilot/mission-228-write-through`）工作；未 push / 开 PR / merge / rebase / amend；未写主检出与 `.long-run-agent`；未改依赖 / lockfile / `packages/task-engine`；未删用例、未放宽断言。
- 时间（UTC）：`2026-12-08T09:32:40Z`（`date -u +"%Y-%m-%dT%H:%M:%SZ"` 真实输出）
- 模型标识：`minimax-portal/MiniMax-M4`（运行时上下文 Current model identity）
- `node -v`：v23.11.1 / `npm -v`：10.9.2
