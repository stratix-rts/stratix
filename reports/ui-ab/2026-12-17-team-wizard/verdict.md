# A/B 裁决 —— 一句话建队向导 UI（mission_1797444818877_8 · 织云 · 2026-12-17）

> 依据：`/home/hotjp/Work/stratix-docs/docs/UI-AB-REVIEW.md` §2 协议（两版同源 / 同数据同视角 / 逐屏截图 /
> 左右拼图 / agent 裁决 / 记录落地）与 §3 红线（不许为了好看牺牲诚实、不许只截好看的屏、不许换数据）。

---

## 1. 两版是什么（只换代码版本）

| | 前（A · 基线） | 后（B · 候选） |
|---|---|---|
| 代码 | `baseline/task-board.ts` = `git show HEAD:src/hud/panels/task-board.ts` 的**副本** | 仓内当前实现 `src/hud/panels/task-board.ts` + 新增 `src/hud/components/team-wizard/` |
| 差异 | **只有 import 路径**（副本要放在 `reports/` 下，引用要改成仓根相对） | 新增一个头栏入口 + 一个向导屏 |

副本与基线的逐字差异（`diff <(git show HEAD:src/hud/panels/task-board.ts) baseline/task-board.ts`）
**只有 7 行 import 的路径**（`'../../app/services/task-result'` 等改成 `'../../../../src/...'`），
没有第二处改动 —— 基线不是手抄的。

- 取证页：`evidence.html` + `evidence.ts`（`?variant=before|after`、`?case=fallback`）
- 基线副本：`baseline/task-board.ts`
- dev server：`vite.ab.mjs`（端口 7731；`@stratix-rts/task-engine` 别名指向**本 worktree** 的
  `packages/task-engine/src/index.ts` —— node_modules 里那条软链指向另一份检出，在仓外会被 fs.allow 拒）
- 截图脚本：`capture.mjs`（系统 chromium `/usr/bin/chromium`；playwright 自带浏览器本机没下载）
- 拼图：`ab-stitch-cjk.py`（显式指定 Noto Sans CJK —— ImageMagick 默认字体渲染中文是空白方块）

## 2. 同数据 / 同视口 / 同交互路径

- **同视口**：1440×900，deviceScaleFactor=1，两轮完全一致。
- **同夹具**：**同一个** `evidence.ts` 里的假看板读口与假世界状态（8 条长标题编组任务 + 空的四列），
  两版读的是同一份。取证页**不连后端** —— 队形预览来自假端口，形状与后端 `TeamPreview` 同形。
- **同交互路径**：两版都只做「加载看板 → 看头栏」；后版多一步「点『建队』→ 写一句话 → 生成预览」。

## 3. 逐屏截图与拼图

| 文件 | 内容 |
|---|---|
| `ab-team-wizard-entry.png` | **头栏入口对比**（裁剪到看板头栏一行）：A = 编排 / 战果 / 刷新；B = 编排 / 战果 / **建队** / 刷新 |
| `ab-team-wizard-screen.png` | **整屏对比**：A = 基线看板（没有「建队这件事」的界面）；B = 一句话建队向导（预览态） |
| `ab-team-wizard-fallback.png` | **失败态对比**：B = 歧义兜底（message 红色 + suggestion 黄色，原样透出，不画队形） |
| 单张原图 | `before-board.png` / `before-header.png` / `after-board.png` / `after-header.png` / `after-wizard.png` / `after-wizard-fallback.png` |

## 4. 裁决

**后版（B）胜出，且没有踩红线。**

理由：

1. **多了一条真能力，不是多了一块装饰**：基线里「一句话建队」这件事在界面上**根本不存在**
   （无入口、无输入、无预览、无确认）；后版把它接上了 —— 头栏一个入口，一屏向导，
   预览态就把队形（编排者 / 工人 ×2 / 复核者）、§3 护栏全清单、将要派发的 5 条命令摘要摊开给用户看。
2. **诚实性没有被牺牲**：B 侧把「待确认（尚未建队）」标成胶囊，把停止条件 / 返修轮次 / 超时 /
   在制品上限 / 确认者 / 一键停止端点**逐条**列出来；失败态（`ab-team-wizard-fallback.png`）
   原样显示后端的 message 与 suggestion，**不画任何队形**（认不出就不猜）。
3. **红线逐条自查**：
   - 「不许为了好看牺牲诚实」—— 通过：字段缺失写「未记录 / 未立」，不编 id；
   - 「不许只截好看的屏」—— 覆盖**空态**（四列全 0 + 待办 8 条）、**失败态**（歧义兜底）、
     **长文本**（8 条长标题待办 + 护栏长句 + 命令摘要）、**大数据量**（待办 8 条、命令 5 条、
     护栏 8 项）；
   - 「不许换数据让 B 显得更好」—— 通过：夹具是同一个文件里的同一份数据；
   - 「评审要真的看图」—— 本裁决的三张拼图都是**实际渲染截图**（不是代码推断）。

## 5. 偏差全写明（不藏）

1. **取证页不是真机**：用的是仓库真实组件 + 假夹具（不连网关、不起战场）。
    ⇒ 界面**布局与渲染路径**是真的；**数据**是夹具。理由：本单只改 HUD 一处，
     真机 A/B 需要两套独立端口的完整实例（7723/7724 那一套的 vite 根目录不是本 worktree），
     成本与收益不成比例 —— 真实链路由 §6 的守卫覆盖。
2. **基线副本放在 `reports/` 下**：所以它的 import 路径必须改（7 行），这是**唯一**的偏差，
   已在 §1 逐字列出，差异可用 `diff` 复核。
3. **失败态只拍了歧义一种**：网络失败 / 400 / 404 三种失败态由守卫用例覆盖
   （`src/hud/__tests__/team-wizard.test.ts` ⑥），截图里没有（取证页的假端口只模拟了歧义兜底）。
4. **「后」侧的向导屏与看板不同屏**：拼图 `ab-team-wizard-screen.png` 的 B 侧是**向导屏**
   （它本来就是新屏），A 侧无对应屏 —— 这是「新增能力」的性质，不是「改坏了别处」；
   头栏级别的同屏对比见 `ab-team-wizard-entry.png`。
5. **取证期间发现并修掉了两个真问题**（截图才看得见，单测看不见）：
   ① 组件的 `<style>` 漏了标签 ⇒ 整段 CSS 当正文渲染；
   ② 组件没自己 `defineStratButton()` ⇒ 按钮（确认建队 / 取消 / 关闭）全是看不见的自定义元素。
   两处都已修，修完重拍 —— 上面三张拼图是**修完之后**的图。

## 6. 与红线之外的补充（诚实边界）

- 本轮**没有**在真机上点过「确认建队」（那会真建 4 个角色 + 1 个任务）；写面行为由守卫
  ⑦「确认请求逐字带 confirmed 的确认者与幂等键」与后端既有守门覆盖。
- 浮层档位按仓库登记制度在 `src/hud/theme/layer-tokens.ts` 的 `OVERLAY_REGISTRY` 里
  新增了一行 `team-wizard`（modal / full-screen / #hud-side）—— 新增浮层必须登记，这是仓库硬规矩。
