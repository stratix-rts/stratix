# R1（725037f5）真实浏览器几何实测 —— 父会话探针

探针脚本：`probe-rows.mjs`（「已完成」首 6 行每个 role 的矩形）、`probe-failed.mjs`（四列的卡片宽度与列的 scrollWidth / clientWidth）。
环境：headless Chromium，视口 1440×2200，A/B 夹具 7751（同一份任务数据），B = R1 提交 `725037f5`。

## 看板面板

- 面板 `.panel`：left 12 / right 332 / 宽 320px；内容盒 x 25–319（字体 12px）。
- 槽位 `.hud-mission-slot`：y 201–2009（高 1808px，`overflow-y: auto`）。A 的 `scrollHeight` 63046，B 的 1808。

## B（R1）「已完成」首 4 行（`details.card.card--row > summary.row`）

| 行 | summary 宽 | status | goal | verification | time |
|---|---|---|---|---|---|
| task_1796580986174_1 | **983px**（left 31 → right 1014） | 39–82 | 86–729 | **733–916** | **920–1006** |
| task_1796579566099_19 | 983px | 39–82 | 86–729 | 733–916 | 920–1006 |
| task_1796578860268_15 | 983px | 39–82 | 86–729 | 733–916 | 920–1006 |
| task_1796578381335_12 | 983px | 39–82 | 86–729 | 733–916 | 920–1006 |

⇒ 验证与时间两段整体落在面板内容盒右边界（x=319）之外，被 `.column { overflow: hidden }` 裁掉；标题在 319 处被硬切（`goal` 自身 `scrollWidth == clientWidth`，省略号不触发）。行高 25px 是假象（flex 单行、内容溢出）。

## B（R1）四列宽度

| 列 | 卡片数 | 卡片宽（去重） | `.cards` 宽 | 列宽 | 列 scrollWidth / clientWidth |
|---|---|---|---|---|---|
| queued | 0 | — | 292 | 294 | 292 / 292 |
| running | 2 | 284 | 292 | 294 | 292 / 292 |
| completed | 150 | **985 / 867** | 292 | 294 | **989 / 292** |
| failed | 69 | **815** | 292 | 294 | **819 / 292** |

## A（master 19caefab）对照

- 「已完成」首卡：正面 282×972px，`goal` 高 840px（需求全文 1138 字全铺）；第 2–4 张卡高 5003 / 4550 / 2131px。
- 正面 `owner` 文本含 `character_…`（如「承接验枢 · character_1796573681816」）。
- 无横向溢出（`pre-wrap` 可换行）。

## 根因

`.goal` 改为 `white-space: nowrap` 后，`.cards` 的 grid 轨道为 `auto`（按 max-content 撑开）、`<details class="card">` 作为 grid item `min-width: auto`、`<summary>` 自身的 grid 轨道也是 `auto` —— 收缩链每一层都没放开；且 320px 面板里「状态 + 验证 + 时间」三个不可压缩段已超过内容盒宽度，单行放不下四件事。jsdom 测不出布局 ⇒ R1 的 96 条测试全绿也挡不住。

## 处置

R1 判**不通过**（A/B 裁决：返修）。带差异返修 R2：收缩链写死 + 紧凑行两行式 + 短标题剥行首机器标记 + 合同里的 eslint 命令修正（见 `task-231-r2.md`）。
