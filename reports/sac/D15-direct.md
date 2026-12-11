# D15 · 记忆层选型笔记 —— MAGE 时序超图 + 13 个记忆项目对照

> **任务**：LRA `task_289_45`（D15 记忆层选型，调研类）
> **日期**：2026-12-12（Asia/Shanghai）
> **分支 / 工作树**：`sac/d15-direct` @ `/home/hotjp/Work/stratix-sac-d15b`（基线 master 头 `6db3fd37`）
> **范围**：只写本文件一个报告。**未改任何代码、未跑门禁**（无代码改动 ⇒ 无需 typecheck / eslint / jest）。未切分支、未 push、未 merge。
> **取证**：论文 PDF 用 `pdftotext -layout` 提取全文（1357 行）后精读；13 个项目的元数据全部经 `gh api`（已认证，5000 req/hr）**当场实测**，非引用二手来源；仓内基线读本检出代码与 `reports/sac/` 既有报告。
> **A/B 对照**：本单为「直连侧」（brief 直发 CC worker），与走 Stratix 编组管道的同题一单**独立成篇、互不参考**。

---

## 0. 结论先行

| 问 | 答 |
|---|---|
| **MAGE 值不值得抄？** | **抄数据模型，不抄运行时。** 它最有价值的三件事是：① 双时间轴 + 四态生命周期（active→deprecated→archived→deleted）；② 一等公民的 n 元超边（协作事件、错误→纠正、证据束）；③ 角色闸（role policy gate）——检索时按角色过滤节点类型 + 预算打包。它的**编排协议（AOV DAG + 拓扑派单 + 批判者返修）属于「自建 Agent 大脑」，与 Stratix 已冻结的定位冲突**。 |
| **13 个项目里有没有能直接接进 Stratix 的？** | **没有一个能作为运行时接入。** 六个硬伤：mem0 的 OSS 在 v3 被阉（Graph/Temporal/Decay/Dream 全进 Cloud）；OpenViking 核心 AGPL-3.0 + 额外「禁止改写再开源/禁止翻译」条款，且需要独立 server；byterover-cli（= Cipher）**已于 2026-06-25 归档**且是 ELv2（非 OSI）；letta 的 V1 MemGPT server 已归档、活跃开发变成竞品 harness；memvid 单写者锁 + 停更 6 个月；hindsight/cognee 都要额外 DB 进程与 LLM 写放大。 |
| **那抄什么？** | **抄架构范式，不抄代码。** 唯一与 Stratix 现状**同构**的是 `tigerless-labs/agent-memory`（Markdown 真相 + 可重建 SQLite 索引 + 边界写任务 + 权限分层的后台整理）——而 Stratix 的 L1 账本投影**已经是**「md 为真相、SQLite 为权威」的同构设计。缺的只是**记忆条目的种类**（现在只有「任务」一种）。 |
| **推荐路线** | **路线一（文件流增强）为主线，叠加路线三（学习流）的后台整理与路线五的分层落地；路线二（KG/时序流）只借「双时间轴数据模型」不引图数据库；路线四（编码 agent 流）借 tool-mode 协议与工作树指针。不 vendor 任何上游记忆项目作为运行时。** 详见 §6。 |
| **立即可做的第一步** | **账本投影 md 加「双时间轴 + 版本取代」三行**（`valid_from` / `superseded_at` / `revision`），数据**全部已在手**（任务行 `createdAt`/`endedAt` + E15 `goal.version`），零新增数据源、零 schema 变更，但需先改 md 段落合同（见 §5）。 |

---

## 1. 论文精读：MAGE 的时序超图编排模型

**论文**：*Diachronic Hypergraphs for Orchestrated Multi-Agent Multimodal Memory Curation*（arXiv:2608.29678v2 [cs.DB]，2026-09-21 版；LIGHTSPEED / NTU / Emory）。系统名 **MAGE** = Multi-Agents Graph Engine。

> **论文代码的可得性（important caveat）**：论文脚注指向 `github.com/Githubuseryf/MAGE`。实测该仓库**只有 1 个 commit、5 stars、无 license 字段**，但工作区里确有 `mage_memory/` 包、`pyproject.toml`、`run_eval.sh`。结论：**代码是一次性快照，没有发布、没有 license、无人维护**——不能当依赖引入，只能当读设计。

### 1.1 问题设定：三个主张

论文的出发点是 MAS（多 Agent 系统）里每个 agent 都困在自己的**知识边界**（observation / context / resource 三者界定）内，记忆要跨边界传递的是**证据、角色相关的上下文、决策、过程与经验，而不只是结果**。作者对现有记忆的三点批评（Fig. 1）：

1. **无记忆 ⇒ 知识边界无法扩展**：信息滞留在原 agent 内部；塞进模型要后训练，反复更新会灾难性遗忘。
2. **知识传递受限 ⇒ 只传文本/摘要/中间产物**：证据被省略、不确定性被压掉、角色语义丢失、结论与来源脱钩；下游 agent 无法判断「可靠 / 过时 / 冲突 / 相关」。
3. **记忆结构不足 ⇒ 扁平记忆存碎片，图/树记忆只存层级或成对关系**：高阶协作事件（agent × 角色 × 工具 × 文档 × 实体 × 中间态 × 时序依赖）被二元边打碎，**看不出「哪些参与者、动作、证据共同产出了这个决策」**。

MAGE 的对应能力主张：**可编辑经验（Editable Experience）/ 角色条件召回（Role Conditioned Recall）/ 时序生命周期（Temporal Lifecycle）/ 高阶多模态（High Order Multimodal）**。

### 1.2 数据模型：节点、超边、二元边

记忆状态是一张**异构时序超图**：`G_t = (V_t, H_t, E_t, A_t, I_t, R_t, C_t, L_t)`。

- **10 种节点类型** `T_V`：`Task / Agent / Message / Action / Error / Memory / Insight / Procedure / Modality / Entity`。
  前五种（Task…Error）记**协作证据**（谁说了什么、做了什么、错了什么）；后五种（Memory…Entity）记**沉淀知识**。
- **5 种超边类型** `T_H`：`NaryFact`（n 元事实）/ `Collab`（协作事件：任务×agents×消息×动作）/ `ErrCorr`（错误→纠正动作）/ `Evidence`（来源→被支撑的记忆）/ `Procedure`（工作流→步骤）。
- **二元边**只用于「不需要 n 元容器」的关系：`produces / supersedes / contradicts / merged_into / generalizes`。

**为什么必须是超边而不是成对投影**（论文 §3）：把一个 k 元事实拆成 k(k−1)/2 条二元边是**有损**的——它把「共同出现」与「共同参与」混为一谈，抹掉多重性。论文明确说这是「近期才被形式化的超图重建歧义」。

**二部化存储（关键工程手法）**：存储/索引用二部投影
`Φ_B(G) = (V ∪ H, E ∪ {(h,v) : h ∈ H, v ∈ h})`。
这个映射在 G 上**双射** ⇒ 超边**一等公民**（保留 n 元关联），同时所有索引都是**标准的图/向量索引**（不需要超图专用引擎）。**这一条是 MAGE 最容易被借鉴、也最不"重"的机制**。

### 1.3 时间维度：双时间轴 + 四态生命周期

每个 `x ∈ V ∪ H` 带**双时间戳**：
`Θ(x) = (tx_f(x), tx_t(x), val_f(x), val_t(x))`
—— `tx` 是**事务时间**（系统何时相信 x），`val` 是**有效时间**（x 在世界里何时成立）。

存活性判定：`live_t(x) = 1[tx_f ≤ t < tx_t] · 1[val_f ≤ t < val_t]`（两个窗口都开着才算活）。

生命周期映射 `L: V ∪ H → {active, deprecated, archived, deleted}`，记录**单调下降**。

**写路径的关键决定（Four-Way Decision Policy）**：每条新记忆 `m★` 都要与 top-K 邻居比对，选一个动作：
`δ: (m★, C) ↦ (d, j★, m⋄)`，`d ∈ {ADD, UPDATE, DELETE, NOOP}`
——由 LLM 裁判或确定性启发式决定，阈值 `τ_n`（近重复）/ `τ_c`（矛盾）/ `τ_u`（部分重叠）分档。
物化规则：**UPDATE 时新记忆继承 provenance、旧记忆转 deprecated；DELETE 时被矛盾的记忆记录反证证据**（不删，留审计）。只有 Memory 节点走 δ，实体与事实无条件落。

### 1.4 编排协议

**六层架构（Fig. 3），数据面 L1–L3，策略面 L4–L6**：

| 层 | 职责 | 关键件 |
|---|---|---|
| L1 存储 | 后端 + 快照 + 事务 | Append Log / Graph Store / Version Snapshots / MVCC Chain / Provenance |
| L2 索引 | `I_t = (I_vec, I, I, I_role, I_lc)` | Vector Index / Typed Adjacency / Temporal Recency / Role Policy / Lifecycle State / Scoped Search |
| L3 摄取 | 文本 / 多模态 / **MAS 轨迹** → 节点与超边 | Text Extraction / Visual Parsing / Trace Mining / Fallback Rules / Typed Hyperedges |
| L4 维护 | 去重 / 合并 / 衰减 / GC / MVCC / 校验 | Deduplication / Merge / Decay / Consistency Check / Garbage Collection |
| L5 检索 | seeding → 超图扩展 → 排序 → **预算打包** | Role Seeding / Bilateral Expansion / Multi Signal Ranking / Hard Gating / Budget Packing / Provenance Tracking |
| L6 接口 | 插入 / 检索 / 整合 / GC | Insert Document / Media / Trace、Query Role、Consolidate、Garbage Collect |

**读路径（角色感知检索）** `query_for_role(q', ρ, B)`：

1. **Seeding**：查询嵌入 `e_q'`，在**角色可采作用域** `Σ_ρ` 内取 top-k，用**角色加成余弦** `argtop-k sim(e_q', e_x) · β_ρ(type(x))`。
2. **Expansion（L 跳）**：`X(ℓ+1) = X(ℓ) ∪ N_H(x) ∪ N_V(x) ∪ N_E(x)`，条件是 `type(y) ∈ π_ρ.Tok` 且 `live_t(y)=1`——**扩展开不开是角色说了算**。
3. **Scoring**：`s_ρ(c) = w_sem·sim + w_role·β_ρ + w_conf·κ + w_prov·φ + w_rec·rec_t + w_use·u − w_lc·ℓ − w_tok·τ`（八项）。
4. **Gating（硬闸）**：`Γ_ρ,t(c) = live_t(c) ∧ L(c) ≠ deleted ∧ type(c) ∈ π_ρ.Tok` —— **防止跨角色泄漏**。
5. **Packing（预算打包）**：在 token 预算 `B` 下 `argmax Σ s_ρ(c)` s.t. `Σ tok(c) ≤ B`（论文指出这是 **0/1 背包**，`B` 是一等约束）。贪心准入后渲染成 `[type(c)] ξ(c)` 的文本。

**维护（自演化）**：
- 去重：`cos(e_x, e_y) ≥ τ_c` 判为重复；胜者按 `lex-argmax(κ, |src|, −t_create)`（高置信、溯源丰富、**较老且稳定**者胜）。
- 保留（Ebbinghaus 衰减）：`R(x,t) = exp(−(t − t_last(x))/S(x))`，`S(x) = S0·(1 + κ_S·ln(1 + u(x)))`——**复习次数越多衰减越慢**。
- 复合价值 `ν(x) = α1κ + α2R + α3u + α4g + α5|src| − α6·age − α7·cnt − α8·stor`，其中 `g` = 成功任务带来的下游收益、`cnt` = 新证据带来的矛盾计数、`stor` = 存储成本惩罚。阈值 θ 驱动生命周期阶梯。

**求解循环（编排协议本体）**：给定任务 q 与 agent 池 A，编排者生成 **AOV DAG**（R = {Pln, Ret, Exe, Cri}，节点 `p_i = (id, ρ, π, D_i)`，`D_i` 是依赖集）→ 拓扑分层并行派单 → 每步按**自己的角色**检索记忆 → 执行 → **Critic 评判全部产出**；判定 `Revise` 则编排者产出**残差流水线**打缺口 → 循环直到被接受或触顶 `d_max` → **Trace Writeback**（整条轨迹回灌成 `G_t`，下次任务可用）。

**复杂度**：读 `O(|Σ_ρ|·k·log n) + O(L·Δ·|S|) + O(|X|·log|X|)`；写 `O(K)+O(Δ)`；维护 `O(n·log n)`。

### 1.5 实证结果及其可信度边界

| 结论 | 数字 | 出处 |
|---|---|---|
| 12 个数据集全胜 | macro F1 **66.93** vs 每数据集最强基线 **63.57**（配对 **+3.37**），macro EM 51.13 | Tab.1，GPT-4.1-mini |
| 跨后端稳健 | macro F1 增益 +3.37 / **+3.44** / +3.37（GPT-4.1-mini / Claude-4.5-Sonnet / Qwen2.5-VL-32B） | Tab.1 |
| **超边本身有增益（关键对照）** | 节点集 / 嵌入 / 排序 / 角色策略 / token 预算**全固定**，只把超边换成团投影 ⇒ macro F1 **66.93 → 65.72** | 附录 E |
| 消融 | −Hyperedge / −Role / −Decay / −Consol. / Retr.-only 全部掉分；「只读不维护」在每个数据集都更差 | Tab.2 |
| **时序探针**（论文自创，非公开 benchmark） | 纠正传播 **91.2%**（次强 71.8）、陈旧率 **3.1%**（次强 11.5，↓73% 相对）、矛盾消解 **88.5%**（次强 66.3）、**跨 agent 迁移 +2.4 F1**（次强 +1.1） | Tab.12 / Fig.5 |
| 长跑 | 10 集连续回放，macro F1 波动 **±0.5** 无单调漂移；Mem0 −2.1、Zep −1.4；末期陈旧率 3.7× | 附录 I |
| 插件化 | 插进 8 个 MAS 框架，平均 **+4.70 macro F1 / +3.19 macro EM** | Tab.3 / Fig.4 |
| 系统性能 | p99：文档插入 5.25ms、轨迹插入 6.88ms、更新 0.18ms、删除 0.25ms、**查询 66.69ms**；吞吐 299.9 doc/s、256.9 trace/s；去重率 19.8% | Fig.6 |
| 图规模 | 41,208 节点 / 118,536 二元边 / 23,940 超边（JSONL 96.4MB，压缩后 38.1MB）；9,812 模态节点、4,377 蒸馏出的过程/记忆节点 | 附录 H |
| 扩展性 | query p99：1k→31.2ms、10k→44.8ms、41k→66.7ms、100k（合成）→88.9ms（种子检索有界 + 扩展限跳） | 附录 H |
| 长跑稳定性 | 内存经济：WAL 式事务 + 快照，存储随图增长可控；压缩后体积约为 JSONL 的 40% | 附录 H |

**可信度边界（必须一并记住）**：
1. **对照基线是"模型匹配"下的记忆结构对比**，不是端到端产品对比；+3.37 pp 是个**中等幅度**的增益，不是数量级差异。
2. **时序探针是论文自建协议**（4,000 插入事件 + 200 更新 + 120 注入矛盾），非公开 benchmark ⇒ 91.2% / 3.1% 这些数字**不可外部复现对标**。
3. **超图 vs 团投影的对照只差 1.21 pp**（66.93→65.72）——**超边是"锦上添花"而不是"决定性"**。真正的大头在**角色闸 + 生命周期 + 维护**（消融里 −Role/−Decay/−Consol. 掉得比 −Hyperedge 更多）。
4. 论文自陈局限：超图质量**依赖上游抽取质量**；大规模长跑需要更优的存储 / 缓存 / 遍历 / 自适应保留策略。
5. 多模态是**代理文本**（modality pointer + 抽取出的文本代理），**不做原生像素推理**（附录 J 明说是刻意的范围选择）。
6. **代码未发布**（见 §1 开头）。

### 1.6 对 Stratix 可迁移 / 不可迁移的切分

| MAGE 机制 | 可迁移？ | 对 Stratix 的对应物 |
|---|---|---|
| **二部化存储**（超边一等公民 + 标准索引） | ✅ 高 | Stratix 已有 SQLite 权威 + md 投影；超边可退化为「md 段落 + 索引行」，不必引图库 |
| **双时间轴 Θ(x)** | ✅ 高 | **当前完全缺失**（账本只有 `updated_at` 单时刻）——这是最大的数据模型缺口，也是 §5 第一步的落点 |
| **四态生命周期 + 单调下降** | ✅ 高 | Stratix 的 `status` 六态是**任务相位**，不是**记忆条目生命周期**，两者不能混用 |
| **角色闸 Γ_ρ**（类型级过滤 + 加权） | ✅ 中高 | Stratix 有现成的角色词汇（planner / executor / critic / retriever 来自编组与评审流程） |
| **预算打包（0/1 背包）** | ✅ 中 | 直接对上 PLATFORM-DESIGN §6.3「brief 瘦身与模型分级固化」 |
| **复习稳定度 / 衰减 / 复合价值 ν(x)** | ✅ 中 | 需要 usage 计数（L2 已有 usage 落账，但缺"哪条记忆被复用"的计数） |
| **错误→纠正超边 ErrCorr** | ✅ 高 | Stratix 的评审回执天然是「错误 + 纠正动作」对 |
| **AOV DAG + 拓扑派单 + 批判者返修** | ❌ **不迁移** | **自建 Agent 大脑**——与 CLAUDE.md 冻结的「不再自建 Agent 大脑」直接冲突 |
| **LLM 抽取管线（Φ_txt / Φ_mm / Φ_trc）** | ⚠️ 只借契约 | Stratix 的 worker 是外部 CLI（CC / codex / dsh …），拿不到它们的中间态，抽取必须换成 Stratix 自己的权威面（任务行 / 评审回执 / usage 账本） |
| **完整 MAGE 运行时** | ❌ | 与「不自建大脑 + 不养常驻 worker」冲突 |

---

## 2. 13 个项目对比矩阵

> **取数时点：2026-12-12**。stars / 语言 / license / 最后提交 / release 数**全部经 `gh api repos/OWNER/REPO` 当场实测**（已认证）。带 ★ 的成熟度指标来自三个 agent 各自读 README / 源码 / docs / 仓库树核对（同样走 API，无二手引用）。
> ⚠️ 与任务简报给出的 star 数基本一致；不一致处见 §2.3 勘误。

### 2.1 总矩阵

| # | 项目 | 范式 | 存储结构 | 检索方式 | 多 agent 支持 | OpenClaw 生态集成 | 成熟度 |
|---|---|---|---|---|---|---|---|
| 1 | **mem0ai/mem0** | 向量/检索中间件（LLM 抽取） | 向量库（25+ provider；本地默认 Qdrant，OSS 模式 SQLite `~/.mem0/vector_store.db`）+ SQL 事实/历史库（SQLite `~/.mem0/history.db`）+ 实体库 | 语义向量 + BM25（可选 spaCy）+ 实体重叠加权 + 可选 rerank（Cohere/HF/ST/LLM） | `user_id`/`agent_id`/`run_id` 命名空间；**无角色/RBAC**；v3 默认路径下 `AND(user_id, agent_id)` 会返回空（归属按说话人拆分） | **一等公民**：`@mem0/openclaw-mem0`（占 `plugins.slots.memory`、8 个 agent 工具、autoRecall/autoCapture）；Claude Code / Codex / Cursor / OpenCode / Kimi 官方插件；托管 MCP `mcp.mem0.ai` | 70,359★ / Apache-2.0 / 最后提交 2026-12-08 / v2.2.1 / 325 测试文件 / 34 CI |
| 2 | **memvid/memvid** | 单文件嵌入式引擎（Rust） | **单个 `.mv2` 二进制**：4KB 头 + 内嵌 WAL（CRC32，75%/1000txn checkpoint）+ 追加帧（Zstd/LZ4）+ Tantivy BM25 段 + HNSW 向量段 + 时间索引 + Logic-Mesh 实体图 + TOC 尾 | BM25 + HNSW **RRF (k=60)** 混合 + 时间过滤 + `as_of_frame` 时点回放 + 规则式 QueryPlanner | **读侧 ACL 强**（`tenant_id`/`subject_id`/`roles`/`group_ids`/`visibility`，Audit vs Enforce 双模）；**写侧单写者**（issue #218 未修） | ✗ 无官方；旁支 `memvid/claude-brain`（588★，**2026-01-19 后未更新**）、`memvid/adrflow` MCP（11★，2025-12-10） | 17,456★ / Apache-2.0 / **代码提交停在 2026-05-27**（README 改到 07-14）/ v2.0.140 / 11 测试套件 / 2 CI |
| 3 | **NevaMind-AI/memU** | 文件即记忆（记忆 Wiki）+ 主动 agent | SQLite（默认 `~/.memu/memu.sqlite3`，嵌入存 JSON 文本）/ Postgres+pgvector / 内存 / memU Cloud **+ Markdown 镜像** | v3 `progressive_retrieve()` **纯嵌入**（SQLite 暴力余弦 / pgvector 索引），细片段→父文件→资源逐级上卷，**零 LLM 调用**；ADR 0007 明确**放弃图**，目标改 BM25+cosine（代码尚未跟上） | 跨宿主共享同一后端；`UserConfig.model` 把 `user_id`/`agent_id` 内嵌进每张表，写入强制 `user=`、读取靠 `where=`；**无角色层级/RBAC** | ✓ **最专精**：`memu-openclaw`/`memu-claude-code`/`memu-codex` 等 7 宿主 sidecar 二进制；2026-12-10 PR #877 迁到 OpenClaw plugin hooks；读 `~/.openclaw/agents/<id>/agent/openclaw-agent.sqlite`、写 `~/.openclaw/workspace/AGENTS.md` 与 `skills/memu-retrieve/SKILL.md`；**全仓无 MCP server** | 14,672★ / Apache-2.0（`LICENSE.txt`；API 报 `NOASSERTION`）/ 最后提交 2026-12-11 / v3.0.0-beta.0 / 92 测试文件 / 4 CI |
| 4 | **tigerless-labs/agent-memory** | **Markdown 为唯一真相 + 可重建索引 + 后台整理层** | 真相 = `$STORE/<type>/<group>/<name>.md`（YAML frontmatter：`valid_from`/`invalid_at` 双时间窗、`links`、`weight`、provenance）+ `MEMORY.md` 根索引；**可重建缓存** `.index/`（SQLite 内容哈希清单 + FTS5 BM25 + 可选 FastEmbed/ONNX 向量表 + 访问日志）；**不可重建运行态** `.state/`（水位、写任务队列、OS 文件锁） | 三条读轨：① `MEMORY.md` 根注入；② SQLite FTS5 BM25（仓内基准 **~5.1ms** 中位，可选 RRF 融向量 ~139.2ms）；③ 目录树 + frontmatter `links` + `mem trace`。**按层升级读取**（outline/abstract/full），读路径零 LLM 零网络 | ✓ 共享 store 跨异构宿主（Claude Code / Codex CLI / Hermes，3×3 写读矩阵实测）；OS 锁 + 写任务租约心跳 + 单声称 Dream 租约；**无 ACL/RBAC** | ✗ **无 OpenClaw 适配器**；但 Claude Code / Codex / Hermes / Muse Code 集成极深：生命周期钩子（SessionStart/Stop/SessionEnd/PreCompact）+ `SKILL.md` + 可选 MCP（**9 个工具**）+ **零密钥 headless 宿主执行器**（复用宿主 CLI 自己的 key） | 4,053★ / MIT / **创建仅 2026-09-01**（约 3 个月）/ 最后提交 2026-11-12 / **0 个 release、未上 PyPI** / **126 个测试文件**（含红队注入/竞态/投毒测试）/ 1 CI |
| 5 | **getzep/graphiti** | **双时态知识图谱** | 属性图四层：实体节点（演化摘要+嵌入）、**实体边/事实**（三元组 + `valid_at`/`invalid_at` 有效时间 + `created_at`/`expired_at` 事务时间，**作废而非删除**）、**情节节点**（原始文本/消息溯源）、社区节点 + Saga 节点。后端：Neo4j / FalkorDB / **FalkorDBLite（嵌入）** / Neptune+OpenSearch / **Relate（嵌入单文件）** | `bm25` + `cosine_similarity` + `breadth_first_search` 三法混合；重排 RRF / MMR / `node_distance` / `episode_mentions` / `cross_encoder` | **仅 `group_id` 分区**；README 明说「租户/接入/访问控制/运维由你自建」；参考 MCP / REST **无鉴权无授权无注入防护**，加鉴权的 PR 被明确判为 out of scope | ✗ 无 OpenClaw、无编码 agent 生命周期集成；有**实验性**参考 MCP（13 工具）+ FastAPI REST，均标注为非生产 demo | 33,476★ / Apache-2.0（+ `Zep-CLA.md`）/ 最后提交 2026-12-11 / v1.0.0rc1 / 131 测试文件 / 15 CI |
| 6 | **volcengine/OpenViking** | **自进化上下文数据库**（虚拟文件系统） | 双层：内容库 **RAGFS**（Rust；localfs/s3fs/memory）+ 向量索引（`flat_hybrid` dense+sparse int8 / http / 托管 VikingDB）；**跨库写非原子**。虚拟 FS `viking://` 三作用域：`resources/`（账户共享客观知识）、`user/<id>/`（memories/resources/skills/peers/sessions）、`agent/`（账户级 skills/tools，**明确没有 per-agent id 层**） | `find()` 单查询向量（QUICK）/ `search()` LLM IntentAnalyzer 出 0–5 个 TypedQuery（THINKING）+ 单遍 rerank；`TrieHI` 目录感知索引；另有 `ls`/`tree`/`grep`/`glob`/`read` 直取 | 多租户 account→user→**peer（peer 是内容过滤器，不是鉴权边界）**；角色 ROOT/ADMIN/USER；可选继承 ACL（read/write/manage，继承或受限）；**agent 作用域下无 per-agent 隔离** | ✓ **强**：`clawhub:@openviking/openclaw-plugin`（占 `contextEngine` 槽）+ Gateway HTTP 代理；内建 Streamable HTTP `/mcp` + stdio 代理；`ov` Rust CLI + 统一安装器覆盖 14+ 编码 agent（Claude Code 钩子+MCP、Codex、Cursor、OpenCode、TRAE、**DSH**、Copilot、Kimi Code） | 43,549★ / **分裂许可**：server 核心 **AGPL-3.0**、SDK/CLI/RAGFS/plugin Apache-2.0、另有 README 附加的**非 OSI「禁止整体改写后再开源 / 禁止大段翻译」条款** / 最后提交 2026-12-11 / 发版极密（v0.5.8 于 12-07）/ 42 CI |
| 7 | **OSU-NLP-Group/HippoRAG** | 学术派 RAG（KG + PPR） | 三个 embedding 命名空间（chunk/entity/fact）落本地 Parquet（`FileLock` + 临时文件改名原子写），可换 Qdrant/Chroma/Milvus；`python-igraph` 全图在内存，落 `graph.pickle`；`index_manifest.json` 指纹钉住 LLM/嵌入/OpenIE 配置，**不匹配 fail closed** | HippoRAG 2 四步：① 查询嵌入与事实嵌入内积；② **Recognition Memory**（LLM/DSPy 筛事实三元组，零命中则退回稠密段落检索）；③ **个性化 PageRank** 播种（IDF 加权实体节点 + 稠密段落相似度权重 0.05）；④ 按 PPR 平稳概率排段落 | ✗ **完全没有**：单索引、无鉴权、无角色、无租户、无 per-agent 命名空间；核心对象**明确非线程安全**（MCP 强制 `max_workers=1`） | ✗ 无 OpenClaw；✓ 2026-10 新增 MCP（5 工具，stdio + 无鉴权 HTTP）+ **Claude Code 插件与 marketplace**（`uvx` 启动） | 4,181★ / MIT / 最后提交 2026-10-06 / **仅 1 个 release（v1.0.0，2025-02-27）**，`pyproject` 停在 `2.0.0a5` / 7 个 unittest / **无 CI（`.github/workflows` 404）** |
| 8 | **hindsightai/hindsight** | **会学习的双时态记忆服务** | **单一 PostgreSQL 15+**（pgvector HNSW + tsvector/GIN + JSONB + 递归 CTE），零部署用内嵌 `pg0`（单二进制 Postgres + pgvector，:5555，`~/.hindsight/pg0/`）；两大存储：**Memory Banks**（原始块、世界事实 + 第一人称经历事实〔发生时间 + 学会时间〕、规范化实体、4 类图链接〔entity/temporal/semantic/causal〕、后台整合出的 observations〔带支持引文 + 证据计数 + 新鲜度〕、策展 mental models、文件夹树 Pages〔带溯源与版本历史，可 `hindsight fs mount` 挂成本地 md〕、硬 directives、disposition 倾向、45 模式 PII 脱敏器）+ **Knowledge Banks**（**LLM-free 逐字多模态文档库**，可被记忆链接，`reflect` 优先采信逐字原文而非可能过期的记忆） | 三个核心操作 `retain` / `recall` / `reflect`：`recall` = 4 路并行（语义向量 / 关键词 BM25 / 图遍历递归 CTE / 时间分桶）→ **RRF k=60** → top-300 cross-encoder 重排 → 严格 `max_tokens` 打包；`reflect` = ≤10 轮 agentic 综合（Mental Models → Observations → Raw Facts → Knowledge Banks），校验新鲜度与引文。随附本地模型 `hs-decide-1-flash`(0.8B) / `hs-rerank-1`(114M) / `hs-embed-1`(112M)，声称可省 40–70% 前沿模型调用 | ✓ 强：**bank 级严格隔离**（`bank_id` 零串库）；bank 内多 agent/多用户可见性靠 `tags_match`（any/all/any_strict/all_strict/exact）+ `tag_groups` + `observation_scopes`（`shared` vs per-tag 隔离）；层级配置 global→tenant→bank + `TenantExtension`；OpenClaw 插件给 `dynamicBankId` / `dynamicBankGranularity`(agent/channel/user/provider) / `agentBankMap` | ✓ **最广**：内建 MCP（`/mcp/{bank_id}/`、`/mcp/`、`/mcp/kb/{bank_id}/`，支持 per-bank `mcp_server_instructions` ≤4000 字 + `mcp_enabled_tools` 白名单）；`npx @vectorize-io/hindsight-coding-agents install` 覆盖 22+ 编码 agent；**专用 OpenClaw 插件**（占 `plugins.slots.memory`） | 70,557★ / MIT / 最后提交 2026-12-11 / v1.3.2（12-10）/ **周更节奏** / 10 CI |
| 9 | **letta-ai/letta** | 有状态 agent 平台（MemGPT 系） | **V1（Python MemGPT server）已归档到 `archive` 分支**，`main` 只剩指针 README；活跃开发在 **`letta-ai/letta-code`**（TS on Bun/Node）：本地后端 = 纯 JSON + 追加 JSONL 对话转录；**MemFS** = 每 agent 一个 git 仓库（`~/.letta/agents/<id>/memory/`）装 Markdown 记忆文件，`system/` 编译进常驻系统提示，新 git commit 时以 `<memory_update>` 中途注入；可挂 GitHub 远端。Cloud 后端为默认 | `letta-code` 本地：常驻 core 来自 MemFS `system/`，其余记忆文件**由 agent 用普通文件/grep 工具自己探索**；后台 **sleeptime / dreaming** 反思（`/dream` `/reflect`，arXiv:2504.13171）；历史对话检索 = 进程内 **BM25**（k1=1.2, b=0.75）+ 短语匹配（NFKC + CJK 分词）扫 JSONL，支持日期区间与跨 agent 过滤，**本地模式无向量** | ✓ 内置子 agent（general-purpose/forked/recall）、可 headless 调别的 agent（`letta -p --agent <id>`）、`/search` 跨 agent；但**共享记忆仓强制要求 Letta Cloud**（`remoteMemfs`，本地 agent id 直接返回空） | ❌ **定位错位**：它是**竞品 harness**（对位 CC / OpenClaw），不是记忆插件；`letta mcp serve` 只代理 Letta Cloud 的 `/v1/subagent-tools/*`，**本地模式直接抛错**；无 Claude Code / OpenClaw 记忆插件（仅能从 ClawHub 导 skill） | `letta` 25,717★ / Apache-2.0 / **V1 已归档**，末版 0.16.8（2026-05-14）/ `letta-code` 4,003★，最后推送 2026-12-11，23 CI，55 open issues |
| 10 | **OpenBMB/MetaMem** | **元记忆 = 策略规则集**（非记忆库） | 事实记忆**外包给 LightMem**（LLMLingua-2 压缩 + 话题切分 + LLM 摘要 + `all-MiniLM-L6-v2` 嵌入 + 每题独立 Qdrant → top-20 存平铺 JSON）；元记忆本体 = **一个平铺 JSON 字典 `{"M0": "一句话", ...}`**（≤30 词），装在 `step_k/meta_memories.json`；其余是 rollout / 轨迹摘要 / 提案 JSON | 事实记忆 = 稠密 top-20；**元记忆零检索** —— 整个字典无条件序列化注入每次 prompt | ✗ 无（纯离线单模型 benchmark 管线） | ✗ 无 | 51★ / Apache-2.0 / 最后提交 2026-07-02 / **0 release、0 测试、0 CI** / 仅 6 个脚本 |
| 11 | **campfirein/byterover-cli**（= 前 Cipher） | **编码 agent 共享记忆层（产品）** | **纯文件系统、无 SQLite、无向量库**：每项目 `.brv/`：`context-tree/` 层级知识树（Domain/Topic/Subtopic/条目；v3 Markdown + `@relation` → v3.16+ **受 schema 约束的 `<bv-topic>` HTML**（闭合自定义元素注册表：`<bv-fact>` `<bv-decision>` `<bv-rule>` `<bv-structure>` `<bv-flow>` `<bv-files>` `<bv-reason>` `<bv-diagram>`）+ 自动 `index.html` + `_manifest.json` + `_archived/` + 原子写）；`context-tree/.git/` **内嵌 git 仓**（isomorphic-git）；`sources.json` 跨项目只读引用；`worktrees/<name>/link.json` **git 式指针文件**；`sessions/curate-<id>/state.json`、`curate-log/`、`query-log/`、`task-history/`、`review-backups/`、`dream-log/` + `dream.lock`；全局 `~/.local/share/brv` + **`RuntimeSignalStore` 侧车**（importance/recency/maturity/访问计数**放在版本化文件之外**，读不脏 git） | 5 级渐进检索：① 精确缓存 ② Jaccard ≥0.6 模糊缓存 ③ 本地 **MiniSearch BM25**+模糊+前缀（title ×5、path ×1.5、<0.85 OOD 拒答） ④ 单次 LLM 调用 ⑤ 完整 agentic 工具循环（≤50 轮）。**v3.16+ tool-mode**：`brv-query` 纯 LLM-free Tier0/1/2；`brv curate` 多步 JSON 状态机（`needs-llm-step` → `generate-html`/`correct-html`，MAX_ATTEMPTS=4），**由调用方 agent 起草 HTML、brv 只做校验+原子落盘** ⇒ brv 内部不需要任何 LLM key | ✓ 同机同项目多 agent 共享（单 daemon + `ProjectTaskQueue` FIFO 串行化写）；git-worktree 式指针；跨项目只读；`brv swarm` 多 provider 联邦（RRF）；跨机靠 `brv vc push/pull`（ByteRover Cloud Spaces 或 Git 远端）。**本地无 agent RBAC / 角色 / 命名空间** | ✓ **25 个编码 agent × 4 类连接器**（skill/mcp/rules/hook）；Claude Code 全 4 类 + `brv-claude-plugin`（4 钩子）；**OpenClaw 有内建连接器 + `campfirein/brv-openclaw-plugin`**（注册进 `contextEngine` 槽，`ownsCompaction=false`） | 4,943★ / **ELv2（source-available，非 OSI）** / TypeScript / **已于 2026-06-25 归档**（末版 v3.16.1，2026-05-27）/ 27+ release / 532 测试文件 / 4 CI / 3,097 commits |
| 12 | **topoteretes/cognee** | **ECL 管线（Extract–Cognify–Load）** | 三层可插拔：**图库** Ladybug（Kuzu 分支，嵌入文件库，默认）/ Neo4j / Postgres / Turso；**向量库** LanceDB（默认）/ PGVector / Chroma / Qdrant / Weaviate / Milvus / Neptune；**关系库** SQLite（默认）或 Postgres（用户/租户/ACL/dataset 注册/管线运行/搜索历史/**可选哈希链 `provenance_entries` 审计账**）；**会话缓存** Redis/SQL/tapes；原始文件本地 `~/.cognee` 或 S3 | 21 个 `SearchType`，默认 `HYBRID_COMPLETION`；**LLM-free 确定性路由**（正则表）：带引号→`CHUNKS_LEXICAL`(BM25)、编码规则措辞→`CODING_RULES`、符号/调用方→`CODE`（`enola-cli` AST 调用图，零 LLM）、计数列举→`BROAD`、带日期→`TEMPORAL`（Timestamp 节点区间）、否则→混合；多数据集语义路由 `DatasetRoute_text`（余弦阈值 0.8、top-k=1 + tie margin）。**`improve()` 9 阶段编排**，含 `DISTILLATION_MODE=coding`：把轨迹按 explore/change/verify 分相、把重复错误与其修复归组、产出带 `seen_in_sessions` 计数的 `state`/`pitfall` 教训、自动 supersede 过期的 state key | ✓ `User→Dataset→Data` 层级 + `ENABLE_BACKEND_ACCESS_CONTROL` 默认开（图库+向量库按 user+dataset 隔离）；`node_set` 分区且按会话钉死；**一等公民 agent 主体** `cognee.agents.create(name, datasets)` → 独立 API key + 显式 per-dataset read/write ACL | ✓ **官方 OpenClaw 插件** `@cognee/cognee-openclaw`（`memory_search` / `memory_get`(`cognee://` URI) / `memory_forget` / `memory_code_search` / `memory_recap` / `memory_switch_dataset`，多作用域 dataset，自动索引 `MEMORY.md`、会话捕获 + 密钥脱敏 + 离线队列回放、`openclaw cognee setup\|standup\|digest\|timeline\|keys`）；`cognee-integrations` 仓 30 个目录（claude-code / codex / openclaw / cursor / opencode / aider…）；MCP（`cognee-mcp`，**钉死 4 工具** remember/recall/forget/code_search） | 33,956★ / Apache-2.0（但 `postgres_demo` 与 `gliner_demo` 标注为 **demo、生产等价物需付费企业版**）/ 最后提交 2026-12-10 / v1.6.12 / **1,523 测试文件** / ~70 CI |
| 13 | **kongshan001/agent-memory-frameworks-research** | 中文单篇调研（**不是实现**） | 单个 `README.md`（394 行），无 `docs/`、无代码、**无 license**；来源标注为 B站/公众号/YouTube「唐国梁 Tommy (TGLTommy.com)」 | — | — | — | 5★ / 1 fork / **仅 1 次提交（2026-04-15）** / 1 个未回复 issue（建议补 Tree Ring Memory） |

### 2.2 逐流要点

**① 向量/检索流（mem0 / memvid）**
- **mem0 是「工业级包装」而非「记忆引擎」**：v3（2026-04）改成**单趟 ADD-only 抽取**（不再自动 UPDATE/DELETE），因为更新/删除/合并被搬到了 Cloud 的 **Dream**（后台整合）里。后果直接写在 open issue 里：#4956「ADD-only 让时效性属性留下过期与矛盾事实」、#5352（56 条评论）「OSS 失忆 + 语义冲突 + 缺 CRUD」、#5245「批量嵌入部分失败 ⇒ 静默丢记忆」、#7452「`delete_all()` 后会话消息仍在，下次 `add()` 又被发给模型」。**每条 `add()` 都要一次 LLM + 一次嵌入调用**。⇒ *它证明了一件对 Stratix 重要的事：记忆的「更新/作废」语义必须自己做，托管平台不会给你。*
- **memvid v2 已不是「视频记忆」**：README 明写「v1（QR 码记忆）已废弃，引用 QR 码说明你用的是过时信息」。v2 是单文件 `.mv2` 内嵌引擎；**Free 档 50MB 上限写死在代码里**（`Tier::Free`）；**#218 单写者锁**由一个 OpenClaw 多 agent 用户在 2026-04-05 提出、至今无维护者回应。

**② 文件系统流（memU / tigerless agent-memory）**
- **memU** 的杀手锏是 **「agent 自己当蒸馏器」**：记忆服务本身**零 LLM**（存储 + 索引），新会话切进暂存工作区，由 **worker agent 亲自改记忆/技能 Markdown**，服务只管校验与落盘。它对 OpenClaw 的适配最深（7 宿主 sidecar + 插件钩子迁移 + 直接读 `openclaw-agent.sqlite`），但**11 个月内 v1→v2→v3 三代架构**（删过 `Cola`/`generic` 适配器），且 ADR 0007 明说代码已落后于设计；本地 SQLite 把嵌入存 JSON 文本 + 暴力扫描，**不像 pgvector 那样可扩展**；写入**非原子**；还有「自我挖掘回环」隐患（#606）。
- **tigerless-labs/agent-memory** 是**唯一一个把「不变式」写进测试**的项目：`rm -rf .index/ && mem rebuild` 零知识丢失（索引是缓存不是真相）；记忆文件带 `valid_from`/`invalid_at` **双时间窗** + `links` + `weight` + provenance；**后台整理层按权威分档**（T0 确定性规则管权重/日期/链接，T1 LLM 复审的增补与 supersede **有每轮上限**，**删除只能作为人工确认的提案**，读路径绝不改真相文件，只把访问记进索引、批量结算权重）；写任务走**边界触发 + 持久化租约/心跳/水位/轨迹**，蒸馏失败不丢历史；**headless 宿主执行器**复用宿主自己的 CLI key（零额外密钥）。弱项：太年轻（无 release、无 PyPI、一个月没提交）、向量精确余弦在 SQLite 里**无 ANN 索引**（5.1ms → 139.2ms）、#140 自动命名会跨项目撞名、宿主沙箱会挡外部 store 路径写入。

**③ KG / 时序流（graphiti / OpenViking / HippoRAG）**
- **graphiti 的双时态 schema 是本单最值得直接抄的一块**：事实边分 `valid_at`/`invalid_at`（事件时间）与 `created_at`/`expired_at`（事务时间），**作废而非删除**，并保留回指源情节的溯源边；四层节点（实体 / 事实边 / 情节 / 社区）分工清楚。代价：Python-only、每条情节都要 LLM 结构化抽取（小模型上频繁失败，#912/#868）、并发摄取默认串行、`max_coroutines=20` 易触发 429、#1707 报告 `add_memory` 返回成功但排队情节被静默丢弃、**参考 MCP 与 REST 完全无鉴权**（README 明确把鉴权判为 out of scope）。
- **OpenViking 的三层摘要协议（L0 `.abstract.md` ~256 字 / L1 `.overview.md` ~4k 字 / L2 原文件按需）** 是「让 agent 廉价遍历大树」的好设计（L1 由 L0 + 子摘要**确定性渲染，不额外调 LLM**，并有 `freshness` + `pending_child_changes` + `maintenance: manual` 写保护）。**但许可与运维两条对 Stratix 都是硬伤**：核心 AGPL-3.0 + README 附加的「禁止整体改写后再开源 / 禁止大段翻译」条款；RAGFS + 向量索引双库写**非原子**；需要独立 server（此前 1933 端口）；OpenClaw 的 MCP 工具在**无 sender 的运行**（cron / 心跳 / subagent）里不工作。
- **HippoRAG** 的 Personalized PageRank 双种子（IDF 加权实体节点 + 稠密段落相似度 0.05，事实筛空时自动退回稠密检索）与 `index_manifest.json` 的**指纹 fail-closed**（换模型必须全量重建，防向量空间静默污染）是好机制；但它是**静态文档语料**的工具：整图常驻内存、单线程、锁死 LLM/嵌入/OpenIE 配置、每块都要跑一遍 LLM OpenIE、HTTP MCP 无鉴权。

**④ 学习进化流（hindsight / letta / MetaMem）**
- **hindsight 的「Knowledge Banks vs Memory Banks」分离是本单最值得学的一条**：**逐字原文库（LLM-free，权威）** 与 **演化的记忆库（双时态事实 → 带证据计数的 observation → 策展后的 mental model / Page）** 分开，`reflect` **优先采信逐字原文**而非可能过期的记忆。这正对 Stratix 的「SQLite 权威 + md 投影」结构——**权威面与演化面本来就可以是两层**。
- **letta 的 MemFS**（每 agent 一个 git 仓装 Markdown，`system/` 进常驻提示，其余由 agent 自己 grep/读，后台 dreaming 产新 commit 后以 `<memory_update>` 中途注入）是「文件记忆 + 版本历史 + 回滚」最完整的一版。但**它整体转向成了竞品 harness**：`letta mcp serve` 只代理 Letta Cloud，本地模式直接抛错；共享记忆仓强制 Cloud；`main` 的 V1 已归档。
- **MetaMem 的「元记忆」其实是策略规则集**（`{M0: 一句话}` 形式的「怎么读记忆」的启发式），不是记忆库。机制上唯一值得抄的是**对比式反思 + 批量符号化归并**：只保留 `0 < avg_reward < 1` 的**部分正确**样本（同时拿到赢家和输家轨迹），再由 LLM 产出 `add`/`update`/`delete` 的 JSON 差分并批量归并成一份 ≤N 条的规则清单。**这跟 Stratix 的 E15 爬山分数流高度同构**：E15 已经在按门禁+评审给每轮打分，把「部分正确的轮次」单独挑出来蒸馏成「教训清单」，正好是本条路线在 Stratix 的落点。

**⑤ 编码 agent 流（byterover-cli / cognee）**
- **byterover-cli（即 Cipher）**：仓库 `campfirein/cipher` 现在 **301 重定向到 `campfirein/byterover-cli`**（同一 repo id ⇒ 是改名不是分叉），内部核心仍叫 `CipherAgent`。三个可抄的机制：① **`.brv` git 式指针文件**（worktree 里放一个 JSON 指向主项目的 `.brv/`，多 worktree 共享同一份项目记忆）；② **侧车信号分离**（importance/recency/maturity 访问计数放版本化文件之外，读不脏 git）；③ **tool-mode 协议**（记忆层只做「确定性检索 + schema 校验 + 原子落盘」，**内容由调用方 agent 自己生成**，记忆层因此不需要自己的 LLM key）。**但它 2026-06-25 已归档**，vendor 转向私有 monorepo `byterover-mono` / `@byterover/core` v4 与托管 MCP「Grove」；许可 **ELv2 非 OSI**；本地 MiniSearch 内存索引约 1 万条天花板。
- **cognee** 的 `DISTILLATION_MODE=coding`**（轨迹按 explore/change/verify 分相 → 归组「错误 + 修复」→ 产出带 `seen_in_sessions` 计数的 `state`/`pitfall` 教训 → 自动 supersede 过期 state key）是**最贴编码 agent 的经验蒸馏流水线**；它的**LLM-free 确定性查询路由**（正则表先分流，编码符号类问题直接走 AST 调用图，零 LLM）也很合 Stratix 的「不养常驻模型」气质。但整体**依赖重**（lancedb/pylance/ladybug/fastembed/onnxruntime/fastapi/litellm/sqlalchemy/enola-cli/rdflib）、macOS 13/14 的 Ladybug 有已知存储损坏、GLiNER 无 key 模式首跑拉 ~200MB 运行时 + ~750MB 模型、`forget()` **不保证字节级擦除**（LanceDB 直到压实前都是墓碑、Ladybug 无用户可见压实）。

**⑥ 中文调研（kongshan001）**
其对比的**五框架是 Text2Mem / Mem0 / Letta / ReMe / memU**（**不含 memvid**）。它给出的**演进谱系**与**组合策略**对本单很有用：
- 谱系：规范/接口层（Text2Mem）→ 被动检索中间件（Mem0）→ 透明文件工具包（ReMe）→ OS 级状态与后台整理（Letta）→ 主动式常驻 Agent（memU）。
- 组合策略（原文建议，非排他）：*Text2Mem 规范 + Mem0 存储*；*Letta 版本化 + ReMe 透明性*；*memU 主动模式 + Mem0 检索*。
- **Text2Mem 的治理动词清单最值得单独看**：`Encode / Update / Label / Promote / Demote / Merge / Split / Delete / Lock / Expire / Retrieve / Summarize / Clarify`，配「锁住的记录不可覆盖、默认软删除、幂等、自动补齐元数据」四条安全不变量——**这是一套现成的「记忆条目状态机」词表**。
- 局限：单篇静态笔记，数据冻结在 2026-04 前后，无源码级拆解、无统一自测基准，且**未覆盖 ByteRover/Cipher、Cognee、Memvid**。

### 2.3 对任务简报的四处勘误（事实纠正）

1. **memvid 的仓库是 `memvid/memvid`**（17,456★，Rust，Apache-2.0）。`memvid-ai/memvid` **404**。且**「视频记忆」这个描述对 v2 已失效**——v1 的 QR 码 MP4 已废弃，v2 是单文件 `.mv2` 二进制，「视频/胶片」只是架构隐喻。
2. **byterover-cli（原 Cipher）已于 2026-06-25 归档**（末次提交 `1052ac1`），vendor 转向私有 `byterover-mono` / `@byterover/core` v4 + 托管 MCP「Grove」（`dev-mcp.byterover.ai/mcp`，OAuth）；许可是 **ELv2**（source-available，**非 OSI**，禁止以托管服务形式提供）。
3. **letta 的 V1 MemGPT server 已归档**（`main` 只剩指针 README），活跃开发搬到 **`letta-ai/letta-code`**（TS，4,003★，22 个 workflow）——它现在是**竞品 harness**而不是记忆插件。
4. **kongshan001 的五框架是 Text2Mem / Mem0 / Letta / ReMe / memU，不含 memvid**；其中 **`ReMe`（agentscope-ai/ReMe，阿里 AgentScope「文件即记忆」双模工具包）不在本单 13 项目名单内，但它是「文件流 + 中文语境 + LoCoMo/HaluMem SOTA」的高相关候选，建议后续单独评估。**

---

## 3. Stratix 现状基线（演进基线核对）

以下是本单据以设计的**现有资产**（全部在本检出核对过）：

| 资产 | 事实 | 出处 |
|---|---|---|
| **L1 账本投影** | SQLite 权威 + md 投影，路径 `<dataDir>/ledger/<project>/tasks/<taskId>.md`；md 固定 8 段：`# <taskId> <title>` / `- phase:` / `- pool: … priority: …` / `- depends_on:` / `- spec: … report: …` / `- goal: <goalPhase> <goalText 首行>` / `- updated_at: <ISO>` / `## recent trail`（≤3 条）；外加人工 `## notes` 段 | `src/core/ledger/ledger-projection.ts`、`reports/sac/L1-ledger-projection.md` |
| L1 的**可校验性** | `rebuildAll` 幂等重建 + 孤儿清除 + `.rebuilding` 哨兵；`verifyAll` **逐字节比对**，漂移分 mismatch/missing/orphan 三类；CLI `scripts/stratix-ledger.mjs` 五个命令（list/show/rebuild/verify/note），**只读库不落盘** | 同上 |
| L1 的**渲染契约纪律** | 文件头明令「**不得改 md 段落顺序或字段名**——固定段落是『机器可切』的合同」；零 import（LAW-2），CLI 经 node 类型剥离直载同一份真相 | `ledger-projection.ts` 文件头 |
| **L2 usage 落账** | `<dataDir>/usage/YYYY-MM-DD.jsonl`（一天一文件，单次 `appendFileSync` = 原子行，失败只 warn）；`summarizeUsage(events, {byModel,byDay,byPool})` 出 `cachedRatio` | `reports/sac/L2-usage-events.md` |
| **E15 goal 爬山** | schema v20 `character_tasks.goal`（JSON）；`TaskGoal = {text, version, phase, maxRounds, round, bestScore, trailFile?}`；`GOAL_PHASES = {climbing, converged, stalled, aborted}`（**与任务相位零交集**，有测试钉住）；`computeGoalScore` = 门禁五条全绿 60 基座 + approve +40 / request_changes 按 blocker −25、major −12、minor −3；纯状态机 `hill-climb.ts`；MCP 三工具 `stratix_goal_get` / `_propose` / `_advance` | `reports/sac/E15-goal-hillclimb.md`、`packages/task-engine/src/types.ts:294` |
| **W4 program 编组** | schema v22 `programs` 表 + `character_tasks.program_id`；`program-climb` 四动作（converged → blocked-human-review → stalled → advance）；`score_history` JSON（剪到 50 条）；MCP 三工具 29.97–29.99 | `reports/sac/W4-program-goals.md` |
| **W3 冲突合同表** | `docs/sac-conflict-contracts.json`（机器可读）+ 同源渲染 md + 查表器 + 列车接线（冲突即停语义逐字未动） | `reports/sac/L3-conflict-contracts.md` |
| **W9 评估** | 「worker 通道改 CC 直连」结论 = **条件做**：先开真机探针切片量三件事（沙箱内 session 转写能否落盘 / `--resume` 能否命中 / 续接场景 input token 是否不高于冷启动），三条全成立才进第二段 | `reports/sac/W9-cc-direct-eval.md` |
| **域五 §6.3 第三步** | 「brief 瘦身与模型分级固化」：**合同引用化** —— brief 只带路径 + 差异化指令 + 验收条款，SPEC 全文驻留文件 | `PLATFORM-DESIGN.md` §6.3 |
| **域五 §6.4 工作链** | `Link = (goal, approach, session, scoreHistory)`；`resolveLink(action)` → CONTINUE / REAPPROACH / FRESH；RETAINED 池 + TTL | `PLATFORM-DESIGN.md` §6.4 |
| **域一 §2.2** | 双介质账本（SQLite 权威 + 文件投影）；域一 §8.3「每域一张轨迹表（jsonl），**事故复盘靠轨迹不靠记忆**」 | `PLATFORM-DESIGN.md` |
| **硬约束（CLAUDE.md）** | 「❌ 移除自研 Agent 模块（stratix-agent / stratix-ai-service）——**不再自建 Agent 大脑**」；本地多 Agent 工作台定位；PermissionPolicy 默认 deny；性能硬约束（不养常驻 worker、不限流、不无限增长） | `CLAUDE.md` |
| **OpenViking 前科** | 仓内 `docs/archive/2026-outdated-designs/OPENVIKING_HYBRID_INTEGRATION.md` = 上一轮「MemoryManager 本地 JSON + OpenViking 远程语义搜索（:1933 HTTP，异步同步队列）」混合方案，随 `stratix-agent` 一并退役；当时是**以 gitlink（mode 160000）方式 vendor** 的，且那三条悬空 gitlink（`vendor/OpenViking` / `vendor/agency-agents` / `vendor/nocodb`）**直到 PR #130（合并提交 `b8097a88`）才被移除** | 同上 + `reports/weak-model/pages-gitlinks-verify.md` |

**从基线读出的三个结论（决定本单推荐）**：

1. **素材已经齐了，缺的是「召回口径」**。Stratix 已有：任务权威行、评审回执（approve/request_changes + blocker 分级）、usage 账本、goal 版本链与分数史、program 轨迹 jsonl、工作链 link 记录。**这些恰好构成 MAGE 所说的「evidence / decision / procedure / experience」四类**——只是没有被组织成可检索、可作废、可溯源的记忆条目。
2. **「双介质 + md 真相」已经是既定架构**，不是本单要说服谁的新主张。tigerless 的「Markdown 真相 + 可重建索引 + `rm -rf .index/ && rebuild` 零知识丢失」与 Stratix 的「SQLite 权威 + md 投影 + `verifyAll` 逐字节比对」是**同构的两种表达**。
3. **不能再走「引入一个记忆服务 + 远程语义搜索」的路**。上一轮的 OpenViking 混合方案已经试过并退役，而且留下的是**悬空 gitlink**这种脏活；本单的所有候选里，OpenViking 的核心是 AGPL + 非 OSI 附加条款 + 独立 server + 双库非原子——**比上一轮的教训更重**。

---

## 4. 五条路线演进建议

### 4.1 路线一：文件流增强（**主线**）

**可借鉴什么**
- **tigerless-labs/agent-memory 的四件套不变式**：① 真相是 Markdown，索引是**可重建缓存**（并用测试钉死「删索引重建零知识丢失」）；② 记忆条目带 `valid_from`/`invalid_at` **双时间窗** + `links` + `weight` + provenance；③ 写任务走**边界触发 + 持久化租约/心跳/水位/轨迹**，蒸馏失败不丢历史；④ 后台整理按**权威分档**（T0 确定性规则 / T1 LLM 复审且**每轮有上限** / **删除只作为人工确认的提案** / **读路径绝不改真相文件**）。
- **memU 的「agent 自己当蒸馏器」**：记忆服务零 LLM，新会话切暂存区，**由 worker agent 自己改记忆 Markdown**，服务只校验与落盘。对 Stratix 极重要——worker 本来就是外部 CLI（CC / codex / dsh / …），**它们的 LLM 已经在计费账上**，让它们顺手改记忆 Markdown 不额外花钱，而另起一套抽取服务要另配 key。
- **byterover 的三个机制**：**worktree 指针文件**（Stratix 是 worktree 重度用户 ⇒ 直接可借鉴）、**侧车信号分离**（评分信号不写进版本化文件）、**tool-mode 协议**（记忆层只做确定性检索 + schema 校验 + 原子落盘，内容由调用方 agent 生成 ⇒ 记忆层零 LLM key）。
- **Text2Mem 的治理动词表**（`Update/Label/Promote/Demote/Merge/Split/Lock/Expire`）+ 四条安全不变量（锁不可覆盖 / 默认软删 / 幂等 / 自动补元数据）——**现成的「记忆条目状态机」词表**。

**引入成本**
- **中低**。不需要新进程、不需要新 DB、不需要向量库、不需要 LLM key。主要是新增一层「记忆条目」的数据面（表或目录）+ 一个纯函数渲染器 + 一个 CLI 口。参照 L1 的做法，core 放纯模块（零 import，CLI 经类型剥离直载），保证「同一份真相两处用」。

**与 Stratix 现状的耦合点**
- ✅ 直接接 **L1 账本投影**：现有 md 已是「机器可切」的固定段落格式，`## notes` 段就是人工备注的雏形。
- ✅ 直接接 **E15**：goal 的 `version` / `round` / `bestScore` 已经是**单调版本 + 分数**，正是「记忆条目的生命周期信号」。
- ✅ 直接接 **L2 usage**：把 usage 账本的 model/pool 维度与新记忆条目的**复用次数**挂钩 ⇒ 拿到 MAGE 的 `u(x)`（复习次数）与 `R(x,t)`（衰减）。
- ⚠️ **不碰** L1 的 md 段落顺序（那是合同），新增字段必须**追加**并升合同版本。
- ⚠️ **不碰** `status` 六态（任务相位）——记忆条目生命周期是**另一套词表**（MAGE 的四态 / Text2Mem 的动词表），必须与任务相位**零交集**（E15 已有此类门禁可复用：`GOAL_PHASES ∩ TaskStatus = ∅`）。

### 4.2 路线二：KG / 时序流引入（**只借模型，不引引擎**）

**可借鉴什么**
- **graphiti 的双时态 schema**（本单最值得直接抄的一块）：事实边分**事件时间**（`valid_at`/`invalid_at`）与**事务时间**（`created_at`/`expired_at`）；**作废而非删除**；保留回指源情节的溯源边。
- **MAGE 的二部化存储**：超边一等公民 + 标准索引（`Φ_B` 双射）。落到 Stratix 就是「**一条记忆条目就是一条记录，其参与方（task / agent / report / verdict / program）作为成员列存在同一条记录里**」——用 md 的一个段落或 JSON 的一个数组字段承载，**不需要图数据库**。
- **MAGE 的四态生命周期 + 单调下降**（active→deprecated→archived→deleted）。
- **MAGE 的角色闸** `Γ_ρ`（类型级过滤 + 权重加成）与 **OpenViking 的三层摘要**（L0 256 字 / L1 4k 字 / L2 按需）——后者对「brief 瘦身」直接有用。
- **HippoRAG 的 `index_manifest.json` 指纹 fail-closed**（换嵌入模型必须全量重建，防向量空间静默污染）——**只要 Stratix 将来引入任何向量索引，这一条必须先做**。

**引入成本**
- **中**（借模型）/ **高**（真引图引擎）。graphiti 需要 Neo4j/FalkorDB/Relate 之一；OpenViking 需要独立 server + AGPL 合规评估 + 上一轮的悬空 gitlink 教训。**本单建议不引引擎。**

**与 Stratix 现状的耦合点**
- ✅ 账本投影现成就是「双介质」，双时间轴加在**同一份任务行**上即可（`createdAt`/`endedAt` 已在行里）。
- ⚠️ **SQLite 是单写者收口的**（`persistTask`/`persistTaskStrict` 是唯一写侧），任何新的记忆条目表必须挂在**同一个写口**，不能另开一条写路径。
- ⚠️ PLATFORM-DESIGN §6.4 的 Link 模型已有「goal/approach 变了 ⇒ 旧链的结论对新动作是包袱」的判据——这正是**记忆条目作废**的判据来源。

### 4.3 路线三：学习流借鉴（**借机制，成本最低**）

**可借鉴什么**
- **MetaMem 的对比式反思 + 批量符号化归并**（本单成本最低、收益最高的一条）：
  只保留 `0 < avg_reward < 1` 的**部分正确**样本（这样同一记忆上下文下同时有赢家与输家轨迹）→ LLM 总结各自的记忆选择/推理错误/决策点 → 产出 `add`/`update`/`delete` 的 JSON 差分 → **批量归并**（跨样本去重、解矛盾、保守合并）→ 重新编号成一份 ≤N 条的清单 → 用 held-out 折叠选最优检查点。
  **Stratix 的对应物极其贴**：E15 的 `computeGoalScore` 已经在按门禁+评审给每轮打分（0–100），`score_history` 已经在存分数史——**「部分正确轮次」= 分数在中间地带且非单调提升的那些轮**。
- **hindsight 的 Knowledge Banks vs Memory Banks 分离**：**逐字原文（LLM-free，权威）** vs **演化的记忆（双时态事实 → 带证据计数的 observation → 策展页）**；`reflect` 优先采信逐字原文。
- **letta 的 dreaming / sleeptime**（后台反思产出新版本，git commit 后以 `<memory_update>` 中途注入）与 **hindsight 的后台整合**（observation 带支持引文 + 证据计数 + 新鲜度）。
- **tigerless 的权威分档**（删除只作为人工确认的提案、LLM 复审每轮有上限、读路径不改真相）。
- **MAGE 的复合价值 ν(x)**（把「成功任务带来的下游收益 `g`」计入记忆价值）—— Stratix 已有**评审 approve** 与 **门禁全绿**两个可当 `g` 的信号。

**引入成本**
- **低到中**。需要一个「后台整理」的触发点与一份规则的存储形态。**关键设计约束：LLM 复审必须有每轮上限，且删除只能出提案不自动执行**（这是 tigerless 与 MetaMem 都遵守的共同纪律，且与 Stratix 的「PermissionPolicy 默认 deny、危险操作 UI 确认」一脉相承）。

**与 Stratix 现状的耦合点**
- ✅ **E15 的 `goal.trailFile`（`<dataDir>/task-artifacts/<taskId>/goal-trail.jsonl`）+ `score_history`** 就是原料。
- ✅ **W4 的 program 轨迹** `<dataDir>/program-artifacts/<programId>/program-trail.jsonl` 就是跨任务的原料。
- ✅ **C08 评审回执**（approve / request_changes + blocker/major/minor）就是「错误 → 纠正」对 ⇒ MAGE 的 `ErrCorr` 超边的原料。
- ⚠️ **不得触发新的模型调用预算**（Stratix 有 Token Plan / 5h 窗口限制）；后台整理必须是**独立预算池**或纯规则。

### 4.4 路线四：编码 agent 流（**借协议，不借产品**）

**可借鉴什么**
- **byterover 的 worktree 指针文件**：Stratix 是 worktree 重度用户（W2 工作区生命周期、并发上限 8、worktree `add -b`），多 worktree 共享一份项目记忆是天然需求。
- **byterover 的侧车信号分离**（评分信号不写进版本化文件 ⇒ 读不脏 git）。
- **byterover 的 tool-mode 协议**（记忆层只做确定性检索 + schema 校验 + 原子落盘，**内容由调用方 agent 生成**）——这与 Stratix 已有做法一致：`stratix_task_complete` 的 summary 由 worker 写。
- **cognee 的 `DISTILLATION_MODE=coding`**（explore/change/verify 分相 → 归组错误与修复 → `state`/`pitfall` 教训 + `seen_in_sessions` 计数 + 自动 supersede）。
- **mem0 的 `integrations/agent-plugin-core` 共享插件核 + 一致性测试台**（同一套 scope/脱敏/仓库 ID 规则，跨宿主适配器跑同一份一致性检查）——对 Stratix 的 15 种 CLI 接入（D14/W10/W11）**正好对味**：**一份 scope 规则 + 一份一致性用例，跨 15 个 CLI 跑同一套**。

**引入成本**
- **低到中**。都是协议与约定层，不引入运行时。

**与 Stratix 现状的耦合点**
- ✅ **D14 已接 6/8 CLI（new-api smoke 全过）、W10 探测器 15 种、W11 补装**——记忆层若要「按角色给不同上下文」，**角色词汇与 CLI 名单都已就位**。
- ✅ **L3 冲突合同表**的「拥有段/让位规则」思路可平移成「**哪个文件拥有哪类记忆条目的写权**」。
- ⚠️ Stratix 的 worker 跑在 **bwrap 沙箱**里（W9 报告确认 `~/.claude` 在只读根下不可写）——**外部记忆文件若落在宿主 home，worker 可能写不了**（tigerless 的 issue 里正踩了「宿主沙箱挡外部 store 路径」这个坑）。⇒ 记忆面必须落在 **worktree 内或 dataDir 的可写挂载点**。

### 4.5 路线五：混合（**分层落地，建议的终局形态**）

**可借鉴什么 / 形态**
```
┌─ L0 真相层 ────────────────────────────────────────────┐
│ SQLite 权威表（唯一写侧：persistTask 那条口）             │
│   ├─ 任务行（已有）                                     │
│   └─ 记忆条目表（新增：id / kind / payload /            │
│      valid_from / valid_to / created_at / expired_at / │
│      supersedes / source_ref / confidence / usage_count)│
├─ L1 投影层（md，机器可切，L1 同构扩展）──────────────────┤
│   <dataDir>/ledger/<project>/memories/<id>.md            │
│   （双时间轴 + 生命周期 + 溯源 + `## notes`）           │
├─ L2 索引层（可重建，丢了重建即可）──────────────────────┤
│   SQLite FTS5（+ 可选本地向量）→ 检索面                 │
├─ L3 后台整理层（规则 + 有上限的 LLM 复审 + 人工确认删除）┤
└─ L4 可选的外部语义服务（**默认关**，插拔式，永不成为单点）┘
```

**引入成本**：**中**（比纯文件流多一张表 + 一个索引 + 一个后台任务），但**每层可单独上线**。

**与 Stratix 现状的耦合点**
- ✅ 与 L1 的「双介质 + 可校验 + 可重建 + 孤儿可清」完全同构 ⇒ **评审与验收路径可复用**。
- ✅ 与 §6.3 的「合同引用化」互补：合同引用化解决「**这次要读什么**」，记忆层解决「**以前踩过什么**」，两者拼起来才是完整的 brief。
- ⚠️ **单写者边界不变**（docs/SAC-INVARIANTS.md）：跨进程只经 CLI/MCP ⇒ 新表必须挂既有写口或走 MCP。
- ⚠️ **可选层必须是可插拔且可关**：上一轮 OpenViking 的教训就是「远程语义搜索变成了架构依赖 + 悬空 gitlink」。

### 4.6 五条路线对照

| 路线 | 引入成本 | 与「不自建大脑」冲突 | 与 Stratix 现状耦合 | 可借鉴的核心件 | 建议 |
|---|---|---|---|---|---|
| **一 文件流增强** | 中低 | ❌ 无 | ✅✅ 最高（L1/E15/L2 全同构） | tigerless 不变式、memU agent 蒸馏、byterover tool-mode、Text2Mem 动词表 | **主线，立即做** |
| **二 KG/时序流** | 中（借模型）/ 高（引引擎） | ⚠️ 引擎侧需谨慎 | ✅ 双时间轴数据模型；❌ 图引擎无对应物 | graphiti 双时态 schema、MAGE 二部化 + 四态、OpenViking 三层摘要、HippoRAG 指纹 | **只借模型，不引引擎** |
| **三 学习流借鉴** | 低中 | ❌ 无 | ✅✅ 最高（E15 分数史 + W4 轨迹 + C08 回执） | MetaMem 对比式归并、hindsight 双库分离、letta dreaming、tigerless 权威分档、MAGE ν(x) | **并行做，与路线一同期** |
| **四 编码 agent 流** | 低中 | ❌ 无 | ✅✅ 高（D14/W10/W11 的 15 CLI + L3 合同表） | worktree 指针、侧车信号、tool-mode、cognee coding 蒸馏、mem0 一致性测试台 | **同期做（协议层）** |
| **五 混合** | 中 | ❌ 无（外部层可选） | ✅ 高（复用 L1 全部基建） | 分层落地 | **终局形态，分层上线** |

---

## 5. 立即可做的第一步

### 5.1 建议动作：**账本投影 md 加「双时间轴 + 版本取代」三行**

**具体做什么**（`src/core/ledger/ledger-projection.ts` 的 `renderLedgerTask` + `ledgerTaskRowFromRecord`）：

在现有固定段落之后**追加**三行（**不改任何既有行的顺序与字段名**）：

```
- valid_from: <ISO>          ← 事务时间起点：任务行 createdAt
- superseded_at: <ISO|—>     ← 事务时间终点：任务行 endedAt（未终结则 —）
- revision: <goal.version|—> ← E15 知识版本号（每次 accept +1，回滚不变）
```

并把 `goal` 段从 `goal: <goalPhase> <goalText 首行>` 扩成能带上**已在手但被丢弃**的三个字段：

```
- goal: <goalPhase> v<goal.version> round<goal.round>/<goal.maxRounds> best<goal.bestScore> <goalText 首行>
```

**为什么数据全都已在手**（零新增数据源、零 schema 变更）：

| 需要的值 | 现在在哪 | 现在有没有被渲染 |
|---|---|---|
| `createdAt` | `character_tasks.created_at`（任务行自带） | ❌ 没渲染（只渲染了 `updatedAt` = 收尾>开工>创建的**最大**值） |
| `endedAt` | `character_tasks.ended_at` | ❌ 没渲染 |
| `goal.version` / `goal.round` / `goal.bestScore` / `goal.maxRounds` | `character_tasks.goal` JSON 里（`TaskGoal` 四字段全在，见 `packages/task-engine/src/types.ts:294`） | ❌ **渲染器只取了 `goalText` + `goalPhase`，四个字段全丢** |

⇒ **这一步是纯粹的「把已在手的数据投影出来」，不新建任何数据面。**

**为什么这是 MAGE 机制在 Stratix 上的最小落点**
- MAGE 的 `Θ(x) = (tx_f, tx_t, val_f, val_t)` 里，Stratix 现在**只有 `updated_at` 一个时刻**（而且是三个时间戳取最大，不是区间）。加上 `valid_from`/`superseded_at` ⇒ **事务时间区间**就有了。
- `revision`（= `goal.version`，单调递增、只在采纳时 +1、回滚不变）⇒ **知识版本链 / 取代链**的最弱但真的可得的近似：**旧知识不是错的，是被更新的**。这正是 MAGE 的 `supersedes` 边与 `UPDATE` 时「继承 provenance、旧记忆转 deprecated」的语义在 Stratix 侧的对应物。
- 「记忆条目生命周期」暂不引入（MAGE 四态 / Text2Mem 动词表都属另一单）——**这一步只补时间轴，不引入新词表**，避免与 `status` 六态混用。

**落地成本与验收**
- 改动面：`src/core/ledger/ledger-projection.ts`（渲染器 + 映射器）一处 + `src/core/ledger/__tests__/ledger-projection.test.ts` 增例 + `src/app/__tests__/ledger-projection-service.test.ts` 增例 + `tests/stratix-ledger-cli.test.ts` 增例；CLI 与 service **共用同一份渲染真相**，两边一起改（CLAUDE.md 的「同一份真相两处用」纪律）。
- **必须先做的一步**：改 md 段落 = **改合同**。`ledger-projection.ts` 文件头明令「**不得改 md 段落顺序或字段名**——固定段落是『机器可切』的合同」。所以**先升 md 合同版本**（在文件头 / 报告里写清 v1→v2 的追加段），再改渲染器。**顺序反了就是在破坏既有合同**。
- **验收方式（复用既有机制，不新造门禁）**：
  1. `renderLedgerTask` 单测：缺字段渲染 `—`、旧行（v20 之前没有 goal 列 / v21 之前没有 link 列）**tolerant 渲染不抛**（与既有纪律一致）；
  2. `verifyAll` 逐字节比对在**旧投影文件**上会全部报 `mismatch` ⇒ 需要一条**投影格式版本标记**（或一次 `rebuild` 的显式动作），否则「改了渲染器 ⇒ 全库漂移」会被误读成数据损坏。**这一点必须在实现前定好**：建议在 md 末尾追加一行 `- format: v2`，让 `verify` 能区分「格式升级待重建」与「真漂移」；
  3. `rebuildAll` 幂等（跑两次逐字节相同）+ 孤儿清除不回归；
  4. **不改任何既有行的字节**（老投影除末尾新增行外前缀不变 ⇒ 任何外部 grep 依赖不受影响）。
- 门禁（未来切片时跑，本单无代码改动不跑）：`npm run typecheck` ×3、`npx eslint <改动的 src 文件>`（**注意 `__tests__/`、`tests/`、`scripts/` 在 `ignorePatterns` 里，不要列进 eslint 清单**）、定向 jest 三套、全量 `npx jest --maxWorkers=4`、`npm run test:arch`。

**这一步的收益**：账本第一次能回答两个今天答不出的问题——「这条知识**什么时候开始**算数」「它被**哪一版**取代了」。这是全部四条后续路线（KG 双时间轴 / 学习流 / 记忆条目生命周期 / 跨任务经验回流）的**共同地基**，而且不需要任何新依赖、不需要新进程、不需要模型调用。

### 5.2 备选第一步（若 5.1 的合同升级被认为太重）

**在 C08 评审裁决落地点写一条「取代事件」**：评审给 `request_changes` 时，把上一轮的裁决记录为**被取代**（而不是覆盖），形成「同任务多轮裁决的版本链」。收益相同（取代链），但**落点在评审服务而非账本渲染器**，且**同样要先改 md 合同**才能投影出来。⇒ 5.1 与 5.2 本质是同一件事的两个落点，**建议就 5.1 立项**（渲染器改动面更小、验收机制更现成）。

---

## 6. 结论与推荐路线

### 6.1 推荐：**路线一（文件流增强）为主线 + 路线三（学习流）并行 + 路线四（协议层）同期 + 路线二只借模型 + 路线五为终局分层形态**

**路线**：先做「记忆条目层」（文件/SQL 双介质 + 双时间轴 + 版本取代 + 溯源），在其上叠「后台整理层」（规则为主、LLM 复审有上限、删除只出提案），并把「经验蒸馏」的原料接上 E15 的分数史与 C08 的评审回执；**不引入图数据库、不引入向量库作为必需项、不 vendor 任何上游记忆项目作为运行时**。

### 6.2 理由（逐条对齐证据）

1. **与「不自建 Agent 大脑」的冻结决策一致**。MAGE 的编排协议（AOV DAG + 拓扑派单 + Critic 返修 + Trace Writeback）是一套完整的 MAS 运行时——引入它等于把已退役的 `stratix-agent` 换个名字请回来。**MAGE 该抄的是数据模型（超边 / 双时间轴 / 生命周期 / 角色闸 / 预算打包），不是它的编排器**。这条同时排除了「让某个上游记忆项目接管 Stratix 的调度」。
2. **13 个候选没有一个能作为运行时接入**（逐条硬伤见 §2.1 的「成熟度」列与 §2.2）：mem0 的 OSS 被阉 + 每写一次要一次 LLM；memvid 单写者 + 停更 + 50MB 上限写死；memU 11 个月三代架构 + 无 MCP；tigerless 太早（无 release）；graphiti Python-only + 每情节 LLM + 参考服务无鉴权；OpenViking **AGPL + 非 OSI 附加条款 + 独立 server + 双库非原子 + 上一轮已有悬空 gitlink 前科**；HippoRAG 学术单进程 + 锁死模型；hindsight 要 Postgres/pg0 + 写放大；letta 是竞品 harness；MetaMem 只有 6 个脚本；byterover **已归档 + ELv2 非 OSI**；cognee 依赖重 + 无字节级擦除。**⇒ 选型不是「选一个接进来」，而是「选一个抄架构」。**
3. **与 Stratix 现状同构度最高的恰好是「抄架构」里最不出名的那一个**。tigerless-labs/agent-memory 的「Markdown 真相 + 可重建索引 + `rm -rf .index/ && rebuild` 零知识丢失 + 边界写任务 + 权威分档的后台整理」，与 Stratix L1 的「SQLite 权威 + md 投影 + `verifyAll` 逐字节比对 + 孤儿清除 + 哨兵」是**同构的两种表达**。这意味着路线一**几乎不需要论证架构，只需要补「记忆条目」这一层**。
4. **素材已经齐了，缺的是召回口径**（§3 结论 1）。任务权威行 + 评审回执 + usage 账本 + goal 版本链与分数史 + program 轨迹 + link 记录，已经覆盖 MAGE 所说的 evidence / decision / procedure / experience 四类。**现在缺的不是「存」，是「怎么被找到、怎么被作废、怎么被溯源」。**
5. **学习流（路线三）是投入产出比最高的一条**，因为它的原料（分数、轮次、评审意见）**Stratix 已经在存了**（E15 `score_history` + `goal.trailFile`、W4 `program-trail.jsonl`、C08 回执），而 MetaMem 的做法（只取部分正确轮次 → 对比 → 批量归并成 ≤N 条规则）天然适配「有可验证 pass/fail 结局」的场景。
6. **论文自身给出的优先级也支持「先补时间轴与生命周期」**：超边 vs 团投影只差 **1.21 pp**，而消融里 **−Role / −Decay / −Consol. 掉得更多**（Tab.2）。**MAGE 真正承重的是「角色闸 + 时序生命周期 + 持续维护」，不是「超图」这个炫技点**——这对 Stratix 是好消息：**最值钱的那部分恰好是最便宜的**（双时间轴两行字段 + 一个生命周期词表）。
7. **§5 的第一步几乎零成本**（数据已在手、无 schema 变更、无新依赖、无模型调用），且它是后续所有路线的**共同地基**。先把地基打了，路线二/三/四才有落点。

### 6.3 明确**不**推荐的事

- ❌ **不 vendor 任何上游记忆项目作为运行时**（OpenViking 的 gitlink 前科是实证教训：悬空 submodule 直到 PR #130 才清）。
- ❌ **不引入远程语义服务作为架构依赖**（上一轮已退役；OpenViking 的 MCP 工具在 cron/心跳/subagent 的无 sender 运行里干脆不工作）。
- ❌ **不引入图数据库作为必需项**（graphiti 的收益核心是**双时态 schema**，那个 schema 用一张 SQLite 表就能承载）。
- ❌ **不让记忆层持有自己的 LLM key**（byterover 的 tool-mode 与 memU 的零 LLM 服务都指向同一条纪律；Stratix 的模型调用有 Token Plan / 5h 窗口硬预算）。
- ❌ **不引入新的生命周期词表去和 `status` 六态抢位置**（记忆条目生命周期必须与任务相位**零交集**，参照 E15 的 `GOAL_PHASES ∩ TaskStatus = ∅` 门禁）。

### 6.4 后续建议排期（相对，不含具体日期）

| 序 | 事 | 依据 | 前置 |
|---|---|---|---|
| 1 | **账本投影加双时间轴 + 版本取代**（§5.1） | MAGE `Θ(x)`、E15 `goal.version` | 先升 md 合同 + 定「格式版本」标记 |
| 2 | **记忆条目层**（一张表 + md 投影 + FTS5 索引 + CLI 口） | tigerless 不变式、graphiti 双时态、OpenViking 三层摘要 | 第 1 项 |
| 3 | **后台整理层**（T0 规则 / T1 有上限的 LLM 复审 / 删除只出提案） | MetaMem 对比式归并、letta dreaming、hindsight 证据计数 | 第 2 项 + E15 分数史 |
| 4 | **经验回流**：E15 部分正确轮次 → 教训清单 → 进记忆条目 | MetaMem、cognee `DISTILLATION_MODE=coding` | 第 3 项 |
| 5 | **角色闸 + 预算打包**：记忆按角色过滤 + token 预算 | MAGE `Γ_ρ` / 0-1 背包、§6.3 合同引用化 | 第 2 项 |
| 6 | （可选）**向量层**，且**必须先做嵌入模型指纹 fail-closed** | HippoRAG `index_manifest.json`、memvid `set_vec_model` | 明确需求 + 缓存淘汰策略 |

### 6.5 一句话结论

> **Stratix 不需要「一个记忆产品」，需要「一个记忆条目层」。** MAGE 的可迁移价值是**双时间轴 + 四态生命周期 + 角色闸 + 一等公民的高阶关联**，其余（编排器、抽取管线、多模态）都是 MAS 运行时的一部分，与「不自建大脑」冲突。13 个项目里没有一个能作为运行时接进来，但有两个的**架构范式**与 Stratix 现状同构（tigerless 的不变式、memU 的零 LLM 蒸馏），另有两个的**数据模型**值得直接抄（graphiti 的双时态 schema、MetaMem 的对比式归并）。**第一步几乎免费：账本投影加三行，把已经在库里的 `createdAt` / `endedAt` / `goal.version` 投影出来——账本从此能回答「这条知识什么时候开始算数、被哪一版取代」。**

---

## 附录 A · 取证方法与数据来源

| 项 | 方法 | 时点 |
|---|---|---|
| 论文全文 | `pdftotext -layout arxiv-2608.29678.pdf` → 1357 行文本；精读 §1–§6 + 附录 A/B/E/H/I/J | 2026-12-12 |
| 13 项目元数据（stars / lang / license / pushed_at / releases / issues / archived） | `gh api repos/{owner}/{repo}`（**已认证，5000 req/hr**）+ `gh api repos/{owner}/{repo}/releases` + `contents` 列举仓库树 + `search/repositories` 定位正确 owner | 2026-12-12 |
| 各项目的 README / docs / 源码细节（存储结构、检索路径、生态集成、已知缺陷） | 三个并行 agent 各自经 API 拉 README + docs 目录 + 关键源码文件核对，逐条标注「源码事实」vs「推断」 | 2026-12-12 |
| MAGE 论文代码可得性 | `gh api repos/Githubuseryf/MAGE` → 1 commit / 5★ / 无 license；`contents` 确认含 `mage_memory/` 包 | 2026-12-12 |
| Stratix 现状基线 | 本检出读码（`src/core/ledger/ledger-projection.ts`、`packages/task-engine/src/types.ts`）+ 读 `reports/sac/` 既有报告（L1/L2/E15/W4/L3/W9）+ 读 `~/.openclaw/workspace/research/designs-2026-12-10/PLATFORM-DESIGN.md` | 2026-12-12 |
| OpenViking 前科 | `docs/archive/2026-outdated-designs/OPENVIKING_HYBRID_INTEGRATION.md` + `reports/weak-model/pages-gitlinks-verify.md`（PR #130 / 合并提交 `b8097a88` 移除悬空 gitlink）+ `.long-run-agent/tasks/task_069.md`（`vendor/OpenViking` gitlink 痕迹） | 2026-12-12 |

**未取证 / 明确未做的事**（不编造）：
- 未运行 MAGE 论文的实验（代码未发布、无 license、无发布版）；
- 未在本机安装或跑通任何候选记忆项目（无对比实测，只有源码与文档级核对）；
- 未修改本检出任何代码（`git status` 保持干净）；未跑门禁（无代码改动）。

---

## 附录 B · MAGE 关键机制速查表

| 机制 | 公式 / 规则 | 对 Stratix 的意义 |
|---|---|---|
| 证据流 | `E_{1:t} = D_{1:t} ∪ M_{1:t} ∪ T_{1:t}`；轨迹 `τ_k = (q_k, A_k, π_k, r_k)`，`π_k` 是步骤轨迹 | 「三类证据：文档 / 多模态 / **MAS 轨迹**」——Stratix 的轨迹侧最丰富（会话事件、评审回执、goal 轨迹、program 轨迹） |
| 二部化 | `Φ_B(G) = (V∪H, E∪{(h,v): h∈H, v∈h})`（在 G 上双射） | **超边一等公民 + 标准索引**——可退化为「一条记录 + 成员列」，无需图引擎 |
| 双时间戳 | `Θ(x) = (tx_f, tx_t, val_f, val_t)`；`live_t(x) = 1[tx_f≤t<tx_t]·1[val_f≤t<val_t]` | **账本投影第一件事**（§5.1） |
| 生命周期 | `L: V∪H → {active, deprecated, archived, deleted}`（单调下降） | 记忆条目词表（**独立于任务相位**） |
| 四向决定 | `δ: (m★,C) ↦ (d, j★, m⋄)`，`d ∈ {ADD,UPDATE,DELETE,NOOP}`；阈值 `τ_n/τ_c/τ_u` | 对应 Text2Mem 的治理动词；**DELETE 只作提案**是 Stratix 化的关键修正 |
| 角色闸 | `Γ_ρ,t(c) = live_t(c) ∧ L(c) ≠ deleted ∧ type(c) ∈ π_ρ.Tok` | 跨角色**不泄漏**；对应 Stratix 的角色词汇（planner/executor/critic/retriever） |
| 预算查询 | `argmax_{G'} Σ s_ρ(x|q',G)` s.t. `live_t(G')=1 ∧ tok(G')≤B`（**0/1 背包**） | 直接对上 §6.3「brief 瘦身」 |
| 排序 | `s_ρ(c) = w_sem·sim + w_role·β + w_conf·κ + w_prov·φ + w_rec·rec + w_use·u − w_lc·ℓ − w_tok·τ` | 权重可从 E15 的门禁/评审信号校准 |
| 衰减 | `R(x,t) = exp(−(t−t_last)/S(x))`，`S(x)=S0(1+κ_S·ln(1+u(x)))` | 「复习越多衰减越慢」——`u` 来自 L2 usage 的复用计数 |
| 复合价值 | `ν(x) = α1κ + α2R + α3u + α4g + α5|src| − α6age − α7cnt − α8stor` | `g` = 成功任务收益（Stratix：门禁全绿 + 评审 approve）；`cnt` = 矛盾计数 |
| 去重合并 | 重复判定 `cos(e_x,e_y) ≥ τ_c`；胜者 `lex-argmax(κ, |src|, −t_create)`，败者 `merged_into` | 「**较老且稳定者胜**」——与 Stratix 的「稳定优先」观一致 |
| 复杂度 | 读 `O(|Σ_ρ| k log n + LΔ|S| + |X| log|X|)`；写 `O(K)+O(Δ)`；维护 `O(n log n)` | 说明「扩展限跳 + 种子有界」是可控的 |
| 求解循环 | AOV DAG `p_i=(id,ρ,π,D_i)` → 拓扑分层并行 → Critic 判 `Revise` → 残差流水线 → `d_max` → Trace Writeback | **不迁移**（自建大脑） |
