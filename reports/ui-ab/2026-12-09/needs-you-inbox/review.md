# 父会话复核记录 · 「需要你」收件箱 HUD（mission_1796770596007_7 的 S3b）

评审对象：编组任务 `mission_1796770596007_7`（P0）的界面切片 —— S3b-1（组件本体，#189）、S3b-2（挂进主屏 + HTTP 读口接线）、S3b-3（真浏览器几何返修）、S3b-4（看图后的视觉收口）、S3b-5（窗口截断提示上移）。
判据：编组任务验收原文「S3 只读收件组件过 A/B 拼图评审。不动状态机、不新增状态词」；约束「不改既有 panels/screens」「since 只取实体已有时间戳，没有就标 ageUnknown，不编造」；设计稿 `/home/hotjp/.openclaw/workspace/research/designs-2026-12-09/E-needs-you-inbox.md`。

## 1. 设计定稿与取舍

设计由强视觉模型 MiniMax-M4 出方案（`/tmp/s3-design/m4-proposal.out`，基于四张主屏现状截图），父会话裁决：

| 议题 | 定稿 | 理由 |
|---|---|---|
| 放哪 | 右栏披露条：「态势」左边一颗「需要你 · N」芯片；面板槽位在披露条正下方、流内 | M4 的两个候选是「左栏看板下方的尾卡」与「顶栏药丸 + 右栏下拉」，它自己也标了前者会随相机平移被单位标记压住、后者是「通知」的形状。父会话改放右栏披露条：顶栏 owner 已拍板「只留会话」（2026-12-07 21:53）；左栏在真实数据下（17 角色、100 条任务窗口）是会滚的，尾卡落到折叠线以下；右栏披露条是既有的「状态类入口」模式（态势就在那） |
| 进不进画布 | 不进 | 面板 x ≥ 右栏左缘，宽屏实测 x 1068–1428，画布列 x 332–1066 |
| 打开方式 | 默认收起、绝不自动展开、点芯片才开 | 不打断（镜头 3 / 5） |
| 收件箱打开时 | 态势总览让位（同列放不下两个都展开），关掉就回来；不动态势自己的开关状态 | 1440×900 右栏可用高度 696px：披露条 28.5 + 会话 257 + 日志 52 之后只剩 327px 给「态势 + 收件箱」；按比例缩成 151 / 175 两边都没法读 |
| 窄屏被小地图盖 | 面板打开时按小地图上沿封顶（留不出 160px 可用高度就不封） | 640×1200 小地图是固定浮层，压住面板底部 83px |
| 时间 | `ageUnknown` 只写「不知道等了多久」，不含任何数字 | 诚实镜头 |
| 数据源读不到 | 不显示成 0：`?` / 「读不到：…（原因）」/「所以这里的 0 不代表没有事等你」 | 诚实镜头 |
| 「不改既有 panels/screens」 | 既有面板与屏位的行为 / 布局 / 样式规则一条不改；只做加法：模板两行、样式里只作用于新 class 的规则、挂载一段、选项接口一个可选字段、组合根一个端口 | 组件不挂上去就无法被评审；加法与否用真浏览器逐区域量（见 §3） |

看图通道：MiniMax-M4（`minimax/MiniMax-M4`，经 mcode CLI，只问像素）。Kimi K3.1 Pro 周上限已到（429），**「多家同题」没有做到，只有 M4 一家**；父会话模型没有图像输入，一侧证据是真浏览器读数、像素统计与 `getComputedStyle`。

## 2. 怎么验的

- 真 A/B：A = `git archive origin/master`（没有收件箱），B = 候选分支；同一套夹具（17 个在档角色 + 一份固定的收件箱数据，`ab-fixture-ny.mjs` 多了 `GET /api/needs-you` 与 `POST /__ab/needs-you` 换态），两档视口，真鼠标点芯片、点完不滚动；读数在 `before-geometry.json` / `after-geometry.json`，脚本 `ab-ny-run.sh` / `ab-ny-capture.mjs`。
- 给看图模型的截图一律 2×：1× 截图里 10–12px 小字的峰值亮度只有名义色的三分之一，M4 在 1× 上把整条右栏报成「对比度不足」（实测标题 `rgb(230,233,239)`、计数 `rgb(110,168,255)`、整条链 `opacity = 1`）—— 那是截图的伪读，不是界面的缺陷。

## 3. 几何读数（CSS px；夹具：17 个在档角色）

| 读数 | A 修前 | S3b-2 | S3b-3 + S3b-4（终版） |
|---|---|---|---|
| 披露条高度（两档视口） | 26.8 | **28.5**（芯片里的计数徽标把行盒从 16.8 撑到 18.5） | **26.8** |
| 收起态各区域（左栏 / Agent 卡 / 任务看板 / 右栏 / 披露条 / 态势槽位 / 会话 / 日志 / 小地图 / 底栏） | — | 披露条 +1.7，其下整体下移 1.7 | **逐项相同**（`after.zones === before.zones`；M4 对 2× 截图做像素差：只有芯片本身与一处数据计数不同） |
| 芯片 | 无 | 85.6 × 28.5 | 89.2 × 26.8（与同排 `strat-button` 同高） |
| 1440×900 打开：面板槽位高 | — | **151.3**（态势 175.3） | **340.2**（态势让位：`display: none`；收起后回到 340.2） |
| 640×1200 打开：面板底边 vs 小地图上沿 1042 | — | 1101.2（**被盖 59px**） | 1033.4（**在上沿之上 8.6px**） |
| 「态势」按钮中心命中（打开 / 收起） | `strat-button` | `strat-button` | `strat-button` |
| 收起后各区域 == 收起态 | — | 是 | 是 |
| 空态 / 降级空态 / 读不到：芯片 | — | `0` / `0` / `?` | `0` / `0` / `?` |

## 4. 强模型看图（MiniMax-M4 原话摘录）

**S3b-2（1×，1440×900 打开态）** —— 用来定返修方向：
> List scroll area is y≈158–243 ≈ **85px**. Row pitch is 46px, so it shows **1 full row + a second row sliced off** … Needs ~4–5 rows of height.

**S3b-3（2×，1440×900 收起态 A|B）**：
> Chip box x≈1273–1356, y≈53–81; `态势` button x≈1361–1430, y≈53–78. Same row, vertically aligned, ~5px gap — **no overlap**.

**S3b-3（2×，640×1200 打开态）**：
> 6 full rows, none cut at the bottom. … No truncated, ellipsized or overlapping text anywhere.

**S3b-4（2×，1440×900 收起态 A|B，像素差）**：
> A pixel diff of LEFT vs RIGHT at a 768px offset (the two halves register exactly) returns only two differing regions: … the new chip itself, inserted into previously empty space left of the button … The 态势 button, the panel borders … and 系统状态 rows are pixel-identical. **The row height and the panel below did not change at all.**
> Consistent: same height, same corner radius (~8px), same 2px border width, symmetric padding … No rendering defect.

**S3b-4（2×，640×1200 打开态）**：
> 6 个完整行全部可见 … 第 6 行底边在 y≈702，其下是页脚说明行（y≈720），面板底边 y≈748，小地图上沿 y≈765（间距约 17px ≈ 8 CSS px）… **没有任何一行被底边切掉**。行内没有任何标题被截断或与右侧 meta、详情 按钮重叠 … 层级清楚。
> 计数与列表不一致的可见提示缺失：标题写 `80 项`，但面板内只渲染 6 行 … 看不出可以继续滚动。 ⇒ **S3b-5**：`显示 N / 共 M 项` 从脚注上移到列表上方。

**S3b-4（2×，1440×900 打开态，第一行详情展开）**：
> Nothing loses meaning. Header line and kind-count line are both fully readable … Row 3's title wraps to 2 lines but stays intact. … Hierarchy — Clear.

**S3b-4（2×，读不到 vs 没读到任何等待项）**：
> LEFT … Chip symbol: `?` … Title (red): `读不到：needs-you host not attached` … It never claims "nothing to do".
> RIGHT … Chip symbol: `0` — a real digit zero … the body explicitly disclaims the zero … `所以这里的 0 不代表没有事等你`.

**S3b-5（2×，640×1200 打开态，终版）**：
> 1. `80 项 · 最久 等了 1 天 22 小时` 2. `任务待批准 2 · 编组待确认 76 · 需求门没过 1 · 自循环等确认 1` 3. `显示 6 / 共 80 项` — **fully visible without scrolling**, sitting between the kind-count line and the first row … 6 full rows are visible … the 6th row … is complete. … the panel's bottom edge closes above the `小地图` box.

被采纳的看图意见（都已返修并复量）：列表可视区过短（S3b-3）、芯片比同排按钮高 1.7px（S3b-3）、窄屏面板被小地图盖住（S3b-3 / S3b-4）、芯片与 `strat-button` 不同族（S3b-4）、类型标签三种形状像漏写圆角（S3b-4）、窄面板标题全被省略号截断（S3b-4）、截断提示在折叠线以下（S3b-5）。
没有采纳的：1× 截图上的「对比度不足」（见 §2）；「态势」按钮上的红色数字徽标压住按钮右上角 —— 那是既有 `.hud-notice-badge` 的既有设计，本单不动。

## 5. UI-LENSES

| 镜头 | 结论 |
|---|---|
| 1 本质体验 | 过：小队的吞吐被人卡住时，这是唯一一块说「有几件事在等你」的地方；它数的是「等人」的门，不是任务数，与任务看板互补。 |
| 2 玩具 | 不适用。 |
| 3 好奇与惊喜 | 过：默认收起、绝不自动展开、没有弹窗 / toast / 动效 / 声音；打开永远是人点的那一下。 |
| 4 可见进步 | 过，有边界：等待时长与「最久」让阻塞的年龄可见；**没有**「今天清掉几件」这类计数 —— 数据里没有历史，编一个就是假数据。 |
| 5 心流 | 过：渐进披露（数量 → 阻塞类型 → 标题 → 等了多久 → 详情与处理它的工具名）；列表在面板内滚动，窄屏不压小地图。 |
| 6 控制感 | 过，有边界：组件的依赖面里没有 `dispatch`，点任何按钮都不会发命令；`action` 只是文字。限制：只读意味着没有「已读 / 稍后处理」，一条待办要等服务器那边清掉才消失 —— 这是有意的，不做假的「忽略」。 |
| 7 有意义的选择 | 过：按等待时长排序让「先处理哪个」成为真实的取舍；`action` 说出该去哪处理。 |
| 8 诚实 | 过：`不知道等了多久` 不含数字；读不到的数据源不显示成 0；空态分「没有事等你」与「没读到任何等待项」；出错时芯片是 `?`、不出数字；`counts` 与窗口条数不一致时明说 `显示 N / 共 M 项`。 |
| 反模式 | 无。 |

## 6. 代码与测试复核（集成树 = S3b-1…S3b-5 + `origin/master` `e0dbebdb`）

- `npm run typecheck` / `typecheck:app` / `typecheck:tests`：3 × 0。
- 收件箱相关六份用例 + `main-screen.test.ts` + `src/architecture`：10 套 / 234 条全过。
- eslint（四份 `screens/` 文件 + 组件 + 端口 + `main-entry.ts`）：0 问题。
- 全量 `npx jest --maxWorkers=8`：545 套通过 / 8987 条通过 / **0 失败**。
- `git diff --check origin/master HEAD`：干净。
- 架构铁律（core 契约名全仓唯一、hud 不 import world）通过；组件依赖面只有 `read` / `subscribe` / `measure`，没有 `dispatch`。
- 窗口截断提示的位置（终版真浏览器读数）：1440×900 在 y 153.6–169（槽位 90.8–431）、640×1200 在 y 788.2–803.6（槽位 725.4–1033.4），都在列表上方、折叠线之上。

## 7. 这一轮的做法教训

- 「不改既有 panels/screens」要用真浏览器逐区域量出来，而不是看 diff 里有没有碰 `screens/`：加法挂载也会重排 —— 第一版收起态就让整条右栏下移了 1.7px。
- 右栏是 flex 列（态势槽位 `flex: 1 1 auto`、会话 / 日志槽位 `flex: 0 0 auto; max-height: 45%`），往里加一块面板之前先算谁让位。
- 给看图模型的截图用 2×，并拿 `getComputedStyle` 核它的对比度说法。
- 强模型看图提的是方向（「列表可视区只有一行」「像另一个组件家族」），具体的数值与规则要自己量。
