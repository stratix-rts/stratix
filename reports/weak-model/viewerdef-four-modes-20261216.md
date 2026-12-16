# 项目类型包 ViewerDef.open 四式路由 — worker 报告

> 单号：mission_1797314711975_25（task_1797379261474_6）
> 执行人：观澜（Harness: claude-code / MiniMax-M3.1-Flash，见 §八 自报）
> 日期：2026-12-16
> 范围：只做**查看路由层**（成果物 → 打开方式），不做视觉皮肤、不实现 withAgentChat 入口。

---

## 一、开工现场

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797379261474_6/worktree

$ git rev-parse --abbrev-ref HEAD
stratix/task_1797379261474_6

$ git rev-parse HEAD
a268bd861c4f41a2a3932aef2330937968ae4866
```

- 独立 worktree，分支 `stratix/task_1797379261474_6`；未 push、未开 PR、未 merge、未写主检出。
- 开工时工作区干净（`git status` 无改动）；收工时改动 4 个文件（见 §二）。

## 二、交付内容

| 文件 | 改动 | 说明 |
|---|---|---|
| `src/core/project-pack.ts` | +76 行（`:766`–`:840`，末行即文件尾） | 新增**四、成果路由**段：`normalizeMime` / `normalizeExt` / `claimWidth` 三个私有归一化助手 + 导出 `resolveViewer(viewers, mime?, ext?)` |
| `src/core/dev-pack.ts` | +17 / −1 行 | `DEV_VIEWERS` 补 `video-preview` 内置查看器（`:169`–`:176`）；文件头「已知口径含糊处」段改写（html 重叠已由路由层裁决） |
| `src/core/__tests__/viewer-routing.test.ts` | 新建，29 条用例 | 四式路由用例全量（四式各命中 / 双通道 / 无命中回落 / 裁决口径 / 归一化 / video-preview 内置定义 / match 双空拒收） |
| `src/core/__tests__/dev-pack.test.ts` | +12 行 | 在既有「成果查看」段**追加**一条：内置 `video-preview` 认领常见视频容器（未删改既有断言） |

### 2.1 路由函数（`src/core/project-pack.ts:803`）

```ts
export function resolveViewer(
  viewers: readonly ViewerDef[],
  mime?: string | null,
  ext?: string | null,
): ViewerDef | undefined
```

- 纯函数、无副作用、不抛、core 零依赖（HUD / Gateway 两侧都可直接 import 消费）。
- 入参归一化：mime 去 `;` 之后的参数段（`text/html; charset=utf-8` → `text/html`）、去空白、转小写；ext 去前导点、去空白、转小写（`.PNG` / ` .MOV ` 一律归一）。
- 双通道：mime 与 ext **各自独立**判断，任一命中即入候选；两个都没给 / 都没人认领 ⇒ 返回 `undefined`（**不猜、不自造第五种打开方式** —— 回落由调用侧决定）。

### 2.2 `video-preview` 内置定义（`src/core/dev-pack.ts:169`）

```ts
{
  id: 'video-preview',
  label: '视频预览',
  match: {
    ext: ['mp4', 'webm', 'mov', 'm4v', 'ogv'],
    mime: ['video/mp4', 'video/webm', 'video/quicktime', 'video/x-m4v', 'video/ogg'],
  },
  open: 'video-preview',
}
```

依据：§I 硬约束明写「图与视频 = 落进项目文件夹的文件」，而 §I.3 ① 开发包表只写到报告 / 图 / HTML / diff —— 视频原本**没有出口**，故补第四式内置查看器。`open` 取 `VIEWER_OPEN_MODES` 里的既有合法值 `'video-preview'`（四值集合一字未动）。

## 三、路由口径（多条命中怎么裁决）

三层比较，**逐层取更优者**：

1. **通道优先**：mime 通道命中 > 仅 ext 通道命中 —— mime 更精确描述内容类型。
   两个通道命中**不同** viewer 时，mime 那个胜出。
2. **窄认领优先**：同通道多条命中时，取**认领列表更短**的那条（窄的更特异）。
   一条 viewer 同时命中两通道时，宽度取两通道列表长度的**较小者**。
3. **声明序**：仍并列 ⇒ 取 `viewers` 数组里**先出现**的那条（包作者靠声明序表达优先级）。

> why 要写死口径：同一份成果可能被多条 viewer 认领 —— 开发包里 `html` 既被「报告渲染」认领、
> 又被「应用内 HTML」认领（§I.3 ① 原文 research / design 两行都写了 html）。没有裁决口径，
> 读口就只能「碰巧先遍历到谁」，同一份成果在 HUD 侧和 Gateway 侧可能开成两种样子。
> 窄认领优先**与声明序无关**（换顺序结论不变），这是选它而不是「取首个」的主要原因。

**口径落地后的实际结论**（开发包）：

| 成果 | 命中 | `open` |
|---|---|---|
| `md` / `markdown`（mime `text/markdown`） | `report-render` | `report-render` |
| `png` / `jpg` / …（mime `image/*`） | `image-preview` | `image-preview` |
| `mp4` / `webm` / `mov` / `m4v` / `ogv`（mime `video/*`） | `video-preview` | `video-preview` |
| `htm`（mime `text/html`） | `in-app-html` | `in-app-html` |
| `html`（mime `text/html`） | **窄认领的 `in-app-html`** 胜出 | `in-app-html` |

`html` 的胜负是本单**明确裁决**的一条（原 dev-pack 注释把它留给接线单）：开发包层面 `html`
无 kind 上下文，research 的 HTML 报告与 design 的设计稿 HTML 在 viewer 层不可区分；取窄认领
⇒ 统一开成「应用内 HTML」，而 markdown 报告仍走「报告渲染」。`src/core/dev-pack.ts` 文件头
的「已知口径含糊处」段已同步改写为该结论。

## 四、测试清单（实测）

新增 `src/core/__tests__/viewer-routing.test.ts` —— **29 条全过**：

- **四式各至少一条命中**（8 条）：`mime=%s / ext=%s` 逐式命中（report-render / image-preview /
  video-preview / in-app-html）；四式**只给 ext** 通道各命中一次；四式**只给 mime** 通道各命中一次；
  四式 open 取值两两不同（不塌成同一个查看器）。
- **mime / ext 双通道**（4 条）：两通道命中同一条 ⇒ 命中它；两通道命中**不同** viewer ⇒ mime 通道优先；
  只给 mime 时 ext 通道值不误命中；只给 ext 时 mime 通道值不误命中。
- **无命中回落**（4 条）：两通道都没人认领 ⇒ `undefined`；两通道都没给 ⇒ `undefined`；
  空表 ⇒ `undefined`；未命中时表本身不被改写（只读）。
- **裁决口径**（4 条）：同通道窄认领优先；窄认领优先与声明序无关（换序结论不变）；
  完全并列取声明序首个；开发包 `html` ⇒ in-app-html、`md` ⇒ report-render（口径钉死）。
- **归一化**（2 条）：mime 带 `; charset=…` 参数命中主类型；ext 带前导点 / 大小写 / 空格命中同一条。
- **video-preview 内置定义**（4 条）：内置表里有 `open === 'video-preview'` 的查看器；
  认领 mp4/webm/mov 与对应 mime；五个视频容器逐个路由到 `video-preview`；
  五个视频 mime 逐个路由到 `video-preview`；视频查看器不抢图片 / 报告成果。
- **既有纪律：match 双空被校验拒收**（3 条）：`match = { mime: [], ext: [] }` ⇒ 拒收并指明
  `viewers[0].match` / `empty_list`；`match = {}` ⇒ 同款拒收；加 video-preview 之后内置开发包
  自身过校验器仍零错误。

既有套件改动：**只追加** 1 条（`src/core/__tests__/dev-pack.test.ts`「视频有出口：内置 video-preview
查看器认领常见视频容器」）。既有断言**未删、未 skip、未放宽**。

## 五、门禁实测（本机实跑）

| 门禁 | 命令 | 结果 |
|---|---|---|
| typecheck | `npm run typecheck` | **0 错**（含 `build:task-engine` 17 文件清单写入） |
| typecheck（测试面） | `npm run typecheck:tests` | **0 错** |
| eslint（改动源码） | `npx eslint src/core/project-pack.ts src/core/dev-pack.ts --max-warnings 0` | **0 error / 0 warning**（exit 0） |
| jest 全量 | `npx jest --silent --maxWorkers=4 --testPathIgnorePatterns "/node_modules/" "/dist/" "/tests/texture-management/" "mcp/__tests__/character-edit" "sandbox-whitelist"` | **833 套件过 / 1 套件 skip（834 总）；13033 用例过 / 19 skip / 0 挂**；耗时 139.5s |

（eslint 未列 `__tests__/` 路径 —— 仓库 `.eslintrc.cjs` 的 `ignorePatterns` 整体排除测试文件，
列进去会被判 "File ignored" warning；测试面的正确性由 `typecheck:tests` + jest 把关。）

## 六、后置项（本单明确不做）

- **`withAgentChat` 对话入口**：本单**不实现**。`ViewerDef.withAgentChat` 接口字段保持**可选**、
  一字未动；`readViewers` 里 `withAgentChat` 缺失时不写该键（既有行为）。
  教学包的「老师 agent 对话入口」是**接线单**的事（需 HUD 侧入口 + Gateway 侧会话面），
  路由层只负责把成果路由到查看器，不负责拉起对话。
- **视觉皮肤**：不做（§十六/十七/十八 定案的「皮肤不跟、信息架构平移」是渲染层的事）。
- **接线**：本单**不接线** —— `resolveViewer` 是纯函数，HUD / Gateway 两侧何时调用、命中不到时
  怎么回落（下载 / 外部打开）由接线单裁决。

## 七、范围外发现（如实记录，不扩面）

1. **派单引用的权威文档章节号与仓库现状不符**：派单说
   `reports/design/task-214/concepts/OWNER-REVIEW-2026-12-14.md` 的「§十六/十七/十八 为视觉参考定案」，
   但仓库内**已提交版本只有 §一 … §十五**（`grep -n "^## "` 实测：最后一节是「十五、追加定案（owner
   2026-12-14 20:42）」，文件共 168 行）。**§十六/十七/十八 不存在于仓库**。本单因此**没有**
   视觉参考可依 —— 所幸本单只做路由层、不做视觉皮肤，该缺失不影响交付；但若后续有单依赖那三节，
   需要先确认它们是否落在别的分支 / 未合并文档里。
2. **§I.3 ① 开发包表里没有视频行**：视频的「怎么看」在原文里是空白（不是「—」，release 行才是「—」）。
   本单按 §I 硬约束「图与视频 = 落进项目文件夹的文件」补了内置 `video-preview`，属**新增内置数据**，
   不是对原文表格的改写；已在本单报告 §二 与代码注释里写明依据。
3. **`html` 的 report-render / in-app-html 重叠是原文直接后果**（§I.3 ① research 与 design 两行都写 html），
   本单在**路由层**裁决为「窄认领优先 ⇒ in-app-html」，但**没有改 `DEV_VIEWERS` 里任何既有 match**
   （既有数据一字未动），仅改文件头注释说明结论。若 owner 更希望 `html` 走「报告渲染」，
   改路由口径的「窄认领优先」为「声明序优先」即可，测试里已把该结论钉死、随口径一起改。
4. **release 的变更集仍无出口**：§I.3 ① release 行原文「怎么看」为「—」，本包按纪律**不猜、不给 viewer**
   （既有 dev-pack 用例钉死 `changeset` / `application/changeset` 不得出现）。变更集的查看方式
   仍是未决项，不在本单范围。

## 八、自报：实际使用的模型与通道

- **模型名**：`MiniMax-M3.1-Flash`（会话内 `ANTHROPIC_MODEL=MiniMax-M3.1-Flash`，
  `ANTHROPIC_DEFAULT_SONNET_MODEL` / `ANTHROPIC_DEFAULT_FABLE_MODEL` 同值）
- **通道**：`ANTHROPIC_BASE_URL=https://api.minimaxi.com/anthropic` —— **MiniMax 直连 Anthropic 兼容端点**，
  Harness 为 **claude-code**（`CLAUDE_CODE_SESSION_ID` 有值，`CLAUDE_CODE_CHILD_SESSION=1`）
- 说明：派单抬头写的是「观澜/minimax」，与本次实际 Harness 模型一致；**以会话 `ANTHROPIC_MODEL` 为准**，
  不是 claude 家族模型，本单全部产出（实现 / 测试 / 报告）均由上述模型写出。
- 未使用任何 subagent；未查看其他实验组答案；未改全局配置。

## 九、steer 指令声明

**本单全程未收到过任何 steer 指令**（开工到收工无 steer 事件、无中途改向、无范围追加）。
本报告 §七「范围外发现」为自查所得，非 steer 触发。

---

### 附：改动全量清单（`git diff --stat` + 新文件）

```
 src/core/__tests__/dev-pack.test.ts | 12 ++++++
 src/core/dev-pack.ts                | 18 ++++++++++++-
 src/core/project-pack.ts            | 76 +++++++++++++++++++++++++++++++++++++
 3 files changed, 104 insertions(+), 2 deletions(-)
 src/core/__tests__/viewer-routing.test.ts   （新建，29 条用例）
```
