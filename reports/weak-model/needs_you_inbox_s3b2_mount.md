# task_1796782912289_3 执行报告 ——「需要你」收件箱 S3b-2：挂进主屏 + HTTP 读口接线

**任务**：P0 编组任务 `mission_1796770596007_7` 的 S3b-2 切片 —— 右栏披露条入口 + 槽位 + `GET /api/needs-you` 读口接线。

敬礼。先把状态画清楚：本单五条验收命令改后全绿，一条提交，工作区干净。

---

## 一、开工事实

开工时在任务工作区里执行 `pwd` 与 `git rev-parse --abbrev-ref HEAD` 的原样输出：

```
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796782912289_3/worktree
autopilot/needs-you-inbox-s3b2-mount
```

| 项 | 值 |
|---|---|
| 执行者 | 砌墨（openclaw 通道 worker） |
| 实际模型标识 | `newapi/glm-5.4`（本次会话 harness 自报） |
| 分支 | `autopilot/needs-you-inbox-s3b2-mount` |
| 基线 HEAD（开工时） | `1fe9bf86`（= `origin/master`；开工时 `git status --short` 为空） |
| 运行时 | `node -v` ⇒ `v23.11.1`；`npm -v` ⇒ `10.9.2`（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，未用 `mise exec --`） |
| 耗时 | 以 Stratix 派单 / 交付时间戳为准（本报告不自报起止时间） |
| 提交 | 1 条 conventional commit，message 带任务号 `task_1796782912289_3`；不 push / 不开 PR / 不 merge / 不 rebase / 不 amend |
| 越界改动 | 0 个文件（改动全部落在派单合同第 4 节写范围的 11 个路径内；暂存时逐路径点名，没用 `git add -A`） |

---

## 二、改动文件表（file:line）

| 文件 | 性质 | 落点 |
|---|---|---|
| `src/app/main/needs-you-port.ts` | 新建（102 行） | 选项 `:29`；文案 `:37` `:40`；`shapeOk` `:63`；`createNeedsYouPort` `:68` |
| `src/app/__tests__/needs-you-port.test.ts` | 新建（179 行） | 17 条用例，`:56`–`:179` |
| `src/app/main/main-entry.ts` | 加 7 行 | import `:408-410`；建读口 `:656-658`；传入 `createMainScreen` `:1091` |
| `src/hud/panels/needs-you-inbox.ts` | 加 8 行 / 改 1 行注释 | 头注释 `:25-26`（陈述更新，见偏差 ①）；挂载处同步 `:635-637`；`setOpen` 内同步 `:805-806` |
| `src/hud/__tests__/needs-you-inbox.test.ts` | 文件末尾追加 84 行 | 追加一个 describe `:868` 起（4 条）；既有用例与夹具一字未改 |
| `src/hud/__tests__/needs-you-mount.test.ts` | 新建（352 行） | 10 条用例，`:160`–`:352` |
| `src/hud/screens/main-screen-layout.ts` | 加 2 行 | 入口 `:93`；槽位 `:99` |
| `src/hud/screens/main-screen-style.ts` | 加 17 行 | 注释 `:449-453`；规则 `:454-465`（只作用于 `.hud-needs-you-entry` / `.hud-needs-you-slot`） |
| `src/hud/screens/main-screen-panels.ts` | 加 23 行 | import `:14-15`；选项 `:39-40`；挂载 `:133-148`；卸载 `:160-161` |
| `src/hud/screens/main-screen.ts` | 加 4 行 | import `:62`；选项 `:189-190`；透传 `:376` |
| `reports/weak-model/needs_you_inbox_s3b2_mount.md` | 新建 | 本报告 |

`git diff --stat`（已跟踪文件）：`7 files changed, 144 insertions(+), 1 deletion(-)` —— 那 1 行删除是 `needs-you-inbox.ts` 头注释的一句陈述被替换（偏差 ①）。源码改动是纯加法。

---

## 三、A–F 逐条「做了什么」

- **A 读口**（`needs-you-port.ts`）：`createNeedsYouPort({ baseUrl?, fetchImpl? })` ⇒ `NeedsYouReadPort`（类型 `import type` 自 `hud/panels/needs-you-catalog`，没有另定义）。`read(instanceId)` 发 `GET <baseUrl>/api/needs-you?instance_id=<encodeURIComponent(id)>`；`baseUrl` 去末尾斜杠、缺省 `DEFAULT_SESSION_HISTORY_BASE_URL`。抛错口径逐条照范本：网络异常 `读取「需要你」收件箱失败（<原因>）`；非 JSON `…失败（HTTP <状态码>，响应不是 JSON）`；非 2xx 或 `success === false` ⇒ 信封 `error`，没有就 `…失败（HTTP <状态码>）`；`data` 缺失 ⇒ `…返回了空数据`；`items` 不是数组或 `counts` / `sources` 不是对象 ⇒ `返回的数据形状不对`。不缓存、不重试、不写任何东西。
- **B 模板**：`.hud-disclosure-bar` 里 `.hud-status-entry` 之前加 `<div class="hud-needs-you-entry" data-role="needs-you-chip"></div>`（`:93`）；披露条之后、`status-screen` 之前加 `<div class="hud-needs-you-slot hud-surface" data-role="needs-you-inbox" hidden></div>`（`:99`）。
- **C 样式**：合同给的四条规则逐字照抄（`--srf-*` token；`max-height: min(420px, 60vh)` 是合同原文的数值）。没有 `z-index`、没有 `position: absolute`；≤700px 的容器查询块没动。
- **D 组件宿主同步**：`mountNeedsYouInbox` 挂载时 `hosts.panel.hidden = true`（`:637`），唯一的 `setOpen` 里 `hosts.panel.hidden = !open`（`:806`）。别的逻辑没动。
- **E 挂载**：`MainScreenPanelOptions.needsYou?: NeedsYouReadPort | null`；两个宿主都找得到**且** `options.needsYou` 有值才 `mountNeedsYouInbox({ read, subscribe }, { chip, panel })`；统一卸载闭包里加 `unmountNeedsYou?.unmount()`。
- **F 透传与接线**：`MainScreenOptions.needsYou` 同名字段 + `mountMainScreenPanels` 透传；`main-entry.ts` 建 `const needsYou = createNeedsYouPort({ baseUrl: serviceBaseUrl })` 并在 `createMainScreen(adapter, { taskBoard, needsYou, … })` 传入（只这一处；`onboarding-host.ts` 没碰）。

---

## 四、新增用例清单（共 31 条；既有断言改动 0 条）

**`src/app/__tests__/needs-you-port.test.ts`（17 条）**

1. 200 ⇒ `data` 原样返回（`toBe` 同一引用）；URL 恰为 `http://127.0.0.1:7524/api/needs-you?instance_id=wsp_sandbox`（末尾斜杠去掉）；含空格 / 中文的 id 编成 `wsp%20%E6%B2%99%E7%AE%B1`；方法 GET、不带请求体
2. 缺省：`baseUrl` = 本机 gateway；`fetchImpl` = 全局 fetch
3. 不缓存、不重试：连读两次 = 两次请求；失败的读不自己再发
4. 网络异常 ⇒ `读取「需要你」收件箱失败（ECONNREFUSED）`；非 Error 的原因取 `String`
5. 响应不是 JSON ⇒ `…失败（HTTP 502，响应不是 JSON）`；200 + 非 JSON 同样
6. 503 带 `error` / 200 但 `success:false` ⇒ 抛信封 `error` 原话
7. 非成功但没有 `error` ⇒ `…失败（HTTP <状态码>）`（400 / 名义成功实为 500 / 信封是 `null`）
8. `data` 缺失 ⇒ `…返回了空数据`
9–16. 形状不对 ×8（`items` 不是数组 / `items` 缺失 / `counts` 缺失 / `counts` 是数组 / `sources` 缺失 / `sources` 是 null / `data` 是 null / `data` 不是对象）⇒ `返回的数据形状不对`
17. 形状出错文案与 HUD 常量 `NEEDS_YOU_SHAPE_ERROR_MESSAGE` 逐字相同

**`src/hud/__tests__/needs-you-mount.test.ts`（10 条，jsdom，夹具照 `main-screen.test.ts`）**

18. 传了 `needsYou` ⇒ 入口里有 `<strat-needs-you-chip>`；槽位挂载后 `hidden`；点芯片 ⇒ 槽位不再 hidden 且里面有 `<strat-needs-you-inbox>`；`read` 被调用过；点「收起」⇒ 又 hidden
19. 挂载参数：`read` 就是传入的读口；两个宿主是模板里那两个节点；依赖面里没有 `dispatch`
20. 卸载后两个宿主里都没有元素
21–22. 没传 `needsYou`（缺省 / null）⇒ 入口里没有芯片元素、槽位仍 hidden；`mountNeedsYouInbox` 没被调（`jest.fn` 包了真实现）
23. 「态势」入口与徽标还在；`needs-you-inbox` 槽位在 DOM 顺序上排在 `status-screen` 之前；芯片入口在披露条里排在「态势」左边
24. 两条开关互不串线：点开收件箱不动态势屏；点「态势」不动收件箱槽位
25. 宿主缺一个 ⇒ 不挂（直接对 `mountMainScreenPanels` 断言）
26. 宿主都在但没接读口（缺省 / null）⇒ 不挂
27. 宿主都在 + 读口有值 ⇒ 挂一次、传的就是这两个宿主；卸载后清空

**`src/hud/__tests__/needs-you-inbox.test.ts` 末尾追加的 describe（4 条）**

28. 挂载后槽位 `hidden === true`；点芯片 ⇒ `false`；收起 ⇒ `true`；再开 / 按 ESC 收也跟着变
29. 卸载后两个宿主里都没有元素
30. 收着的时候，广播触发的重读落地也不碰宿主槽位
31. 没接读口也一样：挂载即把宿主槽位收起，点芯片也不打开

---

## 五、变异抽检（两处，写报告前做）

| 变异 | 做法 | 结果 |
|---|---|---|
| ① 挂载条件不再判 `options.needsYou` | `needsYouChipHost && needsYouPanelHost && options.needsYou` 去掉第三项（为让变异在类型上成立，`read` 同时写成 `options.needsYou ?? null`，即「没读口也挂」） | `npx jest src/hud/__tests__/needs-you-mount.test.ts --runInBand` ⇒ **exit 1**，`Tests: 3 failed, 7 passed`。红的是第 21、22 条「没传」与第 26 条 |
| ② 去掉 D 的宿主同步 | 删掉 `hosts.panel.hidden = true;` 与 `hosts.panel.hidden = !open;` 两行 | `npx jest src/hud/__tests__/needs-you-inbox.test.ts --runInBand` ⇒ **exit 1**，`Tests: 3 failed, 37 passed`。红的是追加 describe 的第 28、30、31 条（第 29 条不依赖 hidden 同步，按预期仍绿） |

两处恢复后均用 `cmp` 对改动版备份逐字节比对：**一致（exit 0）**。恢复后复跑两个文件：`Tests: 50 passed`，exit 0。

---

## 六、验收命令：退出码与关键行

基线 = 动手前、去掉两个新文件后的同一选择（第 3 条为 6 个既有源码文件）。

| # | 命令 | 基线 | 改后 |
|---|---|---|---|
| 1 | `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | exit 0 | **exit 0** |
| 2 | `npx jest <inbox> <mount> <port> <main-screen> src/architecture --runInBand` | `Test Suites: 7 passed` / `Tests: 148 passed`，exit 0 | `Test Suites: 9 passed` / **`Tests: 179 passed, 179 total`**，exit 0 |
| 3 | `npx eslint <7 个源码文件> --max-warnings 0` | exit 0（6 个既有文件） | **exit 0**，无输出 |
| 4 | `npx jest --maxWorkers=4` | 未跑全量基线（见限制 ⑦） | `Test Suites: 1 skipped, 545 passed, 545 of 546 total`；`Tests: 19 skipped, 8969 passed, 8988 total`；**exit 0**（jest 自报 `Time: 66.638 s`） |
| 5 | `git diff --check`（提交前，工作区） | exit 0 | **exit 0**，无输出 |
| 6 | `git diff --check origin/master..HEAD`（提交后） | — | 提交后执行；本报告随提交入库，结果写在交付消息里 |

**增量核对**：第 2 条 148 → 179，**+31 = 新增用例数 31**（17 + 10 + 4），套件 +2 = 两个新测试文件。

全量 jest 之前先看了负载：`nproc` ⇒ 20；`uptime` 负载 `0.79, 0.87, 1.53`；没有和别的重命令并行。

---

## 七、偏差与已知限制

**必须说明的两件（按合同）：**

1. **本单没有真浏览器几何读数**：槽位与态势槽位同为 `flex: 1 1 auto`，两者同时打开时平分右栏剩余高度（本槽位封顶 `min(420px, 60vh)`）；会话面板 / 日志抽屉规则未动。实际挤压效果、芯片与「态势」在披露条里的对齐、徽标有无被压，都**没有量过**。
2. **本单没有看图评审**：上面两件由父会话在合并前做。

**偏差（都不改变合同要求的行为）：**

① `needs-you-inbox.ts` 头注释里「本单不挂进主屏…是下一单」那一句已过时，改成了指向 S3b-2 的陈述。只动注释，没动逻辑；严格说超出了 D 的「只补宿主同步」字面范围，所以在这里报备。不想要可以回退这一行。

② `mountNeedsYouInbox` 回的是句柄 `{ unmount, refresh }` 而不是闭包，所以统一卸载闭包里写的是 `unmountNeedsYou?.unmount()`（与回放条的 `unmountReplay?.unmount()` 同一口径）。

③ 读口对几个边界值的取舍（合同没写到，按范本 `task-board-client` 的语义定，并用例钉住）：
   - `data: null` 算「形状不对」而不是「空数据」—— 只有 `undefined` 算缺失，与范本一致；
   - `counts` / `sources` 是数组 ⇒ 算「不是对象」（键值表不收数组）；
   - 信封不是对象（`null` / 数组 / 标量）⇒ 按「什么都没说」走非成功 / 空数据分支，不抛 `TypeError`；
   - 信封 `error` 不是字符串或为空串 ⇒ 退回 `…失败（HTTP <状态码>）`。

④ 形状出错的文案在端口里是字面量 `返回的数据形状不对`，没有值 import HUD 常量 —— 端口实现只依赖 HUD 的**类型**（合同的原话）。两处不漂移由第 17 条用例钉住。

⑤ URL 用模板串 + `encodeURIComponent`（空格编成 `%20`），没有用 `URL.searchParams`（会把空格编成 `+`）—— 为了「请求 URL 恰为」可逐字断言。

**已知限制 / 留给父会话定：**

⑥ **演示模式**：合同给的挂载条件只有「两个宿主都在 + 接了读口」，所以演示模式下收件箱照挂。若那时 service 没附着宿主，读口会拿到 503 `needs-you host not attached`，芯片显示 `?`、面板写「读不到」。上台时一颗 `?` 芯片会不会抢戏，我没法在这里判断——日志抽屉在演示模式下是**不挂**的，收件箱要不要同等对待，请父会话拍板；本单没有擅自加演示模式分支。

⑦ 全量 jest 只跑了改后一次，没有跑全量基线（预算内先保改后一遍）。增量是否对得上，靠带范围的那条核对（+31 与新增用例数吻合）；全量里没有失败套件。

⑧ jsdom 会打印 `Could not parse CSS stylesheet`（解析不了主屏样式表里的现代 CSS）。既有噪声：基线那次同选择的日志里有 81 处，与本次新增的规则无关。

⑨ 窄屏（容器 ≤700px）下槽位在流里自然堆叠，按合同没有动容器查询块，也没有为它加规则；窄屏下的实际观感同样没有量过。

---

_先把状态画清楚：读得到就出数字，读不到就出问号，没接就什么都不画。_
