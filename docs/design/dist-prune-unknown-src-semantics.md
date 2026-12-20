# dist 真陈旧（unknown-src）残留 prune 语义评审：结论 A —— 文档化保守语义（fail-loud 是特性）

- mission_id：mission_1797729320629_36
- 日期：2026-12-20
- 评审对象：`scripts/repo-split/backend-face.mjs`（classify / isFaceCandidate / --prune / --verify）、`scripts/repo-split/face-prune.mjs`（剪枝核心）、`tests/contract/backend-face-prune.test.ts`、`tests/contract/backend-face-orphan-map.test.ts`
- 结论：**选 A** —— 把「unknown-src 残留 fail-loud」文档化为**特性语义**，不新增 `--prune-unknown` 剪枝面；仅在 `--verify` 报错文案里补「已知不可自动剪」指引（指向本文档）。

---

## 1. 问题重述（父会话 adversarial 实证）

在 `dist/world/objects/` 手造互 require 的陈旧模块对（`stale-a.js` require `./stale-b`，各带 `.d.ts`，
对应 `src/world/objects/stale-*.ts` **不在 manifest**，等价于「src 已从仓内删除」）后跑
`npm run build:backend`：

- 剪枝 **0 命中**（classify → src 不在 manifest / faceSet ⇒ 非候选）；
- `--verify` 报「world 归属文件 4 个」⇒ exit 1。

即：**src 已删除的真陈旧产物，prune 永远不清、单命令构建永远红，只能人工删**。

## 2. 代码级链路（为什么剪枝永远 0 命中）

把「0 命中」的原因走一遍代码（`backend-face.mjs` @ 453aadfe）：

1. `classify(distRel)`：`dist/world/objects/stale-a.js` → `src/world/objects/stale-a.ts`
   → `ownership.get(src)` 落空（manifest 没有这条）→ 非 `.map` → 走**面树位置兜底**
   ⇒ `ownership = 'stratix-world'`，`manifestHit = false`（`backend-face.mjs` classify 函数）。
2. `isFaceCandidate(distRel)`：剪枝候选判据是 `faceSet.has(src)`（**manifest 面归属集合**，
   world 归属 ∪ 面树内 manifest 收录文件）。unknown-src 在集合里查不到 ⇒ **非候选**，第 1 步判的
   world 只是 verify 的**拦截标签**，不进剪枝面。
3. `--verify`：`worldHits` 收 classify 判 `stratix-world` 的产物（含 unknown-src 的面树兜底命中）
   ⇒ `problems.push('产物面仍有 world 归属文件 …')` ⇒ exit 1。

⇒ 「剪枝候选 = manifest 面归属」与「verify 拦截 = world 标签（含位置兜底）」是**两条不同口径**，
   真陈旧产物恰好落在两条口径的缝隙里：该剪的不认识它，该放行的又偏偏拦它。

## 3. 二选一评审

### 3.1 方案 B：`--prune-unknown` opt-in 剪枝面

实现形态：`isFaceCandidate` 对 unknown-src（manifest 查不到、非 map、面树位置兜底判 world）在
opt-in 开关下放行进剪枝面；`--prune --verify` 串跑时由开关传入。

**驳回理由（六条）**：

1. **「unknown」不是一个归属断言，剪它就是拿推断做不可逆操作。**
   unknown-src 只说明「manifest 查不到」，推断不出「一定该删」。除真陈旧外还有至少三类落点：
   - 盘面 src **漂移未收录**（新文件还没进 manifest，gen-manifest 缺省按 server 处理）；
   - **tsc-alias / tsbuildinfo 类衍生产物**落进面树路径（非 src 直发射）；
   - 未来任何新产物形态（发射规则改了，manifest 口径没跟上）。
   这三类在 opt-in 开关下都会被**静默物理删除**——`fs.rmSync`，无回收站。删错一次的代价
   （重发整轮构建、排查「产物怎么少了」）远高于红一次的代价。
2. **把安全性寄在 opt-in 开关上 = 把安全责任移交给调用方记忆。**
   `npm run build:backend` 里的串是写死在 package.json 的 `--prune --verify`；加开关就意味着
   总有一天有人为了「让闸变绿」把开关加进串里，之后**每一次构建都在自动删 unknown 产物**。
   fail-loud 变成 fail-silent 只需要一次「顺手改串」，而 revert 它需要一次评审。
3. **双口径并存制造长期歧义。** 开关不加 = 0 剪 + 红；开关加上 = 剪 + 绿。同一个陈旧场景
   「绿不绿」取决于命令行参数而不是仓库状态 ⇒ 排查构建问题时要先问「你带没带开关」，
   语义成本长期复利。
4. **收益场景是低频尾事件。** 真陈旧只在「删除 src 的重构轮」出现；R2/R3 收口后，
   worker 场景（src 在 manifest）与孤儿 map 场景已被剪枝正确覆盖。为尾事件扩常态工具的
   攻击面，收益/成本倒挂。
5. **验证义务不对等。** B 要证明「剪了 unknown 之后构建一定绿」——但 unknown 的成因不止
   陈旧一种（见理由 1），剪完 verify 照样可能红（比如漂移未收录的盘面文件导致的
   `--check` 红），届时调试者面对的是「删了一堆文件但闸还是红」的更糟现场。
6. **verify 报错清单已经精确到位。** world=0 是硬断言，`--verify` 的输出同时给
   全量命中清单（stdout 逐文件）与问题摘要（stderr 前 10 条 + 总数）——
   「人工删哪些」不存在歧义，B 省下的人工只剩一次 `rm` 循环。

### 3.2 方案 A：文档化保守语义（本结论）

1. **语义是自洽的**：剪枝候选面 = manifest 面归属，这是一个**可复算的闭集**（与排除面同源，
   防 manifest 漂移正是本脚本的存在理由）；「manifest 之外的东西不自动动」是这个闭集语义的
   自然推论，不是缺陷。
2. **fail-loud 是特性**：真陈旧残留 = 产物树与源码树状态不一致，构建闸立刻红、红得带清单，
   比静默删掉（或静默留到打包）更早暴露问题。发版闸宁可误红一次，不可漏删一次。
3. **worker 场景已由 R2 收敛覆盖，不受本结论影响**：src 在 manifest 的面产物
   （无论 world 归属还是面树归属）本就是剪枝候选，迭代到不动点的剪枝已经清干净——
   本结论**不改变任何既有剪枝行为**，`backend-face-prune.test.ts` /
   `backend-face-orphan-map.test.ts` 全部钉子原样保持。
4. **配套改动最小**：仅在 `--verify` 的 world 命中报错文案里补一行
   「已知不可自动剪（fail-loud 是特性）：按清单人工删除；语义评审见本文档」——
   把「只能人工删」从隐性知识变成报错里的显性指引（§4）。

## 4. 运维处置（真陈旧场景 runbook）

`npm run build:backend` 报 `产物面仍有 world 归属文件 N 个` 时：

1. 对照报错清单确认命中文件是否 manifest 收录（`scripts/repo-split/manifest.json` 搜源路径）：
   - **收录** ⇒ 不该红，走剪枝语义排查（R2/R3 覆盖域，先跑 `--prune --verify` 单独复现）；
   - **未收录（unknown-src）** ⇒ 真陈旧或盘面漂移，按下面第 2 步处理。
2. 盘面漂移（src 还在但没进 manifest）⇒ 先补 manifest（`gen-manifest.mjs`）再重跑；
   真陈旧（src 已删）⇒ **人工删除报错清单里的产物文件**（含同名 `.d.ts` / `.map`），重跑构建。
3. 不带任何开关的构建语义**不因本结论改变**：红 = 设计行为。

## 5. 重评触发条件（何时该翻案到 B）

出现以下任一信号时，`--prune-unknown` 值得重开评审：

- 真陈旧清理成为**高频日常**（同一交付周期内 ≥3 次人工删陈旧产物）；
- manifest 收录流程改造导致 unknown-src 成因收敛为「只剩真陈旧一种」；
- 出现**不可人工介入**的自动化场景（如 CI 里无法 `rm` 的只读产物树）——届时 opt-in 剪枝的
  不可逆性可以由「先列清单后删除」的两段式接口兜住再评。

## 6. 本次落点清单

| 落点 | 改动 |
|---|---|
| `docs/design/dist-prune-unknown-src-semantics.md` | 本评审文档（结论 A + 理由 + runbook + 重评条件） |
| `scripts/repo-split/backend-face.mjs` | `--verify` 的 world 命中报错文案补「已知不可自动剪」指引（指向本文档）；头注释 R4 段记结论 |
| `tests/contract/backend-face-stale-unknown.test.ts` | 新增：真陈旧互 require 对的 E2E 钉子（verify 红 + 文案含指引；剪枝 0 剪不动它）+ 脚本接线钉子 |
| `reports/weak-model/task_1797747328759_23.md` | 交付自报 |
