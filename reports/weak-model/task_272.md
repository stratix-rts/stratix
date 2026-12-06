# task_272 执行报告（弱模型验证轮 R1）

**任务**：prompt 长度一把尺子（码点）+ core 拒收原因如实透出

---

## 一、执行事实

| 项 | 值 |
|---|---|
| 执行者 | 拾薪（弱模型工程验证轮 worker） |
| 实际模型身份 | `MiniMax-M3.1-Flash`（由本会话 harness 自报；无法从上游响应体回读模型字段，故以 harness 自报值为准） |
| worktree | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796595638745_30/worktree` |
| 分支 | `autopilot/task-272-prompt-length-ruler` |
| 基线 HEAD（开工时） | `756addc6244adc656bfd571e5f25f2f664c9c6e8`（= `origin/master` 当时点 `756addc6`） |
| 返工轮次 | **0**（本轮内无返工） |
| 一次通过率 | **待父会话复核** —— 本 worker 无权判定，不预写通过 |
| 报告时间（真实 `date -u`） | `2026-12-06T22:38:05Z`（本地 CST 2026-12-07 06:38） |
| 越界（写范围外）改动文件数 | **0** |

改动统计（`git diff --numstat`，报告写入前）：

```
36   0  src/core/__tests__/task.test.ts
19   2  src/core/task/manager.ts
 6   0  src/core/types.ts
97   0  src/stratix-gateway/mcp/__tests__/task.test.ts
28   1  src/stratix-gateway/mcp/tools/task.ts
```

合计 5 个文件、186 增 3 删，**全部落在合同允许的写范围内**；`git status --short` 除这 5 个文件外无任何未跟踪/越界文件（`packages/task-engine/dist/` 是 typecheck 脚本产出的构建物，已被 `.gitignore` 的 `dist/` 覆盖，`git status` 不显示）。

---

## 二、A–D 逐条「做了什么」

### A. 一把尺子：core 的长度判定切到码点 ✅

**改的文件**：`src/core/task/manager.ts`、`src/core/types.ts`

1. **`src/core/task/manager.ts`（判定）** —— 原来 `prompt.length > MAX_TASK_PROMPT_LEN`（UTF-16 code unit），改成按码点判：

   ```ts
   if (codePointLength(prompt) > MAX_TASK_PROMPT_LEN) {
     this.notify('warn', `任务指令过长（上限 ${MAX_TASK_PROMPT_LEN} 码点）`);
     return null;
   }
   ```

   空值判断**未动**（仍是 `prompt.length === 0` → 「任务指令不能为空」），上限值 `20_000` 也**未动**。

2. **`src/core/task/manager.ts`（新助手函数）** —— 文件内新增模块级纯函数（放在文件底 `firstLine` 旁）：

   ```ts
   function codePointLength(text: string): number {
     return Array.from(text).length;
   }
   ```

   为什么自己写而不 import MCP 侧的 `countCodePoints`：core 是下层，gateway 在 core 之上（分层方向 gateway → core），core 反向 import gateway 会造成环依赖。`Array.from(text).length` 与 `[...text].length` 等价，也与 core 内既有写法 `src/core/character/profile.ts` 一致。

3. **`src/core/types.ts`（单一来源的注释）** —— `MAX_TASK_PROMPT_LEN` 的 doc comment 显式写明「单位：码点（Unicode code point），不是 UTF-16 code unit」，并记录 why（emoji 在工具侧放行、core 侧拒收的漂移现象）。**常量的数值未改**。

4. **Notice 文案** —— 「任务指令过长（上限 20000 字）」改为「任务指令过长（上限 20000 **码点**）」。仓库内 grep `任务指令过长` / `上限 20000 字` 确认没有别处（测试、文档、其他代码）依赖旧字面，只有 manager 自身这一处产出点。

**本项刻意没做的事（合同要求「只动这一处判定」）**：其它读取 / 截断 prompt 的地方一律没碰。它们的情况见第四节。

### B. core 拒收原因如实透出 ✅

**改的文件**：`src/stratix-gateway/mcp/tools/task.ts`

派单是 fire-and-forget（runtime 不回传结果），工具只能靠**回读状态差分**确认落地。回读发现「这次派单没建单」时，改造后的分支顺序是：

1. 先查 driver 是否未激活 → 命中则仍是 `driver_not_active`（语义不变）；
2. 再查 **本次派单刚产生**的 warn 级 Notice，文本以「任务指令过长」或「任务指令不能为空」开头：
   - 命中 → 抛 `invalid_arguments`，**message 用 core 那句原文**（`coreRejection.text`，未改写），并带 hint「缩短 prompt（或 title）后重试：需求全文超过 core 的长度上限，core 不建单」；
   - 未命中 → 保持原样抛 `internal_error`「派单未落地：本进程没有 core 运行时接管这条命令」，hint 也保持原语义。

**「刚产生」的判定是有界的**：派单**前**先对 `host.getWorldState().notices` 做 id 快照（`noticeIdsBefore`），回读时只认**不在快照里**的 Notice id。几分钟前的旧 Notice 不会被误当成本次的拒收原因。这一点沿用了仓库里已有的成熟写法（`src/stratix-gateway/mcp/tools/mission.ts:590-626` 的 `noticeIdsBefore` 快照），没有自创机制。

**为什么这条分支在 A 落地后仍有价值**：A 之后工具与 core 同尺，工具自己的零副作用检查会先拦下超长 prompt，core 收不到这种命令 —— 所以「core 拒了、但工具没拦住」这个局面正常路径下不会自然出现。B 要求的这条分支是**纵深**：一旦 core 侧将来换了别的拒收原因、或两侧口径再次漂移，工具会如实说「是 core 拒了你」，而不是甩出「没有 core 运行时接管这条命令」这种把排查方向带偏的话。

**错误码合法性**：`invalid_arguments` 已在 `stratix_task_assign` 工具声明的 `errors` 数组里（`tools/task.ts` 工具定义处），无需改契约。

### C. 工具侧纵深：只加说明性注释，不加代码 ✅

`src/stratix-gateway/mcp/tools/task.ts` 里工具侧原有的码点检查**保留不动**（零副作用拒收），只在上面补了一段注释，说明：

- 工具与 core 现在是同一把尺子（码点），core 的 `assignTask` 判的正是工具拼好的那同一个字符串（`# title\n\nbody`，body 已 trim；core 侧再 trim 一次是恒等操作）⇒ **两侧数值相等**；
- 因此**不需要**再补一道「按 UTF-16 单元算 core 也不会拒收」的额外校验 —— 那道校验只在旧口径下才有意义（旧时 core 按 code unit 判，19999 个 emoji 工具侧放行、core 侧拒收，工具随后误报 `internal_error`）。

**A 是否能让两侧完全一致？——能，且已逐段核对**：

| 环节 | 被测字符串 | 口径 |
|---|---|---|
| MCP 工具 handler | `# ${title}\n\n${body}`（body 已 trim） | 码点 |
| MCP schema 门（`maxLength`） | 原始 `prompt` 入参 | 码点（`validation.ts` 用 `countCodePoints`） |
| core `assignTask` | `input.prompt.trim()` == 上面同一个拼接串（title/body 均已 trim，首字符 `#` 非空白、末字符非空白 ⇒ trim 幂等） | 码点 |

⇒ 工具放行的，core 不会再因长度拒收；core 拒收的，工具已先拒（且是零副作用）。**没有需要单方面放宽某一侧的失衡点**，故合同 C 里「若两侧无法完全一致就停下来写明」的条件**未触发**。

### D. 测试：只新增，不改任何既有断言 ✅

**`src/core/__tests__/task.test.ts`**（+36 行，紧跟在既有的「空 prompt / 超长 prompt → null + warn Notice」用例之后；**该既有用例未被改动**）：

1. `上限按码点判：19999 个星平面字符放行并建单（UTF-16 单元已是 39998）` —— 断言建单成功、`tasks` 长度 1、**且没有**「任务指令过长」Notice；
2. `上限按码点判：20001 个星平面字符拒发，状态不变 + warn Notice` —— 断言返回 `null`、`tasks` 长度 0、`notices[0]` 是 `level:'warn'` / `source:'core/task'` 且文本含「任务指令过长」；
3. `BMP 边界不变：20000 个 ASCII 放行、20001 个 ASCII 拒发` —— 断言 BMP 边界行为与改动前完全一致。

**`src/stratix-gateway/mcp/__tests__/task.test.ts`**（+97 行，紧跟在既有的「prompt 为空 / 超长 → invalid_arguments」用例之后；**该既有用例未被改动**）：

1. `星平面字符（😀）按码点算长度：19999 个照常派单成功（此前被 core 按 UTF-16 单元拒收 → 误报 internal_error）` —— 走**真实 MCP 分发路径**（统一 schema 门 → handler，`callAssignViaGate`），断言 `ok:true`、`status:'queued'`、落库 1 条、库中 prompt 的码点数恰为 19999、无「任务指令过长」Notice；
2. `core 拒收（派单时发「任务指令过长」Notice 且不建单）→ 工具回 invalid_arguments 并透出 core 原句` —— 用夹具制造「core 拒了但工具没拦住」：派单时只 push 一条 warn Notice、不建单；断言抛 `McpToolError`、`code === 'invalid_arguments'`、**message 含 core 那句原文**、hint 含「缩短 prompt」、且没有建单；
3. `派单前就有的旧「任务指令过长」Notice 不当成本次的拒收原因：这次派单正常落地 ⇒ 不受影响` —— 派单前先 push 一条旧 Notice，本次派单正常落地 ⇒ 无报错、库中 1 条任务；
4. `「本次派单刚产生」的判定有界：旧 Notice 在场、这次没落地且无新 Notice ⇒ 仍是 internal_error（不误判成 core 拒收）` —— 断言 `code === 'internal_error'`，证明有界判定真的生效而不是碰巧。

**关于用例 2 为什么用夹具而不是真派单**（已写进测试注释）：A 之后工具会先于 core 拒收（零副作用），真实派单路径下 core 根本收不到这条命令 —— 「core 拒了但工具没拦住」这个状态**只能**由夹具制造。这不是 mock 冒充实现，而是构造一个当前不可达、但逻辑上必须覆盖的分支。

**既有用例改动数：0**（两处都是「在既有用例之后追加」，未删改任何 `expect`）。

---

## 三、验证命令的真实输出摘要（全部为实际执行输出）

全部命令在 worktree 根目录、**串行**执行（不并行跑 jest/eslint/tsc，遵守 CLAUDE.md 硬件保护）。

### 1. `npx jest src/core/__tests__/task.test.ts src/core/__tests__/instance-scope-filter.test.ts src/stratix-gateway/mcp/__tests__/task.test.ts src/stratix-gateway/mcp/__tests__/tool-contract.test.ts --runInBand`

```
Test Suites: 4 passed, 4 total
Tests:       140 passed, 140 total
Snapshots:   0 total
Time:        3.033 s
```
✅ 全绿，无失败、无跳过。

### 2. `npx jest src/core/__tests__ src/app/__tests__/task-service.test.ts --runInBand -t "prompt|指令|过长|assign"`

```
Test Suites: 28 skipped, 12 passed, 12 of 40 total
Tests:       837 skipped, 80 passed, 917 total
Time:        3.487 s
```

✅ 真实用例确实被跑到（80 条通过）。说明：40 个 suite 中 28 个 suite 的**用例名不匹配** `-t` 过滤词，故被标记 skipped（这不是「文件不存在」—— `src/core/__tests__` 目录确实存在且被识别为 40 个 suite）。合同里提到的 `npx jest src/core/task` 是 VOID 路径（该目录下无测试文件），本单改用合同列明的这条真命令，**没有出现「一条都没跑到」的情况，故无需替换命令**。

### 3. `npm run typecheck && npm run typecheck:app && npm run typecheck:tests`

三条全部通过（退出码 0），每条末尾输出 task-engine dist 清单行：
```
[task-engine dist] 清单已写入 .../packages/task-engine/dist/build-manifest.json fingerprint=96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966 files=9
```
✅ 无 TS 报错（tsc 对 src / app / tests 三个 project 分别编译）。

### 4. `npx eslint --max-warnings 0 src/core/task/manager.ts src/core/types.ts src/stratix-gateway/mcp/tools/task.ts`

```
eslint exit=0
```
✅ 零输出、退出码 0（`--max-warnings 0` 下无任何 warning）。注意：**没有把测试文件列入 lint** —— 仓库 `ignorePatterns` 排除了 `**/__tests__/**` 与 `**/*.test.ts`，把测试文件列进 eslint 命令会被判死。

### 5. `git diff --check`

```
diff-check exit=0
```
✅ 无空白错误 / 无冲突标记。

---

## 四、其它按 `.length` 判同一上限的地方（**只列出，本单不改**）

合同 A 要求「若发现别处也按 `.length` 判这个上限，在报告里列出来，不在本单改」。仓库内对 `MAX_TASK_PROMPT_LEN` 的其它判定点：

| 位置 | 现状 | 与本单口径的关系 |
|---|---|---|
| `src/app/services/atlas-collaboration-service.ts:87` | `if (prompt.length > MAX_TASK_PROMPT_LEN)` → `信封与工作指令超过任务 20000 **字**上限` | **仍是 UTF-16 code unit 口径**，与 core/tool 的码点口径不一致；文案也仍写「字」。文件**不在本单写范围**内，未改。 |
| `src/hud/panels/agent-panel.ts:513` | 派发表单 `<textarea maxlength="${MAX_TASK_PROMPT_LEN}">` | HTML `maxlength` 按 **UTF-16 code unit** 计（浏览器规范），⇒ HUD 表单实际比 core 更严（约 10000 个 emoji 就到顶），**方向是偏严不是偏松**，不会造成「两侧结论相反」的不一致。文件不在写范围，未改。 |
| `src/hud/panels/agent-catalog.ts:508` | 注释：「长度上限由 core 守门（MAX_TASK_PROMPT_LEN）—— 表单的 maxlength 已挡住越界输入」 | 仅注释，指向上面那条 maxlength；语义仍成立（偏严）。未改。 |
| `src/core/types.ts:1864`（task.assign 命令的 doc comment） | 「prompt trim 后非空、≤ MAX_TASK_PROMPT_LEN」 | 只说 ≤ 上限、未写单位。合同 A 只要求**常量处**的注释写明单位；此处属另一处文档，按「最小变更」未动。 |
| `src/core/types.ts:453/465/477` | 前序输出截尾（`PREV_OUTPUT_MAX`）相关注释 | 属**产出**侧截断，不是对本上限的判定，按合同「其它读取/截断 prompt 的地方不要顺手改」未动。 |

**结论**：core ↔ MCP 工具 ↔ schema 门这**三处判同一上限的地方现在完全同尺（码点）**；上表前两行是**另外两个入口**（app 层协作派单、HUD 表单），它们仍按 UTF-16 单元判，属于本单写范围外的历史口径，本单按合同**只记录不修改**。

**另一处非越界的观察**（写明供父会话判断，不构成阻塞）：schema 门（`maxLength`）量的是**原始入参**的码点数，handler 量的是 **trim 后**的码点数，因此「原始 prompt 恰好 20000 码点 + 若干尾随空白」会被 schema 门先拒（20001）而 handler 本会接受（trim 后 20000）。这是**既有的**、偏严的差异，不是本单引入的，且方向是「更早拒绝」而非「core 拒了工具却放行」，故不构成 C 项要求的失衡。

---

## 五、未验证 / 未覆盖项（明写，不掩饰）

1. **未跑全量 Jest** —— 按合同「不要跑全量 Jest，父会话负责」。全量回归（含本次改动可能波及的其它 400+ suite）**由父会话执行**。本单只跑了合同点名的 4 个文件 + `src/core/__tests__` + `src/app/__tests__/task-service.test.ts`。
2. **未做真机 / 真进程端到端联调** —— 本单验证在进程内夹具与真 bus（`emitCommand` → runtime → `assignTask` 是同步的，所以回读立刻可见）层面完成；**没有**启动 Electron 或独立 core 进程验证跨进程时序。
3. **一次通过率未判定** —— 待父会话复核后确定，本报告不预写。
4. **模型身份来自 harness 自报** —— 无法从上游响应体回读模型字段；若父会话要求以响应体为准，此处应记为 `unknown`。
5. **`atlas-collaboration-service.ts` / `agent-panel.ts` 的口径不一致仍在** —— 见第四节，本单按合同不越界修改，留给后续单子。
6. **`packages/task-engine/**` 未改** —— 按合同本单不碰该包；三条 typecheck 脚本会重建其 `dist/`（已 gitignore，`git status` 干净）。

---

## 六、结论

A–D 四项合同全部落地，越界改动 0 个文件，五条强制验证命令全部真实执行且全绿，改动是**新增优先、既有断言零改动**（186 增 3 删，3 删全是 `manager.ts` / `tools/task.ts` 里被替换的旧判定与旧文案行）。

报告人：拾薪 · `2026-12-06T22:38:05Z`

## 父会话复核（寻迹，2026-12-07 06:46）

- 结论：**R1 一次通过**。质量返修 0 轮、越界 0 次（Stratix 写范围审计 `passed`、`violations: []`）、人工介入 0 次。通道 Claude Code（worker 自报 `MiniMax-M3.1-Flash`，未从上游响应体回读）。派单 06:27:18 → 终态 06:47:03，约 20 分钟。
- Stratix 门禁实测（G2，专用实例）：受影响 4 套 jest 全绿；`-t \"prompt|指令|过长|assign\"` 过滤集全绿；三段 typecheck 退出码 0；eslint 三个源码文件 0 problems；`git diff --check` rc=0。
- 父会话实跑（集成分支 `autopilot/task-272-prompt-length-ruler-final` = `origin/master 39d65573` + 单提交 `6105f9a8`）：三段 typecheck 0；eslint 0 problems；受影响 + 架构铁律 8 套 **256/256**；**全量 jest：485 套通过（1 套既有 skip）、7549 条通过、0 失败**（`full-jest-272-6105f9a8.log`）。
- 合同核对：
  - **A 一把尺子** ✓：core `assignTask` 改按码点判（`codePointLength`），`MAX_TASK_PROMPT_LEN` 注释写明单位是码点，Notice 文案改「码点」。core 里那份 3 行纯函数不跨层 import gateway 的 `countCodePoints`（分层方向 gateway → core，不反向依赖）—— 接受；它不是导出的契约名，架构铁律 LAW-5 未报。
  - **B 拒收原因如实透出** ✓：派单前取 Notice id 快照；落地回读发现没建单时，只在「本次派单之后新增的 warn 级 Notice 且文案以『任务指令过长 / 任务指令不能为空』开头」时回 `invalid_arguments`（用 core 原句），否则保持 `internal_error` 的既有含义。
  - **C 纵深** ✓：只加说明性注释，不加代码 —— A 落地后两侧同尺。
  - **D 测试** ✓：core 追加星平面字符边界（19999 放行 / 20001 拒发）与 BMP 边界；MCP 追加 4 条（不再 `internal_error`、夹具拒收回 `invalid_arguments`、旧 Notice 不受影响、无 Notice 仍是 `internal_error`）；既有断言 0 改动。
- **worker 列出、本单不改的遗留**（已记 LRA task_276，P2）：`src/app/services/atlas-collaboration-service.ts` 仍按 UTF-16 单元判同一上限（文案仍写「字」）；HUD 派发表单的 `textarea maxlength` 按浏览器规范是 UTF-16 单元（方向偏严，不会造成两侧结论相反）。
- **未验证项（如实）**：没有起 Electron / 独立 core 进程做跨进程端到端 —— 进程内夹具 + 真 bus（`emitCommand` → runtime → `assignTask` 同步）层面完成；真机验证随发版后的实跑任务一并做。
