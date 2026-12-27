# 发版验收 · 会话面板下掉示例会话在新版实例真机实跑（mission_1796731602900_1）

- 角色：筑衡（openclaw 通道）· 模型标识：`newapi/glm-5.4`（取自运行时上下文 Current model identity）
- 时间：`2026-12-08T12:48:38Z` 开工 → `2026-12-08T12:56:04Z` 最后一次读数（UTC）
- 运行时：`node -v` = v23.11.1 · `npm -v` = 10.9.2（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`）
- 工作区：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796734080236_1/worktree`，分支 `autopilot/release-47658ab8-verify-session-panel`，HEAD `47658ab8` = `origin/master`（开工时 `git status --short` 为空）
- 被测：API `http://127.0.0.1:7724` · 网页 `http://127.0.0.1:7723` · playwright（取自主检出 `package.json`）+ `/usr/bin/chromium` headless
- 轮数：发版验收第 1 轮，无返修；一次通过率：待父会话复核

## 结论（三态）

| # | 项 | 结论 | 依据 |
|---|---|---|---|
| 1 | 服务版本 | PASS | `health.commit` = `47658ab899d81957db9227c7ca6333fef8c011d1` |
| 2 | 工具面 | PASS | 31 个工具，含 `stratix_task_result` / `stratix_driver_claim` / `stratix_mission_ready` |
| 3-① | 进主屏 | PASS（带偏差 2） | 两个视口加载后直接是主屏，没点「进入项目」 |
| 3-② | `button[data-action="demo-session"]` 为 null | PASS | 两个视口都是 null |
| 3-② | shadowRoot 全文不含「示例会话」 | **FAIL（字面）· 归因数据** | 命中 1 处，是真实会话行标题，不是 chip；留父会话裁决（偏差 1） |
| 3-③ | 横向不溢出（1440 / 640） | PASS | 宿主与 `.panel` 的 scrollWidth = clientWidth |
| 3-④ | 历史抽屉读数 | 只记录事实 | 见「抽屉可视区读数」 |
| 3-⑤ | 命令面板搜「示例」无「示例会话」条目 | PASS | 结果 0 条 |
| 3-⑥ | 还原 | 不适用 | 初始就是展开态，无需收回 |
| 全程 | `pageerror` | PASS | 两轮各 0 条 |

派单点名的四类「已合并但实例没有」迹象（health.commit 不对 / 示例会话 chip 还在 / 命令面板还有条目 / 面板横向溢出）**均未出现**。

## 逐条真实输出

### 1. 服务版本（`2026-12-08T12:48:38Z`）

```
$ curl -s http://127.0.0.1:7724/health
{"status":"ok","timestamp":1796734118715,"mode":"standalone","services":{"http":"running","websocket":"running","dataStore":"initialized","sqlite":"initialized"},"commit":"47658ab899d81957db9227c7ca6333fef8c011d1","startedAt":1796734061338,"build":{"taskEngine":{"packageName":"@stratix-rts/task-engine","status":"fresh","fresh":true,...}}}
```

`commit` 与 master 逐字一致，判 PASS。

### 2. 工具面

```
$ STRATIX_MCP_URL=http://127.0.0.1:7724/mcp python3 /home/hotjp/Work/stratix-docs/scripts/stratix-dispatch.py status
# MCP: http://127.0.0.1:7724/mcp
可用工具: stratix_world_snapshot, stratix_driver_status, stratix_driver_claim, stratix_task_assign, stratix_task_status, stratix_task_result, stratix_task_list, stratix_task_wait, stratix_task_cancel, stratix_mission_create, stratix_mission_decompose, stratix_mission_status, stratix_mission_checkpoint, stratix_mission_confirm, stratix_mission_cancel, stratix_mission_complete, stratix_chat_send, stratix_mission_ready, stratix_copilot_status, stratix_registry, stratix_session_list, stratix_session_get, stratix_session_interrupt, stratix_session_resume, stratix_session_fork, stratix_character_create, stratix_character_delete, stratix_character_edit, stratix_context_get, stratix_context_append, stratix_context_compact
[{"instance_id":"wsp_sandbox","driver":"external:xunji","updated_at":1796504337400,"external":true}]
```

退出码 0；`stratix_task_result` / `stratix_driver_claim` / `stratix_mission_ready` 三个都在，判 PASS。

### 3-① 打开 `http://127.0.0.1:7723/`

| 读数 | 1440×900 | 640×1200 |
|---|---|---|
| `document.title` | Stratix · 指挥台 | Stratix · 指挥台 |
| `document.querySelector('strat-session-panel') !== null` | true | true |
| `document.querySelector('#battlefield canvas') !== null` | true | true |
| 左上角按钮 | 「Stratix / 返回全局」（`data-role="return-atlas"`） | 同左 |
| 加载耗时 | 3482 ms | 3437 ms |

判据两条都满足，判 PASS。**但首屏不是全局地图**：两个视口加上之后 3 次探针打开，页面加载后直接是主屏，「进入项目」这一步没走到（见偏差 2）。

### 3-② `strat-session-panel` 的 shadowRoot（初始态，两个视口读数一致）

```
button[data-action="demo-session"]         → null
shadowRoot.textContent.includes('示例会话') → true      ← 字面不满足，见偏差 1
document.querySelector('strat-demo-session') → null
host.hasAttribute('collapsed')              → false（初始是展开态）
button[data-action="collapse"].textContent  → 收起
标题栏 .head 里的按钮清单                   → [{"text":"收起","action":"collapse","cls":"chip"}]
.title                                      → 会话
[data-role="summary"]                       → 200 / 200 条 · 2 进行中
筛选 chip                                   → 全部(按下) / 聊天 / 互聊 / 任务 / 编队 / 连接
```

标题栏 chip 文字清单只有一项：**收起**。没有示例会话 chip。

### 3-③ 展开态量宽与行数

初始未收起，「点 collapse 展开」未触发。

| 读数 | 1440×900 | 640×1200 |
|---|---|---|
| 宿主 `scrollWidth` / `clientWidth` | 360 / 360 | 640 / 640 |
| `.panel` `scrollWidth` / `clientWidth` | 358 / 358 | 638 / 638 |
| `.body` / `[data-role="body-main"]` / `.rows` | 334 / 334 / 334 | 614 / 614 / 614 |
| 会话行数 `[data-role="row"]` | 200 | 200 |
| 宿主 rect（left–right × top–bottom） | 1068–1428 × 90.8–402.8 | 0–640 × 682.4–994.4 |

两组都相等，判 PASS。

### 3-⑤ 命令面板（两个视口读数一致）

- `Control+K` 后：面板 `open` = true，焦点在搜索框。
- 空查询全量 18 条：新建任务 / 确认任务 / 停止任务 / 派发任务 / 清空任务草稿 / 打开角色 / 新建角色 / 打开聊天 / 打开设置 / 打开态势屏 / 打开日志抽屉 / 回放今天 / 取消选择 / 切换到现代风 / 切换到像素风 / 切换皮肤 / 命令帮助 / 快捷键帮助。标题含「示例」的：0 条。
- 输入「示例」后：`query` = 示例，结果 **0 条**，空态文案「没有匹配的命令」。含「示例会话」的条目：无。
- `Escape` 后：`open` = false。

判 PASS。

### 3-⑥ 还原

初始 `collapsed` = false（展开态），按条款无需收回；未做任何点击。

### `pageerror`

- 1440×900 全程：`pageerror` 0 条；`console.error` 1 条 —— `Failed to load resource: the server responded with a status of 404 (Not Found)`，当时没挂 response 监听，**URL 未取到**。之后带 response 监听的探针在两个视口都没再出现 ≥400 响应。
- 640×1200 全程：`pageerror` 0 条，`console.error` 0 条。

## 偏差

### 偏差 1 · 「shadowRoot 全文不得含示例会话」字面不满足（归因数据，不是示例入口残留）

- **实测**：`shadowRoot.textContent` 与 `innerHTML` 都含「示例会话」。
- **命中在哪**：逐元素查「自身文本节点或自身属性含该串」，两个视口都**恰好 1 个元素**：

  ```
  tag=span  class=row-title  data-action=null  data-role=null
  title="任务执行：会话面板：下掉示例会话 + …"   可见   rect top–bottom = 567–587（1440）/ 1159–1179（640）
  ```

  这是列表里一条真实任务会话的标题 —— 本编组任务自己叫「会话面板：下掉示例会话…」，它派出的 task_run 会话标题里就带这串字。
- **按钮类元素**（`button` / `[data-action]` / `.chip`）：shadowRoot 里共 209 个 `button`（按 200 行展开钮 + 6 筛选 chip + 1 收起推算，其余 2 个应是进行中会话的中断钮，未逐个核对）；含该串的按钮只有 1 个，即包着上面那个 `span` 的那一行的展开钮（由命中元素推出）。标题栏与筛选行里没有任何含该串的按钮。
- **判定**：按条款字面判 **FAIL**。`demo-session` 按钮为 null、chip 清单只有「收起」、命令面板 0 条 —— 「示例会话入口已下掉」在这个实例上是成立的。条款写的是「全文」，而实例上恰好有同名会话数据，这条读数会一直红。
- **请父会话裁决**：是按「入口已下掉」收 PASS，还是把条款收窄成「chip / 按钮 / 命令不含」后重验。我没改条款、也没改代码。

### 偏差 2 · 首屏直接是主屏，「进入项目」没走到

- **实测**：`http://127.0.0.1:7723/` 加载后 `strat-session-panel` 与 `#battlefield canvas` 同时存在，顶栏按钮是「返回全局」。9 次打开（侦察 1 次 + 两个视口正式轮 2 次 + 三轮探针 6 次）都一样。
- **推测原因（未验证）**：当前项目是服务端状态（`activeInstanceId`），本单开跑前同一实例上已有人进过项目 —— 同实例上还有一张并行的发版验收单在跑。
- **对结论的影响**：判据两条满足，① 判 PASS；但「全局地图 → 点进入项目 → 主屏」这条路径本单**没有验证**，要验得先把实例退回全局态，那会改动共享实例状态，不在本单写范围内。

### 偏差 3 · 抽屉可视区（只记录事实，不判 PASS / FAIL）

见下一节。要点：**1440 下抽屉的 rect 在视口内，但刚点开时实际只露出 6px；640 下抽屉底部超出窗口 56.4px。** 两个视口滚动容器后都能完整露出。

## 抽屉可视区读数（3-④）

操作：点第一行（标题「任务执行：发版验收 · Agent 面…」），等历史读完（4 条 + 「没有更早的记录了」，无加载更早 / 重试钮）。下表是**点击后、没滚动**时的读数。

| 读数 | 1440×900 | 640×1200 |
|---|---|---|
| 抽屉条目数 `[data-role="entry"]` | 4 | 4 |
| 宿主 `scrollWidth` / `clientWidth` | 360 / 360 | 640 / 640 |
| `.panel` `scrollWidth` / `clientWidth` | 358 / 358 | 638 / 638 |
| `.drawer` 自身 | 332 / 332 | 612 / 612 |
| `.drawer-body` | 316 / 316 | 596 / 596 |
| `.drawer` rect top / bottom / height | 389.8 / 664.8 / 275 | 981.4 / 1256.4 / 275 |
| `window.innerHeight` | 900 | 1200 |
| `top >= 0 && bottom <= innerHeight` | **true** | **false（底部超出 56.4px）** |
| 宿主 rect top / bottom | 90.8 / 677.8 | 682.4 / 1269.4 |
| `window.scrollY` / 文档 scrollHeight | 0 / 900 | 0 / 1200 |

只看这个布尔值会漏掉 1440 的真相，补了祖先链与命中测试（`document.elementsFromPoint`，抽屉竖向三等分点）：

| 补充读数（点击后未滚动） | 1440×900 | 640×1200 |
|---|---|---|
| 直接父容器（`overflow-y: auto`）rect / clientHeight / scrollHeight | 90.8–395.9 / 305 / 587 | 682.4–1269.4 / 587 / 587 |
| 抽屉在屏幕上实际露出的范围 | **389.8–395.9（约 6px）** | 981.4–1200 |
| 被裁掉的高度 | **268.9px**（父容器裁剪） | 56.4px（超出窗口） |
| 命中：抽屉上点 / 中点 / 下点 | 会话面板 / **canvas** / **canvas** | 会话面板 / 会话面板 / 在窗口外 |
| 滚动后 | 父容器 scrollTop = 282 → 抽屉 107.8–382.8，三点全命中会话面板 | 外层 HUD 栏容器 scrollTop = 275 → 抽屉 706.4–981.4，三点全命中会话面板 |

也就是说：

- **1440×900**：刚点开时用户只能看到抽屉顶部一条 6px 的边，其余被父滚动容器裁掉，要在面板所在栏里滚动才能看全。抽屉在文档流里排在行列表后面（`src/hud/panels/session-panel.ts:808`），而栏容器高度有上限。按高度对得上的是 `src/hud/screens/main-screen-style.ts:450` 的 `.hud-session-slot { max-height: 45%; overflow: auto; }`（上层 678px × 45% = 305.1px）；我没在 DOM 上核对过这个容器的 class，这一句是推断。
- **640×1200**：抽屉底部 56.4px 在窗口外，要滚动外层 HUD 栏才能看全；父容器这里没有裁剪。

是否立「展开后抽屉在视口外」的单，由父会话按这两行定。

## 截图

目录 `reports/ui-ab/2026-12-08/release-session-panel/`，只截面板元素（宿主 `strat-session-panel`）：

| 文件 | 像素尺寸 | 内容 |
|---|---|---|
| `panel-1440x900-expanded.png` | 360×313 | 展开态 |
| `panel-1440x900-drawer.png` | 360×588 | 历史抽屉态 |
| `panel-640x1200-expanded.png` | 640×313 | 展开态 |
| `panel-640x1200-drawer.png` | 640×588 | 历史抽屉态 |

两点提醒：

- 抽屉态两张是元素截图，playwright 会把元素完整截下来，**包括被父容器裁掉（1440）和在窗口外（640）的部分**。它们不代表用户刚点开时屏幕上的样子，屏幕上的样子以上面两张表的读数为准。
- **截图没有做过目视复核**：本通道模型不支持看图（`read` 返回 `Current model does not support images`）。我只核对了文件存在与 PNG 头里的宽高（与量到的元素宽高一致，高度各多 1px 是小数取整）。

## 未验证项

- 「全局地图 → 进入项目 → 主屏」路径（偏差 2）。
- 1440 首轮那条 404 的 URL。
- 截图内容未目视复核（上一节）。
- 面板初始收起态（`collapsed` 属性为 true）在本实例主屏上不会出现，3-③ 的「收起就点展开」与 3-⑥ 的还原分支**没有被真机执行**；只读到了初始态为展开。
