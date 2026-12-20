# worktree 缺全量 dist 夹具去噪：方案取舍（task_1797747334521_25）

> 派单题面：**worktree 缺全量 dist 夹具去噪：套件恒 2 红修复**（mission_1797746939177_19）。
> 交付自报见 [reports/weak-model/task_1797747334521_25.md](../weak-model/task_1797747334521_25.md)。
> 改动面：单文件 `src/app/__tests__/task-engine-package-dir.test.ts`（套件夹具依赖分层 + 显式 skip 自检）。

## 开工现场（合同要求：开工时在该工作区实跑的输出）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797747334521_25/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797747334521_25
$ git rev-parse --short HEAD
453aadfe
```

---

## 1. 现象与根因（基线实测）

被测套件：`src/app/__tests__/task-engine-package-dir.test.ts`（#226 装包形态定位链，6 例）。

任务工作区（worktree）默认只做**部分构建**（`build:task-engine` / `build:contracts`），
**没有全量后端 `dist/`**。而本套件的夹具复刻「装包形态」，需要编译后的
`dist/stratix-gateway/index.js` ⇒ worktree 里恒 2 红。基线实测（本 worktree，无 dist）：

```
Tests:       2 failed, 4 passed, 6 total
✕ 装包布局：dist/stratix-gateway 的模块目录上溯定位到 packages/task-engine
✕ #226 集成：装包布局起真 gateway ⇒ /health 的 build.taskEngine 不再 package-unresolved
```

两条红同源：`beforeAll` 在 `dist/stratix-gateway/index.js` 缺失时**整段早退**
（`layoutRoot` 留 null），两条用例随后各自 `throw new Error('缺 dist（先 npm run build）
—— 集成夹具没有建起来')`。噪音成本：每次复核都得回主检出对照才能排除 ⇒ 每单 2 例人工归因。

顺带查出的**第三种同族噪音**（本轮一并收掉）：本机 `/home` 是**只读** btrfs 快照
（`findmnt -T /home/hotjp/Work/stratix` → `ro`），而夹具必须写在检出内（外部依赖经祖先目录的
`node_modules` 解析）⇒ 只读检出里本套件**改前就是整suite红**（实测 6 failed，错误为
`EROFS: mkdtemp .../.tmp-repro/jest-226/layout-*`）。也就是说「环境缺料」在这套件里有三种
形态：缺 dist、检出不可写、两者都缺 —— 过去一律表现为「红」。

## 2. 方案选择

派单给了两个可组合的方案：

| 方案 | 做法 | 本轮取舍 |
|---|---|---|
| **(a) 套件加 dist 缺失自检** | 缺夹具时 skip 且显式标注「环境未备」（标注可 grep） | **采纳**，并扩成「夹具依赖分层」 |
| **(b) 工作区装配时预热全量 dist 夹具** | 在 `task-workspace-lifecycle*` 装配流程里补预热步骤 | **本轮不实现**，理由见 §5 |

只做 (a) 的最小版（把两条 `throw` 换成 `it.skip`）会把「装包布局」那条**纯函数断言**
也一起 skip 掉 —— 那是本套件唯一一条能在任何检出都跑的断言，等于白丢覆盖。
所以 (a) 的落地形态是**夹具依赖分层**：

- **① 纯函数组**：被测定位器 `resolveTaskEnginePackageDirFromModuleDir` 只吃两样东西 ——
  「模块目录 ↔ 包目录的相对深度」+ 内部包 `package.json` 的 `name` 字段。两者都是
  **tracked 文件**，任何检出都在 ⇒ 把这组的装包夹具从「整棵 `dist/` 复制（15M）」降级成
  **零构建产物的几何夹具**（只摆目录骨架 + `package.json`），并放 `os.tmpdir()`
  （纯函数不需要 `node_modules` 祖先链，就不该被检出可写性绑架）。
- **② 集成组**：要真起 `node <layout>/stratix/dist/stratify-gateway/index.js` 子进程 ⇒
  真的需要编译产物，且夹具必须落在检出内。这组在夹具缺席时**显式 skip**（标题带标注），
  不报假红；夹具一旦就位自动真跑。

## 3. 落地形态：三条环境轴各自独立降级

| 轴 | 探测方式（模块求值期，同步） | 降级行为 |
|---|---|---|
| 全量 `dist/` 在位？ | `existsSync(dist/stratify-gateway/index.js)` | 否 ⇒ ② 组 skip |
| 检出内夹具目录可写？ | `mkdirSync(.tmp-repro/jest-226)` 试写 | 否 ⇒ ② 组 skip |
| ① 组几何夹具 | `os.tmpdir()` + `packages/task-engine/package.json` | 恒可建 ⇒ **① 组永远真跑** |

> why 探测必须在**模块求值期**而不是 `beforeAll`：jest 的用例注册发生在 `beforeAll`
> **之前** —— 等 `beforeAll` 里才知道夹具行不行，用例早就注册成「真跑」了。
> 这是本轮实现里最容易踩空的一处（已写进代码注释）。

**skip 的判定是「夹具实际在不在位」，不是「环境缺不缺」**：夹具就位 ⇒ 真跑并照常断言；
所以工作区里跑一次 `npm run build:backend` 之后，同一套件自动回到 6/6（实测见 §6 形态 A）。

## 4. skip 标注怎么 grep

标注字符串（`DIST_FIXTURE_ABSENT_NOTE`）：

```
【环境未备：worktree 缺全量 dist 夹具 / 检出不可写（未跑 npm run build:backend）】
```

- **落在用例标题里**（不是 `console.warn`）：`npx jest --silent` 会吞掉 console 输出，
  标题是唯一稳定可 grep 的通道。
- grep 口径（标题与源码同一串字样）：

```bash
grep -rn '环境未备：worktree 缺全量 dist 夹具' src reports
```

- 在 jest 输出里长这样（复核者一眼分清「环境未备」与「真回归」）：

```
○ skipped node <layout>/stratix/dist/stratify-gateway/index.js ⇒ status=source-missing / fresh=null 【环境未备：worktree 缺全量 dist 夹具 / 检出不可写（未跑 npm run build:backend）】
```

- 另加一条**自检断言**钉住标注的可 grep 性（标注里必须含 `worktree` 与 `夹具` 字样），
  防止日后有人把标注改到不可 grep ⇒ 守住「别把环境未备误判成回归」这条契约。

## 5. 预热（方案 b）对 worktree 创建时长的影响 —— 实测与取舍

**实测成本**（本 worktree，`npm ci --ignore-scripts` 后的冷 `node_modules`）：

```
$ time npm run build:backend
real    0m14.768s      user 0m26.120s      sys 0m1.631s
```

产物体积：`dist/` 15M + `packages/task-engine/dist` 1.4M + `packages/contracts/dist` 988K。

**结论：本轮不实现 (b)**，理由三条：

1. **它挂在派单热路径上**。工作区装配是每次派单都会走的流程，往里塞一次 15s 的
   `tsc` 全量编译，等于把每单创建成本抬高 15s（还要叠在别的 agent 的活儿上）——
   与 `docs/PERFORMANCE_GUIDELINES.md` 的「不许阻塞主线程 / 资源要收敛」口径相悖。
2. **它依赖工作区的 `node_modules` 在位**，而工作区恰恰可能没有（本 worktree 开工时
   `node_modules` 就不存在，是本单自己 `npm ci` 补上的）。预热在这种工作区里会**静默失败**，
   退化成「偶尔有夹具、偶尔没有」的薛定谔状态 —— 比「恒定 skip + 恒定标注」更难归因。
3. **它动的是生命周期状态机**（registry / ledger / 租约 / 状态迁移）。派单明确要求
   「不破坏现有生命周期语义」，为一条测试夹具去改状态机，风险收益不成比例。

**给复核者 / agent 的按需口径**（比预热更可控，且零常驻成本）：想让 ② 组真跑，就在该
工作区里跑一次 `npm run build:backend`（~15s），同一套件随即 6/6 全绿 —— 无需任何生命周期改动。

## 6. 证据

三种形态在同一 worktree、同一份代码上实测（`npx jest src/app/__tests__/task-engine-package-dir.test.ts`）：

| 形态 | 环境 | 结果 |
|---|---|---|
| **A** | `dist/` 在位（跑过 `npm run build:backend`）+ 检出可写 | `Tests: 6 passed, 6 total` ✅ |
| **B** | 无 `dist/`（worktree 默认态） | `Tests: 1 skipped, 5 passed, 6 total` ✅ 0 红 |
| **C** | `dist/` 在位 + 检出内夹具目录不可写 | `Tests: 1 skipped, 5 passed, 6 total` ✅ 0 红 |

形态 A 即**「主检出对照」的等价口径**：本机主检出 `/home/hotjp/Work/stratix` 是**只读快照**
（`findmnt` → `/home … ro`），跑不了任何需要写检出内的夹具（改前实测：6 failed，`EROFS`），
所以「同一份代码 + 全量 dist 齐 + 检出可写」的对照在本 worktree 取，即形态 A 的 6/6。
形态 C 用同一份 guard 代码覆盖「只读检出」的降级路径。

配套门禁：

| 门禁 | 命令 | 结果 |
|---|---|---|
| 定向套件 | `npx jest src/app/__tests__/task-engine-package-dir.test.ts` | 形态 A 6/6；形态 B、C 各 1 skip + 5 pass |
| 类型（后端构建口径） | `npx tsc -p tsconfig.build-backend.json --noEmit` | `exit=0`，0 错误 |
| 类型（含本文件的口径） | `npm run typecheck:tests` | 本文件 **0 报错**；仓内存量 196 报错全在 `src/world/**` / `src/app/dev/**` / `src/hud/lib/markdown.ts`，根因是 `phaser` / `marked` **未在根 `package.json` 声明**（主检出的 `node_modules` 里有历史遗留的 `phaser`，新 `npm ci` 没有）⇒ 与本单无关的**基线安装缺口** |
| 邻近套件 | `npx jest src/app/__tests__/task-engine-package-dir.test.ts src/stratix-gateway/service/__tests__/task-engine-build-evidence.test.ts src/architecture/__tests__/repo-ignore-rules.test.ts src/architecture/__tests__/task-engine-boundary.test.ts` | 4 suite / 26 例全绿 |
| 架构铁律 | `npx jest src/architecture/__tests__/architecture-laws.test.ts`（`NODE_OPTIONS=--max-old-space-size=6144`） | 14/14 全绿（默认 1GB worker 堆会 OOM，是本仓已知的 jest worker 堆上限坑，非真失败） |
| lint | — | 本文件在 `__tests__/` 下，被 `.eslintrc.cjs` 的 `ignorePatterns` 排除 ⇒ 不进 eslint 门禁；本单未动任何被 lint 的文件 |

## 7. 为什么这不掩盖真回归

- ① 组的断言**一条没少**（6 条里 5 条始终真跑），且断言的语义没变：被测定位器仍对
  「装包形态」的目录骨架与真 `package.json` 求值，只是夹具不再需要 15M 编译产物。
- ② 组的「真跑 vs skip」由**夹具实际在不在位**决定，不是由环境标签决定 ⇒ 工作区补一次
  构建就自动回到全断言，回归照样会被抓住。
- skip 标题带**可 grep 的「环境未备」标注**，且标注本身有自检断言 ⇒ 复核者能一眼分开
  「环境未备」与「真红」，不会静默放行真回归。
- 真装包形态的**深层回归**（布局漂移）仍由 ② 组兜底：它的夹具是从真 `dist/` 与真
  `packages/*/dist` 复刻出来的，布局一变就红。

## 8. 遗留与后续

- **主检出是只读快照**这件事本身值得单独立票（它让「主检出对照」这条验收口径在本机
  无法字面执行，也让任何需要写检出内的夹具在主检出都跑不了）；本单只在报告里如实标注，
  未改任何环境（无权限也不该由本单动）。
- 若日后决定上 (b) 预热：本报告 §5 给了实测成本（15s / 15M）与三条否决理由，可直接接着评估；
  届时建议做成**工作区显式请求**（而非默认动作），避免把 15s 压到派单热路径上。
- `src/app/__tests__/browser-node-build-gate.test.ts` 是另一个会自建产物的套件，本单未动；
  若后续也要去噪，走同一套「夹具依赖分层 + 显式标注」口径即可。
