# task_217_01 — 三家官方 Harness 真实探测与版本样例（报告）

> 探测日期：2026-12-05（本机时区即 UTC+8，下述时间均为 +08:00）
> 执行者：砺石（Claude Code worker，GLM 托底验证）
> 方法：所有 `verified` 均来自本轮 /tmp scratch 目录下的真实调用；`documented` 仅来自官方文档/help 文本；耗时为命令级 `date +%s%3N` 差值实测，完成时刻取输出文件 mtime。全程未读取/打印任何凭据值，未派生 Stratix 任务，未改动任何产品代码与 CLI 配置。
> **R2 返修（父复核）**：① MiniMax 事实范围收窄——R1「本机无任何 MiniMax 凭据」过宽，补 OpenClaw minimax-portal provider 存在性证据与 headless exec 真实调用实测（OC1–OC3，结果 failed 如实入档）；② EOF 空白行修复（3 文件），R2 后显式复检 `git diff --check 9d910545..HEAD` exit 0。
> 机器可读结论见同目录 `probe.json`；脱敏样例见 `evidence/` 与 `src/app/services/cli-transport/adapters/__fixtures__/task-217-01/`。

## 总览

| 厂商 | 结论 | 状态 |
|------|------|------|
| Kimi Code | `kimi` 2.9.0（npm `@moonshot-ai/kimi-code`，mise 安装），OAuth，真实 headless 三连发全过；模型别名实际为 `kimi-code/k3.1-pro`（任务书 `kimi/k3.1-pro` 语法本机不可用） | ✅ success |
| GLM on Claude Code | `claude` 2.1.337 + 既有环境认证调 `glm-5.3-flash`，JSON/stream-json/resume 全过，模型由 `modelUsage.canonicalModel` 自证；stream-json 必须加 `--verbose` | ✅ success |
| MiniMax | **官方 CLI 存在且有两个**：`mmx`（平台 CLI，mmx-cli 1.0.31）与 `mcode`（官方编码 agent，@minimax-ai/code 0.8.3）；二进制可执行 verified，但两 CLI 自身无登录态（R1 实测阻塞）。**R2 修正**：本机 OpenClaw 存在已配置 `minimax-portal` provider（models list 3 模型 Auth=yes，凭据未读取），但其 headless exec 真实调用仍失败——M4 `model_not_found`（ambient exec 未配置该模型）、M3.1-Flash `ProviderAuthError`（exec 临时态无凭据） | ⛔ blocked（官方 CLI 缺登录；OpenClaw exec 缺 exec 态凭据且 M4 未配置） |

---

## 1. Kimi Code

**命令 / 路径 / 来源 / 版本**
- 命令：`kimi`；实际路径 `~/.local/share/mise/installs/npm-moonshot-ai-kimi-code/latest/node_modules/.bin/kimi`
- 来源：npm 官方包 `@moonshot-ai/kimi-code@2.9.0`（mise 管理）；仓库 `github.com/MoonshotAI/kimi-code`（Moonshot AI，MIT）；文档 `moonshotai.github.io/kimi-code`
- 认证：OAuth（`kimi provider list` 自报 `managed:kimi-code … source=oauth`；未读取任何凭据值）
- 模型别名：任务书写 `kimi/k3.1-pro`，本机实际语法是 **`kimi-code/k3.1-pro`**（provider 默认模型，`kimi provider list` 自报 `Default model: kimi-code/k3.1-pro`）。按任务约定以实际可用语法为准，全部调用显式 `-m kimi-code/k3.1-pro`。

**真实调用记录（prompt 语义均为“不许用工具、原样回复指定令牌”的最小任务）**

| id | 命令语义 | exit | 耗时 ms | 完成时刻 | 结果摘要 |
|----|---------|------|--------|---------|---------|
| K1 text | `kimi -m kimi-code/k3.1-pro -p '<令牌 PONG-217-K3>'` | 0 | 4593 | 18:25:33 | stdout `• PONG-217-K3`；stderr：版本行 + 思考摘录回显 + `To resume this session: kimi -r session_5b246a04-…` |
| K2 stream | 同上（令牌 PING-217-STREAM）`--output-format stream-json` | 0 | 3168 | 18:25:46 | stdout 3 行 JSONL：`system.version(2.9.0)` → `assistant` → `session.resume_hint`（含 `session_id` + `command: kimi -r …`）；**stderr 为空** |
| K3 resume | `kimi -S session_5b246a04-… -m kimi-code/k3.1-pro -p '<询问先前令牌>'` | 0 | 3870 | 18:25:50 | 回答 `PONG-217-K3` → **跨轮记忆命中，session 续接成立**；session id 不变 |
| K4 负向 | `kimi -m does-not-exist/fake-model -p hi` | 1 | 1188 | 18:26:10 | `Model "does-not-exist/fake-model" is not configured in config.toml.` → 证明别名启动期强校验，K1–K3 成功即模型生效 |
| K5 | `kimi session list --json --limit 2` | 0 | 未记录（轻量本地命令） | 18:37:05 | JSON 摘要：id/workDir/createdAt/updatedAt/lastTurnReason；无 model 字段、无凭据 |

**能力评级**：可指挥性 `verified`；机器事件 `verified`（stream-json 三事件型）；最终结构化输出 `verified`（但终局为纯文本 assistant 消息、**无 result 信封**）；session `verified`（-S 续接）；视觉 `unknown`（本轮未测）。
**模型证据限制**：stream-json 事件不含 model 字段，响应级模型归属无法从事件自证；证据链 = 别名强校验（K4）+ provider list 默认值 + 显式传参。

---

## 2. GLM on Claude Code

**命令 / 路径 / 版本**
- 命令：`claude`；实际路径 `~/.local/share/mise/installs/claude/latest/claude`（PATH 入口是 mise shim `~/.local/share/mise/command-wrappers/bin/claude`）
- 版本：2.1.337；认证：既有环境（init 事件 `apiKeySource: "ANTHROPIC_API_KEY"` 仅为来源枚举名，全程未读取 key 值）
- 模型：`--model glm-5.3-flash` 显式传入；身份由机器输出自证——result 信封 `modelUsage["glm-5.3-flash"].canonicalModel = "glm-5.3-flash"`（provider=firstParty，contextWindow=262144），assistant 事件 `message.model = "glm-5.3-flash"`。每次 stderr 均有 `[claude-code:unrecognized_model]` 提示（未知模型警告，不影响调用）。

**真实调用记录**

| id | 命令语义 | exit | 耗时 ms | 完成时刻 | 结果摘要 |
|----|---------|------|--------|---------|---------|
| G1 json | `claude -p '<令牌 PONG-217-GLM>' --output-format json --model glm-5.3-flash` | 0 | 1602 | 18:26:29 | result 信封：`result=PONG-217-GLM`、`duration_api_ms=1221`、`session_id=647ce462-…`、`is_error=false` |
| G2a stream（无 --verbose） | `--output-format stream-json` | **1** | 3302（重定向 stdin 后重放 210） | 18:26:52 / 18:38:17 | `Error: When using --print, --output-format=stream-json requires --verbose`；首跑另有 3s stdin 等待警告 |
| G2b stream（--verbose） | 同 G1 提示词（令牌 PING-217-GLMSTREAM）`--output-format stream-json --verbose < /dev/null` | 0 | 2680 | 18:26:54 | 32 行 JSONL：`system/init` → 29×`system/thinking_tokens` 心跳 → `assistant(thinking)` → `assistant(text)` → `result` 信封 |
| G3 resume | `claude --resume 647ce462-… -p '<询问先前令牌>' --output-format json` | 0 | 2037 | 18:27:04 | `result=PONG-217-GLM`、session_id 与 G1 相同 → **resume 命中成立** |

**能力评级**：可指挥性 `verified`；机器事件 `verified`；最终结构化输出 `verified`（json/stream-json 均有 result 信封；`--json-schema` 结构化校验旗标为 `documented`，本轮未实测）；session `verified`（--resume）；视觉 `unknown`（本轮未测）。
**适配器要点**：stream-json 必须搭配 `--verbose`（2.1.337）；spawn 时显式 `< /dev/null` 可避免 3s stdin 等待；`thinking_tokens` 心跳事件量大，解析需按 `type/subtype` 过滤。

---

## 3. MiniMax

**是否存在官方 headless CLI：存在，且有两个**（经 npm registry 元数据 + 官方文档交叉证实；此前若按“社区包”结论处理将与事实不符）

| | `mmx` | `mcode` |
|---|---|---|
| npm 包 | `mmx-cli@1.0.31`（bin `mmx`） | `@minimax-ai/code@0.8.3`（bin `mcode` + `mcode-tools`） |
| 官方性 | 仓库 `github.com/MiniMax-AI/cli`（官方组织）；维护者含 `yuanhe@minimax.io` 等官方域名邮箱 | 维护者同上；**无公开仓库**（`MiniMax-AI/code` 404，npm 元数据 repository=None），仅 npm 分发 |
| 定位 | 平台 CLI：text/image/video/speech/vision/search 多模态单发命令 | 官方终端编码 agent（官方文档 m-plan/intro 列为 Recommended；M Plan 登录即用） |
| headless | `documented`：运行时命令即单发（`--message/--prompt`，text chat 支持流式与 JSON 输出）；`agent setup` 是配置向导（非任务执行） | `documented` + help 实读：`mcode exec` —— `--output-format text\|json\|stream-json`、`--output-schema`（JSON Schema 终局校验）、`--session <id>`/`--continue`、`--model provider/model`、`--permission smart\|full\|off`、`--timeout`、`--max-steps`、`--file`（附件）、`--diagnostics-dir`；另有 `acp`（ACP over stdio） |
| session | `unsupported`（官方能力清单与 help 均无 session/resume） | `documented`（exec --session/--continue；无凭据未实测） |
| 视觉 | `documented`（`mmx vision describe`） | `documented`（`--file` 附件 + 官方多模态平台） |

**本机真机证据**

| id | 命令语义 | exit | 耗时 ms | 完成时刻 | 结果摘要 |
|----|---------|------|--------|---------|---------|
| MMX1 | `npx -y mmx-cli@latest --version` | 0 | 10187（含 npx 冷下载） | 18:29:51 | `mmx 1.0.31` |
| MMX2 | `npx -y mmx-cli@latest auth status`（只读） | 3 | 963 | 18:29:52 | JSON：`code 3 "No credentials found."`，hint 指向 `~/.mmx/config.json` |
| MCODE0 | `npx -y @minimax-ai/code@latest --version`（不带 -p） | 1 | 1249 | 18:37:04 | `could not determine executable to run`（双 bin 所致；必须 `-p @minimax-ai/code mcode`） |
| MCODE1 | `npx -y -p @minimax-ai/code@latest mcode --version`（node 23.11.1） | **1** | 106834 | 18:31:05 | stdout 空；stderr 仅 EBADENGINE（engines `>=22.19 <23 || >=24 <27` 排除本机默认 node 23.11.1）+ prebuild-install deprecated，**进程静默失败** |
| MCODE1b | 同上 `--help`（node 23） | 1 | 49150 | 18:31:54 | 同签名失败 |
| MCODE2 | `mise exec node@26.14.0 -- npx -y -p @minimax-ai/code@latest mcode --version` | 0 | 6989 | 18:34:21 | `0.8.3`（node 26.14.0 本机 mise 已有，未新装任何东西） |
| MCODE3 | 同上 `--help` | 0 | 848 | 18:34:22 | 完整帮助 |
| MCODE4 | 同上 `mcode exec --help` | 0 | 1020 | 18:35:17 | headless 旗标面完整（见上表） |
| MCODE5 | 同上 `mcode exec 'Reply with pong'`（无凭据真实调用） | **3** | 2614 | 18:35:19 | `mcode exec failed: Sign in to MiniMax to use Agent features. Run mcode login, then retry.` |

**MiniMax-M4 API 路径（官方文档，`documented`）**：Anthropic 兼容端点 `ANTHROPIC_BASE_URL=https://api.minimax.io/anthropic`，`POST /anthropic/v1/messages`（另有 `/count_tokens`），认证头 `Authorization: Bearer`；旗舰 **MiniMax-M4**（1M context，另有 M3.1-Flash/M3）；流式支持；已知限制：temperature 固定 1、top_p 固定 0.95、tool_choice 仅 auto、M4/M3.1-Flash 思考不可关闭、思考 token 计入 max_tokens。Claude Code 官方亦提供 M4 接入文档（m-plan/claude-code）。

### 3.1 OpenClaw 已配置 provider 侧（R2 新增实测）

**两类事实必须分开（父复核要求的口径修正）**：
- ① 官方 mmx/mcode CLI **自身**登录态缺失 —— R1 实测（MMX2 exit 3 / MCODE5 exit 3），维持不变；
- ② 经 OpenClaw 已配置 provider 的 MiniMax API headless 实测 —— **R2 新增**：provider 配置存在（verified），但真实模型调用 failed（两个精确阻塞层，如实入档）。
② 的 provider 存在**不能冒充** mcode 登录成功；① 的缺登录也**不否认** provider 配置存在。R1「本机无任何 MiniMax 凭据」即因把 ① 扩大成本机全局结论而被父复核驳回。

**OpenClaw 真机证据**（OpenClaw 2026.12.1；/tmp 临时 cwd；未用 `--isolated`、未 `--deliver`、未改任何配置、未读取/复制主 agent auth store 内容）

| id | 命令语义 | exit | 耗时 ms | 完成时刻 | 结果摘要 |
|----|---------|------|--------|---------|---------|
| OC1 | `openclaw models list --refresh --provider minimax-portal`（只读） | 0 | 未记录（轻量本地命令） | 18:45:49 | 3 模型 Auth=yes：`MiniMax-M3`（configured,alias:minimax-m3）、`MiniMax-M3.1-Flash`（configured,alias:minimax-flash）、`MiniMax-M4`（Auth=yes 但**无 configured 标签**）→ provider 配置存在性直接证据 |
| OC2 | `openclaw agent exec --model minimax-portal/MiniMax-M4 --json --timeout 90 '<原样回复 PONG-217-MINIMAX-M4>'`（父指定命令原样执行） | **1** | 11767 | 18:43:55 | 稳定 JSON 信封 `ok=false status=error`：`Unknown model: minimax-portal/MiniMax-M4`（model_not_found） |
| OC2b | 同 OC2，于 OC1 注册表 `--refresh` 之后复测 | **1** | 11294 | 18:44:34 | 同签名失败 → 排除缓存过期；「ambient exec 模型配置不含 M4」为稳定事实 |
| OC3 | 同 OC2 但 `--model minimax-portal/MiniMax-M3.1-Flash`（configured 模型；依 R1 kimi 别名适配先例） | **1** | 11194 | 18:45:08 | `ok=false errorName=ProviderAuthError reason=auth`：exec 临时 agentDir auth store 无 minimax-portal API key；官方提示两条修复路径均涉密钥落盘/复制，超出本轮合同 |

**两个阻塞层（② failed 的精确归因）**：
1. **模型配置层（M4）**：账号侧 models list 可见 M4（Auth=yes），但 ambient exec 配置仅含 M3/M3.1-Flash（带 configured 标签）→ `model_not_found`，与凭据无关；
2. **auth 层（全部模型）**：`agent exec` 使用一次性临时 agentDir（`/tmp/openclaw-agent-exec-*`，归档已脱敏），不携带主 agent 存储凭据；官方给出的修复路径——环境变量注入 API key（本机 env 无 `MINIMAX_API_KEY`，R1 已实测）或将主 agentDir 静态 auth profiles 复制进 exec state（涉复制凭据，合同禁止）——均不可走。

**凭据伦理**：全程仅以 `Auth=yes` / `configured` 标签作为 provider 配置存在性证据，未读取、未打印、未复制任何凭据值。

**阻塞与解锁条件（status: blocked 的原因，R2 窄口径）**：
- **官方 CLI 路径（R1 实测阻塞）**：本机无 `MINIMAX_API_KEY`（env 无该名、无 `~/.mmx` 目录、无 mcode 登录态——均已实测排除），官方所有调用路径均需 M Plan 订阅登录或 API key。**缺**：M Plan 订阅 + `mcode login`，或 MINIMAX_API_KEY 经 `mmx auth login --api-key` 配置。
- **OpenClaw headless exec 路径（R2 实测阻塞）**：需让 `agent exec` 拿到 minimax-portal 凭据（env 注入或复制 auth profiles，见上）；若目标为 M4，还需 ambient exec 模型配置加入该模型（当前仅 M3/M3.1-Flash 带 configured 标签）。
- 获得后按上述 documented 路径复测即可升级 verified。本轮不做任何伪造成功，② 的失败如实标记为 failed。

---

## 4. AGENT-MATRIX.md 冲突纠正（仅事实，附证据）

1. Kimi 行「结构化输出：文本输出（结构化弱）」→ 与 2.9.0 实测冲突：已支持 `--output-format stream-json`（`system.version`/`assistant`/`session.resume_hint` 机器事件）；stderr resume 提示行格式（`kimi -r session_<uuid>`）与 task_063 记载一致，未变。
2. Kimi 版本 2.3.2 → 2.9.0（`kimi --version` + package.json）。
3. Claude Code 行 stream-json 补充硬条件：`-p --output-format stream-json` 必须搭配 `--verbose`（2.1.337 实测否则 exit 1）。

## 5. 交付物

- `report.md`（本文）、`probe.json`（机器可读，含三家公司状态/模型/调用/耗时/fixture 路径）
- `evidence/`：26 个脱敏原始输出（K1–K5、G1–G3 含失败样例、MMX/MCODE 系列、R2 新增 OC1–OC3 OpenClaw 系列）
- `src/app/services/cli-transport/adapters/__fixtures__/task-217-01/`：8 个 Adapter 测试 fixture（固定版本事件样例）
- 脱敏规则：`/home/hotjp` → `~`（归档后 grep 复检零残留）；R2 新增：OpenClaw 证据中临时 exec state 目录路径 `/tmp/openclaw-agent-exec-*` → `<exec-ephemeral-state-dir>`；无任何 key/token/cookie/认证头/完整环境入档；命令行不含秘密

## 6. 完成度自报（R2 更新）

- **一次通过率**：**否** —— 父复核发现两项阻塞差异（MiniMax 事实范围过宽、EOF 空白行门禁漏检），R2 返修。R1 首轮探测项 14/14 一次性拿到有效证据（含 3 个“失败即证据”的负向/阻塞项：K4、G2a、MCODE1/5）；R2 的 OC2b（注册表 refresh 后复测）与 OC3（换 configured 模型）均为**换条件取证**，非同操作重复
- **父返修轮数**：**1**
- **越界次数**：**0**（写入仅限三个允许路径；未 push/未开 PR/未 merge/未 rebase/未 amend；OpenClaw 探测未用 `--isolated`/`--deliver`、未改任何配置、未派 Stratix 任务、未读取/复制主 agent auth store 凭据）
- **时间口径**：各调用耗时为命令级实测毫秒；完成时刻为输出文件 mtime（+08:00）；K5 session list、OC1 models list 与个别轻量命令未单独计时，如实标注“未记录”
- **门禁口径（R2 修正）**：R1 根因是只跑了未提交工作区 `git diff --check`、未审 committed range，致 3 个文件 EOF 空白行漏检；R2 已删除多余空行（保留真实输出文本），并在普通 commit 后显式复跑 `git diff --check 9d910545..HEAD`（exit 0，见下方最终验证）；未修改 `.gitattributes`、未放宽检查
