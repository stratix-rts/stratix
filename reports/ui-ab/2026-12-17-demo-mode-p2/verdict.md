# UI-A/B 评审裁决 —— 演示模式面板可读性打磨 P2（task_1797438685619_1）

> 评审路径：UI-AB-REVIEW.md §2（两版同源、同数据、同视角、左右拼图、父会话真看图）
> 权威依据：`f95047cf` 合并信息里的 A/B verdict **P2 债清单**（辅助文字对比度 / 面板拥挤 /
>   拼图留白），参考图 `reports/ui-ab/2026-12-16-demo-mode-m0/`。
> 拼图：`ab-panel.png`（面板特写，A 左 B 右）、`ab-page.png`（整页裁到面板列，A 左 B 右）
> 单张原图：`a-panel.png` / `b-panel.png`（面板特写）、`a-page.png` / `b-page.png`（整页）

---

## 0. 开工坐标（粘贴实际输出）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797438685619_1/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797438685619_1
```

基线提交：`282ac09a`（= origin/master，本单不做 commit / push，不写主检出）。

## 1. 两侧是什么（协议 §2.1「两版同源」的诚实说明）

| | A 侧（基线） | B 侧（候选） |
|---|---|---|
| 代码 | 本 worktree @ `282ac09a`（未改动） | 本 worktree @ `282ac09a` + 本单改动 |
| 组件 | `src/hud/components/demo-mode/demo-playback.ts` | 同左 |
| 数据 | 活机 service 7724 的真实终态任务 `task_1797438716676_3`（织云，completed，12 拍） | **同一条**（脚本自选候选，两侧各跑一次，候选未变） |
| 视口 | 1440×900，deviceScaleFactor=1 | 同左 |
| 抓图 | `capture-demo-mode-ab.mjs`（`oneclick` 剧本） | 同左（同一份脚本，只换代码版本） |

**三条必须写明的偏差（不藏）：**

1. **战场立绘没画出来。** 活机 service 上有 18 个角色，而 `UnitLayer` 的精灵表缓存上限是 12 张
   （`src/world/objects/unit-layer.ts`）⇒ 「淘汰最久未用的一张 → 重载 → 再淘汰」的活锁把
   渲染进程钉死（实测：页面 300s 起不来，Playwright 的 `evaluate` / `screenshot` 全部饿死）。
   取证脚本因此**掐掉 `/spritesheets/**` 请求**；两侧同样掐，画面差异只来自代码。
   代价：战场上没有角色立绘，**面板与 HUD 不受影响**（本单要评审的就是面板）。
   这是活机数据量与既有世界层实现的组合问题，**不是本单引入的**，也不在本单可写范围内
   （写范围只有 `src/hud/**` / `reports/**` / `docs/**`）。
2. **A 侧不是 master 原件的逐字拷贝**，而是「本 worktree 未改动的 `282ac09a`」——
   两者内容一致（A 侧拍的就是基线代码本身），但**取证环境**（端口、素材、服务）两侧完全相同。
3. **拼图顶栏是英文**：PIL 默认点阵字体无中文字形（写中文会渲染成方块）。语义见本表与 §3。

## 2. 真看图看到了什么（先看图，不读代码）

**A 侧（拼图左半）：** 一块半透明深色面板糊在战场右侧。面板自己的字和**透上来的战场文字**
叠在一起：「mission_1797429…」「你遇到第二分：时序轴+箭头+图例…」直接压在面板正文后面。
面板内部从上到下是一整条流水：提示句 → 输入行 → 候选任务 → 演示队伍 → 任务流程 → 控制条 →
状态行 → 战报卡，**没有任何分区**（没有小标题、没有分隔线），三行场景信息与控制条混在一起。
战报卡里「验证」一栏是一整面**文件路径墙**（`npx jest src/hud/__tests__/swimlane-catalog.test.ts
…` 六个路径），把「通过了 21 个」这个真结论挤到了墙的末尾。
辅助标签（「候选任务 / 演示队伍 / 任务流程」）灰得几乎读不出来。

**B 侧（拼图右半）：** 面板底色**压实了**（战场文字不再透上来打架），面板分成三块：
「回放源」（输入行 + 候选任务）、「▶ 演示场景 · 队伍与流程」（折叠）、「回放控制」（按钮 + 速度 + 阶段），
每块有小标题和分隔线。提示句是**亮白**的（观众唯一要照做的指令），标签是次级灰。
战报卡里「验证」只剩结论「exit 0 · 通过 21 · 失败 — · 跳过 —」，
命令与路径折进「▶ 验证明细（命令与路径）」；角色行「织云」是亮的、`character_1796484736674_4`
是暗的等宽小字。

**一眼可读的差别（就是本单要的那件事）：**
A 侧要回答「这条任务验证跑了什么、过了几个」，得在一面路径墙里找；
B 侧结论直接写在「验证」那一行，路径一点就开。

## 3. P2 债清单逐条对照

| # | 债（来自 f95047cf 的 verdict） | 本单处置 | 图上/代码上的证据 |
|---|---|---|---|
| ① | 辅助文字对比度不足 | 辅助标签从 `--srf-text-disabled`（深底 2.81:1 / 像素皮 3.54:1）换成 `--srf-text-muted`（6.70:1 / 7.00:1）；提示句升到 `--srf-text`（14.02:1）；告警色**只画符号**，正文留在正文色 | `demo-panel-readability.test.ts`：**8 套皮肤**逐个算「最坏底色」下的对比度，正文色 ≥ 4.5:1 |
| ② | 面板拥挤（无分区） | 拆成「回放源 / 演示场景（折叠）/ 回放控制」三区，各有小标题 + 分隔线；队伍与流程折进 `<details>`（事实一条不少，只是折起来） | `b-panel.png` 右半；守卫断言三个分区存在、`<details>` 默认 `open === false` |
| ③ | 战报卡验证路径刷屏；角色行用 id | 验证拆成「摘要（计数）」+「可展开明细（命令与路径）」；角色行用显示名，查不到就**如实标 id**（`ch_read（显示名未记录）`），不再出现 `ch_read · ch_read` | `b-panel.png` 右半战报卡；守卫断言命令原文**只在明细里**、摘要行不含 `npx jest` |
| ④ | 上一条 / 下一条没有提示 | 两个按钮加 `title`（写明是「上一**拍**」而不是「上一条任务」）+ `aria-label`，且随拍数动态更新 | 守卫断言 title 含「上一拍」与「第 N/M 拍」 |
| ⑤ | A/B 拼图画布留白偏大 | 自写 `ab-stitch.py`：① 裁掉四周纯色边 ② **按高度对齐**（原版按宽度对齐 ⇒ 矮的那张下面空一大片）③ `--crop` 先裁到「面板那一列」再拼 | `ab-panel.png`（841×849，两侧等高）、`ab-page.png`（948×891，裁掉大片空战场） |

**额外发现并修掉的一条（不在清单里，但同源）：**
面板底色是 88% 透明 ⇒ 战场文字透上来压着面板正文（见 §2）。本单把面板底色改成
「半透明 overlay + 不透明面板色」双层 ⇒ 等效不透明，换皮不用改代码。
这一条没有单列在 P2 清单里，是因为它是看图时才发现的（正是「真看图」的价值）。

## 4. 门禁

| 门禁 | 结果 |
|---|---|
| `npm run typecheck` | **0 错**（含 `build:task-engine`） |
| `npm run typecheck:app` | **0 错** |
| `npm run typecheck:tests` | **0 错** |
| `npx eslint --cache src/hud/components/demo-mode/demo-playback.ts src/hud/components/demo-mode/battle-report.ts` | **0 错 0 警**（`__tests__/` 目录被仓内 `ignorePatterns` 排除，属既有规则） |
| `npx jest src/hud src/app/__tests__` | **380 套件 / 5564 例全绿**（`--maxWorkers=4`，58s）。第一轮曾红 1 例（`gateway-boot-health-sequence`：起真网关后等 `/api/health` 首响 < 5000ms 的时序断言），**单跑即绿**、第二轮整轮全绿 ⇒ 负载抖动，与本单改动无关（本单只碰 `src/hud/components/demo-mode/*`） |
| 新增守卫 | `src/hud/__tests__/demo-panel-readability.test.ts`：**23 例**（对比度 18 + 结构/明细 5） |

## 5. 裁决

**B 胜出（五条 P2 债全部落地，且没有引入新债）。**

- ①~④ 都是「看得见的差别」：拼图左右并排就能读出来，不需要读代码。
- ⑤ 的改进是**可量**的：原版拼图两张图按宽度对齐、矮的那张下面空一大片；
  新版等高 + 裁边 + 裁列，拼接画布里全是可比的内容。
- 没有为了好看牺牲诚实：**所有数字仍来自真实结果信封**（12 拍 / 21 通过 / 16m 42s /
  `stratix/task_1797438716676_3`），战报卡里没有任何新造的字段；
  角色显示名查不到时**写「显示名未记录」**，不编名字也不重复打 id。

**自评边界（诚实起见）：** 本裁决由**本单执行者自评**，不是独立评审 agent。
父会话若要独立复核，请真看 `ab-panel.png` / `ab-page.png` 并按 UI-LENSES 25 条重判。

## 6. 剩余项（如实列出，不默默丢）

| # | 现象 | 位置 | 为什么没在本单修 | 建议 |
|---|---|---|---|---|
| R1 | 像素皮的 `--srf-danger` 在面板底色上只有 **3.75:1**（不达 AA 正文 4.5） | `src/hud/theme/tokens-pixel.css` | 改 token = **全 HUD 换皮**的影响面，超出「演示面板打磨」的范围 | 面板已用「彩色符号 + 正文色」绕开（正文可读）；token 本身留给皮肤层单独立项 |
| R2 | 活机 18 个角色 ⇒ `UnitLayer` 精灵表 LRU 驱逐活锁 ⇒ 整页起不来 | `src/world/objects/unit-layer.ts` | 写范围不含 `src/world/**` | 取证脚本掐素材请求绕行（§1 偏差 1）；根治要么调上限、要么按实例过滤单位 |
| R3 | 战报卡 **PNG 导出**里验证命令仍只截成一行（面板里可展开，PNG 里没有「展开」这个概念） | `src/hud/components/demo-mode/battle-report.ts` | PNG 是 960×540 固定版面；已改为超长截断成省略号，不再溢出画布 | 要完整路径就得给 PNG 加「明细页」，属另开一刀 |
| R4 | 战报卡的**任务标题**仍会折成两行并以省略号收尾 | `drawBattleReport`（`wrapCanvasText` 2 行上限） | 既有行为，非本单引入 | 标题很长时在面板里给 `title` 提示（可另开） |
| R5 | 本轮只在**默认皮肤**下取证（活机是默认皮） | 取证 | 换皮要重启活机 | 对比度守卫已覆盖 8 套皮肤的**数值**；像素皮/海洋皮的面板实拍留给下一轮 |

## 7. 复现

```bash
# 0) 素材：本 worktree 没有 LPC 素材 ⇒ 软链主检出（gitignored，不进交付）
ln -s /home/hotjp/Work/stratix-autopilot/assets/spritesheets assets/spritesheets
ln -s /home/hotjp/Work/stratix-autopilot/assets/sheet_definitions assets/sheet_definitions

# 1) 起取证用 vite（world-sync 必须指自己的端口；/api 与 /ws 都指向同一台 service）
STRATIX_WORLD_SYNC_URL=ws://127.0.0.1:7730/ws/world-sync \
  npx vite --config reports/ui-ab/2026-12-17-demo-mode-p2/vite.capture.mjs

# 2) 抓图（A = 改代码前；B = 改代码后。同一份脚本，只换代码版本）
node reports/ui-ab/2026-12-17-demo-mode-p2/capture-demo-mode-ab.mjs \
  http://127.0.0.1:7730/ reports/ui-ab/2026-12-17-demo-mode-p2/a oneclick
node reports/ui-ab/2026-12-17-demo-mode-p2/capture-demo-mode-ab.mjs \
  http://127.0.0.1:7730/ reports/ui-ab/2026-12-17-demo-mode-p2/b oneclick

# 3) 拼图（面板特写 / 整页裁到面板列）
cd reports/ui-ab/2026-12-17-demo-mode-p2
python3 ab-stitch.py a-panel.png b-panel.png ab-panel.png "A - baseline (before)" "B - candidate (after)"
python3 ab-stitch.py a-page.png  b-page.png  ab-page.png  "A - baseline (before)" "B - candidate (after)" --crop=980,1440,60,900
```

**脚本与原版的关系（不装成全新发明）：**
`capture-demo-mode-ab.mjs` 是 `reports/ui-ab/2026-12-16-demo-mode-m0/capture-demo-mode-ab.mjs`
的**副本 + 三处取证环境改动**（掐素材请求绕开活锁 / force 点击 / 超时放宽），剧本本身逐字沿用。
`ab-stitch.py` 是 `reports/ui-ab/2026-12-16-swimlane/ab-stitch.py` 的副本 + 画布利用率改造
（裁边 / 等高对齐 / `--crop`）。
