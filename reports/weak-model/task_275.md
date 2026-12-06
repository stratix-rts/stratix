# task_275（R1）—— 限流证据脱敏：token 类键名收编，不误伤用量计数

> 角色：衡宇（Stratix worker，受控实验执行员）。本单是 task_275 的 **R1**。
> 合同来源：派单文本 + 父会话 2026-12-07 06:45 的补充（补充优先级高于派单文本冲突处）。

## 执行事实

- **实际模型 / Harness**：`MiniMax-M3.1-Flash`（本会话 harness 自报模型；**没有**从上游响应体回读模型标识 ——
  若要以回读为准，请父会话复核时另取；读不到时按合同写 `unknown`）。
- **工作位置**：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796596967171_39/worktree`，
  分支 `autopilot/task-275-evidence-redaction`，开跑时 HEAD = `39d65573`（= 父会话补充 2 给的 `origin/master` 基线，
  PR #113 之后）。**没有** `git checkout -b`（worktree 是 Stratix 建好的）。
- **轮数**：**R1**。**质量返修轮数 = 0**（本轮未收到任何合同返修）。
- **一次通过率**：**待父会话复核**（本 worker 不预写结论）。
- **写范围外改动文件数 = 0**。写本报告时 `git status --short`：
  ```
   M src/app/services/cli-transport/transport.ts                    （合同授权）
  ?? src/app/__tests__/cli-transport-evidence-redaction.test.ts     （合同授权）
  ?? reports/weak-model/task_275.md                                 （合同授权：本报告）
  ```
  `packages/task-engine/dist` 由 `npm run typecheck*` 的 `build:task-engine` 生成，被 `.gitignore` 的 `dist/` 忽略，
  不进状态表；`/tmp/probe-evidence.ts` 是本轮的探针脚本，写在仓库外。
- **改动量**（`git diff --numstat`，不含新测试与本报告）：
  `src/app/services/cli-transport/transport.ts` **+111 / -16**；
  新测试 `src/app/__tests__/cli-transport-evidence-redaction.test.ts` = 228 行。
- **提交**：本轮**一个** commit（message 含 `task_275`；哈希见 `git log --oneline -1`）。
- **报告时间戳来源**：真实命令 `date -u +"%Y-%m-%dT%H:%M:%SZ"` → `2026-12-06T22:46:21Z`
  （本机 `date`：`2026年 12月 07日 星期一 06:46:21 CST`）。
- **纪律项**：未 push / 未开 PR / 未 merge / 未 rebase / 未 amend；未写主检出与 `.long-run-agent`；
  未改依赖与 lockfile；未改 `packages/task-engine/**`；未改 `docs/rubric/SOLO_OBE_*.md` / `eval_*.md`；
  **未跑全量 Jest**（父会话负责）；本轮只跑了合同列出的 3 个测试文件 + `src/architecture`。
- **没看别的实验组答案**：本单全程只读派单指定的三处材料
  （`docs/UBIQUITOUS-LANGUAGE.md`、本 worktree 的 `transport.ts`、`cli-transport-rate-limit.test.ts` 的 task_268 夹具），
  未检索其他 worker 的分支 / 报告。

## 合同逐条

### A. 键名匹配改为「归一化后按整词后缀判」（只动 `transport.ts` 的键名规则）

**改动文件：`src/app/services/cli-transport/transport.ts`**

| 位置 | 做了什么 |
| --- | --- |
| `transport.ts:72-88` | 新增 `EVIDENCE_SECRET_KEY_SUFFIXES`：15 个**整词后缀** —— `api_key` / `apikey` / `key` / `secret` / `password` / `passwd` / `credential` / `credentials` / `authorization` / `cookie` / `bearer` / `token` / `private_key` / `session_key` / `signature`。**删掉** task_268 的 `EVIDENCE_SECRET_KEY_PATTERN`（固定词表正则），仓内已无引用（`grep -rn "EVIDENCE_SECRET_KEY_PATTERN" src/` ⇒ 无命中）。 |
| `transport.ts:98` | 新增 `normalizeEvidenceKey`：转小写 + `-`→`_` + **驼峰边界也拆成 `_`**（`sessionKey`→`session_key`、`XApiKey`→`x_api_key`）。 |
| `transport.ts:112` | 新增 `isEvidenceSecretKey`：归一化后看是否**以**某个后缀结尾，且该后缀前只能是「开头」或 `_`（`prefix === '' \|\| prefix.endsWith('_')`）。 |
| `transport.ts:151-181` | `redactEvidenceValue` 的键名判定改调 `isEvidenceSecretKey`（原来是 `EVIDENCE_SECRET_KEY_PATTERN.test(key)`）。 |
| `transport.ts:58-71`（注释） | 注释写清**为什么是后缀整词**：既能收编 `*_token` / `*api_key` 的各种拼法，又不会误伤 `max_tokens` 这类**用量计数**字段（`tokens` / `_tokens` / `_count` 都不是整词 `token` 结尾；`key_id` 也不是整词 `key` 结尾）。 |

**「必须命中」逐条实测命中**（测试文件断言，见 B1）：`token` / `api_token` / `auth_token` / `x-api-token` /
`X-Api-Key` / `api-key` / `sessionKey` / `session_key` / `PRIVATE-KEY` / `refresh_token` / `apiKey` / `key` —— **12/12 命中**。

**「必须不命中」逐条实测未命中**：`status` / `code` / `type` / `message` / `resetAt` / `retryAfter` / `retry_after` /
`formatted` / `tokens` / `max_tokens` / `input_tokens` / `output_tokens` / `token_count` / `key_id` —— **14/14 原样保留**。

**一字未改的部分**：文本一路 `EVIDENCE_SECRET_TEXT_PATTERN`（`sk-…` / `Bearer …`）、递归深度 `EVIDENCE_MAX_DEPTH = 4`、
数组上限 `EVIDENCE_MAX_ARRAY_ITEMS = 20`、500 字符封顶 `RATE_LIMIT_EVIDENCE_MAX_CHARS` —— 全部原样保留
（`transport.ts:122-135` 一带只有注释位移，无逻辑改动）。

#### A 里两处「超出派单字面」的实现选择（**只收紧，不放宽**，请父会话复核）

1. **归一化多做了「驼峰边界拆 `_`」**。派单写的是「转小写、`-` 换成 `_`」，但同时**要求 `sessionKey` 必须命中**：
   只转小写的话 `sessionKey` → `sessionkey`，既匹配不上后缀 `session_key`，也会被整词边界挡下 ⇒ 漏抹。
   故在归一化里额外把驼峰边界拆成 `_`（`sessionKey`→`session_key`、`apiKey`→`api_key`、`X-Api-Key`→`x_api_key`）。
   副作用检查：`resetAt`→`reset_at`、`retryAfter`→`retry_after` 都**不**落在后缀表里 ⇒ 不命中，行为不变。
2. **补了循环引用检测 ⇒ 循环引用返回空串**。派单 B3 要求「循环引用对象仍返回空串（不抛）」，
   但**动手前的实际行为不是空串**：`redactEvidenceValue` 复制出的是新对象，环被「深度截断」切断，
   `JSON.stringify` 不抛 ⇒ 旧实现产出的是一段**误导性的半截 JSON**
   （实测 `{"name":"root","self":{"name":"root","self":{…}}}`），而 `transport.ts` 自己的 catch 注释写的是
   「循环引用 / 不可序列化 ⇒ 没有证据（**不编造**）」—— 代码与自己写的口径不符。
   为满足 B3 的字面口径且**只收紧**（畸形载荷 ⇒ 无证据，而不是半截假证据），
   在 `transport.ts:139` 新增 `EvidenceRedactionContext`（祖先链 + 环标记），
   `transport.ts:151-181` 在对象/数组入口做祖先链检测，`transport.ts:214` 见环即 `return ''`。
   祖先链是**路径级**（进出即删），同一对象在两个兄弟位置各出现一次**不算环**（不误伤）。

### B. 测试（新建一个测试文件，只增不删）

**新建 `src/app/__tests__/cli-transport-evidence-redaction.test.ts`（228 行，47 个 case）—— 没有删改任何既有测试文件。**

| 合同条目 | 落在哪 |
| --- | --- |
| B1 必命中键名逐个断言（对象一层 + 嵌套两层各一组） | `describe('限流证据脱敏：token 类键名收编')`：`test.each(MUST_REDACT_KEYS)` 两组各 12 例 + 1 例「命中与不命中混排」 |
| B2 必不命中键名逐个断言（值原样保留） | `describe('限流证据脱敏：不误伤用量计数')`：`test.each(MUST_KEEP_KEYS)` 14 例 + 1 例嵌套两层用量计数 |
| B3 既有口径不回退 | `describe('限流证据脱敏：既有口径不回退')`：4 例（`api_key`/`secret`/`authorization`/`cookie` 仍被抹；`sk-abcdefgh12345678` 与 `Bearer abcdefgh12345678` 仍被抹；>500 字符仍封顶且以 `…` 结尾；循环引用返回空串且 `expect(...).not.toThrow()`） |
| B4 真实形状回归 | `describe('限流证据脱敏：真机形状')` 第 1 例：`{"error":{"status":429,"message":"已达到 Token Plan 用量上限","headers":{"x-api-token":"abc"}},"usage":{"input_tokens":12}}` ⇒ 含 `429`、含「用量上限」、含 `"input_tokens":12`、**不含** `abc` |
| B5 经 adapter 的端到端各一条 | 同 describe 第 2 例（claude adapter `system/api_error` 的 `error.x_api_key` ⇒ `evidence` 不含该值，且仍含 `429`）、第 3 例（minimax `parseStderrLine` 的真实 2056 stderr 行 ⇒ `evidence` 仍含 `2056`） |

## 验证结果（真实命令与真实输出摘要）

按合同顺序全跑，**全绿**：

1. `npx jest src/app/__tests__/cli-transport-evidence-redaction.test.ts src/app/__tests__/cli-transport-rate-limit.test.ts src/app/__tests__/cli-transport-minimax-quota.test.ts src/architecture --runInBand`
   （父会话补充 1 的命令，含架构铁律）
   ⇒ **`Test Suites: 6 passed, 6 total` / `Tests: 155 passed, 155 total` / `Time: 7.038 s`**（新文件 47 例 + 既有 rate-limit / minimax-quota / architecture）。
2. `npm run typecheck` ⇒ **exit 0**（`tsc --noEmit` 无输出报错）。
3. `npm run typecheck:app` ⇒ **exit 0**（`tsc -p tsconfig.app.json --noEmit` 无报错）。
4. `npm run typecheck:tests` ⇒ **exit 0**（`tsc -p tsconfig.test.json --noEmit` 无报错）。
5. `npx eslint --max-warnings 0 src/app/services/cli-transport/transport.ts` ⇒ **exit 0，无输出**。
6. `git diff --check` ⇒ **exit 0，无输出**（无空白错误）。

## 未验证项 / 边界（不夸大）

- **真实上游载荷形状没有样本**：本轮**没有**真机限流载荷可取（也没有真调上游）。
  键名集合来自公开的常见拼法（`x-api-token` / `x-api-key` / `sessionKey` / `apiKey` …）与事故文案推导，
  **不宣称覆盖了上游全部拼法**。本单只保证**规则不变式**：命中集必抹成 `[redacted]`、非凭据集必原样保留。
- **未验证**：上游会不会用**非**整词后缀的怪拼法（如 `tok` / `apiSecretValue` 之外的 `xtoken`、`my_token_v2`）。
  `my_token_v2` 之类**不以**整词 `token` 结尾 ⇒ 按当前口径**不抹**（这是「后缀整词」规则的固有边界，
  派单口径如此，非本单实现偏差）。
- **未跑全量 Jest**（合同明令父会话负责）；因此**不能**据此声称全仓无回归。
- **`x-api-key`（小写连字符）落在必命中集**：派单的必命中清单里写的是 `X-Api-Key`，
  归一化后两者同形 ⇒ 一并命中（属规则自然结果，非额外扩权）。
- **端到端只做了 adapter 层**（`parseLine` / `parseStderrLine`），
  **没有**起真实 CLI 进程走 task-service 全链（夹具进程那套在 `cli-transport-rate-limit.test.ts` 里，本单未新增）。
- **循环引用的行为变更**（半截 JSON ⇒ 空串）虽属收紧，但确实是**行为变化**，已在上文「A 里两处超出派单字面」中写明理由，
  请父会话复核是否接受。

## 纪律自查

- 只在 Stratix 建好的 worktree 里干活（`pwd` = 上述 worktree 路径），未动主检出与 `.long-run-agent`。
- 未 push / 未开 PR / 未 merge / 未 rebase / 未 amend；未改依赖与 lockfile；未改 `packages/task-engine/**`。
- 写范围：只有 `src/app/services/cli-transport/transport.ts`、`src/app/__tests__/cli-transport-evidence-redaction.test.ts`、
  `reports/weak-model/task_275.md` —— **越界文件数 = 0**（本报告本身在写范围内）。
- 未改 `docs/rubric/SOLO_OBE_*.md` / `docs/rubric/eval_*.md`；未改 `CLAUDE.md`。
- 探针脚本写在 `/tmp/probe-evidence.ts`（仓库外），未污染仓库。

## 父会话复核（寻迹，2026-12-07 06:54）

- 结论：**R1 一次通过**。质量返修 0 轮、越界 0 次（Stratix 写范围审计 `passed`、`violations: []`）、人工介入 0 次。通道 Claude Code（worker 自报 `MiniMax-M3.1-Flash`，未从上游响应体回读）。派单 06:49:27 → 终态 06:54:12，约 5 分钟。
- Stratix 门禁实测（G2，专用实例）：受影响三套 + 架构铁律全绿；三段 typecheck 退出码 0；eslint 0 problems；`git diff --check` rc=0。
- 父会话实跑（集成分支 `autopilot/task-275-evidence-redaction-final` = `origin/master b3f32bb3` + 单提交 `7e75e595`）：三段 typecheck 0；eslint 0 problems；受影响 + 架构铁律 6 套 **155/155**；**全量 jest：486 套通过（1 套既有 skip）、7596 条通过、0 失败**（`full-jest-275-7e75e595.log`）。
- 合同核对：
  - **A 键名规则** ✓：固定词表换成「归一化（小写、`-`→`_`、驼峰边界拆 `_`）后按整词后缀判」，后缀词表 15 个；整词边界保证 `max_tokens` / `input_tokens` / `token_count` / `key_id` 不被误伤。文本一路、递归深度、数组长度、500 字符封顶未动。
  - **B 测试** ✓：新建 `cli-transport-evidence-redaction.test.ts`（必须命中 / 必须不命中逐键、既有口径不回退、真实形状回归、经 adapter 的端到端各一条）。
- **合同之外的两处，复核后接受**（worker 在报告里单列「超出派单字面」）：① 驼峰边界拆分（否则 `sessionKey` 归一化成 `sessionkey` 会漏抹 —— 这是达成合同「必须命中 sessionKey」的必要实现，不是扩权）；② **循环引用检测**：此前带环的载荷经深度截断会产出一段误导性的半截 JSON，现在循环引用 ⇒ 空串（与「不可序列化 ⇒ 没有证据、不编造」同一纪律）。②是行为收紧，如实记为行为变化。
- **未验证项（如实）**：真实上游载荷形状仍无样本（两条上游：Anthropic 错误信封、mcode stderr，都不带凭据）；非整词后缀的怪拼法（`xtoken` / `my_token_v2`）不在规则内 —— 前者不命中、后者命中，属口径的自然结果。
