# 拆仓 G2+G3：归属清零与七文件对照（父验收割）

- 任务：task_1797695801906_4（试锋·dsh，mission_1797692713165_78）
- 交付快照：97d16337（dsh 车道快照交付，Stratix 代落 WIP）
- 父验补录：本报告 + weak-model 指标由父会话补（R1 worker 死因见 §5）
- 基点：bad015bb（merge stratix/release-verify-b6fa01d3）

## 1. G2：gen-manifest 规则修正与重生成

- `scripts/repo-split/gen-manifest.mjs` 新增两集合：
  - `OWNER_ADJUDICATED_SERVER`（规则 `S2`）：owner 2026-12-19 23:04 裁决的 6 个 `src/app/services` 文件改判 server，优先于 W2/W3；
  - `CONTRACT_SHIM_FILES`（规则 `S3`）：两份下沉 shim 归 contracts，其单测随 shim（防 W1 整目录规则带走）。
- 抽查表（SPOT_CHECKS）同步钉住三处新归属；RULE_TEXT 补 S2/S3；文件头声明 owner 裁决为「不自行改判 PLAN」的唯一例外，PLAN 本身未动（差异只记录）。
- 重生成：`node scripts/repo-split/gen-manifest.mjs` 双跑逐字节一致（sha256 比对通过，父验独立复算）；生成后树干净。
- 零漂移：`verify-move-manifest.mjs` 通过——盘面 1944 = manifest 1944 = git 索引 1944（符号链接除外）；counts：server 1313 / stratix-world 618 / contracts 13。**124 文件漂移清零。**

## 2. G3 改判明细（owner 裁决，PLAN 差异只记录）

| 文件 | 原 | 现 | 规则 |
|---|---|---|---|
| src/app/services/backend-preferences.ts | stratix-world | server | S2 |
| src/app/services/backend-preferences-client.ts | stratix-world | server | S2 |
| src/app/services/persistence/character-record.ts | stratix-world | server | S2 |
| src/app/services/persistence/task-record.ts | stratix-world | server | S2 |
| src/app/services/task-report.ts | stratix-world | server | S2 |
| src/app/services/team-request-parser.ts | stratix-world | server | S2 |
| （随被测对象）position-seed-owner / task-report / team-request-parser 三份测试 | stratix-world | server | T1 |

## 3. 下沉两文件 → @stratix/contracts

- 本体迁入 `packages/contracts/src/world/{replay-priority,building-composer-version}.ts`，经包公开入口 `export *` 导出（index.ts 增一段，带任务号注释）。
- 原路径改为纯 re-export shim（带职责头注释：本体唯一事实源在 contracts、禁另立副本），shim 归属 contracts（S3）。既有消费方 import 零改动（typecheck 与全量测试实证）。
- contracts 契约测试同步补强（packages/contracts/tests/contracts.test.ts），全绿。

## 4. §3.4 七文件表清零对照（build-face.md §3.4 的 M2 阻塞项）

基线闭包（bad015bb 前的 build-face 记录）：`closure size 556 { server: 546, contracts: 3, 'stratix-world': 7 }`。

| §3.4 表中 7 个 world 归属闭包文件 | 清零手段 | 现归属 |
|---|---|---|
| src/world/objects/replay-priority.ts | G2 下沉 contracts + 原路径 shim | contracts |
| src/world/appearance/building-composer-version.ts | G2 下沉 contracts + 原路径 shim | contracts |
| src/app/services/backend-preferences.ts | G3 改判 | server |
| src/app/services/persistence/character-record.ts | G3 改判 | server |
| src/app/services/persistence/task-record.ts | G3 改判 | server |
| src/app/services/task-report.ts | G3 改判 | server |
| src/app/services/team-request-parser.ts | G3 改判 | server |

**父验闭包复算（独立重做）**：以 `dist/stratix-gateway/index.js` 为入口走静态 require 闭包（`dist/` 为根映射回 `src/`，`.js/.cjs → .ts`）：

- 闭包 572 文件；映射命中 manifest 532 = server 528 + contracts 4；**stratix-world 入闭包 0 个** ✅
- 未命中 40 个均为 `packages/task-engine/dist/**`（S2 已抽离的独立包产物，本就不在 server manifest 口径内）
- build-face 基线 556 里 stratix-world=7 → 现 0，**七文件表清零**；对照表即本节
- 方法备注：首轮全 dist `grep -F` 广撒网会误报 `.d.ts` 与非闭包文件（service/stratix-service.js 等），必须按 index.js 入口闭包口径复算

## 5. R1 中断归因与父验收割（⑧ 口径）

- R1 worker 按 SPEC 完成全部代码工作并自验（contracts 三面类型门禁绿、根 typecheck 0 错、build:backend 绿、闭包复算 world=0），随后在前台跑全量 jest 时被派单泵 **180000ms 空闲超时终止**（长套件静默超阈值，session.log seq21→22）——纯基建误杀，非代码失败。
- mission 未被连坐取消（spawn_failed/基建相位 ⇒ hold 语义生效），停在 awaiting_review；父会话按「交付成形即父验收割」接管：全量验证重跑（见 §6）、报告与指标父补（本文件 + reports/weak-model/）。
- 产品缺口已立单：**mission_1797697567109_16（空闲超时误杀长前台命令：idle 判定不感知存活子进程）**，P2。

## 6. 父验记录

- 双面 typecheck：根 `npm run typecheck` exit 0（0 错）+ `packages/contracts` exit 0。
- `npm run build:backend` exit 0。
- gen-manifest 双跑逐字节一致 + 生成后树干净 + verify-move-manifest 三源互证全过（父验独立重跑）。
- 全量 `npx jest --maxWorkers=1` 前台（父验，与 _93 worker 并行窗口）：**14820 过 / 1 红 / 20 skip / 14841**。
  - 唯一红：`task-workspace-stratix-link-family.test.ts`「多个供给同时自愈同一 scope」——并发互踩：同一时间窗 `_93` worker 的全量 jest 亦在跑同一自愈用例，跨进程争用同一 task-workspace 状态。
  - A/B 定责：红例在 `_78` 分支与 master 基线各自单独复跑均 **14/14 绿**（3.3s）；本单改动面（repo-split/contracts/world shim/reports）与 task-workspace 链路机制零交集。定性为环境耦合瞬时红（mission_70 同家族第三例：实机状态耦合），非回归。
- 消费方零改动：shim 再导出后既有 import 路径全绿（typecheck + 全量测试实证）。

## 7. 后续

- 搬家剧本（M0-5）实跑与 G1 `build:backend` 路径过滤另行单（依赖本单）。
- 并发全量 jest 的跨进程自愈互踩建议入测试隔离硬化清单（可并入 mission_16 或另立）。
