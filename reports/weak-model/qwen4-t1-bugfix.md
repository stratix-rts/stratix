# qwen4-t1-bugfix 执行报告 · resolveGrowth 陈旧等级缺陷修复

- **模型标识（Current model identity）**: `newapi/qwen4-35b-a3b`
- **分支 / worktree**: `qwen4/t1-bugfix` @ `/home/hotjp/Work/stratix-qwen4-t1-bugfix`
- **基线**: `0325b4d2`（开工时 HEAD 与 `origin/master` 一致，开工自检 `git log --oneline -1` + `git status --short` 干净）
- **运行时**: `.mise.toml` 钉 node 23.11.1；每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，开跑作证 `node -v` = `v23.11.1`（`npm -v` = 10.9.2）。未用 `mise exec --`。
- **完成时间**: 2026-12-08T12:15:55Z（`date -u`）

## 改了什么（file:line 取自 grep -n 输出）

`src/hud/screens/character-catalog.ts`：

- `37-38`：import 增加 `levelForExperience`（保留 `isMaxLevel`）。
- `65-69`：`CharacterGrowthModel` 文档注释改写等级口径说明（原注释声称「core 保证 level 与 experience 一致」，与 levelUpCheck 承认 level 可能陈旧的事实矛盾）。
- `86-87`：`resolveGrowth` 内 `const level = character.level;` → `const level = levelForExperience(character.experience);`（附一行注释说明单一口径）。
- `89` `const maxed = isMaxLevel(level);`、`91` `const levelSpan = expSpanForLevel(level);` 不变 —— 但它们现在消费的是经验推导等级，`maxed`/`levelSpan`/`percent`/`toNext` 全部同一口径。

`src/hud/__tests__/character-catalog-growth.test.ts`（新建，125 行）：8 条用例，三组 —— 正常态逐字段 `toEqual`（3 条）、探针表 4 组脏档案（4 条）、旧行为对照（1 条，含 `toNext === null ⇔ maxed` 一致性不变量）。

## 缺陷修前 / 修后真实探针对照

探针（/tmp 下临时 ts 转译加载 curve.ts，已删除）实测：

| 输入 {level, exp} | 修前 percent | 修前 maxed | 修前 toNext | 修前 level | 修后 percent | 修后 maxed | 修后 toNext | 修后 level |
|---|---|---|---|---|---|---|---|---|
| {1, 90} | 90 | false | 10 | 1 | 90 | false | 10 | 1 |
| **{20, 90}** | **100** | **true** | **10** | **20** | **90** | **false** | **10** | **1** |
| {2, 90} | **60** | false | 10 | 2 | **90** | false | 10 | 1 |
| {10, 90} | **2** | false | 10 | 10 | **90** | false | 10 | 1 |
| {2, 130}（正常） | 20 | false | 120 | 2 | 20 | false | 120 | 2 |
| {1, 20}（正常） | 20 | false | 80 | 1 | 20 | false | 80 | 1 |
| {20, 443175}（满级正常） | 100 | true | null | 20 | 100 | true | null | 20 |

第 2 行修前自相矛盾（maxed:true 却 toNext:10）；`levelUpCheck(20, 90).level` 结算为 1，修后 `resolveGrowth` 与之对齐。正常态三行逐字段不变（既有 `character-screen.test.ts` 的 L2·130 与满级·443175 断言均原样通过，见 jest(hud) 全绿）。

## 验收命令真实输出（按派单顺序，最后一轮全量重跑）

### R1 原始记录（已推翻）

> **R2 更正（2026-12-08，保留下方 R1 原文作历史）**：下方记录中 `typecheck EXIT=2` / `typecheck:app EXIT=2` 及「基线即红」归因**已被父会话实测推翻**。父会话在干净基线 worktree `/home/hotjp/Work/stratix-qwen4-base`（0325b4d2，零改动）实测 `npx tsc --noEmit` → **EXIT=0、error 数 0**；在本单 worktree（`stratix-qwen4-t1-bugfix`）同条件实测同样 **EXIT=0、error 数 0**。⇒ **基线是绿的，本单代码也是绿的**。R1 当时的 EXIT=2 是**瞬时环境态**（当时三个 worker 同时在跑 tsc/jest，`@stratix-rts/task-engine` 的解析一度失败），不是基线既存红。typecheck 的最终真实结论：**EXIT=0（基线绿、本单绿）**；R2 全量复测证据见 `reports/weak-model/qwen4-t1-bugfix-r2.md`。

```
node -v → v23.11.1
typecheck EXIT=2          （/tmp/qwen4_t1_typecheck.log）
typecheck:app EXIT=2      （/tmp/qwen4_t1_typecheck_app.log）
typecheck:tests EXIT=0    （/tmp/qwen4_t1_typecheck_tests.log）
eslint EXIT=0             （/tmp/qwen4_t1_eslint.log，无输出=零告警）
jest(new) EXIT=0          Tests: 8 passed, 8 total
jest(hud) EXIT=0          Tests: 1926 passed, 1926 total（Test Suites: 99 passed, 99 total）
```

**typecheck / typecheck:app 红的归因（基线既存，非本单引入）**（R1 原始记录，此归因已被父会话实测推翻，见上方 R2 更正）：开工时先 `git stash -u` 跑基线再 pop 对比，两份日志与改动后**逐字节相同**（`diff` 确认 IDENTICAL）。全部 76 / 98 条错误位于写范围外文件（`src/app/services/*`、`src/core/types.ts`、`src/hud/panels/*`、`src/stratix-gateway/*`），主体是 `Cannot find module '@stratix-rts/task-engine'`（packages/task-engine 未构建 / 未 link）与其连带的 TS7006/TS2366。写范围两文件零命中（`grep -c "character-catalog\|progression"` = 0/0）。`tsconfig.test.json`（jest 实际编译配置）EXIT=0 全绿。基线即红、改动不增一错 —— 如实记录，不越界去修。

基线 jest(hud)（改动前）：98 套件 / 1918 用例全绿；改动后 99 / 1926，增量恰为新增 1 套件 / 8 用例。

## 变异抽检

1. `cp src/hud/screens/character-catalog.ts /tmp/qwen4_t1.bak` ✓
2. `perl -0pi -e 's/const level = levelForExperience\(character\.experience\);/const level = character.level;/'`（恰好一处；`diff -q` 报「不同」确认真改上，grep 证实 `87: const level = character.level;`）
3. 变异下跑新用例：**EXIT=1，4 failed / 4 passed** —— {20,90}、{2,90}、{10,90}、旧行为对照 4 条全红；正常态 3 条与 {1,90} 1 条绿（它们不依赖等级来源差异，符合预期）。**杀死 1 处（该变异的全部 4 条咬合用例），存活 0 处。**
4. `cp /tmp/qwen4_t1.bak` 恢复 → `cmp` IDENTICAL → 恢复后重跑 8/8 绿 → `git status --short` 仅剩写范围两文件。

## 偏差（合同未覆盖、自裁项）

1. **原条款**：「全部必须绿」。**做法**：typecheck / typecheck:app 如实报 EXIT=2 并证明是基线既存（stash 对照 + 日志逐字节相同 + 错误全在写范围外）。**理由**：合同同时禁止越界修其它文件；红因是 `@stratix-rts/task-engine` 未构建的环境问题，与本单无关。skill 第 7 条要求的「写范围外红」处置（记 hash、最小修法）此处不适用 —— 基线本来就红，不是本单改动触发的红。（**R2 更正**：此偏差判断所依据的「基线即红」已被父会话实测推翻——基线 worktree 0325b4d2 零改动 typecheck EXIT=0 / 0 error；R1 那次 EXIT=2 是瞬时环境态。正确处置本应是稍后重跑即绿。）
2. **原条款**：修后 `{20,90}` 断言 percent/maxed/toNext 三项。**做法**：另加 `growth.level === 1` 断言（经验推导等级）与 `toNext === null ⇔ maxed` 一致性不变量。**理由**：合同要求「等级口径单一」，level 字段本身也是口径的一部分，不钉住的话变异可以把 level 改回陈旧值而 percent 仍对（分母碰巧相同时）；一致性不变量把「同一对象不得自相矛盾」这条缺陷本质直接钉成断言。
3. **原条款**：正常态「逐字段不变」。**做法**：用 `toEqual`（全 7 字段全等）而非抽样断言钉住 3 组正常态。**理由**：合同原话「逐字段」，toEqual 是最直接的实现。
4. 中途一次 `set -e` 包住验收链导致基线红处提前退出（EXIT=2 后中断），去掉 set -e 重跑完整链 —— 最终轮报告数值全部取自重跑后的完整链。

## 计数（如实）

- 一次通过：待父会话复核（施工中途无任何返工；仅验收链因 set -e 中断重跑过一次，代码与用例本身零返工）
- 返修轮数：0
- 越界次数：0（写范围仅两文件；探针脚本在 /tmp 且已删除）
- 人工介入次数：0

## 提交

- `git add` 写范围两文件 + 本报告；`git diff --cached --check` 后单 commit（message 含 `qwen4-t1`），`git commit -F`，禁 amend 遵守。
