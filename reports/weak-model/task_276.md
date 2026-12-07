# task_276 R1c —— Atlas 协作派单改按码点判上限

> 合同：Atlas 协作派单（`atlas-collaboration-service.ts`）的长度判定从 UTF-16 code unit 改成**码点**，
> 与 core 的 `assignTask`、MCP 工具同一把尺子；HUD 派发表单只补注释不改行为；测试只增不删。

---

## 一、执行事实

| 项 | 事实 |
|---|---|
| 执行时间（UTC） | 起 `2026-12-07T02:52:56Z` / 报告 `2026-12-07T03:03:11Z`（真实 `date -u` 输出） |
| worktree 绝对路径 | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796611971963_1/worktree` |
| 分支 | `autopilot/task-276-atlas-prompt-codepoints-r2`（Stratix 已建，未 `git checkout -b`） |
| 真实模型标识 | **harness 自报 `MiniMax-M3.1-Flash`**；无法从上游响应体回读模型字段 —— 若父会话以响应体为准，此处记 `unknown` |
| 返修轮数 | **0**。R1 / R1b（2026-12-07 07:51–07:54）均为上游 429 打断、**零改动**的通道事故，不计返修 |
| 一次通过率 | **本报告不预写** —— 由父会话复核后判定 |
| 越界文件数 | **0**（改动 3 个文件 + 本报告 1 个新文件，全部在合同写范围内；`packages/task-engine/dist/` 由 typecheck 重建，gitignored，`git status` 不出现） |
| 提交 | 一个 commit，message 含 `task_276`；无 push / PR / merge / rebase / amend |

---

## 二、A —— Atlas 协作派单改按码点（`src/app/services/atlas-collaboration-service.ts`）

### 做了什么

1. **新增本文件内的 3 行纯函数**（L61–69）
   ```ts
   function codePointLength(text: string): number {
     return Array.from(text).length;
   }
   ```
   注释写明与 core 的 `assignTask` / MCP 的 `countCodePoints` 同一把尺子，以及**为什么不 import core**
   （core 的 `codePointLength` 未导出，app → core 分层虽允许，但为一个 3 行纯函数开 core 导出面不值）。

2. **新增 `tooLong()` 失败信封**（L71–76）：文案 `信封与工作指令超过任务 20000 码点上限`
   —— 「字」按合同改成「码点」。两条拒绝路径共用同一句文案。

3. **改 `assign` 的判定**（L103–137）
   - 判定式从 `prompt.length > MAX_TASK_PROMPT_LEN` 改为 `codePointLength(prompt) > MAX_TASK_PROMPT_LEN`（L123）；
   - `assign` 签名由 `(targetCharacterId, prompt, driver)` 改为 `(targetCharacterId, prompt, taskPrompt, driver)`：
     - `prompt` = **工作指令**（副驾/用户给的内容，长度上限按它判）；
     - `taskPrompt` = 实际投给 core 的任务提示（信封 + 指令），由 core 再守一道。
   - 新增失败分支（L128–134）：core 拒收时先分清「太长」与「其它原因」—— 合计超上限时如实报长度
     （同为码点口径），不再把「超上限」误报成「创建失败」。
     **why 保留**：改口径前，这一区间（指令没超、但信封 + 指令超）报的就是长度错误；不保留会把既有报错退回去。

4. **两个调用点补参数**（L156–161 / L208–213）：`injectContract` 传 `input.prompt.trim()`，
   `deliverMessage` 传 `(input.prompt ?? '').trim()`。
   **why trim**：core 的 `assignTask` 量的是 trim 后的 prompt（`input.prompt.trim()`），这里量同一个对象。

### 一处必须说清的口径判断（写范围未越，但改了「量什么」）

合同 A 写「`assign` 的判定改为按**码点**」，同时合同 C 给出三组数字：
`'😀'.repeat(19999)` 放行、`'😀'.repeat(20001)` 拒、`'a'.repeat(20000)` 放行。
这两条只有一种读法能同时成立：**闸门量的必须是「工作指令」，不是「信封 + 指令」**。

事实依据（实测，非估算）：契约注入信封的固定开销为 **286 码点**
（`renderAtlasContractInjection(contract, '')` 的码点长度）。所以若按「信封 + 指令」判，
`'a'.repeat(20000)` 的合计是 20286 码点 > 20000，**必被拒** —— 合同 C 的「20000 放行」在那种读法下
根本不可达。反过来，按「工作指令」判，与 core 直派路径量的就是同一个对象（core 在直派路径上量的
也是指令本身），恰好就是 task_272 §4 说的「同一批输入两个入口结论相反」要消除的那一处。

量「指令」的口径下，「信封 + 指令」的合计上限由 core 兜底 —— 失败分支如实报长度（仍用同一把尺子）。
两侧对**同一条指令**的结论因此一致；剩余的差异只有信封这段固定开销（结构性事实，与本次口径无关）。

### 明确没做

- 未从 gateway / core import 任何计数函数；未导出 core 的 `codePointLength`；未改 `core/types.ts` 的常量与注释。
- 未改其它读取 / 截断 prompt 的地方（`sendMessage` 的 subject/body/artifactPath 上限、core 的 `PREV_OUTPUT_MAX` 等）。
- 未改 `sendMessage` / `listMessages` / `getMessage` / `deliverMessage` 的其它分支逻辑。

---

## 三、B —— HUD 表单保持原样，只补注释（`src/hud/panels/agent-panel.ts`）

- `<textarea maxlength="${MAX_TASK_PROMPT_LEN}">` **一个字节未改**（L514–520，属性仍在原位）。
- 在其上方补了 5 行 HTML 注释（L509–513），写明三件事：
  1. HTML 规范按 **UTF-16 code unit** 计 `maxlength`，而上限的单位是**码点**；
  2. 一个星平面字符占 2 个单元 ⇒ 该属性比 core 的守门**偏严**（约 10000 个 emoji 就到顶）；
  3. **why 不改**：方向是偏严不是偏松 —— 只会更早拦住输入，不会造成「core 拒了、表单却放行」的
     两侧结论相反（task_272 §4 遗留结论，task_276 只补注释不改行为）。

---

## 四、C —— 测试（只增不删；既有断言一条未改）

文件：`src/app/__tests__/atlas-collaboration-service.test.ts`（新增 156 行，既有 3 条用例的断言**逐字未动**）。

新增夹具（不改既有 `harness()`，另起一个）：
- `codePoints()`（L205）：测试侧的码点计数。
- `stubHarness()`（L213–254）：**桩化任务管理器**（`assignTask` 是 `jest.fn`），把 core 自己的守门
  （长度 / 名额 / 档案）摘到断言之外 —— 本组用例要测的是**服务层那道闸门**的口径；桩化任务管理器
  是常规做法，也让「派了 / 没派」可以被直接观察（合同 C 点名要断言 `tasks.assignTask` 的调用次数）。

新增用例（`describe('Atlas 协作派单长度按码点判（task_276）')`，L256 起）：

| 用例 | 位置 | 断言 |
|---|---|---|
| 含星平面字符的指令按码点判 | L257 | `'😀'.repeat(19999)`（19999 码点 / 39998 单元）⇒ `ok: true`，`assignTask` **被调用 1 次**；`'😀'.repeat(20001)` ⇒ `invalid-input`、`assignTask` **调用次数不变（仍是 1）**、文案含「**码点**」 |
| BMP 边界不变 | L284 | `'a'.repeat(20000)` ⇒ 放行（`assignTask` 1 次）；`'a'.repeat(20001)` ⇒ `invalid-input`、调用次数不变、文案含「码点」 |
| 真实派单路径（真 core） | L310 | 用**真任务管理器**跑一遍：算出生效信封开销（286 码点），令「指令 + 信封 = 恰好 20000 码点」⇒ 放行且落库任务的 prompt 实测 20000 码点；再 +1 码点 ⇒ `invalid-input` + 文案含「码点」 |

**新用例在旧实现上确实会红**（把 `atlas-collaboration-service.ts` 临时换回 `HEAD` 版本实跑，随后已还原）：
```
✕ 含星平面字符的指令按码点判：19999 个 emoji 放行、20001 个 emoji 拒（不再按 UTF-16 单元误拒）
✕ BMP 边界不变：20000 个字符放行、20001 个字符拒
✕ 真实派单路径：合计恰好 20000 码点的星平面指令放行（旧 UTF-16 口径下这批输入会被误拒）
Tests: 3 failed, 3 passed, 6 total
```
（既有 3 条用例在旧实现上仍绿 ⇒ 未被我的改动「带绿」。）

---

## 五、验证命令的真实输出摘要

全部四条**真实执行**，按合同顺序：

1. `npx jest src/app/__tests__/atlas-collaboration-service.test.ts src/hud/__tests__/agent-panel.test.ts src/core/__tests__/task.test.ts src/architecture --runInBand`
   → `Test Suites: 6 passed, 6 total` / `Tests: 131 passed, 131 total` / `Time: 5.8 s`（6 套：atlas-collaboration、agent-panel、core/task、architecture 三套）
   （首轮实跑 7.816 s / 131 passed；加 trim 对齐后复跑 5.8 s / 131 passed，两轮均全绿。）

2. `npm run typecheck && npm run typecheck:app && npm run typecheck:tests`
   → `typecheck rc=0` / `typecheck:app rc=0` / `typecheck:tests rc=0`（三段各自单独复跑过，均 0；无 TS 报错输出）

3. `npx eslint --max-warnings 0 src/app/services/atlas-collaboration-service.ts src/hud/panels/agent-panel.ts`
   → `eslint rc=0`（0 problems，0 warnings）

4. `git diff --check` → `diff --check rc=0`（无空白问题）

补跑（非合同要求，用于证明新用例不是空跑）：
5. 把 `src/app/services/atlas-collaboration-service.ts` 临时换回 `HEAD` 版本跑新用例 → 3 failed / 3 passed（见上），随后 `cp` 还原。

---

## 六、未验证 / 未覆盖项（明写，不掩饰）

1. **未跑全量 Jest** —— 按合同「不要跑全量 Jest，父会话负责」。全量回归由父会话执行。
2. **未做真机 / 独立进程端到端联调** —— 验证在进程内夹具 + 真 core `assignTask` 层面完成；
   没有起 Electron 或独立 core 进程验证跨进程时序。
3. **一次通过率未判定** —— 待父会话复核后确定，本报告不预写。
4. **模型身份来自 harness 自报**（`MiniMax-M3.1-Flash`），未从上游响应体回读；以响应体为准则记 `unknown`。
5. **「信封 + 指令」合计上限仍比 core 直派路径严约 286 码点** —— 这是信封本身的固定开销，
   本单未动（要消掉它得改 core 的限额语义或缩短信封，均超出合同写范围）。已在第二节写明。
6. **`agent-catalog.ts:508` 那条注释未动** —— task_272 §4 列过，指向上面那条 `maxlength`，
   语义仍成立（偏严）；不在本单写范围。
7. **`packages/task-engine/**` 未改** —— 三段 typecheck 会重建其 `dist/`（已 gitignore）。

---

## 七、结论

A–C 三项合同全部落地：Atlas 协作派单的长度闸门改按**码点**、文案「字」→「码点」；
HUD 表单只补注释、`maxlength` 一字未改；测试只增 3 条用例、既有断言一条未改，
且这 3 条在旧实现上确实会红。四条强制验证命令全部真实执行且全绿。
越界改动 0 个文件。

改动文件清单：
- `src/app/services/atlas-collaboration-service.ts`（L61–76 新增两个纯函数；L103–137 `assign` 改判定并加失败分支；L156–161 / L208–213 两个调用点补参数）
- `src/hud/panels/agent-panel.ts`（L509–513 只加注释）
- `src/app/__tests__/atlas-collaboration-service.test.ts`（L205–254 新增夹具；L256–341 新增 3 条用例）
- `reports/weak-model/task_276.md`（本文件）

报告人：织云 · `2026-12-07T03:03:11Z`

---

## 父会话复核（寻迹，2026-12-07 11:06–11:10）

- 结论：**R1c 一次通过**。质量返修 0 轮、越界 0 次（Stratix 写范围审计 `passed`、`violations: []`）、人工介入 0 次。通道 Claude Code（worker 自报 `MiniMax-M3.1-Flash`，未从上游响应体回读）。派单 10:52 → 终态 11:05，约 12.5 分钟。R1 / R1b 为通道事故（上游 429、零改动），不计返修。
- Stratix 门禁实测（G2，专用实例 424adeb7）：受影响 + 架构铁律 6 套全绿；三段 typecheck 退出码 0；eslint 0 problems；`git diff --check` rc=0。
- 父会话实跑（集成分支 `autopilot/task-276-atlas-prompt-codepoints-final` = `origin/master 424adeb7` + 单提交 `82793bea`）：三段 typecheck 0；eslint 0 problems；受影响 + 架构铁律 6 套 **131/131**；**全量 jest：490 套通过（1 套既有 skip）、7758 条通过、19 条既有 skip、0 失败**。
- 合同核对：
  - **A 按码点** ✓：本文件内 3 行纯函数 `codePointLength`，没有从 core / gateway import；文案「字」改「码点」。
  - **「量什么」的口径判断 —— 接受，且是 worker 纠正了父会话 SPEC 的自相矛盾**：SPEC 的测试 C 写「`'a'.repeat(20000)` 放行」，但契约注入信封固定占 286 码点 —— 若按「信封 + 指令」判，20000 个字符的指令合计 20286 必被拒，那条验收根本不可达。worker 实测出这个数字，把闸门改成量**工作指令**（trim 后），「信封 + 指令」的合计上限交给 core 兜底、core 拒收时如实报长度而不是误报「创建失败」，并在报告里单列一节说明。既有报错区间（指令没超、合计超）仍报长度错误，没有退回去。
  - **B 表单只补注释** ✓：`<textarea maxlength>` 一个字节未改。
  - **C 测试** ✓：三组数字逐条对上，另有「真实派单路径」用真 core 钉住合计恰好 20000 / +1 的边界；既有 3 条用例断言逐字未动（测试文件唯一删掉的一行是被扩写的 import）；新用例在旧实现上实测 3 红。
- **未验证项（如实）**：真机 Atlas 协作派单口喂一条含星平面字符的指令 —— 等专用服务重启到含本提交的 master 后，若有机会经 Atlas 协作入口派单再回填；本单行为变化只影响含星平面字符且贴近 20000 码点上限的指令，常规派单零变化。
