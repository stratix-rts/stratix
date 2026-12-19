# spike-scene `@ts-expect-error` 两面分裂治理 · A 案实施报告

- 日期：2026-12-19
- 执行角色：执矩（claude-code worker · 发布门禁与治理工程）
- 任务号：`task_1797682357633_20` / SPEC mission `mission_1797682319498_35`
- 分支：`stratix/spike-ts-split-r2`（工作区 = 任务 worktree；**无 push / PR / 远端 merge**）

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797682357633_20/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/spike-ts-split-r2
```

- 范围内改动：`adapters/phaser/SpriteStack.d.ts`（随迁，来自 R1 WIP 提交 `2c8c500d`）、
  `src/world/scenes/spike/spike-scene.ts`（删压制指令 + 类型改口随迁声明）、
  `reports/design/world-art-pipeline/SPIKE-PHASER.md`（两处已被本单作废的旧口径改写）、
  `reports/**`（本报告 + weak-model 台账）
- 范围外改动：无（`git status` 全程只有上述文件；`package.json` / `vendor/**` / 其余 `src/**` 未触）

---

## 1. 根因（一句话）

`src/world/scenes/spike/spike-scene.ts:22` 那条 `@ts-expect-error` **只能活在一面**：
app 面（无 `allowJs`，`adapters/phaser/SpriteStack.js` 无声明 ⇒ TS7016）**需要**它；
tests 面（有 `allowJs`，可从 `.js` 源码推断 ⇒ 无错）**它失效**（TS2578「Unused '@ts-expect-error' directive」）。
⇒ 一条指令同时满足两面是不可能的 ⇒ master 上 `npm run -s typecheck:tests` 恒红**一条**（本单要解的红线）。

## 2. 三案对照与结论（比选由父会话完成，本单直接实施 A）

| 案 | 做法 | 结论 | 理由 |
|---|---|---|---|
| **A** | **随迁上游 `.d.ts`**（`adapters/phaser/SpriteStack.d.ts`，逐字照抄上游） | ✅ **实施** | 两面都从同一份声明文件取类型 ⇒ **压制指令不再需要**（两面都无错 ⇒ 指令可删）⇒ 类型定义**只有一份事实源**，不留「两份声明迟早漂移」的隐患。 |
| B | `tsconfig.test.json` 排除 `spike/**` | ❌ 弃 | **面级绕过**：把症状（tests 面那条红）挡掉，spike 从此退出测试面的类型推断 ⇒ 治标；且「排除」本身又是一条 per-file 特例，与 A 的「统一入口」相反。 |
| C | 换成 `@ts-ignore` | ❌ 弃 | **丢保护**：`@ts-expect-error` 的语义是「下面**必须**有错」，`@ts-ignore` 是「有错也闭嘴」⇒ 将来类型真的坏掉时门禁不再报警。 |

> **事实澄清（与派单措辞不一致，如实记录）**：派单说 C 案「可引用 ban-ts-comment 配置佐证」。
> 实测仓内 `.eslintrc.cjs:81` 是 **`'@typescript-eslint/ban-ts-comment': 'off'`** ⇒
> **仓门禁并不禁止 ts-comment**，拿它当 C 案的佐证不成立。
> C 案的弃选理由因此只保留**语义**那一条（`@ts-ignore` 丢「错误必须存在」的保护），
> 不引用 lint 配置。本单**没有**引入任何 `@ts-ignore` / `@ts-expect-error`（`grep` 见 §4.6）。

## 3. 实施

### 3.1 合并 R1 遗产（第一步）

```text
$ git merge stratix/task-spike-ts-split
Merge made by the 'ort' strategy.
 adapters/phaser/SpriteStack.d.ts | 106 +++++++++++++++++++++++++++++++++++++++
 1 file changed, 106 insertions(+)
 create mode 100644 adapters/phaser/SpriteStack.d.ts
```

合并提交 `997c5aec`（无冲突）。R1 WIP 提交 `2c8c500d` 只含这一个新增文件。

### 3.2 对照验证（随迁件与 vendor 副本逐字一致）

```text
$ diff adapters/phaser/SpriteStack.d.ts spike/vendor/ply2d/package/adapters/phaser/SpriteStack.d.ts
（无输出 = 空 diff）

$ md5sum adapters/phaser/SpriteStack.d.ts spike/vendor/ply2d/package/adapters/phaser/SpriteStack.d.ts
a38d912e8c6565bd783e88d40d4961b1  adapters/phaser/SpriteStack.d.ts
a38d912e8c6565bd783e88d40d4961b1  spike/vendor/ply2d/package/adapters/phaser/SpriteStack.d.ts
```

### 3.3 `src/world/scenes/spike/spike-scene.ts` 的改动

1. **删除 `@ts-expect-error` 指令行**（原第 22 行），原注释位改写为普通说明注释：
   讲清「上游 `.d.ts` 已随迁 ⇒ 两侧类型面同源」+「为什么这里曾经挂压制指令」+「为什么**仍需**显式断言
   （duck-typed 结构接口 vs Phaser 的 `GameObject`，与「缺类型」无关）」。
2. **类型来源改口随迁声明**：本地抄的五个类型（`PhaserImageLike` / `PhaserContainerLike` /
   `PhaserSceneLike` / `SpriteStackLike` / `SpriteStackCtor`）**删除**，改为直接
   `import { SpriteStack, type PhaserImageLike, type PhaserContainerLike, type PhaserSceneLike } from '../../../../adapters/phaser/SpriteStack'`。
   - 对外类型名**保持不变**（仍从本模块导出 `PhaserImageLike` / `PhaserContainerLike` / `PhaserSceneLike`），
     只是**定义源唯一** = 随迁进来的上游 `.d.ts` ⇒ 仓内无第二份形状副本。
   - `SpriteStackLike` 改为**上游声明类的别名**（`export type SpriteStackLike = SpriteStack`）——
     上游声明已是适配器公开面的超集，本地再抄一份窄接口只会成为第二份事实源。
   - `SpriteStackCtor` 与 `const SpriteStack = RawSpriteStack as unknown as SpriteStackCtor` 一并删除：
     有了 `.d.ts`，`SpriteStack` 本身就是有类型的类，不需要再单点收窄。
3. **唯一一处新增的本地形状** `PhaserContainerWithDepth { readonly depth: number }`：
   上游结构接口**只声明它自己用到的成员**、不含 `depth`，可 Phaser 的 Container 运行时有该属性，
   本 spike 的**深度口径探针**要读适配器构造时自己写的 `depth`
   （`spike-scene.ts:158` 读、`:159` 覆写）⇒ 显式补一个只读形状，读取处一次 `as unknown as` 断言。

**运行期语义不变**：改前是「`import { SpriteStack as RawSpriteStack }` + 本地 `const` 收窄」，
改后是「`import { SpriteStack }` 直接用」—— 同一模块、同一绑定、同一构造签名；只改了**类型面**。

## 4. 证据（逐条）

### 4.1 改前基线（红线确实存在）

```text
$ npm run -s typecheck:tests          # 合并前（本 worktree，HEAD = ce27351e）
src/world/scenes/spike/spike-scene.ts(22,1): error TS2578: Unused '@ts-expect-error' directive.
exit=2

$ npm run -s typecheck                # 合并前
exit=0
```

### 4.2 改后类型门禁（各连续 3 次，走 cpu-lock 串行）

```text
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" node -v
v23.11.1

typecheck run #1 exit=0
typecheck run #2 exit=0
typecheck run #3 exit=0
typecheck:tests run #1 exit=0
typecheck:tests run #2 exit=0
typecheck:tests run #3 exit=0
```

（每次都 `grep -E "error TS"` 复核输出为空；证据留档 `/tmp/spike-ts-split-typecheck-evidence.txt`、
逐次输出 `/tmp/tc-{1,2,3}.out`、`/tmp/tct-{1,2,3}.out`。）
**「tests 面恒红那条」已消除** ⇒ 这把「门禁解锁钥匙」交付到位。

补充（各 1 次，非派单要求但覆盖了根因描述里的 app 面配置）：
`npm run -s typecheck:app`（`tsconfig.app.json`，`moduleResolution: bundler` + 无 `allowJs`）**exit=0**。

### 4.3 全量 jest（一轮）

```text
$ node scripts/jest-full-logged.mjs --json /tmp/spike-ts-split-jest.json
日志：/tmp/20261219-202014_jest-full.log
退出码：1
Test Suites: 1 failed, 1 skipped, 972 passed, 973 of 974 total
Tests:       1 failed, 19 skipped, 14746 passed, 14766 total
Snapshots:   1 passed, 1 total
Time:        424.007 s
```

**唯一失败项与本单无关，且是存量**：

```text
FAIL src/app/__tests__/minimax-sandbox-writable.test.ts
  ● minimax 通道沙箱可写面：任务 spawn 的首次写路径 › minimax 任务 spawn 拿到的白名单含 ~/.minimax
    expect(capture.options[0]?.sandbox?.writableDirs).toBeDefined()  → Received: undefined
```

**存量判定（实测，非推断）**：把 `src/world/scenes/spike/spike-scene.ts` 还原成 HEAD 版本
（`git checkout --` 该文件，**未动 `.d.ts`**），单跑该套件：

```text
$ npx jest src/app/__tests__/minimax-sandbox-writable.test.ts
Tests: 1 failed, 5 passed, 6 total     ← 同一个用例、同一条断言、同一个失败
```

⇒ 该红**在本单改动之前就存在**，与 spike 类型面无关（本单只碰 `src/world/scenes/spike/**` 与
`adapters/**`，该用例链路不 import 任何 spike 模块）。
故本单口径：**0 个与本单相关的失败**；仓面存量红如实记录，不掩盖也不越界去修。

### 4.4 lint（只跑改动文件；不全量追存量红）

```text
$ npx eslint --no-eslintrc -c .eslintrc.cjs --ext .ts src/world/scenes/spike/spike-scene.ts
（无输出，exit=0）
```

发现并处理了一条**存量** `import/order` 红（`There should be at least one empty line between import groups`）：
实测证明它是**存量**（把 HEAD 版本原样 lint 同样红，且与 `.d.ts` 在不在场无关 ——
把 `.d.ts` 临时移走再 lint HEAD 版本仍红）。按 eslint `--fix` 的结论在 import 组间补了一个空行
⇒ 改动文件现在 lint 干净。

### 4.5 写范围自证

```text
$ git status --short
 M reports/design/world-art-pipeline/SPIKE-PHASER.md
 M src/world/scenes/spike/spike-scene.ts
?? reports/ops/spike-ts-expect-error-20261219.md
?? reports/weak-model/task_1797682357633_20.md
（+ 合并提交 997c5aec 带入的 adapters/phaser/SpriteStack.d.ts）
```

全部落在 `adapters/**` / `src/world/scenes/spike/**` / `reports/**` 三个允许区内；
`package.json` / `vendor/**` / 其余 `src/**` 未触。

### 4.6 禁项自查

```text
$ grep -rnE "^\s*//\s*@ts-(expect-error|ignore)" src/world/scenes/spike/spike-scene.ts adapters/
（无输出 = 无任何 ts 压制指令；本单既没引入 @ts-ignore，也没有残留 @ts-expect-error）

$ grep -rn "ts-expect-error\|ts-ignore" src/world/scenes/spike/spike-scene.ts
src/world/scenes/spike/spike-scene.ts:28:// why 这里曾经挂过 `@ts-expect-error`（现已删除）：…   ← 仅注释散文提及，非指令
```

## 5. 已知遗留 / 提请父会话裁决

1. **`.d.ts` 的 MIT 通知**：进仓的 `adapters/phaser/SpriteStack.js` 按仓内既有做法在上游原文之上补了
   MIT 通知头（39 行）；新随迁的 `.d.ts` **逐字等于上游、未加通知头**。
   本单的 R1 遗留口径是「与 vendor 副本**逐字一致**」（§3.2 已按此留证）⇒ **加头会打破派单要求的不变量**，
   故本单**不加**，只在此**提请裁决**：合规清账口径（`reports/design/world-art-pipeline/LICENSE-LEDGER.md`
   与 `THIRD-PARTY-NOTICES-draft.md`）由 `task_1797584420079_22` 那单负责，
   彼时 `.js` 也**尚未**被台账收录 ⇒ 本单沿用同一「只记录、不越界改台账」的口径。
2. **`adapters/phaser/SpriteStack.js` 与 vendor 副本的 39 行差异**：经逐行核对，差异**只有**那段
   MIT 通知头（分隔线以下与上游 `cmp` 字节一致）⇒ 与 §5.1 同源，不是本单引入。
3. **spike 场景无自动化用例**：仓内没有覆盖 `spike-scene.ts` 的 jest 用例（`grep` 全仓无引用）⇒
   本单的类型面修复**没有**行为回归网兜底，只能靠类型门禁 + 人工复核。
   （本单**未**新增用例：写范围不含 `tests/**`，且新增 spike 用例需要 Phaser 运行期环境，超出本单范围。）
4. **`SPIKE-PHASER.md` 两处旧口径已改写**（该文件原写「上游 `.d.ts` 未复制进仓」「值导入处加
   `// @ts-expect-error`」，被本单作废）⇒ 属 `reports/**` 写域内，改写处均标了
   `【R2 更新 @since task_1797682357633_20 …】`，历史记录可追。

## 6. 结论

- A 案（随迁 `.d.ts`）已实施并验证：**两侧类型面同源**，`@ts-expect-error` 压制指令与本地重复声明一并删除，
  **未引入** `@ts-ignore`。
- 门禁解锁：`npm run -s typecheck` 与 `npm run -s typecheck:tests` 各连续 3 次 exit=0，
  `npm run -s typecheck:app` 1 次 exit=0 ⇒ master 上那条「tests 面恒红」消失。
- 全量 jest 14746 passed；唯一失败为**与本单无关的存量红**（§4.3 附存量复现证据）。
- 无 push / PR / 远端 merge；本地提交序列：`997c5aec`（合并 R1 WIP `2c8c500d`）→
  `f1352087`（类型面实现 + SPIKE-PHASER.md 旧口径改写）→ `fe8e12d3`（本报告 + weak-model 台账）；
  其后若再有提交，只会是这两份报告**自身的补记**（补提交号之类），以 `git log` 为准。
- 无本单起的长驻进程遗留（全部命令已收尾，见 weak-model 台账 §6）。
