# D15 · 记忆层选型笔记（论文 + 13 项目精读）

> 任务：`task_1797007920686_7`（Stratix 侧独立成篇，与一条同题直连单 A/B 对照，互不参考）
> 日期：2026-12-12 ｜ 分支：`stratix/task_1797007920686_7` ｜ 只写本文件，未改任何代码，未切分支 / push / PR
> 论文：arXiv:2608.29678《Diachronic Hypergraphs for Orchestrated Multi-Agent Multimodal Memory Curation》（MAGE）
> 证据纪律：项目事实（star / 最近更新 / 架构）一律附 GitHub API 输出或 README 原文行；查不到写「未验证」。

## 0. 开工现场

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797007920686_7/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797007920686_7
```

论文全文用 `pdftotext -layout` 提取（1357 行）后逐节读；arXiv 元数据从 abs 页 `citation_*` 标签读。

---

# ① 论文精读要点

## 1.1 论文身份与章节地图

| 项 | 值 | 证据 |
|---|---|---|
| arXiv id | 2608.29678v2 | PDF 首页「arXiv:2608.29678v2 [cs.DB] 21 Sep 2026」 |
| 提交 / 修订 | v1 2026-08-30，v2 2026-09-21（本次为 v2） | arxiv.org/abs/2608.29678 `citation_date=2026/08/30`、`citation_online_date=2026/09/21`、`dateline` 行 |
| 分类 | Databases (cs.DB) | abs 页 subjects 行 |
| 会议 / 期刊 | **未验证**（abs 页 comments 字段为空） | abs 页 `citation_*` 无 venue，comments 抓取结果 N/A |
| 作者单位 | LIGHTSPEED(Singapore) + NTU + Emory | PDF 首页作者块 |
| 代码 | `github.com/Githubuseryf/MAGE` | PDF 第 1 页脚注 1 |

章节结构（PDF 章节号，下文引用一律带号）：
`§1 Introduction`｜`§2 Related Work`｜`§3 Preliminaries`｜`§4 Methodology`（4.1 System Architecture / 4.2 Temporal Hypergraph Memory Model / 4.3 Write Pipeline / 4.4 Read Pipeline / 4.5 Maintenance / 4.6 Orchestrated Execution）｜`§5 Experiments`（5.1 Setup / 5.2 RQ1 / 5.3 RQ2 / 5.4 RQ3 / 5.5 RQ4 / 5.6 RQ5 / 5.7 RQ6）｜`§6 Conclusion`｜附录 `A–K`（A 实现细节 / B 机理归因 / C 质性样例 / D 评测协议 / E 匹配式成对投影对照 / F 角色策略敏感性 / G 时序探针 / H 系统级评测 / I 长跑模拟 / J 多模态表示说明 / K 讨论与局限）。

## 1.2 核心机制：时序超图如何编排多 agent 记忆

**问题定位（§1）**：现有 MAS 记忆把「证据 / 角色上下文 / 决策 / 程序 / 经验」压成 embedding（向量）或二元关系（图），于是「谁 + 哪个工具 + 哪份文档 + 哪次错误 + 哪份证据共同产出了这个结论」被拆散。论文提三个失效：知识边界封闭、跨 agent 传递只传文本结论（丢证据 / 丢不确定性 / 丢出处）、记忆结构装不下高阶协作事件。

**数据结构（§3、§4.2）**：
- 异质时序超图 `G_t = (V_t, H_t, E_t, A_t, I_t, R_t, C_t, L_t)`（§4.2 式 8）：`V/H/E` 是被记住什么，`I/R` 是怎么被服务，`C/L` 是怎么老化。
- **10 种节点**（§4.2 式 9）：Task / Agent / Message / Action / Error / Memory / Insight / Procedure / Modality / Entity。
- **5 种超边**（§4.2 式 10）：NaryFact / Collab / ErrCorr / Evidence / Procedure；另有 produces / supersedes / contradicts / merged_into / generalizes 等带标二元边做高效检索。
- **双时态戳**（§3 式 5–6）：`Ψ(x) = (tx_f, tx_t, val_f, val_t)`，把「系统何时相信 x」与「x 在世界里何时成立」分开；`live_t(x)` 要求两个窗口同时开着。
- **为什么坚持超边而不是成对投影**（§4.2 / 附录 E）：把一个 k 元事实拆成 k(k−1)/2 条二元边是**有损**的 —— `{{a,b,c}}` 与 `{{a,b},{b,c},{a,c}}` 投影后是同一个三角形，无法区分「真协作事件」与「任意若干二元组」。论文形式化成「π 不可逆」。

**写路径（§4.3）**：新证据进来先经 `Φ` 提取（文本 → 记忆节点 + 实体 + n 元断言超边；多模态 → 指针 + surrogate 文本 + 文本抽取，见 §4.2 式 13；MAS trace → task/agent/message/action/error 节点 + Collab / ErrCorr / Procedure 超边），然后过**四路决策**（式 14–15）：`ADD / UPDATE / DELETE / NOOP`，判定量是「最近邻最大余弦相似度 s* + 极性翻转检测 Π + 三个阈值 τ_n / τ_c / τ_u」。UPDATE 时旧记忆 `tx_t` 关闭、新版本接 `supersedes` 链；DELETE 是软删 + 记一条「被证伪证据」。MVCC 版本链支持时点读。

**读路径（§4.4）**：`query_for_role(q, ρ, B)` 五段流水 —— ①**播种**：按角色可采作用域取 top-k 向量（角色加成 β_ρ）；②**双向扩展**：沿超边成员 / 二元邻居跳 L 跳，且强制「角色可采 + 时序存活」；③**多因子打分**（式 20）：语义 + 角色权重 + 置信 κ + 出处支撑 Φ + 新近性 + 使用量 − 生命周期惩罚 − token 成本；④**角色闸门**（式 21 前置）：`Γ = live ∧ L≠deleted ∧ type∈π_ρ.Tok` —— **越角色泄漏在这一步被挡**；⑤**预算装箱**：在 token 预算 B 下贪心装箱（论文把理想目标写成 0/1 背包，式 7，落地用贪心）。**渲染带类型前缀**（`[type] content`），所以下游模型看得出这条是 Procedure 还是 Evidence。

**编排协议（§4.6）**：MAGE 自己也是一个编排器。Planner 拿角色记忆产出 **AOV DAG**（角色集 R = {Pln, Ret, Exe, Cri}，式 25）→ 拓扑分层并发执行 → 每个子步按角色取记忆 → **Critic 评审**：verdict=Revise 则编排器针对缺口生成**残余流水线**再跑 → 直到被接受或触顶 `d_max` → **轨迹回写**（整条轨迹经 `Φ_trc` 回灌图，供后续任务复用）。

**生命周期与老化（§4.5）**：艾宾浩斯式衰减 `R(x,t)=exp(−(t−t_last)/S)`，`S=S0(1+κS·ln(1+u))` —— 复用越多衰减越慢。复合价值 `ν(x)`（式 24）= 置信 + 保留度 + 使用量 + 下游收益 − 出处稀薄 − 年龄 − 矛盾计数 − 存储成本；阈值 θ 驱动 `active → deprecated → archived → deleted` 单调下沉阶梯。合并用 `merged_into` 边并转发超边引用。

## 1.3 实证结果与可信度边界

### 1.3.1 论文自己报的数字

| 结论 | 数字 | 位置 |
|---|---|---|
| RQ1 主表：12 数据集全领先，最强逐数据集基线的配对优势 | macro F1 **66.93** vs 63.57 = **+3.37** | §5.2 / Table 1 |
| RQ2 跨后端稳健 | macro F1 增益 +3.37（GPT-4.1-mini）/ +3.44（Claude-4.5-Sonnet）/ +3.37（Qwen2.5-VL-32B） | §5.3 / Table 10 |
| RQ4 消融：去超边 / 去角色 / 去衰减 / 去整合 / 只检索，全都低于 full | 每数据集逐格下降 | §5.5 / Table 2 |
| **匹配式成对投影对照**：把超边换成团投影、其余固定 | macro F1 **66.93 → 65.72**（净 +1.21） | 附录 E / Table 11 |
| RQ5 插到 8 个 MAS 框架 | 平均 **+4.70 macro F1 / +3.19 macro EM** | §5.6 / Table 3 / Fig 4 |
| RQ3 时序探针：纠正传播 / 陈旧率 / 矛盾消解 / 跨 agent 迁移 | MAGE **91.2% / 3.1% / 88.5% / +2.4**；Mem0 63.4/14.2/58.1/+0.6；Zep 71.8/11.5/66.3/+1.1；plain graph 58.9/17.8/54.2/+0.5 | §5.4 / 附录 G / Table 12 |
| RQ6 系统级 | p99：文档插入 5.25ms、轨迹插入 6.88ms、更新 0.18ms、删除 0.25ms、**查询 66.69ms**；吞吐 299.9 docs/s、256.9 traces/s；去重 19.8% | §5.7 / Fig 6 |
| 图规模与硬件 | 41,208 节点 / 118,536 二元边 / 23,940 超边（JSONL 96.4MB，压缩后 38.1MB）；9,812 modality 节点、4,377 蒸馏出的 procedure/memory 节点；2× Xeon 8380 / 256GB RAM / NVMe，**查询期无 GPU**（embedding 预算） | 附录 H |
| 扩展性 | query p99：1k 节点 31.2ms → 10k 44.8ms → 41k 66.7ms → 100k（合成）88.9ms（次线性） | 附录 H |
| 关键超参 | 每作用域 seed top-k=8、扩展跳数 h=2、token 预算 B=2048、衰减半衰期 30 天、deprecated/archived 不进装箱 | 附录 D.3 |
| 长跑稳定性 | 10 episode 连续回放：MAGE macro F1 波动 ±0.5 无漂移；Mem0 −2.1、Zep −1.4 | 附录 I |

### 1.3.2 可信度边界（这部分是本笔记真正要带走的东西）

1. **「超边」的净贡献只有 +1.21 macro F1。** 附录 E 的匹配对照（同节点、同 embedding、同排序、同角色策略、同预算，只把超边换成团投影）给出 66.93 → 65.72。也就是说：**总增益 +3.37 里，超边本身只占约三分之一**，其余来自角色感知检索、生命周期/整合、预算装箱这些「工程纪律」。论文标题卖的是超图，证据支撑的最大单项其实是**整套生命周期 + 角色闸门**。
2. **超边的价值是「不可替代性」而非「增量精度」** —— 论文自己把这点讲透（附录 E「Why Pairwise Projection Is Lossy」）。所以若我们的场景里「协作事件」能被结构化字段（谁做了什么、引用了哪份文档）无损表达，二元边 + 好字段也能拿到同等效果。
3. **评测是 QA 形态，不是长程 agent 成功率形态。** 主表是 12 个 QA 数据集的 EM/F1；插框架实验也是 F1/EM 变化；「跨 agent 迁移」= 有/无某 agent 轨迹时探针任务 F1 的差。**没有**「多轮真实任务成功率」「成本 / 延迟 vs 上下文预算」这类生产指标。
4. **IND 口径接近「同语料 RAG」。** 附录 D.2：IND = 数据集源文档已被索引进共享图，OOD = 文档与任务风格都未见。所以 IND 上的优势更接近「检索组织得好」，而不是「跨会话习得经验」。
5. **基线是作者自建实现（model-matched memory），不是各家官方成绩。** 表 1 的 Mem0 / Zep 等数字是作者在同一构造与评测后端下重跑的（§5.2）。对照 mem0 官方 README 自报 LoCoMo 92.5 / LongMemEval 94.4（且注明是托管平台、含 OSS SDK 没有的专有优化），两套数字不可直接比较。
6. **多模态是「指针 + surrogate 文本」，不是原生像素推理**（附录 J 明说这是刻意的范围选择，非偷工）。多模态的收益来自「把证据以可审计、可索引、可共享的形式落库并保留原始指针」，不是来自视觉理解。
7. **代码仓库的成熟度远低于论文的野心**，逐条实测：
   - `Githubuseryf/MAGE`：**stars 5 / forks 0 / watchers 0 / open issues 0**，**仓库只有 1 个 commit**（`78dee790` "First Submission", 2026-06-11），**唯一贡献者 1 人**，仓库体积 860MB（`data_dist/` 下 10 个 ~99.6MB 的 `data.zip.part-*` 与代码同仓）。
   - **无 LICENSE 文件**：`raw.githubusercontent.com/.../main/LICENSE` 与 `LICENSE.md` 均 **404**；README 末节写 "Apache-2.0. See `LICENSE`"、pyproject 写 `license = { text = "Apache-2.0" }` —— 声明与文件不一致，**用它的法律状态未验证**。
   - **默认 embedding 路径存疑**：`mage_memory/llm/factory.py` 的 `build_embedder` 对 provider ∈ {mock, none, hashing} 返回 **MockEmbedder/HashingEmbedder**（`indexing/vector_index.py:79` 注释自述「deterministic hashed bag-of-words embedder」）；`HybridIndex` 默认 `embedder=HashingEmbedder(dim=64)`；`scripts/eval_mage.py` 只有 `--vector-dim`（默认 64），**没有 embedding provider 参数**，`scripts/build_shared_graph.py` 同样只有 `--llm-*` 没有 embedding provider。而附录 H 明说「embeddings 是预算好的、查询期不需要 GPU」、检索靠语义相似。**结论：按仓库现状从零重建，拿到的不是论文里的语义检索，而是哈希词袋；论文数字对应的 embedding 配置在仓库里没有暴露出来 —— 这一条未验证。**
   - **存储层是「JSONL + 内存字典」**（`storage/jsonl_store.py`：append-only 日志 + latest-write-wins dict，`compact()` 才重写），**MVCC 是内存里的迷你版本管理器**（`consistency/mvcc.py`），且 `eval_mage.py` 构造时 `enable_mvcc=False`。§4.1 图里画的「snapshots / transactions / MVCC versioning」在发布代码里远未到生产级。
   - 「快照 / 事务 / 一致性校验」这些字眼在论文里是架构意图，在代码里是 JSONL。
   - 仓库里有 8 个测试文件（`test_bitemporal_lifecycle.py` 8.6KB / `test_consistency.py` / `test_crud.py` / `test_lifecycle.py` / `test_llm.py` / `test_retrieval.py` / `test_schema.py`）—— 有测试是好信号，但相对论文体量只覆盖窄面。
8. **论文是 cs.DB 预印本，无同行评审信息（未验证）。** 引用时应按「作者自报 + 有限第三方可复现面」对待。
9. **时序探针用的是注入矛盾**（附录 G：4,000 插入事件 + 200 次事实更新 + **120 次人为注入的矛盾**，按时间序回放）。这是受控实验，好处是可测，坏处是矛盾形态由作者设计；附录 I 的 10-episode 连续回放（无注入）补了一点可信度，但仍是 10 轮。
10. **成本口径**：论文不报「每任务记忆维护的 token 成本」与「召回多花的钱」。四路决策与 LLM judge 都是**写时 LLM 调用**（§4.3 / 附录 A.5：可用 LLM 决策器，畸形输出回退启发式）。Mem0 官方 README 反而明说 2026-04 新算法改成 **single-pass ADD-only**（不再 UPDATE/DELETE）——说明这一层的行业方向本身在摇摆，**别把「带 UPDATE 的记忆」当既定前提**。

**综合判断**：MAGE 的**架构语汇**值得抄（角色闸门、双时态、生命周期阶梯、预算装箱、写入四路决策、provenance 链），**超边本体**暂时不值得抄（净 +1.21 F1，且我们没有「n 元协作事件不可二元化」的真实痛点）；**代码**目前不足以作为生产依赖（单 commit、无 LICENSE、默认哈希 embedding）。

---

# ② 13 个项目对比矩阵

## 2.0 取证方式与口径

- star / forks / created / pushed / license / archived：**GitHub REST API** `GET /repos/{owner}/{repo}`（2026-12-12 取，部分请求后期命中未认证速率限制，未取到的用 `shields.io` 徽章端点复核并标注）。
- release / tag：`GET /repos/{owner}/{repo}/releases/latest` 与 `/tags`。
- 架构：**README 原文行**（文件名 + 行号在下文标注）。
- 「OpenClaw 生态关联」分四档：**官方一等**（官方 README/插件页明确列 OpenClaw）／**官方插件包**（官方组织发布的 npm 插件）／**社区**（第三方仓库或 npm 包）／**未见**（README 与官方组织仓库搜索均无 OpenClaw 痕迹）。

## 2.1 总矩阵

| # | 项目 | 范式 | 存储结构 | 检索方式 | 多 agent 支持 | OpenClaw 生态 | 成熟度 |
|---|---|---|---|---|---|---|---|
| 1 | **mem0** | 向量记忆中间件（工厂 + 双存储，v3 已改纯向量 + 实体） | 向量库 + SQLite 历史 + 实体存储；28 种 vector store 适配 | 语义 + BM25 关键词 + 实体匹配**并行打分融合** | 用户 / 会话 / agent 三级作用域 | **社区**（第三方 npm `@shareclz/openclaw-mem0-plugin`）；README 把 OpenClaw 列入 skills 标准 | 高：70k★，v3.3.1（2026-09-25），2026-12-11 仍在推 |
| 2 | **memvid** | 单文件「记忆胶囊」 | **一个 `.mv2` 文件**（lex BM25/Tantivy + vec HNSW + clip + 摘要索引 + Smart Frame 日志），无 WAL/lock/shm | Tantivy BM25 + HNSW 向量 + CLIP 视觉 | 无显式多 agent 作用域 | **未见** | 中：17.4k★，v2.0.140（2026-05-27），**最近 push 2026-07-14（约 5 个月停滞）** |
| 3 | **memU** | 记忆即主动 agent（记忆是 Wiki + 技能 Markdown） | `~/.memu/memu.sqlite3`（或 Postgres DSN）+ 可读 Markdown 技能；本地配置在 `~/.memu/config.env` | agent 侧 `progressive_retrieve` + 技能名/描述 embedding | 个人记忆跨 agent；**按宿主分二进制**（`memu-openclaw` 等） | **官方一等**（README 宿主表列 OpenClaw，且有 `memu-openclaw` 适配器） | 中高：14.7k★，v3.0.0-beta.0（2026-12-09），每日更新 |
| 4 | **agent-memory** | 文件即真相（Markdown 源 + 可重建索引） | 一个 store 目录：`MEMORY.md` 根索引 / `decision/` 记忆文件 / `archive/` / `dream-reports/` / `.index/`（FTS5 + 哈希清单 + 访问日志）/ `.state/` | 三条读轨：确定性 MEMORY.md 注入 + BM25(FTS5) + 向量插件 RRF 融合；再兜底裸目录 `ls`/`grep` | **一 store 多宿主**：Claude Code / Codex CLI / Muse Code 九对写读组合全过 | **未见** | 中：4.05k★，MIT，**无 release/tag**，2026-11-12 更新（创建仅 2026-09-01） |
| 5 | **graphiti** | 时序知识图（双时态事实） | 图库：Zep 托管 Konig，或自带 Neo4j / FalkorDB / Neptune / Relate | 混合检索（语义 + 关键词 + 图遍历）+ 实体簇 / 社区摘要 | `group_id` 命名空间隔离；episode 是溯源真值 | **未见**（getzep 组织无 openclaw 仓） | 高：33.5k★，mcp-v1.1.5（2026-11-24），日更 |
| 6 | **OpenViking** | 上下文数据库（虚拟文件系统） | `viking://` 虚拟目录树 + 每目录 L0 摘要 / L1 概览 + L2 原文 | **目录作用域**检索（先定 scope 再向量排序，TrieHI 论文）+ 目录摘要先读后开 | 按项目 / 记忆子树分域；统一插件流程跨客户端 | **官方一等**（README 列 OpenClaw 集成页 docs/agent-integrations/03-openclaw）；社区另有 `clawd20130/openclaw-memory-openviking`(6★)、`swizardlv/openclaw_openviking_skill`(24★) | 高但**许可证是 AGPL-3.0**：43.5k★，v0.5.8（2026-12-07），日更 |
| 7 | **HippoRAG** | 图式长期记忆（OpenIE + 知识图 + 个性化 PageRank） | 段落 / 实体 / 事实 / 图，索引绑 `index_manifest.json`；向量库 Qdrant / Chroma / Milvus | OpenIE 三元组 → 图 → **个性化 PageRank** 检索 | 无角色策略；索引可持久共享给 agent 与 MCP 客户端 | **未见** | 中：4.18k★，MIT，GitHub release 停在 v1.0.0（2025-02-27），但仓库 2026-10-06 仍推（2.0.0a5 预印本态） |
| 8 | **Hindsight** | 拟生记忆（banks + 四层记忆类型） | **PostgreSQL + pgvector**（或 Oracle AI DB 23ai）；bank 是隔离记忆库 | 召回四路并行：语义向量 / BM25 / 图（实体-时序-因果）/ 时间窗过滤 → RRF 融合 + cross-encoder 重排 → 截到 token 限 | **bank 级隔离**（一个用户/agent/项目一个「脑」，明确不跨 bank 泄漏） | **社区**（第三方 `@etzelm/openclaw-memory-hindsight` 0.11.1，2026-12-01） | 高：70.6k★，v1.3.2（2026-12-10），日更，Docker/Helm/裸装齐全 |
| 9 | **letta** | 有状态 agent 平台（OS 虚拟内存隐喻） | agent 记忆块（memory blocks）+ **MemFS：全部上下文（含记忆块）用 git 跟踪**，可同步到 GitHub 仓库 | agent 自改上下文；`/palace` 查看记忆、`/sleeptime`(dreaming) 后台整理 | 每 agent 独立身份/记忆；多 agent 走 server + 渠道 | **未见**（letta-ai 组织无 openclaw 仓） | 高但**重心已迁移**：letta 仓 25.7k★/push 2026-10-18，主源码在 `letta-ai/letta-code`（4.0k★，TypeScript，2026-12-11），V1 API 退到 archive 分支 |
| 10 | **MetaMem** | 自反思符号化的元记忆（研究原型） | 依赖 `zjunlp/LightMem`；需本地部署 Qwen3-235B-A22B / Llama3.1-70B / Qwen3-30B + LLMLingua2 + all-MiniLM | 在 LightMem 之上做记忆单元选择优化（训练式） | 无（单 agent 研究） | **未见**（OpenBMB 有 ClawXMemory 50★ OpenClaw 插件，但那是另一个仓） | **低**：51★ / 6 fork，**无 release**，2026-07-02 后停更；ACL '26 Findings 论文仓 |
| 11 | **ByteRover**（前 Cipher） | 上下文树 + git 式版本化 | context tree（分支 / commit / merge / push-pull）+ 云同步 + web dashboard | 树检索 + MCP 工具；`brv webui` 策展 | **跨工具跨人共享**（22+ AI 编码 agent） | **官方插件包**：`@byterover/byterover` 4.0.0 = “OpenClaw context engine plugin (mono build)”；`campfirein/brv-openclaw-plugin`(4★)；另有 dsh provider 插件（`dsh-mnemon-provider-byterover` 0.5.10 / `dsh-tingfeng-provider-byterover` 0.11.0） | **中且有风险**：4.94k★ 但 **`archived=true`**、最近 push 2026-06-25；npm `byterover-cli` 停在 3.16.1（2026-05-27）；**许可证 Elastic 2.0（非 OSI 开源）**；后续动作迁到 `campfirein/byterover-plugin`（Grove plugin，2026-11-10） |
| 12 | **cognee** | 记忆 SDK（知识图 + 会话缓存） | 永久记忆按 dataset：实体 / 关系 / 可搜块；代码 → 符号依赖图；会话层是快缓存 | `recall` 自动路由检索策略；`improve` 把会话教训蒸馏进永久记忆；`forget` 精确删 | dataset 隔离 + session_id 分层；Claude Code / Codex 插件共享 | **官方插件包**：`@cognee/cognee-openclaw` 2026.11.3（2026-11-11 发布）；README 明列 OpenClaw memory plugin | 高：34.0k★，v1.6.12（2026-12-04），日更；支持从 Mem0/Letta/Zep/Graphiti 经 COGX 格式迁移 |
| 13 | **kongshan001/agent-memory-frameworks-research** | 中文横向调研（单 README，15.4KB） | 纯文档，无代码 | — | — | — | **低**：5★ / 1 fork，**创建与最后 push 同一天 2026-04-15**，**无 LICENSE**；覆盖 Text2Mem / Mem0 / Letta / ReMe / memU 五家；其 star 数与当前实测差 1–1.7 万（见 2.2 备注） |

## 2.2 逐项目取证卡（README 原文行 + API 输出）

**1. mem0 — `mem0ai/mem0`**
API：`stars=70359 forks=8412 created=2023-06-20 pushed=2026-12-11 lang=Python license=Apache-2.0 archived=False`；`releases/latest = ts-v3.3.1 (2026-09-25)`。
README 原文：L61「Multi-signal retrieval — semantic, BM25 keyword, and entity matching scored in parallel and fused」；L53-58「**Single-pass ADD-only extraction** — one LLM call, no UPDATE/DELETE. Memories accumulate; nothing is overwritten」；L175 列举 skills 标准支持方含 **OpenClaw**。
代码实测：`mem0/` 目录只有 `client/ configs/ embeddings/ llms/ memory/ proxy/ reranker/ utils/ vector_stores/`，**没有 `graphs/`**；`mem0/vector_stores/` 28 个适配器；官方文档 `docs/core-concepts/how-it-works.mdx:64` 原文「OSS retrieval depends on your configured vector store and optional reranker, and boosts on entity overlap alone: **it has no graph memory**」（Graph Memory 是 Platform 侧能力）。→ **与「mem0 = 双存储（图+向量）」的旧印象不同：OSS v3 主线是向量 + 实体，图在付费平台侧。**

**2. memvid — `memvid/memvid`**
API：`stars=17456 forks=1464 created=2025-05-27 pushed=2026-07-14 lang=Rust license=Apache-2.0 archived=False`；`releases/latest = v2.0.140 (2026-05-27)`；tags 有 `v2.0.157`（比 latest release 新）。
README 原文：L58「packages your data, embeddings, search structure, and metadata into a single file」；L65-80「Smart Frame is an immutable unit ... append-only ... **rewindable memory timeline**」；L148-153 功能表 `lex = Full-text search with BM25 ranking (Tantivy)` / `vec = Vector similarity search (HNSW + local text embeddings via ONNX)` / `clip` / `api_embed`；L489「No `.wal`, `.lock`, `.shm`, or sidecar files. Ever.」。

**3. memU — `NevaMind-AI/memU`**
API：`stars=14671 forks=1113 created=2025-07-29 pushed=2026-12-11 lang=Python license=NOASSERTION archived=False`；`releases/latest = v3.0.0-beta.0 (2026-12-09)`。license 冲突：API `NOASSERTION`（文件名 `LICENSE.txt`），但 `LICENSE.txt` 文本是 Apache 2.0 正文、README L221 写 Apache-2.0 → 归一为 **Apache-2.0（文件名导致 API 未识别）**。
README 原文：L110「**`MemoryService` makes no LLM or chat calls**; it stores, embeds, and retrieves the skill Markdown the agent prepared」；L147-161「Host adapters」表：`| OpenClaw | — | ✅ | ✅ | Retrieve support has not yet been verified. |`，二进制 `memu-openclaw`，会话日志来源 `~/.openclaw/agents/<agentId>/agent/openclaw-agent.sqlite`（只读）+ legacy `<agentId>/sessions/*.jsonl`，并 patch `~/.openclaw/workspace/AGENTS.md`；L182 本地存储 `~/.memu/memu.sqlite3` 或 Postgres DSN。另有 `NevaMind-AI/memUBot`（470★，2026-08-02 最后推）。

**4. agent-memory — `tigerless-labs/agent-memory`**（同名仓另有 `neo4j-labs/agent-memory` 625★ Apache-2.0、Neo4j Labs 实验项目、POLE+O 模型；`TencentCloud/TencentDB-Agent-Memory` 31.5k★、TypeScript、topics 含 `openclaw-plugin`、npm `@tencentdb-agent-memory/memory-tencentdb`、README 有 OpenClaw ≥2026.3.13 徽章 —— 三者同名，本卡按**仓库名精确匹配且面向编码 agent** 取 tigerless 版）
API：`stars=4053 forks=197 created=2026-09-01 pushed=2026-11-12 lang=Python license=MIT archived=False`；`releases/latest = none`、**tags 空**。
README 原文：L17-18「Markdown files in one store are the single source of truth, the SQLite index beside them is a **cache you can delete at any time**」；L62-66 三读轨「deterministic `MEMORY.md` injection at session start; BM25 recall over an FTS5 index, with a vector plugin fused in by RRF; and the plain directory tree, reachable with `ls` and `grep`」；L98-100「`valid_from` and optional `invalid_at` define its validity interval; replaced and deleted files stay in the store for `recall --as-of`」；L「A real Manage layer, on its own clock ... deletion only ever arrives as a proposal you confirm」；L「No LLM client inside the library」；README 表格：LongMemEval-S 评测中 agent-memory W2 127/240=52.9%，MemCore W2 35.8%，无记忆 5.8%（作者自测，且自陈「绝对数值不可与已发表 LongMemEval 分数比」）。

**5. graphiti — `getzep/graphiti`**
API：`stars=33478 forks=3460 created=2024-08-08 pushed=2026-12-11 lang=Python license=Apache-2.0 archived=False`；`releases/latest = mcp-v1.1.5 (2026-11-24)`。
README 原文：L37-43「tracks how facts change over time, maintain provenance to source data ... continuously integrates user interactions, structured and unstructured enterprise data, and external information」；L65「**episodes** — the raw data that produced it」；L105 存储「Graph database: Konig ... no third-party graph database required / Bring your own: Neo4j, FalkorDB, Amazon Neptune, or Relate」；L148-151 对照表「Temporal Handling: **Explicit bi-temporal tracking with automatic fact invalidation**」。

**6. OpenViking — `volcengine/OpenViking`**
API：`stars=43551 forks=3671 created=2026-01-05 pushed=2026-12-11 lang=Python license=AGPL-3.0 archived=False`；`releases/latest = v0.5.8 (2026-12-07)`。
README 原文：L46「organizes context as a virtual filesystem under `viking://` ... Every directory carries a generated summary」；L59-62「One filesystem for knowledge, memory, and skills」/「**Search a directory, not the whole index**」/「Read the summary before the source」（L0 一句话摘要 / L1 概览 / L2 原文）；L199 插件覆盖 Claude Code、Codex、Cursor、OpenCode、**DeepSeek Harness (DSH)** 等；L276 集成图含 **OpenClaw**；L394 引论文《Directory-Aware Query and Maintenance in Vector Databases》（TrieHI）。

**7. HippoRAG — `OSU-NLP-Group/HippoRAG`**
API：`stars=4181 forks=444 created=2024-05-23 pushed=2026-10-06 lang=Python license=MIT archived=False`；`releases/latest = v1.0.0 (2025-02-27)`，而 README 标题已是 **HippoRAG 2**（arXiv 2502.14802），正文 L90 提到 `2.0.0a5` 索引身份绑定（模型/端点/归一化不匹配则拒绝复用索引）。
README 原文：L214-232「MCP clients such as Claude Code, Claude Desktop, Cursor or VS Code」，L258「This repository is also a **Claude Code plugin marketplace**」；L277-283 向量后端 Qdrant / ChromaDB / Milvus。

**8. Hindsight — `hindsightai/hindsight`**
API：`stars=70593 forks=8661 created=2025-10-30 pushed=2026-12-11 lang=Python license=MIT archived=False`；`releases/latest = v1.3.2 (2026-12-10)`。
README 原文：L281-288 四类记忆「World facts / Experiences / Observations / Mental models」+「Memories live in **banks**」；L320-324「Recall performs 4 retrieval strategies in parallel: Semantic / Keyword (BM25) / Graph (entity, temporal, causal links) / Temporal」→ RRF + cross-encoder 重排 → 截到 token 限；L358「**mental model** ... Reading one is a database read — no retrieval, no LLM call」；L385「a **bank** is an isolated memory store ... Isolation is strict: no cross-bank leakage」；L420 存储「PostgreSQL + pgvector, or Oracle AI Database 23ai」；L245 编码 agent 集成含 Claude Code / Codex / Cursor / Copilot / opencode / Cline / Aider / Zed 等。

**9. letta — `letta-ai/letta`**
API：`stars=25717 forks=2704 created=2023-10-11 pushed=2026-10-18 license=Apache-2.0 archived=False`；`releases/latest = 0.16.8 (2026-05-14)`。
README 原文（现仓库只有 1.4KB，是迁移公告）：L5「The current source code lives in [`letta-ai/letta-code`]」；L17「The [`archive`] branch contains the retired Letta V1 API server」。
`letta-ai/letta-code` API：`stars=4003 pushed=2026-12-11 lang=TypeScript license=Apache-2.0`。其 README 原文：L21「agents programmatically rewrite their context ... Configure periodic dreaming with `/sleeptime` ... view memory with `/palace`」；L23「**MemFS** — All context (including memory blocks) is tracked via git. Sync context to a custom GitHub repository」。

**10. MetaMem — `OpenBMB/MetaMem`**
API：`stars=51 forks=6 created=2026-01-12 pushed=2026-07-02 lang=Python license=Apache-2.0 archived=False`；`releases/latest = none`、tags 空。
README 原文：标题《Evolving Meta-Memory for Knowledge Utilization through Self-Reflective Symbolic Optimization》（ACL '26 Findings，README 徽章指向 arXiv 2602.11182）；安装段要求 `git clone https://github.com/zjunlp/LightMem` + 本地 `sglang` 起 Qwen3-235B-A22B（tp=4）/ Qwen3-30B（tp=2）/ Llama3.1-70B + LLMLingua2 BERT + all-MiniLM-L6-v2；复现流程 `construct_memory.sh → process_train_data.sh → split_data.sh → train_metamem.sh → eval_metamem.sh`。

**11. ByteRover — `campfirein/byterover-cli`**
API：`stars=4943 forks=452 created=2025-06-19 pushed=2026-06-25 lang=TypeScript license=NOASSERTION archived=**True**`；`releases/latest = v3.16.1 (2026-05-27)`；npm `byterover-cli` latest 3.16.1（2026-05-27 发布，2026-07-05 最后改动）。
许可证实测：`LICENSE` 首行「**Elastic License 2.0 (ELv2)**」+ README 徽章「License-Elastic 2.0」+ L366「Elastic License 2.0」→ **非 OSI 开源**（`NOASSERTION` 是因为 ELv2 不在 SPDX 标准名单里）。
README 原文：仓库描述即「ByteRover CLI (brv) - The portable memory layer for autonomous coding agents (**formerly Cipher**)」；L37「**Git-like version control for the context tree** (branch, commit, merge, push/pull)」；L43「Works with 22+ AI coding agents (Cursor, Claude Code, Windsurf, Cline, and more)」。
后继物：`@byterover/byterover` npm 4.0.0（2026-06-19）描述「ByteRover context engine plugin for **OpenClaw** (mono build) - in-process recall plus the `brv_record` tool」，repo 指向 `campfirein/brv-openclaw-plugin`(4★)；`campfirein/byterover-plugin`（2026-11-10 推，描述「**Grove** plugin for AI agents」）；DSH 侧 provider 包 `dsh-mnemon-provider-byterover` 0.5.10（2026-12-08，repo `omdsh-dev/dsh-mnemon`）。

**12. cognee — `topoteretes/cognee`**
API：`stars=33957 forks=3622 created=2023-08-16 pushed=2026-12-11 lang=Python license=Apache-2.0 archived=False`；`releases/latest = v1.6.12 (2026-12-04)`。
README 原文：L42「open-source AI memory platform ... Turn documents, code, and conversations into a self-hosted knowledge graph」；L176-184 四步「1 Store（`remember`，带 session_id 先落快 session memory）2 Process（实体 / 关系 / 可搜块；代码 → 符号依赖图）3 Distil（`improve` 把会话教训写进永久记忆）4 Understand（`recall` 自动选检索策略）」；L228 集成表「**OpenClaw memory plugin** — Install `@cognee/cognee-openclaw`」；L241「Import memory from Mem0, Letta, Zep, or Graphiti using the **COGX exchange format**」。

**13. kongshan001/agent-memory-frameworks-research**
API：`stars=5 forks=1 created=2026-04-15 pushed=2026-04-15 lang=None license=None archived=False`；仓库只有 `README.md`（15,462 字节）一个文件。
README 内容：覆盖 Text2Mem（12 个原子操作 + 五元 JSON IR + 双层验证）/ Mem0（5 工厂 + 双存储）/ Letta（Memory Blocks + git 版本化 + Sleeptime）/ ReMe（文件即记忆，Light/Full 双模式）/ memU（记忆即文件系统 + 24/7 主动）。
**可信度备注（三条，均为实测）**：① 它 README 里写的 star 数是 **Mem0 53,070 / Letta 22,059 / memU 13,348 / ReMe 2,727 / Text2Mem 18**，而 2026-12-12 实测为 **70,359 / 25,717 / 14,671 / ReMe 3.9k（shields）/ Text2Mem 64（shields）** —— 整表偏旧 1–1.7 万；② README 脚注写「调研时间：2025 年 4 月」，但仓库 API `created_at` 是 **2026-04-15**，两者互相矛盾；③ 它描述的 ReMe / Text2Mem **不在本单的 12 选 1 名单里**，其"选型建议"表未覆盖 Hypergraph / OpenClaw 生态 / 编码 agent 场景。→ **可用作概念索引（Text2Mem 的操作 IR、Letta 的虚拟内存隐喻讲得清楚），不可用作事实源。**

## 2.3 横向读出来的三条格局

1. **「文件即真相」是一整条独立流派**（tigerless agent-memory、ReMe、memU 的技能 Markdown、OpenViking 的 `viking://` + L0/L1 摘要、ByteRover 的 context tree、letta 的 MemFS git 化）。共同点是：**索引可重建、真相是人可读文件、检索最后兜底到 `ls`/`grep`**。这与 Stratix 现状（L1 账本投影 = md 文件、L3 冲突合同表 = JSON + 渲染 md、轨迹 = jsonl）**同构度最高**。
2. **「向量 + 实体 + BM25 融合」已成工业默认**（mem0 v3、Hindsight、cognee、OpenViking 都是多路并行融合再 RRF/re-rank），**纯向量方案已不占优**。
3. **OpenClaw 生态是当前最活跃的落地战场**，且**分两层**：官方一等（OpenViking 的官方集成页、memU 的 `memu-openclaw`、ByteRover 的官方 npm 插件包）+ 社区包（cognee 官方包、hindsight/mem0 的第三方包、Neo4j AuraDB 后端、memvid 一片空白）。**Graphiti、HippoRAG、letta、MetaMem 四家完全缺席 OpenClaw** —— 想要「时序图 + 双时态 + 超边」，生态里**没有现成可插的 OpenClaw 插件**。

---

# ③ 五条路线演进建议

> 成本分档：**低** = 1 个切片（≤2 天，零新依赖）｜**中** = 2–3 切片（≤1 周，需新依赖或新表）｜**高** = 跨月（需新存储引擎或外部服务）。
> 「与现状耦合点」一律指 Stratix 已有资产：L1 账本投影 / L2 usage 事件 / E15 task goal 爬山 / W4 program goal 编组 / W3 冲突合同表 / D11 副驾事件包。

## 路线 A · 文件流增强（File-Flow Enhancement）

**可借鉴点**
- tigerless-labs/agent-memory：**Markdown 是唯一真相，索引全是可删缓存**（README L17-18「the SQLite index beside them is a cache you can delete at any time」；README 自陈用测试保证 `rm -rf .index/ && mem rebuild` 零知识损失）。
- 三读轨兜底：确定性根索引注入 + 关键词/向量召回 + **裸目录 `ls`/`grep`**（L62-66）—— 检索永远有「一条不用索引的路」，这对断电/索引损坏/审计场景极重要。
- **有效期区间而非删除**：`valid_from` + `invalid_at`，删掉的条目留在库里供 `recall --as-of` 复现（L98-100）—— **对「返修轮次要能回看上一轮现场」正是 Stratix 缺的那块**（R4-02 返修归档撞名就是现场丢失）。
- OpenViking 的**摘要分层**（L0 一句话 / L1 概览 / L2 原文）：让 agent 先扫摘要再决定读哪篇原文。
- Text2Mem 的**操作 IR 五元组**（stage / op / target / args / meta）+ 双层验证（JSON Schema + Pydantic + 破坏性操作二次确认）。

**引入成本**：**低**。全部落在 L1 账本投影域内（`src/core/ledger/` 纯模块 + `src/app/services/ledger-projection-service.ts` + `scripts/stratix-ledger.mjs`），零新依赖、零模型调用、零 schema 变更。

**与现状耦合点（很强）**
- L1 已经是「每任务一个 md、固定 8 段、`## notes` 段人工备注、rebuild 保 notes、verify 哈希比对漂移」的**文件流底座**（`src/core/ledger/ledger-projection.ts` 的 `renderLedgerTask` / `composeLedgerFile` / `appendLedgerNote` / `extractLedgerNotes`）。
- 缺的三件正好是文件流能补的：① **条目化的经验**（现在只有整任务级 md，没有跨任务可复用的「教训条目」）；② **有效期区间**（L1 是 latest-write-wins 投影，不是时序账）；③ **跨任务检索**（`stratix-ledger list` 是列表，不是召回）。
- 与 E15 的 `goal-trail.jsonl`（`<dataDir>/task-artifacts/<taskId>/goal-trail.jsonl`）、W4 的 `program-trail.jsonl`、L2 的 `usage/YYYY-MM-DD.jsonl`、D11 的 `copilot-events.jsonl` 是**同一种「append-only jsonl 真相 + 派生读口」**，范式一致，可复用同一套纪律（先落盘后删行、坏行跳过不抛）。

**风险**：文件流不会自动解决「语义召回」；只能做关键词 + 人工浏览。别把它包装成「记忆系统」，它只是**可审计的证据层**。

## 路线 B · KG 流引入（Knowledge-Graph Flow）

**可借鉴点**
- graphiti：**双时态事实 + episode 溯源 + 自动失效**（README L148-151「Explicit bi-temporal tracking with automatic fact invalidation」；L65「episodes — the raw data that produced it」）—— 与 MAGE 的 `Ψ(x)=(tx_f,tx_t,val_f,val_t)`（§3 式 5-6）同构。
- graphiti 的**增量摄入**：不重建全图即可持续并入新交互（README L41-43）。
- Neo4j Labs agent-memory 的**三层模型**（短期会话 / 长期实体图 / 推理记录）+ `:TOUCHED` 审计边 + `dedupe_entities` 整合原语（README L27-37）。
- Hindsight 的**图作为召回四路之一**（L320-324：语义/BM25/图/时间）—— 图不必是唯一索引，做**关系召回增量**即可。
- MAGE 的**超边作为一等公民**（§4.2 式 10）与「成对投影有损」的论证（附录 E）—— 只在「n 元协作事件真的无法用字段表达」时才需要。

**引入成本**：**高**。要么引入图库（Neo4j/FalkorDB/Relate/Kuzu 等新依赖 + 新运维面），要么在 SQLite 上自建邻接表 —— 后者便宜但**丢掉了图查询语言**，且 MAGE 自己的实现也只是「JSONL + networkx」（`mage_memory/storage/nx_store.py`）。另：graphiti / HippoRAG / MAGE **都没有官方 OpenClaw 插件**（本单实测），生态里拿不到现成的宿主集成。

**与现状耦合点（弱）**
- W3 冲突合同表（`docs/sac-conflict-contracts.json` → `docs/SAC-CONFLICT-CONTRACTS.md` + `scripts/sac-conflict-contracts.mjs`）已经是**一张静态的「文件拥有段」关系表**，是天然的图种子，但它是**人工登记的合同**，不是从运行数据长出来的关系图。
- W3 查表目前**只在 merge 冲突那一个点被调用** —— 要变成「图」，需要新的写入侧（每次派单/认领/评审都产边），这是新的写路径，与「SQLite 单写者」纪律要重新对齐。
- L1 投影里 `depends_on` / `pool` / `program_id` / `goal.phase` 已是**半结构化关系字段**，可作为初版边的来源（成本低），但它们是**任务-任务**关系，不是**证据-决策-来源**关系。
- **诚实结论**：Stratix 现在的痛点是「记忆丢失/语义只在上一轮的脑子里」（PLATFORM-DESIGN §0.2 原文），不是「关系推理不足」。先上 KG 是**用重手段解决轻问题**。

**结论**：**暂不启动**。只保留一件事：把 MAGE/graphiti 的**双时态与有效期区间**当作文件流的一个字段设计问题吸收（见路线 A / 混合路线），KG 引擎等出现真实多跳需求再议。

## 路线 C · 学习流借鉴（Learning-Flow）

**可借鉴点**
- **Letta 的 sleeptime / dreaming**：后台异步整理 + 压缩 + 关联，不占前台交互（letta-code README L21）。Stratix 的 E15/W4 爬山天然有「空闲时总结」的位置：班次结束、program 收敛前。
- **memU 的「判断留在 agent 侧」**：记忆服务自身不调 LLM（README L110），由宿主 agent 产出可复用的技能/记忆 Markdown 再提交（`commit_results`）—— 与 Stratix「副驾只提案、引擎不代决策」的角色纪律天然同构。
- **cognee 的 `improve`**：会话结束时把「问答与纠正」蒸馏成永久记忆的教训（README L176-184 第 3 步）—— 对应 Stratix **评审返修轮**里最有价值的产物（改了什么、为什么、错在哪）。
- **Hindsight 的 mental model**：一条常驻答案库，读取是数据库读、不调模型（L358）—— 对应 Stratix 可以有的「项目级已定论结论」层。
- **MetaMem 的自反思符号优化**（ACL '26）：把「怎么从散乱记忆里挑关键证据」本身当成可优化对象 —— 思想可借，实现（需 235B 模型 + 训练脚本）**不可借**。

**引入成本**：**中**。关键约束：Stratix 现有纪律是「零 token 的域不许偷偷调模型」（L1 投影零 token；L2 usage 只记账）。学习流必然要模型调用，因此**必须落在 E15/W4 的爬山循环里**（那里本来就有评分与轮次），不能塞进 L1/L2 的零 token 路径。
成本估算：每 program 一轮总结 = 1 次模型调用 × N 个 program × 轮次；用现有 `score.ts` 的评分口径（门禁 60 基座 + 评审 40）做接受判据即可，**不新增评估体系**。

**与现状耦合点（强）**
- E15：task 级 goal 爬山已有 `accept`（严格更优才采纳）/ `reject-keep` / `converged` / `stalled` / `aborted` 状态机与 `goal-trail.jsonl` —— **总结产物可以直接作为下一轮 goal 的输入**（爬山本来就吃「上一轮读到了什么」）。
- W4：program 级编组（`programs` 表 + `program_id` + `program-trail.jsonl` + 人审节点 `blocked-human-review`）—— **program 收敛前的「人审节点」正是学习流的落点**：此时手里有全部叶子任务的轨迹，产一份「program 级教训/程序条目」是最自然的。
- D11 副驾事件包 + W3 合同表：产出的教训若涉及「文件拥有段」，可由副驾提案登记进合同表 —— **有现成的裁决通道**。
- L2 usage 事件：学习流的 token 开销**直接可计量**（现有 `summarizeUsage` 按 model/day/pool 聚合），这是选 L2 先行的又一个理由。

**风险**：总结失真会污染后续所有轮次（垃圾进、垃圾出，且会自我强化）。**必须**：来源可溯（引 file:line / 事件 id）、有效期有界、人工可删、接受判据复用 E15 评分而不新造。

## 路线 D · 编码 agent 流（Coding-Agent Flow）

**可借鉴点**
- **这是与 Stratix 形态最贴的一条**：Stratix 的 worker 就是 Claude Code / Codex / openclaw 班次，记忆要落在「班次之间」而不是「服务进程里」。
- memU 的宿主适配器模式：按宿主出二进制（`memu-openclaw` / `memu-codex` / `memu-cursor`），挖宿主自己的会话日志（OpenClaw：`~/.openclaw/agents/<agentId>/agent/openclaw-agent.sqlite` 只读 + legacy jsonl），并 patch 宿主的指令文件（`~/.openclaw/workspace/AGENTS.md`）来挂「先召回再回答」的钩子 —— **不改造宿主本体**。
- mem0 的 **skills 标准**（README L173-193：参考型 skill 常驻、流水线型 skill 按需），以及 ByteRover 的 Claude Code 原生插件 + MCP。
- OpenViking 的**统一插件流程**：每个客户端「prompt 前召回、每轮捕获」，覆盖 Claude Code / Codex / Cursor / OpenCode / **DSH**（L199）。
- dsh-mnemon（`omdsh-dev/dsh-mnemon`，1247★，MIT）：**Source / Strategy / Core 三段架构**，Core 把多来源校验成**一个不可变 View** 钉到该轮；Source 各自拥有记忆与操作，Strategy 决定谁常驻谁按需搜 —— **「视图不可变 + 来源可插」是 Stratix 现成的 `resolveProjectContextBlock` 模式**（注入块是不可变文本、provider 出错返回空串不绑架回路）。
- 编码 agent 流的记忆边界天然与 Stratix 吻合：**任务级记忆跟随任务，跨任务记忆跟随项目**（这正是 L1 分域 / W3 域化 / W4 program 层级的形状）。

**引入成本**：**中**。落点在 `src/app/services/wake-adapter.ts`（班次 exec 形态已定型，**B06a 规定 argv 逐字节不动**）、`src/app/services/project-context.ts` / `project-context-loader.ts`（注入面已定型）、`src/app/services/dispatch-pump-service.ts`（泵）。注意：**不能改宿主 CLI 的行为语义**（那是 B06a 合同），能做的是「在派单 prompt 里多注入一块记忆」和「在班次结算时多读一次宿主日志」。

**与现状耦合点（最强）**
- 派单 prompt 已有注入面：`resolveProjectContextBlock`（`<stratix-project>` 块，2000 码点预算、字段截断、注入特征过滤）+ `STRATIX_PROJECT_INSTRUCTION_FILES = ['AGENTS.md','CLAUDE.md']` 的存在性上报。**「班次开工前召回一块记忆」= 在这里追加一段，形态已有、预算已有、安全过滤已有。**
- 班次结算已有 usage 抽取钩子（L2，`settleShiftUsage` 挂在 stdout 排干回调上）—— **班次结束后提取经验**的时机现成。
- 已有会话存储：`session_events` 表 + 滚动归档 `.stratix/history/session-events-YYYYMM.jsonl`（`session-event-archive.ts`，纪律「先落盘后删行」）—— 这是**我们自己的**会话日志，比读宿主的 sqlite 更可控。
- **OpenClaw 关联已验证**：Stratix 的真唤醒通道就是 `openclaw agent exec`（`wake-adapter.ts` 的 `buildOpenclawExecArgs`，B06a 冻结）。上游 openclaw 生态里**已有官方 `@openclaw/memory-lancedb`（2026.12.9，2026-12-11 更新）**与 `openclaw/openclaw`（396k★）的插件位 —— 但 Stratix 走的是**嵌入式 exec** 形态，不是「装了插件的 OpenClaw 宿主」，**能否直接复用宿主插件是未验证的**。

**风险**：与宿主会话日志耦合会把我们的边界搅浑（跨进程读别人的 sqlite 是读侧耦合，纪律上要克制）；优先用**我们自己落的那份**。

## 路线 E · 混合（Hybrid）—— 推荐路线

**形态**：**文件流是真相层**（路线 A）＋**学习流做编排**（路线 C）＋**编码 agent 流做接入**（路线 D）＋**KG 只取其「双时态与有效期」这一个字段设计**（路线 B 的可用子集）＋**超边只在「字段表达不了」时才升级**（MAGE 的经验，先不上）。

**为什么是混合而不是单选**：
- MAGE 自己最有价值的部分（角色闸门、双时态、生命周期阶梯、预算装箱、provenance）**全部可以在文件流 + SQLite 上实现**，不需要超图引擎；它的超边本体净收益只有 +1.21 macro F1（附录 E）。
- 13 项目的横向证据一致指向：**真相层要人可读、可重建、可审计**（文件流派的共识），**索引层要多路融合**（mem0/Hindsight/cognee/OpenViking 的共识），**记忆要有有效期与出处**（graphiti/tigerless/MAGE 的共识），**编排要按角色/预算裁剪**（MAGE 的独门，但与 Stratix 的池门 + 角色纪律同构）。
- Stratix 已经是一个**中台**，它的资产全是「契约 + 轨迹 + 可恢复状态」（PLATFORM-DESIGN §0.3）。记忆层必须沿同一范式：**记忆是「可审计的经验条目」，不是「向量里的黑盒」**。

**与现状耦合点**：路线 A/C/D 的耦合点全部已在上文列出且都能落在既有域内（ledger / goal / program / usage / context 注入 / wake 结算），**不需要跨域重构**。

---

# ④ 立即可做的最小第一步 + 推荐路线与理由

## 4.1 最小第一步（一个切片，零模型、零新依赖、不改 schema）

> **一句话**：给 L1 账本投影长出一条**跨任务的「经验条目」层** —— 从已有的任务轨迹里派生**人可读的、带出处与有效期的经验条目**，写进 L1 投影域下的新文件，并给它一个**只读 grep 检索口**。**不加向量库、不加图库、不调模型、不动 SQLite schema、不新增 MCP 工具。**

### 做什么（4 条，对齐 L1 既有纪律）

1. **派生器**（纯函数，放 `src/core/ledger/`）：从 `LedgerTaskRow` 的 `trail` + `goal` 字段 + 任务行的终态，派生**经验条目**（候选形状，一期只要三段）：
   ```
   # exp-<hash>
   - source: <taskId>            ← 出处，必填（回溯到具体任务）
   - kind: decision | pitfall | procedure    ← 类别
   - valid_from: <ISO>  valid_to: <ISO|—>   ← 有效期区间（可空）
   - supersedes: <expId|—>       ← 修订链（MAGE 的 supersedes 边，落到文件字段）
   ## evidence
   - <原始轨迹行，逐字，最多 N 条>
   ```
   **来源不明的条目一律不生成**（每条必须带 `source:`，无出处即丢弃 —— 这是 MAGE「provenance 是一等公民」的最省版）。
2. **落盘**：`<ledgerDir>/<project>/experiences/<expId>.md`，与任务投影**同域**（复用 W3 的 project 分域）；写入用 L1 同款 **tmp + rename 原子写**，失败只 warn 不炸主路径。
3. **有效期与修订**：`valid_to` 只写不删（对齐 tigerless 的 `invalid_at` + `recall --as-of` 思路，也让 MAGE 的双时态以「两个时间戳字段」的低配形态落地）；**不改写旧条目**，修订写新条目 + `supersedes` 指向旧的。
4. **只读检索口**：扩 `scripts/stratix-ledger.mjs`，加一条 `experiences [--project X] [--kind K] [--grep S]`，输出命中条目全文 + `source:` 定位。**检索实现 = 文件遍历 + 文本匹配**（`ls`/`grep` 兜底路线，不建索引）；条目量级若超千条，再加一个可重建的 FTS5 索引缓存（索引是缓存，删了可重建 —— 这条现在写进设计）。

### 为什么这是「最小」且「真」的第一步

- **零 token**：全部是文件投影与文本匹配，与 L1「零 token」的既有纪律一致（L1 报告原文：「CLI 是本地进程，全程不经模型」）。
- **零 schema 变更**：不进 SQLite，不动 `character_tasks` 表列序（避开 v20/v22 的 DDL 断言坑）。
- **零新依赖**：不引 embedding、不引图库、不引向量库。
- **不新增 MCP 工具**：读口是 CLI，与 L1/L2 现有形态一致（`stratix-ledger` / `stratix-usage`）。
- **不越域**：只碰 `src/core/ledger/` + `src/app/services/ledger-projection-service.ts` + `scripts/stratix-ledger.mjs`，与 L2（usage）、goal、program、link 域零交叉。
- **可验收**（照 L1 的验收方式写新用例）：① 同一任务重建两次 ⇒ 经验条目**逐字节一致**（幂等）；② `experiences --grep` 命中必带 `source:`；③ 有 `valid_to` 的条目**不出现在默认检索**（但 `--as-of` 能取回）；④ 坏条目 / 缺 source 的输入**跳过不抛**。
- **它为后续所有路线留门**：经验条目一旦有了「出处 + 有效期 + 类别 + 修订链」，路线 B（把经验升成图节点）、路线 C（让 E15/W4 爬山把经验当输入）、路线 D（班次开工前检索经验）都变成**在既有条目上加能力**，而不是从零建库。

### 明确不做（写进这个切片的边界）

- ❌ 不引入任何向量 / 图 / LLM 记忆依赖（mem0 / graphiti / OpenViking / MAGE 都不引）。
- ❌ 不做自动总结（学习流）—— 那是路线 C，需要模型调用与评分判据，**另开切片**。
- ❌ 不改 MCP 工具面、不动任务相位取值、不动 goal 字段语义。
- ❌ 不把经验条目当成「记忆系统」对外宣称 —— 一期它是**可审计的证据层**。

## 4.2 推荐路线与理由

**推荐：路线 E（混合），以路线 A 的最小第一步开局。**

理由五条：

1. **证据支持这个顺序**：MAGE 的匹配对照（附录 E）证明超边净收益仅 +1.21 macro F1，而**角色闸门 + 生命周期 + 预算装箱**才是增益主体 —— 这些**不需要新引擎**，可以在文件流 + 既有纪律上实现。先上超图是把最贵的手段用在了最小的收益上。
2. **现状耦合度决定顺序**：Stratix 已有「文件投影 + append-only jsonl 真相 + 纯函数渲染器 + 原子写 + 坏行跳过 + 只读 CLI」这一整套成熟纪律（L1/L2/W3/W4 四单同款）。经验条目层是这套纪律的**自然延伸**，不是新范式；引入外部记忆框架反而要重写这套纪律。
3. **行业方向在摇摆，别押注单一形态**：mem0 2026-04 的新算法是 **ADD-only 单次抽取**（README L53-58），与 MAGE 的 ADD/UPDATE/DELETE/NOOP 四路决策正好相反；两种形态都在生产。先做**文件 + 字段**层（形态中立），把「要不要 UPDATE」留到有评测证据时再定。
4. **OpenClaw 生态的实际缺口在这边**：graphiti / HippoRAG / letta / MetaMem **均无官方 OpenClaw 插件**（本单实测），而 Stratix 的真唤醒通道恰恰是 `openclaw agent exec`。**我们自己的记忆层必须长在 Stratix 里**，指望宿主插件承接等于把记忆语义交给一个我们不掌控的宿主。
5. **成本与风险可控**：最小第一步 0 模型调用、0 新依赖、0 schema 变更、0 MCP 变更，且产出物（带出处与有效期的经验条目）**即使后面所有路线都不走，本身也直接缓解 PLATFORM-DESIGN §0.2 指出的病根**（「语义只存在于上一轮的脑子里」）。

**后续三个切片的排序建议（不在本单范围，仅供排期）**：
- 切片 2（路线 C 的一半）：E15/W4 爬山循环里加「轮次总结」—— 复用现有 `computeGoalScore` 判据，产出经验条目（写回 4.1 的同款格式），token 开销用 L2 计量。**这一步才第一次引入模型调用**，要单独定预算与接受判据。
- 切片 3（路线 D）：派单 prompt 注入面追加「按角色/池召回的经验块」，复用 `resolveProjectContextBlock` 的预算与注入过滤纪律。**不读宿主 sqlite**，只读我们自己落的那份。
- 切片 4（条件触发，路线 B）：只有在出现**真实的多跳关系需求**（例如「这个缺陷在哪几个任务里出现过」靠 grep 答不上）时，才评估图库；届时优先评估 **SQLite 邻接表 + 现有 SQLite 单写者纪律**（不引新引擎），并且**只吸收 MAGE/graphiti 的双时态与自动失效，不先抄超边**。

---

## 附：本单未验证清单（明确留白）

| 项 | 状态 |
|---|---|
| 论文是否被会议 / 期刊接收 | **未验证**（arXiv abs 页无 venue / comments） |
| 论文的 embedding 配置（是否用真实语义模型、哪一档） | **未验证**（发布脚本默认哈希 embedder，未暴露 provider 参数） |
| 论文 Table 1 / Table 3 数字的第三方复现 | **未验证**（仓库单 commit，无第三方复现记录） |
| MAGE 仓库的 LICENSE 文件 | **未验证**（raw 404；README/pyproject 声明 Apache-2.0，但无 LICENSE 文件） |
| `mem0` 官方 OpenClaw 集成 | **未见**官方；仅见第三方 npm `@shareclz/openclaw-mem0-plugin` |
| `memvid` / `graphiti` / `HippoRAG` / `letta` / `MetaMem` 的 OpenClaw 集成 | **未见**（README + 组织仓库搜索均无） |
| `Hindsight` / `mem0` 的 OpenClaw 包是否官方背书 | **未验证**（均为第三方包） |
| ByteRover 主仓归档后的官方继任主体 | **未验证**（仅见 `campfirein/byterover-plugin` 描述为「Grove plugin」，无正式公告） |
| `agent-memory` 同名仓的官方意图归属 | **未验证**（本卡取仓库名精确匹配者，三仓并列见 §2.2 第 4 条） |
| 中文调研仓库中 ReMe / Text2Mem 的 star 数 | 复核值 **ReMe ≈ 3.9k / Text2Mem = 64**（shields 端点，GitHub API 当时已限流）；README 内数字为旧值 |
