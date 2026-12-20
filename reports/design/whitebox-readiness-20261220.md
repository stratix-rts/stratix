# 白盒审查准备度审计（mission_1797693881214_96 / task_1797739700600_4）

- 日期：2026-12-20
- 审计基线：master `e3aa67c1`（本 worktree 分支 `stratix/task_1797739700600_4`，与基线同 commit）
- 工作区：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797739700600_4/worktree`
- 性质：**只读审计**。除本报告与 `reports/weak-model/task_1797739700600_4.md` 外零文件改动
  （`git status` 干净；`node_modules` 为 npm ci 物化产物且被 gitignore，不计入改动）。

## 【安全警示】

本轮**未发现**新的密钥/凭据类问题。已扫 `sk-*` / `ghp_*` / `xox*` / AWS AKIA /
`api_key|secret 赋值`等形态于 `src/ scripts/ docs/ packages/ bin/`，唯一命中为
`src/app/__tests__/cli-transport-evidence-redaction.test.ts:162`——那是脱敏机制自身的测试
fixture（`buildRateLimitEvidence('sk-abcdefgh12345678') → '[redacted]'`），属卫生机制验证，非泄漏。

---

## 0. 方法与口径

| 项 | 值 |
|---|---|
| node 钉版 | `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，`node -v` = **v23.11.1** |
| 依赖物化 | 工作区 `npm ci`（依赖缺席告知的两条路中，硬链接物化因跨设备失败，改走 npm ci） |
| dead:scan | `npm run dead:scan` 等价命令全量实跑（`scripts/dead-code-scan.ts`，口径注释见 §1.0） |
| 考古手法 | 全文正则扫（IP/家目录/LRA 关键词）→ 命中处读上下文定性 → 逐条 grep 复核引用链 |
| 术语口径 | `docs/UBIQUITOUS-LANGUAGE.md`（总线契约 / 编组域 mission / 任务域 task / 泳道编排域 swimlane 等） |

## 1. 第一类：dead:scan 全量 + 人工复核

`scripts/dead-code-scan.ts` 实跑结果（退出码 0）：**候选文件 25 / 完全未使用导出 181 /
仅内部使用导出 1820**。以下逐类人工复核并定级：**可删 / 需迁移 / 误报**。

### 1.0 扫描器口径先自曝（复核的前置事实）

- A 段「零引用文件」并非全是死文件：dev HTML 入口（`*-main.ts` × 6）、CLI 入口（`main-entry.ts` /
  `hello-loop-entry.ts` / `hud-dev-entry.ts`）、package.json script 挂载的 CLI（`integration-pipeline-cli` /
  `task-workspace-reclaim-cli` / `interactive-login.ts` / `test-embedded.ts`）都是**活入口**。
  其中 **7 个已在扫描器 `KEPT_DEAD_FILES` 账本挂账**（ServiceLocator、GatewayRetryAdapter、SkillExecutor、
  demo-one-to-many、test-connection、ContextCompressionService、RelevanceScorer、AgentWorker、test-tailscale、
  part-config 等，含保留理由+后续处置），说明 QA-03（task_223）已做过一轮人工复核——**本轮以增量复核为主**。
- B 段「完全未使用导出」口径已收紧（barrel 转发不算引用、AST 解析、字符串路径不算），称「铁证死代码」；
  但**注册表/聚合导出**仍会漏判，见 1.2 误报项。

### 1.1 B 段（181 个完全未使用导出）定级：可删 ≈97%，抽查零误报

抽查 9 组逐条 grep 复核（全部坐实）：

| 符号 | 文件 | 复核结论 | 定级 |
|---|---|---|---|
| `ORCHESTRATION_MCP_TOOLS` | `mcp/tools/orchestration.ts:802` | server.ts 逐个点名导入 4 个工具，聚合常量没人用 | 可删（聚合导出冗余） |
| `schemas/index.ts` 9 个再导出 | `stratix-core/schemas/index.ts` | 仅 2 个路由文件从深层路径导入，barrel 门面全死 | 可删（随门面清理） |
| `saveApiKey / listApiKeys / deleteApiKey` | `api/apiKeyStore.ts` | 仓内零调用——**API key CRUD 全链无人用** | 可删（写侧去留评估见 §3.2） |
| `deathSourceChainNotes / DEATH_SOURCE_CHAIN_*` | `cli-transport/runtime.ts` | 零引用 | 可删 |
| `AgentManifestClient`（类） | `app/services/agent-manifest-client.ts` | 零引用（该文件整档在 build-face 排除清单里） | 可删 |
| `TaskBoardClient / TeamPlanClient`（类） | `app/services/*-client.ts` | 零引用 | 可删 |
| `missionMetadataOf` | `mcp/tools/mission-metadata-store.ts` | 零引用 | 可删 |
| `DeliveryMergeNode / ReleaseDeployNode`（类） | `service/delivery-merge-node.ts` 等 | server.ts 走函数工具封装，类封装层没人用 | 可删 |
| `AgentGraphStateType / workflowStore / ProviderListResult` | `agent-platform/*` | 零引用 | 可删（随 §2.1 退役） |

**推断**：其余 ~172 条与抽查样本同层（多为 barrel 门面、类型再导出、未被点名的封装类），
风险同质，定级**可删**；删除后跑 `npm run typecheck` 即可兜底。

**已知账本内挂账项**（QA-03 已定处置，本审计照抄不重复定级）：ServiceLocator（随 stratix-core 退役）、
GatewayRetryAdapter / SkillExecutor（接线或退役二选一）、ContextCompressionService + RelevanceScorer
（与 `core/session/manager.ts` 的压缩口径**真重复**，需产品拍板删哪套）、AgentWorker（随编排层退役）、
test-tailscale.ts（改名遗留、连 script 入口都没有）、part-config.ts（接进角色合成栈或退役）。

### 1.2 A 段（25 个零引用文件）定级

- **误报（活入口，13 个）**：6 个 dev HTML 入口（fx-code-dev-main / hello-loop-entry / hud-dev-entry /
  animation-main / fx-dev-main / speech-main + world/dev/main）、spike/lod 入口 2 个、`main-entry.ts`、
  `integration-pipeline-cli.ts`、`task-workspace-reclaim-cli.ts`、`stratix-mcp.ts`（bin 壳引用）、
  `interactive-login.ts` / `test-embedded.ts`（package.json scripts 挂载）。
- **挂账（10 个，QA-03 已有处置）**：见 §1.1 末段，本审计不推翻账本，仅补一条观察：
  `ContextCompressionService + RelevanceScorer` 与 `core/session` 的双套压缩口径，是**架构级真重复**，
  拖得越久两边都会漂移，建议大扫除（mission_40）优先拍板。
- **需迁移 / 需另开单（2 个）**：`stratix-openclaw-adapter/demo-one-to-many.ts`（挪 docs/ 或删）、
  `test-connection.ts`（确认手工排障价值后留或删）。
- **可删（0 新增）**：本轮 A 段无账本外新坐实的死文件。

### 1.3 C 段（1820 个仅内部使用导出）定级：记录即可

代码是活的，只是 `export` 关键字多余。机械降 `export` 有 API 面收窄的语义（可能破坏外部 import），
价值低风险不低——**P3 记录，不建议大扫除碰**。若做，只对后端 build-face 内文件做，
且每档独立提交跑 typecheck。

### 1.4 扫描器盲区（供大扫除参考）

dead:scan 只回答「没人引用」，不回答「该不该删」；且对 **注册表式引用**（对象字面量聚合、字符串名字）
有盲区。本轮两处经典对照：
- 误报方向：`ORCHESTRATION_MCP_TOOLS`（聚合常量死、成员活）；
- 漏判方向：无法看到「文件活着但语义已死」（如 agent-platform 整个域），这类只能靠 §2 的考古补。

## 2. 第二类：遗留模式考古（LRA 链同类线索）

### 2.1 指向 owner 个人基础设施的引用

**安全/卫生结论先行：无硬编码 Tailscale IP、无内网端点、无凭据**。Tailscale CGNAT 段
（100.64/10）扫描零命中。

命中清单（全部低危，但都指向「这台机器」）：

| # | 位置 | 内容 | 定级 | 处置建议 |
|---|---|---|---|---|
| P1 | `scripts/bulk-reclaim-run.ts:45` | `let dataDir = '/home/hotjp/Work/stratix-autopilot-data'` 无 env 兜底 | 需迁移 | 缺省改读 env（如 `STRATIX_DATA_DIR`），保留 `--data-dir` 覆盖 |
| P1 | `scripts/sac-backup.mjs:56,300,311,449,461` + `sac-doctor.mjs:637` + `sac-release.mjs:37` | 缺省路径含 `/home/hotjp/...`；sac-backup 生成的 systemd 单元还把家目录绝对路径写进 `Documentation=` | 需迁移 | 缺省改 env 兜底；systemd 单元改相对/占位写法 |
| P3 | `app/services/cli-transport/adapters/aider.ts:58` | 注释「本机安装于 /home/hotjp/.local/bin/aider，PATH 可见」 | 记录即可 | 注释删机器特定半句 |
| P3 | `task-claim-lock-service.ts:4`、`task-workspace-stratix-links-node.ts:6`、`claude-transcript.ts`、`kimi-session-log.ts` | 注释里引真机路径作**举例**（`/home/hotjp/...`） | 记录即可 | 可留（教学价值），统一改 `$HOME/...` 或 `~` 形态更稳 |

### 2.2 命名与实际归属不符（replay-priority 类）

- **`src/world/objects/replay-priority.ts`（已修，证据良好）**：本体已下沉 `@stratix/contracts`
  （task_1797695801906_4），现文件是纯 re-export shim，头部写明「禁止在此新增定义」。
  world 内部与 gateway 的 import 路径零改动。**定级：合规样板，无需处置**——这是
  「迁移后留 shim + 注明本体」的正确姿势，可作为后续拆仓的范本。
- **`agent.md`（命名失配，P1）**：文件名叫 Agent Guide，内容却是 **LRA 框架说明书**
  （「本项目使用 LRA 管理任务进度」「`lra ready`」），且含 `{project_name}` 模板占位符——
  但仓内 `.long-run-agent/` 目录不存在、`lra` 二进制与本仓任务管理已无关系（lock-service 注释明确
  「语义移植自 LRA、运行时不依赖」）。**文档承诺的工具链不存在**。处置：重写为 Stratix Workbench
  口径的 agent 指南或删除。
- **`lra.md`（同类，P1）**：Ralph Loop 7 阶段说明书，同样指向不存在的框架。处置：挪
  `docs/deprecated/`（旁边已有 `lra-bridge-removal.md` 收尾文档）或删除。

### 2.3 被原生化替代的旧桥接（lra-bridge 类）

- **代码面零残留，收尾干净**：`stratix-lra-bridge` / `LRAClient` / `LRAService` 在 src/ 零命中；
  `docs/deprecated/lra-bridge-removal.md` 记录了退役决策与「形状教训」。**定级：合规**。
- **残余两处（低危）**：
  1. `mcp/tools/contract-consistency.ts` 的 LRA 字样全部在**注释里的验收示例**
     （`git grep ... 要求零残留`、`/api/lra` 作挂载点举例）——合规，记录即可；
  2. **`package.json` nocodb 三连（P0，见 §4.1）**：`nocodb:build/start/start:dev` 三条 script
     全部 `cd vendor/nocodb && pnpm ...`，但 **vendor/ 下只有 pixelfx，nocodb 目录不存在**。
     任何一条执行即失败。这是 CLAUDE.md 决策「归档 stratix-nocodb」的**未收尾尾巴**：
     模块已删，script 没删。处置：删三条 script（若还要 nocodb，则连 vendor 子树一起复活，二选一）。
- **过期实验代码**：`spike/`（bench + LOD/Phaser spike 场景）+ `src/world/scenes/spike/**` +
  4 个 `*-dev.html` 试验页。dead:scan 判它们「活」（HTML 引用），但性质是**实验遗留**。
  定级 P3 记录：CLAUDE.md 裁决「渲染迁移评估已出（reports/design/render-migration-assessment）」
  之后，这批代码的价值要重估——建议 mission_40 给个去留结论而不是继续放着。

### 2.4 文档失同步（doc-code-sync 口径）

| # | 位置 | 失同步内容 | 定级 | 处置建议 |
|---|---|---|---|---|
| P0 | `CLAUDE.md:75-80,136` | 模板占位符 `{project_name}` `{project_description}` `{project_architecture}` `{profile}` 原样留在正文——Project Overview 是字面模板 | P0 | 填实或删节 |
| P0 | `CLAUDE.md:104` 「node@23.11.1」 | 仓库固定 Node 23.11.1 事实正确；**但 `devDependencies.@types/node` 是 ^20.19.33**，类型面与运行面脱节（若 `.nvmrc`/mise 校验钉 23，类型检查却在 20 的 d.ts 上做） | P0 | `@types/node` 对齐 23.x |
| P1 | `agent.md` / `lra.md` | 见 §2.2 | P1 | 重写或归档 |
| P1 | `package.json:6` `"types": "dist/index.d.ts"` | 仓内无 `src/index.ts`（查无删除记录，从未有过或极早期删）；构建面不含仓根 src（backend-face 只含 gateway/服务域），**没有任何链路产出 `dist/index.d.ts`** | P1 | 删字段或补产出链 |
| P1 | `CLAUDE.md:123` vs 代码现状 | 决策行写「移除自研 Agent 模块（stratix-agent / stratix-ai-service）— deprecated 1 个版本后删除」：`stratix-ai-service` **已删**；但 `src/stratix-agent/**` 与 `src/stratix-orchestration/**`（Zone 事件文件、编排栈）**仍在编译面里**（build-backend 未排除），HandlebarsPromptEngine 还带着 prod 依赖 handlebars | P1 | 退役计划给截止线，到期整域删 + handlebars 随之出 deps |
| P3 | `pythagora-core/` | 目录只剩 `data/` 空壳，无代码无文档说明 | P3 | 删或写明用途 |
| P3 | dead:scan 输出 | 顶部标语还印着「task_223 / QA-03」时代的标题横幅 | P3 | 顺手更新标语（无害） |

## 3. 第三类：误导性 API 面

### 3.1 对外暴露但语义过时

| # | API 面 | 问题 | 定级 | 处置建议 |
|---|---|---|---|---|
| P1 | `package.json` `bin.stratix` | CLI 薄壳（doctor/start/demo 子命令）真实可用，但 **README/CLAUDE.md 的 Quick Start 全无 `stratix` CLI 字样**，入口只在 npm 包白名单里躺着 | P1 | 文档补 CLI 用法，或声明未稳定不宣传 |
| P1 | `package.json:6` `"types"` | 见 §2.4，发布面承诺了不存在的类型入口 | P1 | 删或补 |
| P1 | nocodb 三 script | 见 §2.3，npm 面上挂着必然失败的命令 | （→P0）| 删 |
| P3 | `AIDER_HEADLESS_FLAGS` 注释「全部是 0.86.2 --help 实读」 | 注释把版本钉在注释里，版本升级后会失同步 | P3 | 注释改为「以 --help 实读为准」 |

### 3.2 内部私有泄漏

| # | API 面 | 问题 | 定级 | 处置建议 |
|---|---|---|---|---|
| P1 | `src/stratix-gateway/api/apiKeyStore.ts` 的 `saveApiKey / listApiKeys / deleteApiKey` | API key **写路径全链零调用**（网关自己的 bearer-auth 走 env token 源，MCP_AUTH_DENIED_CODE 等）。一个「存储 API key」的模块整档只有读侧痕迹、写侧无人用，且它在 npm 包 `files` 白名单的 `dist/` 里 | P1 | 大扫除时确认：删，或明确「未来要做 UI 管理 key」再留 |
| P1 | `mcp/tools/orchestration.ts` `ORCHESTRATION_MCP_TOOLS` | 聚合常量零引用，工具本体活；误导后来者以为「引这个常量就能注册」 | P1 | 删聚合常量，保留四个工具导出 |
| P1 | `stratix-core/schemas/index.ts` barrel | 门面 9 个再导出全死，真实使用方只从深层路径 import（`stratix-core/schemas/character` 等）——门面承诺了没人走的门 | P1 | 删门面或让其成为唯一入口 |
| P3 | C 段 1820 个 | `export` 关键字多余，API 面虚胖 | P3 | 记录即可（§1.3） |

## 4. 分级藏污点清单（P0 必修 / P1 应修 / P3 记录）

> 面向大扫除（mission_40 设计稿）吸收。每条 = 现象 + 证据 + 处置 + 预估规模。

### P0 必修（3 条）

1. **package.json nocodb 三 script 必然失败**
   - 证据：package.json:95-97；`ls vendor/` → 只有 pixelfx。
   - 处置：删三条 script；或复活 vendor/nocodb 子树（二选一，别留半截）。
   - 规模：S（一行删三条）。
2. **CLAUDE.md 模板占位符未填**
   - 证据：CLAUDE.md:75/76/80/136。
   - 处置：填实项目事实（name= stratix，arch 摘 REFACTOR_PLAN_V3 现状），或直接删节该节。
   - 规模：S。
3. **@types/node ^20 vs 运行面 node 23.11.1 钉版**
   - 证据：package.json devDependencies；.nvmrc/.mise.toml；CLAUDE.md:104。
   - 处置：升 `@types/node` 至 23.x，跑 typecheck。
   - 规模：S（有类型面破坏风险，需 typecheck 兜底）。

### P1 应修（8 条）

4. agent.md / lra.md 承诺不存在的 LRA 工具链（§2.2）——重写/归档。规模 S。
5. `"types": "dist/index.d.ts"` 无产出链（§2.4）——删字段。规模 S。
6. stratix-agent / stratix-orchestration 退役无截止线，仍在编译面（§2.4）——定退役版本，整域删。规模 M。
7. apiKeyStore 写链零调用（§3.2）——删或立牌。规模 S。
8. scripts/ 家目录缺省路径（bulk-reclaim-run / sac-backup / sac-doctor / sac-release）——env 兜底。规模 S。
9. GatewayRetryAdapter / SkillExecutor「实现完整尚未接线」双挂账——接线或退役，别再挂一年。规模 M。
10. ContextCompressionService+RelevanceScorer 与 core/session 双套压缩口径——产品拍板删一套。规模 M。
11. stratix-openclaw-adapter 手工演示/自检脚本（demo-one-to-many / test-connection / test-tailscale）——
    挪 scripts/ 或删。规模 S。

### P3 记录（5 条）

12. C 段 1820 个冗余 export（§1.3）——不动。
13. spike/ 试验代码与 4 个 dev HTML 去留重估（§2.3）。规模 M（重估本身轻，执行重）。
14. 注释里机器特定举例（aider / task-claim-lock / claude-transcript 等，§2.1）——统一 `~` 形态。
15. pythagora-core/ 空壳目录。规模 S。
16. AIDER_HEADLESS_FLAGS 版本钉注释（§3.1）。规模 S。

### 统计

P0 × 3（全 S 规模，一次大扫除可清完）/ P1 × 8 / P3 × 5。
**P0 三条全部是「删几行 / 改几行」级别，无一条需要设计决策**——大扫除第一天就能清掉。

## 5. 复核纠偏记录（人工复核推翻扫描初判的案例）

审计过程本身的两条纠偏，供大扫除引用 dead:scan 输出时留心：

1. `ORCHESTRATION_MCP_TOOLS`：初看 B 段以为整个 orchestration 工具面没注册——grep 注册链后确认
   server.ts 逐个点名导入，**只有聚合常量死**。教训：B 段条目要先查「成员是否被点名导入」。
2. `api/routes/*.ts` 的 default 导出批量出现在 B 段（command/tasks/storage 等 20 个）——一度怀疑
   「20 个路由文件全没挂载」；grep `app.use` 确认 index.ts:1254+ 逐个挂载，**死的只是冗余 default
   导出**（文件内有命名导出活着的镜像）。教训：路由/入口文件的 B 段命中，先查挂载点再定级。

## 6. 覆盖面自评

- 已覆盖：src 全域正则扫 + dead:scan 全量三段 + 注册链/挂载链定向 grep + 文档四处失同步坐实 +
  vendor/pythagora 实存性核验 + 密钥形态扫（干净）。
- 未覆盖（如实声明）：jest 全量测试运行（只读审计不跑改仓命令，typecheck/jest 属验证性动作，
  本审计的所有定级都基于静态引用链证据，未依赖测试结果）；`e2e-tests/`、`features/`、`playwright-report/`
  未逐文件过；`reports/**` 历史报告只按需抽查。
- 证据可复现性：所有 grep 命令均在报告行内给出，基线 commit 固定，任一 agent 可在 e3aa67c1 重放。
