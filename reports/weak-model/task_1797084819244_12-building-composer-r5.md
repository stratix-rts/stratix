# 建筑合成器粗糙版 R5 返修交付报告

开工时实际执行结果：

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797084819244_12/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797084819244_12
```

- 角色：衡镜
- 实际上游模型：`kimi-code/k3.1-pro`
- 基线：`3b3da754`；已按要求 cherry-pick `0694b0d5`（本分支为 `8e1895d3`）
- 一次通过：否。R4 WIP 首先暴露 world 编译断裂；补测试后又按真实失败修正了六态隐藏转换、窗位动画观察口等断言，最终 world 全量通过。
- 越界次数：0。最终源码与测试改动仅落在 `src/world/appearance/`、`src/world/objects/`，外加合同指定的本报告；未改 `src/core/`、`src/app/`、`src/hud/`、`packages/` 或主检出。
- 未 push、未开 PR、未 merge；未调用 ComfyUI，未引入外部素材。

## 门禁结论

**本单 world 实现与测试已通过，但全仓 `npm run typecheck` 未达到合同的 0 错，不能宣称全部门禁通过。**

- `npx jest --silent src/world`：通过，84 suites / 1225 tests passed；1 suite / 6 tests 为既有 skipped。
- `npx eslint --max-warnings 0 src/world/appearance/building-*.ts src/world/objects/building-layer.ts src/world/objects/task-building.ts`：通过。
- `git diff --check`：干净。
- `npm run typecheck`：仍有 1 个范围外基线错误：`src/stratix-gateway/service/task-path-authorization.ts:5` 从 `@stratix-rts/task-engine` 导入不存在的 `supplementTaskAllowedPaths`。`packages/task-engine/src/index.ts:1-8` 无此导出；本分支相对 `3b3da754` 对这两个文件 diff 为空。按写范围未越界修复，world 源码已无 TypeScript 错误。

## 先读证据

- SPEC 给出的 `/home/hotjp/Work/stratix-docs/docs/SYNTHESIS.md` 不存在；实际读取本检出同名方案 `reports/design/task-214/concepts/SYNTHESIS.md:16-22`：窗光四态、设施槽位、六层与“六态 = 哪几层可见，不画六张整图”。
- 人物合成：`src/world/appearance/character-composer.ts:104-139`（先计划再合成）、`src/world/appearance/part-registry.ts:96-123`（注册表与注入）、`src/world/appearance/bake-cache-key.ts:77-83`（标识 + 指纹 + 版本三段键）。
- 对应测试：`src/world/appearance/__tests__/character-composer.test.ts:68-198`、`src/world/appearance/__tests__/part-registry.test.ts:78-179`、`src/world/appearance/__tests__/bake-cache-key.test.ts:26-106`。
- 任务纯投影：`src/world/objects/task-building.ts:155-165`（三态/相位读取）、`src/world/objects/task-building.ts:276-297`（MissionView/CharacterTask 对账）；新增六态仍沿用该路径，见 `src/world/objects/task-building.ts:171-183`。
- 建筑渲染接线：开工时读取 `src/world/objects/building-layer.ts` 的 `syncBuildings`、`drawBuilding`、逐窗点亮与烟雾路径；当前分层落笔位于 `src/world/objects/building-layer.ts:460-635`。
- 术语纪律：实际读取 `/home/hotjp/Work/stratix-docs/docs/UBIQUITOUS-LANGUAGE.md:27-48`，统一使用 RTS 画布、任务合同、副本等术语。

## 实现与 R4 取舍

- 六层、六态、3 种几何变体、3 种配方及全部程序化部件登记：`src/world/appearance/building-part-registry.ts:133-206`、`:289-415`、`:493-716`。六态为地基、施工中、完工、受损、废弃、隐藏。
- 确定性合成与有界 LRU：`src/world/appearance/building-composer.ts:119-215`；种子流位于 `:447-455`，逐层参数指纹位于 `:338-365`，规范字节流位于 `:526-536`。未使用 `Math.random`。
- 烘焙键复用人物侧两路哈希与消毒规则：`src/world/appearance/building-bake-cache-key.ts:49-90`；版本为 `r1-b8a5e45f`（`src/world/appearance/building-composer-version.ts:20`），源码哈希测试防止漏 bump。
- R4 的 `buildingVisualStateFor` 选择“补齐纯映射导出”，不是改回三态：`src/world/objects/task-building.ts:171-188` 将既有六相位投成六态，`MapBuilding.visualState` 仅携带投影字段（`:103`、`:461`）。hidden 是渲染选择，不伪造第七种 core 任务状态。字段类型可选只用于兼容旧结构夹具，MapBoard 实际输出必定赋值，渲染兜底也复用同一相位映射。
- R4 的 `WINDOW_COUNT` / `SITE_WINDOWS` 与旧 `drawFoundation/drawScaffold/drawTower/drawWindowGrid` 不保留为第二套画法：旧窗位布局及整图函数已删除，`WINDOW_COUNT` 只保留为槽位上限 6；`slotCount` 在创建节点时初始化。
- building-layer 真正接入合成器：每栋六份 Graphics（`src/world/objects/building-layer.ts:508-556`），`refreshComposition` 只重画产物引用变化的层，单纯切态仅 `setVisible`（`:589-602`）。mission 窗位表从当次 buildings 投影（`:283-294`），窗数、窗色、完工延时链均按实际任务数，封顶 6。

## 验收断言与数值

- 同一 seed 两个独立合成器：指令字节与 48px 软件光栅像素字节均一致，见 `src/world/appearance/__tests__/building-composer.test.ts:35-43`。
- 六态增量：逐态检查 `changedLayers` 和未变产物引用，见 `src/world/appearance/__tests__/building-composer.test.ts:67-91`；Phaser 接线验证地基→施工→隐藏六层 `clearCount` 全不变，见 `src/world/objects/__tests__/building-layer.test.ts:887-904`。
- 窗数：0/1/4/8 任务分别得到 0/1/4/6 窗，见 `src/world/appearance/__tests__/building-composer.test.ts:107-115`；接线覆盖 2→4、完工后新增第 5 窗、7 任务封顶 6，见 `src/world/objects/__tests__/building-layer.test.ts:906-964`。
- 四色像素：在 48×48 原生软件光栅画布上采样窗中心，不是截图或人工视觉证据，见 `src/world/appearance/__tests__/building-composer.test.ts:118-145`。RGB 欧氏距离（保留两位）：
  - 琥珀–翠绿：214.79
  - 琥珀–绯红：111.36
  - 琥珀–灰：177.70
  - 翠绿–绯红：241.00
  - 翠绿–灰：130.87
  - 绯红–灰：151.24
  - 最小值 111.36，测试阈值 >100。

## 已知边界

- 粗糙版只提供 3 种几何变体与 3 种配方，不冒充六类设施已完成精美术。
- 单 mission 窗位仍按方案上限 6 截断；超出任务不新增窗。
- 未运行 Electron/浏览器视觉验收，未生成或伪造截图；本单证据为实际 Jest、软件像素采样、ESLint 与 diff 检查。
## R7 返修（2026-12-12 · 验枢）

### 0. 工作区起点

- 工作区：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797087583180_27/worktree`
- 分支：`stratix/task_1797087583180_27`（基线 `28b686b8` = origin/master）
- 第零步 `git cherry-pick 18ae71bf` **有冲突**（5 处），裁决如下：
  - `src/world/appearance/building-{bake-cache-key,composer-version,composer,part-registry}.ts`：master 上从未存在过这几个文件
    （`git log master -- src/world/appearance/building-part-registry.ts` 为空），冲突类型是「HEAD 删除 / 该提交修改」，
    故按 18ae71bf 的**全量**版本引入（不是部分合并）。
  - `src/world/objects/building-layer.ts`：master 自 `fb960161` 起没动过这个文件，18ae71bf 是它在「建筑合成器」支线上的后续演进
    （六态 + 合成器出料），故取 18ae71bf 版本；master 侧那份是更早的三态实现。
  - 证据：`git diff 18ae71bf:src/world/objects/building-layer.ts a3ee9c28:src/world/objects/building-layer.ts` —— R6 分支 `a3ee9c28`
    把**冲突标记原样提交**进去了（这正是 R6 被门禁拦下的原因），本轮没沿用那份带标记的版本。
- cherry-pick 落成提交：`1a867396`（`chore(stratix): WIP task_1797084819244_12`）。

### 1. LAW-5 修复（精确到行）

**事实**：`src/world/theme.ts` 门面转出的 `WINDOW_LIGHT_COLORS` 是 **core 的十六进制字符串契约**
（`Readonly<Record<WindowLightState, string>>`，唯一事实源在 `src/core/theme/visual-spec.ts:151`）；
world 侧的**数字色**版本另叫 `WORLD_WINDOW_LIGHT_COLORS`（`src/world/visual-spec.ts:91`，同门面转出）。
登记册原来把数字色表**以 core 同名再导出一次**（`export const WINDOW_LIGHT_COLORS = WORLD_WINDOW_LIGHT_COLORS`）——
这就是 LAW-5 的「契约名第二处独立定义」（转发判定看的是**从 core 直接 import**，而它转的是 world 门面里的另一张表，判不穿）。

**为什么没有照 SPEC 字面写 `import { WINDOW_LIGHT_COLORS } from '../theme'`**：
门面转出的 `WINDOW_LIGHT_COLORS` 是**字符串**色（`'#f0a020'` 一类），而 `BuildingDrawOp.color` 的类型是 `number`
（`src/world/appearance/building-part-registry.ts:82` 等）。按字面导入会同时做到「typecheck 报错」和「色值从数字变成十六进制串」，
违反「不改色值与行为」。故本轮一律用门面里的**数字色表** `WORLD_WINDOW_LIGHT_COLORS` ——
它就是被删掉的那份导出背后的同一张表，**色值逐字不变**（删前 `WINDOW_LIGHT_COLORS` ≡ `WORLD_WINDOW_LIGHT_COLORS`）。

**顺带必须补的两处依赖**（否则 cherry-pick 过来的合成器在本仓 master 上编译不过 / 用例红）：
1. `src/world/appearance/bake-cache-key.ts`：补回 `textFingerprint`（人物侧与建筑侧指纹同一套口径的公共件）。
   它随建筑合成器一起落在 18ae71bf 的**父支线**上（`8e1895d3`），不在 18ae71bf 的改动集里，cherry-pick 不会带过来；
   合成器 `import { textFingerprint } from './bake-cache-key'` 直接编译失败（13 个 world 套件「failed to run」）。
2. `src/world/appearance/building-composer-version.ts`：改了合成器源码 ⇒ 版本号按该文件自己的纪律重算
   （`r1-b8a5e45f` → `r1-c6208f72`），旧烘焙产物自动失效；不改这一行 `building-composer-version.test.ts` 必红。

### 2. 两个目标文件的 git diff 原文

命令：`git -c diff.mnemonicPrefix=false diff 1a867396 ff235211 -- src/world/appearance/building-part-registry.ts`

```diff
diff --git a/src/world/appearance/building-part-registry.ts b/src/world/appearance/building-part-registry.ts
index 8ac0191a..3405310a 100644
--- a/src/world/appearance/building-part-registry.ts
+++ b/src/world/appearance/building-part-registry.ts
@@ -604,7 +604,9 @@ export const BUILDING_PARTS: readonly BuildingPart[] = Object.freeze([
           y,
           width: variant.windowSize,
           height: variant.windowSize,
-          color: lit ? WINDOW_LIGHT_COLORS[context.windowLights[index]] : context.glassColor,
+          color: lit
+            ? WORLD_WINDOW_LIGHT_COLORS[context.windowLights[index]]
+            : context.glassColor,
           alpha: lit ? context.windowAlpha : 0.5,
         });
       }
@@ -638,7 +640,7 @@ export const BUILDING_PARTS: readonly BuildingPart[] = Object.freeze([
           x: 0,
           y: variant.lampY,
           radius: variant.lampRadius,
-          color: WINDOW_LIGHT_COLORS[context.ownLight],
+          color: WORLD_WINDOW_LIGHT_COLORS[context.ownLight],
           alpha: 1,
         });
       }
@@ -745,13 +747,12 @@ export const BUILDING_PLOT_COLOR = 0x94a3b8;
 /** 脚手架色（进度琥珀 —— 与既有脚手架同色：施工 = 推进档）。 */
 export const BUILDING_SCAFFOLD_COLOR = 0xf0a020;
 
-/**
- * 窗光四态的色值（数字色）—— **取 world/theme 门面**，不在这里另抄一份。
+/*
+ * 窗光四态的色值：**只从 world/theme 门面取**，登记册里不再另起一份同名导出。
  *
- * why 走门面：窗光四色是**语义色**（琥珀 / 翠绿 / 绯红 / 灰），事实源在
- *   core/theme/visual-spec.ts，world 侧唯一入口是 theme 门面 ——
- *   登记册再抄一份就是两份色值真相（改一处另一处不动）。
+ * why：契约名 `WINDOW_LIGHT_COLORS` 的唯一事实源在 core/theme/visual-spec.ts（十六进制字符串），
+ *   world 侧的数字色版本叫 `WORLD_WINDOW_LIGHT_COLORS`（同门面转出）——
+ *   这里再导出一次同名的「数字色 WINDOW_LIGHT_COLORS」就是第二处同名定义（LAW-5），
+ *   而且同名不同值（字符串 vs 数字）比改名更容易漂移。故本文件一律用带 WORLD_ 前缀的数字色表。
  */
-export const WINDOW_LIGHT_COLORS: Readonly<Record<WindowLightState, number>> =
-  WORLD_WINDOW_LIGHT_COLORS;
 
```

命令：`git -c diff.mnemonicPrefix=false diff 1a867396 ff235211 -- src/world/appearance/building-composer.ts`

```diff
diff --git a/src/world/appearance/building-composer.ts b/src/world/appearance/building-composer.ts
index 4b0f15b2..0ed18b10 100644
--- a/src/world/appearance/building-composer.ts
+++ b/src/world/appearance/building-composer.ts
@@ -20,6 +20,7 @@
  */
 
 import type { WindowLightState } from '../../core/theme/visual-spec';
+import { WORLD_WINDOW_LIGHT_COLORS } from '../theme';
 
 import { textFingerprint } from './bake-cache-key';
 import { buildingBakeKey, buildingLayerKey } from './building-bake-cache-key';
@@ -29,7 +30,6 @@ import {
   BUILDING_PART_SPECS,
   BUILDING_RECIPES,
   BUILDING_VARIANTS,
-  WINDOW_LIGHT_COLORS,
   visibleLayersFor,
   type BuildingDrawOp,
   type BuildingLayerKey,
@@ -292,7 +292,7 @@ export function statusMarkOps(mark: BuildingStatusMark): readonly BuildingDrawOp
         y1: -half + 8,
         x2: half - 8,
         y2: half - 8,
-        color: WINDOW_LIGHT_COLORS.danger,
+        color: WORLD_WINDOW_LIGHT_COLORS.danger,
         alpha: 0.9,
         lineWidth: 2,
       },
@@ -302,7 +302,7 @@ export function statusMarkOps(mark: BuildingStatusMark): readonly BuildingDrawOp
         y1: -half + 8,
         x2: -half + 8,
         y2: half - 8,
-        color: WINDOW_LIGHT_COLORS.danger,
+        color: WORLD_WINDOW_LIGHT_COLORS.danger,
         alpha: 0.9,
         lineWidth: 2,
       },
@@ -316,7 +316,7 @@ export function statusMarkOps(mark: BuildingStatusMark): readonly BuildingDrawOp
         y1: half - 8,
         x2: half - 8,
         y2: -half + 8,
-        color: WINDOW_LIGHT_COLORS.cancelled,
+        color: WORLD_WINDOW_LIGHT_COLORS.cancelled,
         alpha: 0.9,
         lineWidth: 2,
       },
```

### 3. 另两处依赖修复的 diff 原文

命令：`git -c diff.mnemonicPrefix=false diff 1a867396 ff235211 -- src/world/appearance/bake-cache-key.ts src/world/appearance/building-composer-version.ts`

```diff
diff --git a/src/world/appearance/bake-cache-key.ts b/src/world/appearance/bake-cache-key.ts
index fc8ec6b0..ddf7c279 100644
--- a/src/world/appearance/bake-cache-key.ts
+++ b/src/world/appearance/bake-cache-key.ts
@@ -65,8 +65,18 @@ export function appearanceCanonicalForm(appearance: CharacterAppearance): string
  *   两路独立哈希拼一起，碰撞概率降到可以忽略，代价只是几行代码。
  */
 export function appearanceFingerprint(appearance: CharacterAppearance): string {
-  const canonical = appearanceCanonicalForm(appearance);
-  return `${hex8(fnv1a(canonical))}${hex8(djb2(canonical))}`;
+  return textFingerprint(appearanceCanonicalForm(appearance));
+}
+
+/**
+ * 任意文本的指纹（16 位十六进制）—— 两路哈希（与外观指纹同一套口径）。
+ *
+ * why 抽出来：建筑合成器的烘焙缓存键要走**同一套 key 规则**
+ *   （规范化文本 → 两路哈希 → 16 位十六进制，见 building-bake-cache-key.ts），
+ *   复用这一个函数 = 两边口径不会漂。
+ */
+export function textFingerprint(text: string): string {
+  return `${hex8(fnv1a(text))}${hex8(djb2(text))}`;
 }
 
 /**
diff --git a/src/world/appearance/building-composer-version.ts b/src/world/appearance/building-composer-version.ts
index 3d5ad855..663849b6 100644
--- a/src/world/appearance/building-composer-version.ts
+++ b/src/world/appearance/building-composer-version.ts
@@ -17,7 +17,7 @@
  *   手工位给**素材/形制升级**用，源码哈希给**合成逻辑升级**用。
  */
 
-export const BUILDING_COMPOSER_VERSION = 'r1-b8a5e45f';
+export const BUILDING_COMPOSER_VERSION = 'r1-c6208f72';
 
 /**
  * 参与源码哈希的建筑合成器源码文件（相对本目录，顺序固定）。
```

### 4. 交付前自测实测数字（全部本轮实测，未沿用历史数字）

| 门禁 | 命令 | 实测结果 |
|------|------|----------|
| LAW-5 未豁免违规 = 0 | `npx jest src/architecture --silent` | Test Suites: 5 passed, 5 total；Tests: **31 passed**, 31 total；其中「铁律 LAW-5：未豁免违规为 0」✅、「LAW-5：契约名第二处独立定义被抓到」（扫描器自测）✅ |
| world 基线不掉 | `npx jest src/world --silent` | Test Suites: 84 passed, 1 skipped（85 total）；Tests: **1225 passed**, 6 skipped, 1231 total，**failed 0**（= SPEC 的 1225 条基线） |
| 类型 | `npm run typecheck` | **0 错**（`tsc --noEmit` 无任何输出；前一步 `build:task-engine` 正常产出 dist 清单，packages/ 无 tracked 改动） |
| 附加：全仓用例 | `npx jest --silent --maxWorkers=4` | Test Suites: 665 passed, 1 skipped（666 total）；Tests: **11103 passed**, 19 skipped, 11122 total，failed 0 |
| 附加：lint（只 lint 改动文件） | `npx eslint src/world/appearance/{bake-cache-key,building-composer-version,building-composer,building-part-registry,building-bake-cache-key}.ts src/world/objects/{building-layer,task-building}.ts` | 无输出（0 problem） |

全仓 grep 复核（SPEC 第 3 步）：

```
$ grep -rn "WINDOW_LIGHT_COLORS" src/world --include='*.ts' | grep -v __tests__
src/world/theme.ts:64:  WINDOW_LIGHT_COLORS,                       ← 门面转出（唯一入口）
src/world/theme.ts:66:  WORLD_WINDOW_LIGHT_COLORS,
src/world/visual-spec.ts:24 / :37 / :91 / :93-96                  ← 门面背后的实现（数字色表 = 唯一事实源）
src/world/appearance/building-composer.ts:23,295,305,319          ← 改从 '../theme' 取数字色表
src/world/appearance/building-part-registry.ts:31,608,643         ← 同上
src/world/appearance/building-part-registry.ts:753-755             ← 说明性注释（无定义）
```

除门面/实现外，**没有任何 `export ... WINDOW_LIGHT_COLORS` 或独立定义**（登记册里那份同名再导出已删）。

### 5. 提交与最终 head

- `1a867396` —— cherry-pick 18ae71bf（建筑合成器 R5 成果落在 master 上；冲突按上文裁决解决）
- `ff235211` —— **本轮修复提交**（LAW-5 一事实源 + 两处依赖补齐），即上文两段 diff 的出处
- 追加本节（`## R7 返修`）的提交紧随其后，**分支最终 head = 该报告提交**（`git log --oneline -3` 可查）
- 未 push、未开 PR、未 merge；改动只落在 `src/world/**` 与 `reports/weak-model/**`（`packages/`、`src/app`、`src/hud`、`src/core`、`docs/` 全未触碰；
  `npm run typecheck` 只在 `packages/task-engine/dist` 产出构建物，git 未跟踪）。
