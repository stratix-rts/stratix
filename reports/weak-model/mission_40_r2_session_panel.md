# 会话面板 R2 返修 · worker 报告（mission_40 / task_1796730398081_15）

- **角色**：砌墨（openclaw 通道）。**自报模型标识**：`newapi/glm-5.4`（取自运行时上下文 Current model identity）。
- **运行时**：`node -v` → `v23.11.1`，`npm -v` → `10.9.2`（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，未用 `mise exec --`）。
- **工作区**：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796730398081_15/worktree`，分支 `autopilot/mission-40-session-panel`，基线 `1222f414`（Stratix 保存的上一轮 WIP，开工时 `git status --short` 为空、`git diff 1222f414..HEAD` 为空）。
- **基线漂移核对**：`origin/master` = `fa10734b`，与派单一致、无漂移；`git merge-tree --write-tree --name-only origin/master HEAD` 退出码 0、无冲突。
- **耗时**：以 Stratix 时间戳为准（不自报起止）。**轮数**：R1（同任务号，Claude Code 通道，429 中断）→ 本轮 R2 返修。**一次通过率**：待父会话复核。

## 结论先行

1. **实现复核通过，本轮未改任何 `src/` 源码**：残留扫描在 `src/`、`docs/`、`scripts/` 零命中；`scripts/dead-code-scan.ts` 也未动（阅读列不在【A】候选里）。
2. **同数据 A/B 已补齐**（同夹具进程、同视口、同交互路径、同脚本版本、两侧并排同时截）。要先说清一个事实：**横向溢出只存在于基线的「示例会话」态；历史抽屉态在基线本来就不溢出**，两侧四档读数逐项相同。所以「长内容不再顶宽面板」的功劳归于「下掉示例会话」，不是抽屉态被修好了。
3. 验收 5 条全绿；阅读列 e2e **4 过 1 红**——红的是 ⑤ 性能断言，**基线自己的 spec 在基线 vite 上同样红**（见下），未放宽断言。
4. **我没有看过图**：本通道模型无视觉能力（读图被运行时拒绝）。拼图是真浏览器截图 + ImageMagick 拼接产出，已做尺寸 / 非空白 / 两侧像素差的客观核对；**看图裁决请父会话自己做**。

## 原单三问

### ① 示例会话的全部入口清单与各自处置

| # | 入口（基线 `origin/master` = `fa10734b` 位置） | 处置 |
|---|---|---|
| 1 | 面板标题栏 chip `button[data-action="demo-session"]`：`src/hud/panels/session-panel.ts:674`，点击分支 `:696` | 已删（提交 `1222f414`） |
| 2 | 演示数据模块 `src/hud/panels/demo-session.ts`（`buildDemoReadingMessages` / `DEMO_SESSION_BADGE`），面板 import 在 `session-panel.ts:41` | 文件已删 |
| 3 | 命令面板条目 `session.demo`：`src/hud/lib/command-registry.ts:307`（别名 示例 / 演示会话 / demo，`:309`） | 已删 |
| 4 | 宿主动作 `toggle-demo-session`：`src/hud/lib/app-actions.ts:31` | 已删 |
| 5 | 主屏登记 `registerAppAction('toggle-demo-session', …)`：`src/hud/screens/main-screen.ts:389-390` | 已删 |
| 6 | 面板公开成员与持久件：`demoOpen` / `toggleDemo()`（`session-panel.ts:118`、`:120`、`:236`）、`_demoOpen`（`:159`）、`demo-slot` 容器（`:678`） | 已删 |
| 7 | 样式 `.demo-session`（`:645`）、`.demo-slot:empty`（`:666`） | 已删 |
| 8 | 单测 describe「示例会话：内置演示输出」：`src/hud/__tests__/session-panel.test.ts:807`（import 在 `:24`） | 整块删除（−150 行） |
| 9 | e2e `tests/e2e/reading-column.spec.ts`（原靠打开示例会话截阅读列） | 改为独立挂载 + spec 自带消息样本 |

残留扫描 `grep -rn -E "demo-session|toggle-demo-session|session\.demo|demoOpen|toggleDemo|buildDemoReadingMessages|DEMO_SESSION_BADGE" src docs scripts` → **0 命中**；中文「示例会话」在 `src/`、`docs/`、`scripts/` 同样 0 命中。

### ② 横向溢出的根因（文件:行）与修法 + 真浏览器实测值

- **根因**（基线）：`src/hud/panels/session-panel.ts:477` 的 `:host { all: initial; display: block; }` 没有 `min-width: 0`；`:478-479` 的 `.panel { display: grid; … }` 没写 `grid-template-columns` ⇒ 隐式 `auto` 轨道，最小宽度 = 内容 min-content。示例会话块里阅读列的 `div.rc-main`（内含 markdown 表格）min-content ≈ 484px > 面板 358px ⇒ 轨道被撑到 548px。
- **修法**（候选，均在 `1222f414`）：
  1. 下线示例会话（移除溢出载体）；
  2. `src/hud/panels/session-panel.ts:435` `:host` 补 `min-width: 0`；`:441` `.panel` 轨道 `minmax(0, 1fr)`、`:442` `min-width: 0`；行 / 抽屉 / 条目轨道同步（`:501`、`:516`、`:523`、`:535`、`:591`、`:600`、`:603`）；
  3. `src/hud/components/reading-column/reading-column.ts:571-574`（`.rc-text pre`）、`:575-579`（`.rc-text table`）自己横向滚。
- **真浏览器实测值**（`scrollWidth / clientWidth`，CSS px，见下表）：基线示例会话态宿主 **549 / 360**（1440）、**549 / 300**（1000）、**549 / 360**（360）；640 档通栏装得下（640 / 640）。候选四档 × 四态宿主全部 `scrollWidth = clientWidth`。
- **如实说明**：修法 2、3 在候选上**没有被溢出场景的真浏览器用例走到**（溢出场景已不存在）；历史抽屉态在基线也不溢出（1440：360 / 360）。它们是给「阅读列接进抽屉」的兜底，接入时需补一条宽表格 / 长代码块镜头再验收。

### ③ 会话面板读数是否全部来自 core 广播

- **会话列表读数是**：行数 / 标题 / kind / 状态 / 时间全部来自 `adapter.subscribe` 收到的 `WorldState.sessions`（`src/hud/panels/session-panel.ts:242`），零轮询。
- **历史抽屉的条目不是**：来自注入的 `SessionHistoryPort.loadSessionEvents`（`session-panel.ts:275`、`:287`；实现在 `src/app/services/session-history/session-history.ts:303`，走存储事件流 HTTP 读口）。它是按需读回的事件正文、带 token 防竞态，**不是第二份任务状态**。

## A/B 证据（`reports/ui-ab/session-panel/`）

夹具 `ab-fixture.mjs`（7811，world-sync 假服务 + 事件流读口，状态写死）；vite：基线 7812（`git archive origin/master` 导出到 `/tmp/m40r2-base`，未新开 worktree）、候选 7813；截图脚本 `ab-capture.mjs`（R2 定稿：long 档两侧都按 `data-session="session_peer_long"` 展开历史抽屉；另加一遍独立加载的 demo 对照镜头）。两侧 `capturedAt` 相差 0.1 秒、`scriptVersion` 相同、页面错误数 0。

| 拼图（A 左 B 右） | 左 / 右 | 证明什么 |
|---|---|---|
| `ab-wide-expanded.png` | 基线 1440 展开 / 候选 1440 展开（右栏区域图） | 标题栏少了「示例会话」chip，其余不变（两侧像素差 282，fuzz 8%） |
| `ab-wide-long.png` | 基线 1440 历史抽屉 / 候选 1440 历史抽屉（同一条会话 40 条） | **同数据同路径下两侧几何一致、都不溢出**（360 / 360） |
| `ab-narrow-long.png` | 基线 640 历史抽屉 / 候选 640 历史抽屉 | 窄屏同样不溢出（640 / 640） |
| `ab-narrow-expanded.png` | 基线 640 展开 / 候选 640 展开 | 窄屏展开态两侧一致，只差 chip |
| `ab-demo-removed-wide.png` | 基线 1440 点开示例会话 / 候选 1440 同视口同数据 | 被下掉的是什么：基线宿主被顶到 549（> 360）；候选入口不存在、点击落空，360 = 360 |

整页版（版面落点参照）：`ab-wide-expanded-full.png`、`ab-wide-long-full.png`、`ab-narrow-long-full.png`、`ab-narrow-expanded-full.png`、`ab-demo-removed-wide-full.png`。补充对照：`ab-demo-removed-mid.png`（549 > 300）、`ab-demo-removed-tight.png`（549 > 360）。

原始截图 `capture/`（96 张：四档 × 四态 × panel / region / full）与读数 `capture/ab-capture-{before,after}.json`。R1 的 48 张图与两份 JSON 原样挪到 `capture-r1/`（内容未改，仅留档）。

## 几何读数表（四档 × 三态 + 对照；before / after）

| 档 | 态 | before 宿主 | before `.panel` | after 宿主 | after `.panel` | 备注 |
|---|---|---|---|---|---|---|
| 1440 | 收起 collapsed | 360/360 | 358/358 | 360/360 | 358/358 | 一致 |
| 1440 | 展开 expanded | 360/360 | 358/358 | 360/360 | 358/358 | 一致 |
| 1440 | 长内容 long（历史抽屉） | 360/360 | 358/358 | 360/360 | 358/358 | 一致；drawer/drawer，条目 40/40 |
| 1440 | 对照 demo（点示例会话） | **549/360** | 548/358 | 360/360 | 358/358 | demo / none（入口已无） |
| 1000 | 收起 collapsed | 300/300 | 298/298 | 300/300 | 298/298 | 一致 |
| 1000 | 展开 expanded | 300/300 | 298/298 | 300/300 | 298/298 | 一致 |
| 1000 | 长内容 long（历史抽屉） | 300/300 | 298/298 | 300/300 | 298/298 | 一致；drawer/drawer，条目 40/40 |
| 1000 | 对照 demo（点示例会话） | **549/300** | 548/298 | 300/300 | 298/298 | demo / none |
| 640 | 收起 collapsed | 640/640 | 638/638 | 640/640 | 638/638 | 一致 |
| 640 | 展开 expanded | 640/640 | 638/638 | 640/640 | 638/638 | 一致 |
| 640 | 长内容 long（历史抽屉） | 640/640 | 638/638 | 640/640 | 638/638 | 一致；drawer/drawer，条目 40/40 |
| 640 | 对照 demo（点示例会话） | 640/640 | 638/638 | 640/640 | 638/638 | 通栏装得下；demo / none |
| 360 | 收起 collapsed | 360/360 | 358/358 | 360/360 | 358/358 | 一致 |
| 360 | 展开 expanded | 360/360 | 358/358 | 360/360 | 358/358 | 一致 |
| 360 | 长内容 long（历史抽屉） | 360/360 | 358/358 | 360/360 | 358/358 | 一致；drawer/drawer，条目 40/40 |
| 360 | 对照 demo（点示例会话） | **549/360** | 548/358 | 360/360 | 358/358 | demo / none |

（表格由两份 JSON 脚本化生成，未手抄。）

## 验收命令（最终一轮，均在最后一次改动之后）

| 命令 | 退出码 | 关键行 |
|---|---|---|
| `npm run typecheck` | 0 | 日志 `/tmp/m40r2_20.log` |
| `npm run typecheck:app` | 0 | `/tmp/m40r2_21.log` |
| `npm run typecheck:tests` | 0 | `/tmp/m40r2_22.log` |
| `npx jest src/hud/__tests__/session-panel.test.ts src/hud/components --runInBand` | 0 | `Test Suites: 3 passed`，`Tests: 59 passed` |
| `npx jest src/architecture --runInBand` | 0 | `Test Suites: 4 passed`，`Tests: 27 passed` |
| `npx jest --maxWorkers=4`（开跑前 `nproc` = 20，load 1.38） | 0 | `Test Suites: 1 skipped, 528 passed, 528 of 529 total`；`Tests: 19 skipped, 8572 passed, 8591 total`；70.5 s |
| `git diff --check` | 0 | 暂存后 `git diff --cached --check` 同为 0 |
| `npm run dead:scan` | 0 | 【A】候选 23 个（账本命中 11 条标「保留」）；`reading-column.ts` **不在候选里** ⇒ 未改 `scripts/dead-code-scan.ts` |

施工中红过的只有 e2e（见下）。日志：`/tmp/m40r2_20..25.log`、`/tmp/m40r2_deadscan.log`。

## 阅读列 playwright e2e（⑦）

- 配置：`reports/ui-ab/session-panel/playwright.r40.config.ts`（`testDir` 指向仓库 `tests/e2e`，`testMatch` 仅该 spec，`workers: 1`、`retries: 0`、`timeout: 90_000`，`baseURL` = 候选 vite `http://127.0.0.1:7813`；原配置 `tests/e2e/playwright.reading-column.config.ts:22` 写死的 7523 未使用、未改动）。
- 实跑命令：`cd /tmp/m40r2-e2e && <worktree>/node_modules/.bin/playwright test --config <worktree>/reports/ui-ab/session-panel/playwright.r40.config.ts`（钉 Node 23.11.1）。

| 遍 | 结果 | 说明 |
|---|---|---|
| 1 | 5 failed | `browserType.launch: Executable doesn't exist at /home/hotjp/.cache/ms-playwright/chromium_headless_shell-1208/chrome-headless-shell-linux64/chrome-headless-shell` —— 本机没装 playwright 自带浏览器。**修法**：配置里加 `launchOptions.executablePath: '/usr/bin/chromium'`（与 `ab-capture.mjs` 同一个二进制，不装新东西） |
| 2（三个服务都在跑） | **4 passed, 1 failed** | ⑤ `tests/e2e/reading-column.spec.ts:436`：`:503` `expect(perf.avgFrame).toBeLessThan(25)`，实得 36.93 |
| 3（停掉基线 vite 后） | **4 passed, 1 failed** | ⑤ 实得 36.8 |
| 对照：基线 spec + 基线 vite（7812） | **4 passed, 1 failed** | ⑤ 实得 39.41（同一条断言） |

**结论**：①–④（身份可辨 / 合组与时间分隔条 / 上翻不打扰 / 滚动位置恢复）在「vite + world-sync 假服务」起法下全过；⑤ 是滚动帧时间的性能阈值，基线在本机同样不过（36–39ms vs 阈值 25），本分支的 diff hunk 全部止于 spec 第 241 行、没碰 ⑤ —— **判定为既有 / 环境问题，未放宽断言、未改 spec**。请父会话裁决是否另立单处理 ⑤ 的阈值口径。spec 写出的 4 张截图落在 `/tmp/m40r2-e2e/reports/shots/`（未改仓库里已跟踪的 `reports/shots/`）。

收尾：我起的夹具（7811）、两个 vite（7812 / 7813）已停，`ss -ltnp` 核对三端口均无监听。

## 本轮改动文件（仅写范围内）

- `reports/ui-ab/session-panel/ab-capture.mjs` —— 定稿脚本（long 档两侧统一抽屉、按 `data-session` 定位、demo 对照镜头、每态三张图、读数加 `.panel` / 文档 / 抽屉 / 示例块）。
- `reports/ui-ab/session-panel/capture-r1/` —— R1 的 48 张图 + 2 份 JSON 原样挪入（`git mv`，50 个重命名）。
- `reports/ui-ab/session-panel/capture/` —— 新增 96 张截图 + 2 份 JSON。
- `reports/ui-ab/session-panel/ab-*.png` —— 12 张拼图（上表 5 张 + 5 张整页版 + 2 张补充对照）。
- `reports/ui-ab/session-panel/playwright.r40.config.ts` —— 新增。
- `docs/DEPRECATION-demo-session.md` —— 新增（格式照 `DEPRECATION-atlas.md`）。
- `reports/weak-model/mission_40_r2_session_panel.md` —— 本报告。
- **未改**：`src/**`、`tests/**`、`scripts/dead-code-scan.ts`、`package.json`、任何配置。

## 偏差与已知限制

1. **long 档的「证明什么」与派单措辞不同**：派单写「长内容不再把面板顶宽」；实测历史抽屉态在基线也不溢出，这张图证明的是「同数据同路径下两侧一致、均不溢出」。溢出的证明在 `ab-demo-removed-*.png`。
2. **`ab-demo-removed-wide.png` 右侧**是候选的默认展开态：两侧走同一交互路径（点示例会话 chip），候选无此入口、点击落空，读数如实记 `hasDemoChip: false`、`mode: none`。
3. **截图取景**由 R1 的 `block: 'center'` 改为 `block: 'start'`：抽屉 / 示例会话态面板比视口高，居中会把标题栏（chip 所在）滚出画面。两侧同脚本，条件对称。
4. **e2e 发起目录**不是仓库根而是 `/tmp/m40r2-e2e`，且直接调 `node_modules/.bin/playwright`：spec 把截图写到相对 cwd 的 `reports/shots`（已跟踪、写范围外），从仓库根跑会改写它们。配置另加 `launchOptions`（见上）与 `outputDir`（指向 `/tmp`）。
5. **未看图**：模型无视觉能力。已做的客观核对 —— 12 张拼图尺寸正确、标准差 0.036–0.137（非空白）；region 图两侧像素差（fuzz 8%）：1440 / 1000 档三态均约 280（同一量级，对应标题栏少一颗 chip），示例会话对照档 8956 / 8299，640 档约 800。**360 档展开态两侧像素差为 0，原因我无法看图确认**（推测标题栏被吸顶栏遮住或 chip 折行到画面外），几何读数取自 DOM、不受影响。
6. **无新测试、无源码改动** ⇒ 本轮没有变异抽检与改前 / 改后差分可做。
7. 新增截图约 30MB（`capture/` 24MB + 拼图 5.6MB）；嫌重可只留 region 版。
