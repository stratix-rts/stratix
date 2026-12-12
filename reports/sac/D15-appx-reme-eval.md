# ReMe（agentscope-ai/ReMe）评估报告

调研日期：2026-12-12 · 执行人：磨石（qwen-slow subagent）
数据来源：GitHub API + README（main 分支，前 400 行），行号以 README 原文 `cat -n` 编号为准。

## 1. 项目身份

- **描述**：`"ReMe: Memory Management Kit for Agents - Remember Me, Refine Me."`（API 输出原文行）；README 定位为 "A local-first, self-evolving personal knowledge base for AI agents."（README L23）
- **Star**：3913（API 原文行 `"stargazers_count": 3913`）
- **Forks / Open issues**：366 / 92（API 原文行）
- **许可**：Apache-2.0（API 原文行 `"spdx_id": "Apache-2.0"`；README L10 徽章同为 Apache--2.0）
- **主语言**：Python（引擎部分为 Rust，README L121 提到 `reme-engine`；API 原文行 `"language": "Python"`）
- **活跃度**：高。创建 2024-08-29；最后 push `2026-12-12T08:30:53Z`、最后更新 `2026-12-12T07:41:27Z`（均为 API 原文行，即调研当天仍在提交）。未 archived（`"archived": false`）。
- **背景**：阿里 AgentScope 生态出品；有论文支撑（ACL 2026 Findings，README L103-105；HoMe 论文 arXiv:2611.34624，README L60-64）。官网 https://reme.agentscope.io/（API `homepage` 字段）。
- 版本脉络：0.3.x / 0.2.x / MemoryScope 为历史分支，当前 main 为新版（README L26-28）；ReMe5 Preview（Proactive Runtime）计划 2026 年底发布（README L56-59）。

## 2. 存储与检索架构

**核心口号**："Memory as File, File as Memory"（README L38、L293）——持久记忆就是普通 Markdown + frontmatter + wikilink，索引导出物全部可重建（README L38-40："indexes and generated metadata remain rebuildable"；L337-338："Workspace files remain the durable source of truth; everything under `metadata/` is rebuildable"）。

**文件组织**（README L299-329 工作区布局，默认 `.reme/`，README L295-297）：
- `metadata/` —— 可重建索引、图、目录、缓存（唯一非真相源）
- `session/` —— 对话源记录（jsonl，由 auto_memory 保存）
- `resource/` —— 外部原始材料（按日期目录）
- `daily/YYYY-MM-DD.md` + `daily/YYYY-MM-DD/<topic>.md` —— 轻加工层：日事实、对话摘要、资源卡片（README L317-321）
- `digest/personal|procedure|wiki/*.md` —— 长期层：个人事实、程序性经验、知识节点（README L322-328）
- 流转管线：session/resource → daily → digest（README L295-296）

**检索架构**（README L43-44、L344、L367-368、L170）：
- 检索是混合式：BM25 为默认，embedding 为可选，wikilink 展开补充关系；返回**行级片段**（line-level passages）而非全文加载。
- 向量结果与 BM25 用 RRF（reciprocal rank fusion）融合（README L367-368）。
- 索引由 `auto_index` 维护：后台 watcher 摄取 `daily/` 与 `digest/` 的 Markdown；`reme reindex` 只从已摄取 chunk 重建 BM25 和向量（README L344）。
- 关键：BM25 检索、wikilink 遍历、文件读写**不需要任何 LLM/embedding 凭据**即可运行（README L156、L170）。LLM 只在 auto_memory/auto_dream 等"演化"环节可选启用（README L158-168 环境变量说明）。

**生命周期**：capture → index → consolidate → recall 闭环（README L337）。能力入口表（README L340-346）：`auto_memory`（对话蒸馏 → daily 卡片）、`auto_resource`（资源 → daily 卡片）、`auto_index`（索引）、`auto_dream`（cron 触发，从两天变更窗口提取至多 5 个可复用单元，创建/佐证/精炼 digest 节点）、`proactive_read`（读 interests.yaml 话题）。

## 3. 与「文件流记忆」路线的耦合点（对账本投影 md + 可重建索引的借鉴）

ReMe 与我们的路线几乎同构，可直接借鉴四点：

1. **真相源/导出物二分**：ReMe 把 md 文件当唯一真相源，`metadata/` 全部可重建（README L337-338）。对应我们的"账本投影 md + 可重建索引"：可把索引/嵌入显式隔离到一个 `metadata/` 式目录，损坏即删即重建，绝不把索引内容当数据。
2. **分层管线 session→daily→digest**（README L295-296、L317-328）：原始记录（jsonl 源）→ 轻加工日报 → 长期精炼节点，保留出处逐层提炼。借鉴：投影 md 也可分"原始层/日报层/长期层"，每层标注来源，auto_dream 式的"两天窗口、限量 5 单元"（README L345）是可抄的整理节流策略。
3. **无凭据可运行的检索底座**（README L156、L170）：BM25 + wikilink 遍历零依赖、纯文件。借鉴：索引重建器应保持确定性、离线、可用 grep/文本工具验证，LLM 仅用于可选的语义增强层。
4. **frontmatter + wikilink 作为轻量元数据/关系协议**（README L38-40、L222-235 示例）：文件自带 name/description frontmatter，关系用 `[[wikilink]]`，索引重建后可再导出图谱（README L74-75 提到 rebuildable tag indexes）。借鉴：投影 md 的头部 frontmatter + 文内 wikilink 是低成本的双向导航约定。

另：ReMe 已有 OpenClaw 官方插件（README L83-86、L253），说明该路线在 OpenClaw 生态已被验证可行；其 CLI/HTTP/MCP/SKILL.md 多入口接入模式（README L244-248、L250-261）也可参考。

## 4. 结论与未验证项

**结论**：ReMe 是「文件即记忆」路线的成熟参考实现——Apache-2.0、3.9K star、当天仍在活跃提交、有 ACL 2026 论文与公开基准（LongMemEval 89.4%，README L385）。其"真相源=md、索引全可重建、检索不依赖 LLM"的三原则与我们「账本投影 md + 可重建索引」的设想高度一致，建议在索引目录隔离、分层日报/长期结构、frontmatter+wikilink 约定三方面吸收其做法。若只需要检索底座可零成本引入其 BM25+wikilink 模式；若要用其服务本身，需评估 Python 3.11+/Rust 引擎与 2333 端口常驻服务的运维负担。

**未验证项**：
- 未读 README 400 行之后内容（任务限定）；基准细节、配置项、插件实现未核实。
- 索引重建的实际耗时/内存占用：未验证（README 未给出）。
- `auto_dream` 的"两天窗口、≤5 单元"参数是否可配置：未验证。
- OpenClaw 插件的功能边界与质量：未实测（README L83-86 仅宣称"native memory recall、automatic capture、scheduled consolidation"）。
- 仓库内 Rust 引擎（`reme-engine`）与 Python 层的具体分工：未验证，仅见 README L121 提及。
- README 中 QwenPaw / DeepSeek Harness 等宿主名称与外部产品对应关系：未核实。

*报告完，共 ~60 行。*
