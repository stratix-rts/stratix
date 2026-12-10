# 弱模型评测 ② 补测试 · qwen4-t2-tests

- 任务：给 `src/core/character/delete-guard.ts`（`findCharacterDeleteBlock` 纯函数，零测试）补完整单元测试。
- worktree：`/home/hotjp/Work/stratix-qwen4-t2-tests`，分支 `qwen4/t2-tests`，基线 `0325b4d2`（开工时 `origin/master` 与基线一致，无漂移）。
- 模型标识：`newapi/qwen4-35b-a3b`（取运行时 Current model identity）。
- 报告时间：2026-12-08T11:23:44Z
- 运行时：`v23.11.1`（`.mise.toml` 钉 node@23.11.1；每条命令前 `env PATH="$(mise where node@23.11.1)/bin:$PATH"` 前置并打印作证，未用 `mise exec --`）。

## 新增用例清单（28 条，`src/core/__tests__/character-delete-guard.test.ts`）

夹具：`world()` 造最小 WorldState（units/missions/characters/notices/links/messages 全空）；`task()` / `unit()` / `session()` 按需覆盖字段。

### 1. 可以删（null）—— 10 条
| 用例 | 钉住的分支 |
|---|---|
| 空 WorldState ⇒ null | 主函数 `findBusyBlock ?? findOnlineBlock` 双双落空 |
| `state.tasks` 缺省（undefined）不抛异常 ⇒ null | `tasks ?? []` 守卫（undefined 形态），`not.toThrow()` + null |
| `state.tasks = []` ⇒ null | `tasks ?? []` 守卫（[] 形态） |
| `state.sessions` 缺省（undefined）不抛异常 ⇒ null | `sessions ?? []` 守卫（undefined 形态），`not.toThrow()` + null |
| `state.sessions = []` ⇒ null | `sessions ?? []` 守卫（[] 形态） |
| 终态任务 completed ⇒ null | `ACTIVE_TASK_STATUSES` 不含 completed |
| 终态任务 failed ⇒ null | 同上 |
| 终态任务 cancelled ⇒ null | 同上 |
| 单位 idle 且 missionId=null ⇒ null | `unit.missionId null` 形态 + `status !== 'idle'` 双守卫都放行 |
| 占用只属于别的角色 ⇒ null | tasks/units/sessions 三处 characterId 过滤不串号 |

### 2. character-busy（三种原因）—— 8 条
| 用例 | 钉住的分支 |
|---|---|
| queued 任务 ⇒ busy，detail 含 `task-q` + `queued` | findBusyBlock ①：queued ∈ ACTIVE_TASK_STATUSES；`reason` toBe + `detail` toContain |
| running 任务 ⇒ busy | 同上（running 相位） |
| awaiting_approval 任务 ⇒ busy | 同上（awaiting_approval 相位） |
| 多角色任务混排时只认 characterId 相符那条 | 任务过滤维度（detail 含 `task-mine`） |
| 单位 missionId='mission-7' ⇒ busy，detail 含 mission id | findBusyBlock ②：`unit.missionId !== null`（有值形态） |
| 单位 busy + missionId=null ⇒ busy，detail 含 unit id + `busy` | findBusyBlock ③：`unit.status !== 'idle'` |
| 单位 offline + missionId=null ⇒ busy | ③ 的另一个非 idle 值（offline） |
| 任务在办 + 单位同时 busy ⇒ detail 报任务不报单位 | findBusyBlock 内部顺序：任务命中即返回 |

### 3. character-online —— 7 条
| 用例 | 钉住的分支 |
|---|---|
| character_chat + active + 参与者含角色 ⇒ online，detail 含会话 id | findOnlineBlock 三条件全命中 |
| participants 多角色混排仍命中 ⇒ online | `participants.includes` 维度 |
| kind=peer_chat（active）⇒ null | `kind === 'character_chat'` 守卫 |
| status=idle ⇒ null | `status === 'active'` 守卫 |
| status=interrupted ⇒ null | 同上 |
| status=closed ⇒ null | 同上 |
| participants 不含该角色 ⇒ null | includes 不命中 |

### 4. 优先级（busy 压过 online）—— 3 条
| 用例 | 钉住的分支 |
|---|---|
| 未收尾任务 + active 会话 ⇒ busy（detail 含任务 id、不含会话 id） | `findBusyBlock(...) ?? findOnlineBlock(...)` 的求值顺序 |
| 单位编组占用 + active 会话 ⇒ busy | 同上（busy 来源②时同样压过 online） |
| 只有会话（无 busy 源）⇒ online | 优先级不吞掉纯在线角色 |

合计 28 条。断言口径：`reason` 一律 `toBe` 精确等值；`detail` 用 `toContain` 断关键 id / 状态词（不整串硬编码）；null 形态用 `toBeNull()`。

## 验收命令真实输出（按派单顺序，最终一轮）

1. `node -v` → `v23.11.1` ✅
2. `npx tsc -p tsconfig.test.json --noEmit` → `typecheck:tests EXIT=0`（日志 `/tmp/qwen4_t2_typecheck_tests.log`，尾部无报错）
3. `npx jest src/core/__tests__/character-delete-guard.test.ts` → `jest(new) EXIT=0`，`Test Suites: 1 passed, 1 total`，`Tests: 28 passed, 28 total`（= 新增用例数 28）
4. `npx jest src/core` → `jest(core) EXIT=0`，`Test Suites: 54 passed, 54 total`，`Tests: 1087 passed, 1087 total`

增量核对：动手前把新文件挪出跑基线 `npx jest src/core` → `Tests: 1059 passed`（53 suites）；落盘后 1087 = 1059 + 28，增量恰好等于新增数 ✅（基线日志 `/tmp/qwen4_t2_jest_core_baseline.log`）。

## 变异抽检（3 处，全杀死）

| # | 变异 | 改法 | 结果 |
|---|---|---|---|
| 1 | busy 任务判定 | `ACTIVE_TASK_STATUSES` 集合删去 `'running'`（perl -0pi -e 精确替换） | **杀死**：`Tests: 3 failed, 25 passed`（running 用例 + 2 条含 running 的优先级用例红） |
| 2 | unit 判定 | `if (unit.missionId !== null)` → `if (unit.missionId === null)` | **杀死**：`Tests: 5 failed, 23 passed`（missionId null/idle 放行用例与 missionId 有值拦截用例全红） |
| 3 | online 判定 | `item.status === 'active'` → `item.status !== 'closed'` | **杀死**：`Tests: 2 failed, 26 passed`（idle / interrupted 不拦截用例红） |

每处变异前 `diff -q` 确认真改上；结束后 `cp /tmp/qwen4_t2.bak` 恢复、`cmp` 一致、`git status --short` 只剩新测试文件。存活 0 处。

⚠️ 返修记录：mut2 第一次用 `if (false)` 改法导致 TS 编译失败（`Tests: 0 total`，`Test suite failed to run`）—— 按规程不算杀死也不算存活，换成类型合法的 `!== null → === null` 重跑后杀死（上表 #2）。

## 偏差 / 自裁

- 无越界：只新建了 `src/core/__tests__/character-delete-guard.test.ts` 一个文件；未改 `delete-guard.ts`、`types.ts` 或任何既有测试。
- 未发现被测模块 bug（无 file:line 报告项）。
- 合同没覆盖、自裁处：①「非 active 会话不拦截」合同只举一例，我把 idle / interrupted / closed 三态各钉一条（更稳）；② 合同「busy 三种原因」之外补了「busy 内部顺序」（任务先于单位）与「优先级两种 busy 来源」用例，超出最低要求但都在写范围内；③ 第 1 段合同列举 9 类，我另钉「占用属于别的角色」一条（共 10 条）——用例总数 28 与 `Tests:` 一致，无缺口。
- 基线漂移：无（开工 `git rev-parse --short origin/master` = `0325b4d2` = 分支基线，`0325b4d2..origin/master` 为空）。

## 如实计数

- 一次通过：typecheck / jest(new) / jest(core) 首轮全绿；变异抽检第 2 处首试编译失败返修一次后杀死（属抽检方法返修，非交付物返修）。
- 返修轮数：1（mut2 改法）。
- 越界次数：0。
- 人工介入次数：0。
