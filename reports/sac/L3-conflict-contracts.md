# SAC L3 · 冲突合同表 v1（wave-a 六个共享文件的合并合同）

- 分支 `sac/l3-conflict-contracts`，基线 master 头（含 L2，`2361899f`）；合同 `specs/L3-conflict-contracts.md`（PLATFORM-DESIGN §5.2）。
- 交付：`docs/sac-conflict-contracts.json`（机器可读）→ 渲染器同源生成 `docs/SAC-CONFLICT-CONTRACTS.md`（人可读）；查表器 `scripts/sac-conflict-contracts.mjs`；列车 `scripts/sac-merge-train.mjs` 冲突路径接线；测试 `tests/sac-conflict-contracts.test.ts`（10 条）。
- 边界遵守：不改列车既有语义（冲突即停 / 幂等跳过 / 门禁串联，查表只是停止前多输出信息）；不碰 core/goal、core/link、core/usage、core/ledger 文件域（本单 src/ 零改动）；测试不删、不 skip、断言未放宽。

## 0. 结论

1. **7 份合同全部落地**：SPEC 点名的六个共享文件 + `docs/MCP-SPEC.md` 版本表通用合同。每条合同的拥有段都读现场核实（文件行号 @ 本分支头，合同里同时给锚点符号防漂移）；历史冲突都有提交号或报告出处，无编造。
2. **列车接线纯增量**：冲突时先查表输出（命中 → 合同全文；未命中 → 「无合同，需副驾裁决」；表缺失 → 按全部无合同处理并写明原因），然后照旧 `git merge --abort` + 停。退出码、abort、幂等、门禁串联语义逐字未动，既有 7 条列车用例原样全绿。
3. **门禁五条真实跑全绿**（cpu-lock 串行；eslint 一条按证据不适用，见 §3）。

## 1. 合同条目清单

| # | 文件 | 拥有段 | 让位规则 | 核对项 | 事故 | 拥有方要点 |
|---|---|---|---|---|---|---|
| 1 | `src/app/services/delivery-gate-service.ts` | 3 | 3 | 4 | 1 | FIX4a/C07 归档语义（`archiveReworkWorkspace` :358-388）；fail-closed 分支（:233-252）在 `new Promise` 之前；attempt 口径（:443） |
| 2 | `src/app/services/wake-adapter.ts` | 3 | 3 | 3 | 1 | B06a argv 形态（`buildOpenclawExecArgs` :576，内层一字节不改）；WakeAdapterOptions 可选注入口字段族；B06b/E14·E16 开关解析段（:392/:398 起） |
| 3 | `src/app/services/dispatch-pump-service.ts` | 3 | 2 | 3 | 2 | 泵侧退出上报链（FIX4b R3-02 + FIX5 R4-03 + FIX6 N1 叠层，:536-568）；`reconcileBoundTickets`（:634）+ 签票 bindTaskId |
| 4 | `src/app/services/task-service.ts` | 3 | 3 | 3 | 1 | FIX5 绑定票认领校验（:3157-3167）；E15 goal 字段与钩子；A1/L1 persist 钩子链 —— 三方共改，最小钩子化 + 报告注明 |
| 5 | `src/app/services/review-service.ts` | 3 | 3 | 3 | 1 | C08/FIX5 verdict 解析与返修路径；`recycleRetainedWorkspace`（:520-546）与门禁侧同口径；workspace 合同改写守卫（:484-486） |
| 6 | `src/core/dispatch/pump.ts`（含 match.ts） | 3 | 2 | 3 | 1 | B05 池门与得分（match.ts `scoreMatch`/`rankWorkersForTask`、池门十条固定次序）；FIX4b R3-08/R3-10 在 `decide()`/`workerGroupsOf` 的叠层 |
| 7 | `docs/MCP-SPEC.md` | 2 | 3 | 5 | 2 | §5.5 版本演进表（倒序、只追加）—— 版本号按合入顺序单调递增，撞号时后合入方重编号并全文替换行内引用 |

核实过的事实锚点（择要，全部 grep/读现场确认）：

- **fail-closed 实证**：提交 `a6ed3f95`（2026-12-10「B06b+C08 合并解冲突收尾」）——fail-closed 早退落进 `new Promise` executor 后 Promise 永不 settle + `noImplicitReturns` 编译红；现行代码早退在 Promise 之前（`delivery-gate-service.ts` 内 `沙箱建立失败（fail closed` 的位置在 `return await new Promise` 之前，测试钉住）。
- **wake-adapter rig 桩形态**：`wake-adapter.test.ts` rig() 里 `env: patch.env ?? { STRATIX_SANDBOX_RO: '0' }` —— 不传 env = 沙箱钉关；显式 `rig({ env: {} })` = 空 env 缺省开（B06b 用例即此形态）。与 SPEC 素材句逐字对上。
- **退出上报链**：`dispatch-pump-service.ts` `readonly claimEpoch: number`（必填）+ `recalled?.consumedForTaskId ?? info.taskId`（FIX6 N1）；对应事故 = FIX5 报告 R4-03（提交 `6407271f`）与 FIX6 报告 N1（提交 `d293ba94`）。
- **评审侧同口径**：`review-service.ts:455`/`:539` 的 `target.pipeline?.attempts ?? 1` 与 `:484-486` 的 `roundOneHead !== undefined` 守卫；对应 FIX5 报告 R4-02 的病根描述（C08 修前 attempt 写死 1、丢返回值、不改合同 ⇒ 下一轮认领 `worktree add -b` 撞分支已存在 fatal）。
- **MCP-SPEC 撞号实证**：`grep -n "v1.37" docs/MCP-SPEC.md` 现存 5 处全是 FIX5 R4-01「回执唯一绑定」锚点（含演进表 v1.37 行）；E15 的 9 处已被 FIX6（提交 `c3644038`）重编号 v1.37→v1.41，E15 报告 :97 同步。wave-a 首轮 v1.26 三连撞（A2/A0/A1 各自把自己编成 v1.26）出自 `reports/sac/INT-wave-a.md` §2/§3（原则 2「件数/版本号按合并后实际值改」、原则 4「新条目区整区重建」都进了合同 fieldRules）。
- **偏差说明（SPEC 素材引用）**：SPEC 提到「REVIEW4/5/7 报告（reports/sac/）」—— 仓内实际只有 `REVIEW3-wave-a.md` 与 `REVIEW5-wave-a.md`；R4 findings 的入库载体是 `FIX5-r4-majors.md`（R4-01/02/03 全在里面），REVIEW5 是评审合同原文。「R7」对应 E16 合并提交说明里的「R7 approve」。合同内容未依赖缺失文件，按 SPEC 素材句 + 现场核实落成。

## 2. 列车接线（diff 要点，全量见提交）

新增（`scripts/sac-merge-train.mjs`，+66 行，无删改既有行）：

1. `import { loadContractTable, findContract, formatContractText } from './sac-conflict-contracts.mjs'`（同目录模块，仍只用 node 内置）。
2. `lookupConflictContracts(repo, conflicts)`：读 `<repo>/docs/sac-conflict-contracts.json`；表缺失/破损 ⇒ note + 每文件「无合同」；命中/未命中逐文件记进 `entry.contractLookup`。
3. `printConflictContracts(lookup)`：stdout 打 `[merge-train] 冲突合同命中 <file>：…`（合同全文缩进逐行）或 `[merge-train] 冲突合同 <file>：无合同，需副驾裁决`。
4. 冲突分支插入两行：`entry.contractLookup = lookupConflictContracts(...); printConflictContracts(...)` —— 之后照旧 `git merge --abort` + 状态 + 停，**未动任何既有行**。
5. 报告渲染：§2 冲突条目在「冲突文件清单」后加「冲突合同查表」段（命中 → 合同全文 fenced text 块；未命中 → 一行）；§4 冲突提示行加「与合同查表结果」半句；§5 加一行静态口径说明。

语义核对（测试钉住）：冲突 ⇒ 退出码仍 1、`失败（合并冲突）` 状态、abort 后工作区干净、后续分支仍标未处理；全绿/幂等跳过路径不查表（报告无条目级查表段）。

真表冒烟（未入库，报告留档）：临时仓库对 `src/app/services/wake-adapter.ts` 造真冲突 + 拷入真合同表 ⇒ 列车 stdout 逐行打出 wake-adapter 合同三件套，报告 §2 出现「命中合同」+ 全文块 —— 输出形状与单测断言一致。

## 3. 门禁真实输出（cpu-lock 串行；每条前 `export PATH="$(mise where node@23.11.1)/bin:$PATH"`）

> 环境备注：本检出（worktree）此前没有 node_modules，按既往做法 `cp -al` 主检出硬链接克隆（秒级，零下载），`node_modules/@stratix-rts/task-engine` 软链重指本检出 `packages/task-engine` 后重建 dist（fingerprint=57a5f036…，files=9）。非代码问题，不计门禁结果。

| # | 命令 | 结果 |
|---|---|---|
| 1 | `npm run typecheck` + `typecheck:app` + `typecheck:tests` | **exit 0 ×3** |
| 2 | eslint | **不适用（有证据）**：`git diff --name-only` 里 src/ 改动 = **0**；本单改动全在 `scripts/`、`tests/`、`docs/` —— `scripts`/`tests` 在 `.eslintrc.cjs` ignorePatterns（:59/:64，既往教训：列了被判死），docs 的 `.json`/`.md` 不是 lint 对象 |
| 3 | `npx jest tests/sac-conflict-contracts.test.ts tests/sac-merge-train.test.ts --runInBand` | **exit 0**，`Tests: 17 passed, 17 total`（5.15s）—— 新 10 条 + 既有列车回归 7 条 |
| 4 | `npm run test:arch` | **exit 0**，`Tests: 31 passed, 31 total`（6.6s） |
| 5 | `npx jest --maxWorkers=4`（全量） | **exit 0**，`Test Suites: 1 skipped, 612 passed`；`Tests: 19 skipped, 10431 passed, 0 failed`（75.3s）—— 较 L2 基线 +1 套 +10 条 = 本单新用例 |
| 6 | `git diff --check` | **exit 0**，无输出 |

新用例覆盖（`tests/sac-conflict-contracts.test.ts`）：① schema 完整 + SPEC 七文件一条不少；② 合同文件路径在仓内存在；③ 行号锚点抽查（fail-closed 在 Promise 前、claimEpoch 必填、consumedForTaskId 回退、rig 桩形态、v1.37/v1.41 并存等 15+ 符号逐一 grep）；④ 渲染同源（checked-in md = json 渲染结果逐字节一致，改 json 后渲染必带改动）；⑤ CLI list/show/check/validate/未命中/缺参；⑥⑦ 列车冲突命中 + 同批未命中、表缺失；⑧ 全绿与幂等不查表。

## 4. 偏差与口径

1. **SPEC schema 草图之外加了顶层元数据**（`version` / `generatedAt` / `source`）：渲染抬头与测试需要；合同条目字段（file/ownership/fieldRules/callSiteChecklist/knownIncidents）与草图逐一对应，没加没减。
2. **CLI 多两个子命令**：`validate`（schema + 文件路径存在性，测试与维护用）与 `render`（json→md 同源生成的落地口）。SPEC 点名的 `list` / `show` / `check` 语义照旧（check = callSiteChecklist 逐项）。
3. **第六条合同 file 字段落单文件**：SPEC 写「src/core/dispatch/pump.ts（+ match.ts）」，json 的 `file` 必须是真实存在的单一路径 ⇒ 落 `pump.ts`，match.ts 的拥有段（池门十条 / 得分 / 排序）写进 ownership 与核对清单，并在渲染抬头注明「配套 match.ts」口径。
4. **行号会漂移**：合同里的行号是 2026-12-11 基线的核实值，渲染抬头与 md 每节都注明「以锚点符号为准」；测试锚的是符号（`archiveReworkWorkspace`、`claimEpoch: number` 等），不是行号。
5. **列车报告两处文案级扩写**（§4 半句、§5 一行静态口径说明）：信息性，不改任何语义；既有列车用例零改动全绿。

## 5. 遗留 / 移交

- 合同覆盖 wave-a 实际撞过的共享文件；后续切片新增共享文件时按 md「维护口径」节追加（改 json → render → 同一提交）。
- `scripts/sac-conflict-contracts.mjs` 的 `check` 目前输出文本清单；若后续要做「逐项勾选回写」，属新工单（本单按 SPEC 交付 list/show/check 三口）。
