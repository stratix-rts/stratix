# W6 · 终评常态化进列车（final review in train）

- 被测提交：`3aa934b6`（五条门禁在它上面跑；工作树与提交零差异，`git status --porcelain` 仅剩本报告）
- 合同：`designs-2026-12-09/sac/specs/W6-final-review-in-train.md`（来源 PLATFORM-DESIGN §9 wave-e：
  今天每波手动排终评（R5/R6/R7 模式），把它内建进列车）
- 日期：2026-12-11 ｜ 运行时 Node `v23.11.1`（mise，cpu-lock 串行跑门禁）
- 分支：`sac/w6-final-review`（基线 master 头 `4a81c4f0`，v-wave-d2）；不切分支不 push 不 merge
- 铁律遵守：合并 / 幂等 / 门禁 / 冲突合同语义一概没动（只加步骤与 `--skip-final-review` /
  `--final-review` 两个开关档）；测试零删零 skip（既有 19 条 skipped 与批次基线相同）

## 一、交付了什么

**1. `scripts/sac-merge-train.mjs` 波级终评步骤（`--final-review` 缺省开，`--skip-final-review` 关）**

波内切片全合入后、进 master（push / PR）前，自动跑一轮**跨模型快评**（只验本轮 diff 闭环）：

- **CC 无头**，复用 `tmp/sac/cc-run.sh` 的调用形态：`timeout 7200 claude -p "$(cat <brief>)" --model <模型>
  --permission-mode bypassPermissions --output-format json`，cwd = 目标检出；解析 `result` 文本当评审员输出，
  非 JSON 信封（注入命令输出裸文本）就整段当文本。
- **brief 模板**（合同点名三件套）：本轮 `git diff <base>..HEAD`（内嵌、超 2000 行截断并指路 git 自查）
  ＋ 切片清单与逐切片 `git diff --stat <合并提交>^1 <合并提交>` ＋ 逐切片验收点（交付物在 diff 里 /
  没越界 / 测试随代码走 / 没有一眼破损）；末尾是输出格式合同（findings 行格式 + 最后一行
  `verdict: approve` 或 `verdict: request_changes`）。
- **verdict 解析**：从后往前扫、最后一个合法 verdict 行赢（口径同评审裁决的 last-valid-wins）；
  容忍加粗 / 列表记号，只认 approve（含 approved）/ request_changes 两个词族。
  **approve → 放行；request_changes → 停车**（findings 摘要进 stdout 与报告，没有 push / 开 PR）；
  **verdict 读不出 → 按拦截处理**（宁可拦错不可放错）；**CC 调用失败（rc≠0 或 envelope is_error）→ 拦截**。
- **终评报告**落 `<repo>/reports/sac/REVIEW-final-<日期>.md`：verdict ＋ 切片清单 ＋ findings ＋
  终评员原始输出（全文，800 行封顶）＋ stderr 尾部；brief 全文以 `.brief.md` 并排落盘（证据）。
  同日重跑撞名加 `-run-<时刻>[-<序>]` 后缀，不覆盖旧报告。`STRATIX_FINAL_REVIEW_REPORT` 可整体改路径。
- **配置**：`STRATIX_FINAL_REVIEW_MODEL` 覆盖模型（缺省 `MiniMax-M3.1-Flash`）；
  `STRATIX_FINAL_REVIEW_CMD` 供测试注入 mock（生产不要设）；`SAC_MT_FINAL_REVIEW_TIMEOUT_SEC`
  （缺省 7200）与 `SAC_MT_FINAL_REVIEW_DIFF_LINES`（缺省 2000）两个量档。
- 终评是 LLM 调用（非 CPU 密集），**不占 `SAC_CPU_LOCK`**——持锁二十分钟会把别的 agent 的 jest 卡死。

**2. 列车语义零改动（合同边界「_30 只加步骤」）**

- 合并顺序、幂等跳过、冲突即停 + abort、门禁串行、`diff --check` 收尾、push / PR / master 保护全部原样。
- 终评插在 `diff --check` 之后、push 之前：`diff --check` 红就不烧这次 LLM 调用（直接判失败）；
  终评没放行则 push 块整体不走，报告写明「按『approve 才放行』不 push」，且人工提示区给的是
  「findings 处理完重跑列车，别绕过终评人工推」，不是误导性的「需要人自己推」。
- `--skip-final-review` 是显式绕过 = 人签字放行：跳过档照旧 push，报告写明「这轮没有终评背书」。
- 列车报告加 §4 跨模型终评节，原「留给人的提示」「口径与说明」顺延为 §5/§6；§0 结论加一行终评状态。
  终评被跳过 / 未跑（前面已失败）时 §4 照常出现并写明原因——报告结构可预期。

**3. 测试（合同点名三路 + 一路安全网；CC 全程注入 mock，不真调）**

`tests/sac-merge-train.test.ts` 新增四条（7 条既有零改动全绿）：

| 用例 | 路径 | 关键断言 |
|---|---|---|
| 终评缺省开 | 触发 | mock CC 恰被调用一次；brief 含切片名 / diff 范围 / verdict 合同；REVIEW-final 落地含 verdict 与切片；**退出码 0、门禁表、diff --check 等既有全绿断言全部照旧成立** |
| `--skip-final-review` | 跳过 | 注入的 mock 没被调用（是整步没跑，不是跑了失败）；无终评报告文件；退出码 0 |
| `request_changes` | approve 拦截的反面 | 退出码 1；findings 逐条进报告与 stdout；`--push` 请求了但「推送失败 / 已推送」都不出现（push 根本没发生） |
| verdict 读不出 | 安全网 | 退出码 1；报告写「按拦截处理（宁可拦错不可放错）」 |

mock 是一个按 `MOCK_VERDICT` / `MOCK_FINDINGS` / `MOCK_BRIEF_OUT` / `MOCK_TOUCH` 环境变量出
CC json 信封的临时 .mjs，经 `STRATIX_FINAL_REVIEW_CMD` 注入——与门禁的 `SAC_MT_GATE_*` 注入同一路数。
既有 7 条用例的共享 helper 现在缺省注入 approving mock：它们照旧全绿，等于顺带证明了「只加步骤、
approve 不改变既有全绿语义」。

## 二、取舍与偏差（七条）

1. **终评报告由列车脚本装配，不是评审员写文件**。合同只说报告「落」这个路径。让 bypassPermissions
   的评审员动笔 = 报告存在性取决于模型听话；脚本从 CC 输出装配则 verdict / findings / 原始输出
   三样永远在盘上。评审员在 brief 里被明令「不改文件不提交」。
2. **幂等全跳的重跑也会重跑终评**（而非「这轮没合新东西就跳过」）。合同触发条件是「波内切片全合入后」，
   全跳状态同样满足；且停车后人工修完（可能修在列车分支上）重跑时，必须重新终评。代价是纯幂等重跑
   多烧一次 LLM 调用——列车一波单位数次调用，可接受，口径写进了 §6。
3. **diff 内嵌上限 2000 行 / 80 万字符**。`claude -p "$(cat brief)"` 走 argv，超长有 E2BIG 风险；
   截断在 brief 里明示行数并指路 `git diff` 自查。评审员本就在检出里有只读自由，不靠内嵌全量。
4. **报告节号顺延（原 §4/§5 → §5/§6）**。终评节按时间线插在收尾之后、提示之前。报告是生成物，
   无下游按节号 grep（全仓核过）；比「3.4 挤进收尾」干净。
5. **verdict 解析收得宽（容忍加粗、`approved`、`request changes` 变体）**，但词族只认两个——
   「approve / request_changes」是合同原文；解析不出一律拦截，不猜文本。
6. **`tests/sac-conflict-contracts.test.ts` 补了一行终评 mock 注入**（唯一越出本切片文件域的触碰，
   见 §四）。
7. **不重试终评的 429**。门禁有瞬时失败重试（`SAC_MT_RETRY_MAX`），终评没有：LLM 调用失败按拦截
   停车，重跑列车即可（已合入分支幂等跳过，终评重跑）；把 60 秒 sleep 重试塞进列车主流程不值得。

## 三、门禁（五条真实跑，cpu-lock 串行，Node 23.11.1）

| 门禁 | 命令 | 结果 |
|------|------|------|
| eslint（改动文件） | `npx eslint scripts/sac-merge-train.mjs tests/sac-merge-train.test.ts tests/sac-conflict-contracts.test.ts` | exit 0；JSON 取证（`/tmp/w6-gates/eslint.json`）：三文件 `errorCount 0`，各 1 条 warn = 「File ignored because of a matching ignore pattern」—— `scripts/`、`tests/` 整目录在 ignorePatterns，**本切片改动文件无 lint 面**（与 W5 同款诚实记录） |
| typecheck | `npm run typecheck`（build:task-engine + `tsc --noEmit`） | exit 0，零输出；task-engine dist 指纹 `b801d49e…` 落在本检出 |
| typecheck:app | `npm run typecheck:app` | exit 0，零输出 |
| typecheck:tests | `npm run typecheck:tests` | exit 0，零输出 |
| 全量 jest | `npx jest --maxWorkers=4` | **625 suites passed（1 skipped 存量）/ 10711 passed / 19 skipped（存量）/ 0 failed**，84.7s。其中本切片两套件：`tests/sac-merge-train.test.ts` 11/11（7 既有 + 4 新增），`tests/sac-conflict-contracts.test.ts` 10/10 |
| `git diff --check` | exit 0（无尾随空白 / 冲突标记） | 提交前工作树核查 |

## 四、过程记录：一处真实 CC 误调与修复

定向跑邻接套件时发现：`tests/sac-conflict-contracts.test.ts` 的「无冲突的全绿跑与幂等跳过」用例
直接驱动列车脚本且没注入终评 mock——终评缺省开后它走的是**真 `claude`**（实测一次 48 秒、rc 0，
真 MiniMax 调用，撞了合同「mock 模式不真调 CC」）。修复：该套件 `gateEnv()` 补 `STRATIX_FINAL_REVIEW_CMD`
注入恒绿 mock（一行 env + 一条内联 node 命令），用例断言零改动，重跑 10/10 绿、那条用例
48s → 337ms。这是本切片唯一越出自己文件域的改动：终评缺省开直接改变了对列车做端到端驱动的
邻接用例的行为，不修就是把真模型调用留在测试里。全仓核过：驱动列车的测试只有这两个文件。

## 五、已知尾巴

- 终评质量本身（brief 模板够不够终评员干活）要等真波次用一轮才知道；模板是纯字符串拼接，
  调整不需要动编排。
- `--push` + 终评 approve 后 PR 由 `gh` 开；`gh` 缺失的既有口径不变（只写报告，不动退出码）。
- 下游 W7（status screen）/ W8（smoke full）若要展示终评状态，读列车报告 §4 行或
  `REVIEW-final-*.md` 的 §0 即可，两者都是稳定格式。

## 六、改动清单

| 文件 | 性质 |
|---|---|
| `scripts/sac-merge-train.mjs` | 终评步骤 + `--final-review` / `--skip-final-review` + §4 报告节（本切片主体） |
| `tests/sac-merge-train.test.ts` | mock CC + 四条新用例 + 既有 helper 注入缺省 approving mock |
| `tests/sac-conflict-contracts.test.ts` | `gateEnv()` 补终评 mock 注入（一处，理由见 §四） |
| `docs/SAC-MERGE-TRAIN.md` | 用法表 / 流程图 / 环境变量表 / 报告结构 / 用例清单同步 |
| `reports/sac/W6-final-review.md` | 本报告 |
