# task_218 六组对照裁决：3 模型 × 官方 Harness / Claude Code

日期：2026-12-05 23:33–23:38（Asia/Shanghai）
基点：`90c99fba9bacf374dceef3b66750364493da735c`

## 方法与边界

- 六组同时经 Stratix MCP 派单，各自独立 worktree、独立角色、独立目录；同题原文、只生成一次，不互读答案，也不读既有 model-eval 答案。
- 外层 Claude Code worker 只启动内层 Harness、机械提取与归档，不代答、不自评。外层默认配置实测为 MiniMax-M3.1-Flash（任务 SPEC 沿用旧 glm 标签，不拿标签冒充实测）；下表 wallclock 只指内层一次调用，不含外层施工。
- 同一评分表：比例与四态 25、素材可落地 25、色板昼夜 15、可访问性 15、400 字与表达 10、工程元数据 10。
- 本题产出是**文字设计规范，不是图片**。本轮没有视觉图片可评，不宣称完成视觉实测；后续真实素材仍须强视觉模型真看图评审。GLM flash 仅作工程对照，不进入设计组。

## 可用性、耗时与成本

| 组 | 结果 | 内层耗时 | tokens（输入/输出） | New API quota | Harness 自报成本 |
|---|---|---:|---:|---:|---:|
| 官方 Kimi Code + k3.1-pro | succeeded | 24.742s | 未暴露 / 1313 | 不适用（CLI OAuth，未走 New API） | null |
| 官方 MiniMax API + M4 | **failed：无 text** | 27.991s | 191 / 2048（全部 thinking） | 88763 | null |
| 官方 GLM API + flash | **failed：正文截断** | 26.655s | 144 / 2048 | 82200 | null |
| CC + kimi/k3.1-pro | succeeded | 30.883s | 9861 / 1371 | 421200 | 0.08358 USD（basis=unknown） |
| CC + MiniMax-M4 | succeeded | 111.615s | 245 / 11532（11206 thinking） | 446438 | 0.289589 USD（basis=unknown） |
| CC + glm-5.3-flash | succeeded | 40.692s | 11224 / 1779 | 506813 | 0.100851 USD（basis=unknown） |

New API 请求关联见 `new-api-usage.json`。`quota` 是 New API 内部计量，**不等于人民币/美元账单**；USD 仅照抄 CC result，`costBasis=unknown`，不冒充上游真实订阅成本。官方 M4/GLM 都是 HTTP 200，但 `max_tokens=2048` 被 thinking 用尽：M4 没有 text，GLM 只剩「# 区块」。两者不补答、不重跑，质量分记 N/A 而不是假装模型能力差。

## 同表质量评分（仅可用答案）

| 组 | 比例四态 /25 | 素材 /25 | 色板昼夜 /15 | 可访问性 /15 | 400字表达 /10 | 工程 /10 | 总分 |
|---|---:|---:|---:|---:|---:|---:|---:|
| 官方 Kimi | 24 | 24 | 14 | 15 | 10 | 7 | **94** |
| CC + Kimi | 24 | 24 | 14 | 14 | 5 | 7 | **88** |
| CC + M4 | 24 | 25 | 15 | 14 | 9 | 10 | **97** |
| CC + GLM | 22 | 22 | 14 | 13 | 3 | 7 | **81** |
| 官方 M4 / 官方 GLM | — | — | — | — | — | — | **N/A（无可用正文）** |

评分依据：
- CC+M4 唯一同时写清 Y 排序、脚底碰撞与「锚点/碰撞不变，只换皮」，工程落地最完整；407 字略贴上限。
- 官方 Kimi 四态轮廓差异、透明度、动画帧与 32px 网格齐全，388 字最克制；缺锚点/碰撞元数据。
- CC+Kimi 内容与官方版接近，但 530 字超出同题 400 字约束，表达项扣分。
- CC+GLM 有完整框架，但 616 字明显超题，比例/素材细节少于前三者；只作工程对照，不据此晋升为设计评审模型。

## 模型差异与 Harness 差异（分开说）

1. **同一 CC Harness 内**：M4 的工程完整性最好，Kimi 次之，GLM 最弱；这是同 Harness、同题下的模型差异。
2. **Kimi 跨 Harness**：官方 CLI 94 对 CC 88，主要差在 CC 答案超 400 字，不能据此宣称官方模型本身更强。官方 CLI 还少一层 CC 输入上下文，wallclock 少 6.141s。
3. **M4/GLM 跨 Harness**：直连 API 的 2048 输出上限与 CC 默认 32000 上限不同，导致直连失败、CC 成功；这是执行预算/Harness 差异，**不能计入模型质量**。CC+M4 的 11532 输出 token 也解释了 111.615s 长耗时与较高计量。
4. **成本口径**：CC 三组有 Harness 自报 USD，官方 API 两组只有 quota，官方 Kimi 走 OAuth 无本次账单；缺少同币种下上游真实成本，本轮不编造统一成本榜。

## 结论与后续

- 需要**可落地的详细设计规范**：优先 CC+M4，但必须额外限制篇幅/思考预算，避免 11k tokens 换 400 字。
- 需要**克制、快速、接近直接施工的设计草案**：优先官方 Kimi Code。
- GLM flash 保留为工程托底对照，不承担设计或视觉评审。task_213/214 的真实像素素材与界面，仍须最新强视觉模型多家同题、父会话真看图，不能用本轮文字分数代替。
- CC+Kimi R1 的 raw/answer 一致但 metadata 漏 `status`，经 Stratix R2 差异返修补齐；最终六组十五个必填键齐全，raw/answer 机械提取一致，六组 G2/writeScope 全过且零越界。
