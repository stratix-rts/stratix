# REVIEW-TRIAGE —— 审查发现治理模块

> 需求来源：`/home/hotjp/Work/stratix-docs/docs/REVIEW-PIPELINE.md`
> §4「噪音治理」（投票过滤 / 分 Important·Nit·Pre-existing / 既有问题不怪作者 / 复审只看新增 diff、不重复报告）
> 与 §5「事故即评测样本」。
> 实现位置：`src/agent-platform/workflow/review/`（纯函数模块，不含任何 IO 与框架状态）。
> 术语口径：`docs/UBIQUITOUS-LANGUAGE.md`（本模块只用领域概念 —— 审查发现 / 投票 / 基线 /
> 既有问题 / 复审去重 / 评测样本；不涉及界面屏与面板）。

---

## 1. 模块职责与边界

把「多路 reviewer 各自交上来的发现」收敛成**一份可发布的结论**：

| 输入 | 输出 |
|---|---|
| 多路 reviewer 的原始发现（`ReviewFinding[]`） | `published`：要抛给本单作者的结论（`important` / `nit`） |
| 本次变更的行范围（`DiffHunk[]`，即基线） | `preExisting`：既有问题 —— **不抛给本单作者** |
| 上一轮已提过的发现（`previousFindings`） | `suppressed`：复审中被抑制的结论 —— **不重复报告** |
| 治理参数（阈值 / 噪音类别 / 既有问题处置口径） | `dropped`：被丢弃的结论 + 丢弃原因（噪音 / 未达阈值） |

模块边界：

- **纯函数**：无 IO、无全局状态、无计时器与监听器；输入不变则输出不变。
- **不新增依赖**：只用 TypeScript 标准能力（无 npm 依赖变更）。
- **不改工作流引擎**：见 §7。

---

## 2. 术语与指纹口径

### 2.1 发现类别（`ReviewCategory`）

| 类别 | 含义 | 处置 |
|---|---|---|
| `bug` / `security` / `performance` | 实质缺陷 | 进结论（默认 `important`） |
| `maintainability` / `test-gap` | 可改进项 | 进结论（默认 `nit`） |
| `style` | 纯风格 | **直接丢弃**，不抛给作者 |
| `diagnostic` | 纯诊断 | **直接丢弃**，不抛给作者 |
| `other` | 其余 | 进结论（默认 `nit`） |

### 2.2 指纹（fingerprint）

指纹 = `归一化文件路径 :: 类别 :: 行号`：

- 文件路径归一化：统一 posix 分隔符、去掉 `./` 前缀、去掉 unified diff 的 `a/` `b/` 前缀；
- 行号：多行发现写 `起始-结束`（如 `42-48`），无行号的文件级发现写 `file`；
- 例：`src/app/foo.ts::bug::42`、`src/app/foo.ts::bug::42-48`、`src/app/foo.ts::bug::file`。

**为什么用位置而不是消息**：多路 reviewer 对同一处缺陷的措辞各不相同，用消息做指纹几乎永远匹配不上；
位置 + 类别才是「同一处同一类问题」的稳定标识。

### 2.3 归并与投票

- 归并：先按「文件 + 类别」分桶（**不同类别永不合成一条**），桶内按行号排序后按**行距窗口**聚簇 ——
  同文件同类、行距不超过窗口（默认 2 行）的发现算同一条。
- 投票：**一张票 = 一个不同的 reviewer**。同一 reviewer 重复报同一条不重复计票。
- 阈值：默认 **≥ 2 路命中**才构成可发布结论（可配 `voteThreshold`）。

---

## 3. 治理流程（固定顺序）

```
原始发现
  ① 投票归并（按指纹聚簇）
  ② 噪音过滤：style / diagnostic 直接丢弃 ──────────────► dropped(noise)
  ③ 投票阈值：不足阈值不发布 ────────────────────────► dropped(below-threshold)
  ④ 复审去重：上一轮已提过同一指纹 ───────────────────► suppressed
  ⑤ 基线判定：落在新增/修改行之外 ────────────────────► preExisting（不怪本单作者）
  ⑥ 分类 important / nit ────────────────────────────► published
```

| 步骤 | 口径 | 可配参数 |
|---|---|---|
| ① 归并 | 同文件 + 同类别 + 行距 ≤ 窗口 | `lineTolerance`（默认 2） |
| ② 噪音 | 类别在噪音集合里 | `noiseCategories`（默认 `['style','diagnostic']`） |
| ③ 阈值 | 不同 reviewer 数 ≥ 阈值 | `voteThreshold`（默认 2） |
| ④ 去重 | 与 `previousFindings` 同指纹或同行距同类别 | `previousFindings` |
| ⑤ 基线 | 行的重叠判定（见 §3.1） | `diffHunks` |
| ⑥ 分类 | 严重度优先，其次类别 | `preExistingPolicy` |

### 3.1 基线判定（既有问题）

- 有行号的发现：与该文件任一 hunk 的行范围**有重叠**即算在本单范围内；
- 无行号的文件级发现：该文件被本次变更触及即算在本单范围内；
- **不在范围内的发现 = 既有问题**（`pre-existing`）。

默认口径 `preExistingPolicy: 'separate'`：既有问题**单列**在 `preExisting`，**不进** `published` ——
既有问题不抛给本单作者（不怪本单作者）。若下游流水线需要「展示但标注」，
可用 `preExistingPolicy: 'labeled'`，既有问题会进 `published` 且分类标为 `pre-existing`。

### 3.2 分类口径

1. 发现自带严重度（`critical` / `major` / `minor` / `nit`）时按严重度走：
   `critical` / `major` → `important`；`minor` / `nit` → `nit`；
2. 未标严重度时按类别走：`bug` / `security` / `performance` → `important`；其余 → `nit`。

---

## 4. 只审新增 diff

`scopeToDiff(findings, diffHunks)`（`src/agent-platform/workflow/review/diff-scope.ts`）只保留落在
新增 / 修改行范围内的发现；`parseDiffHunks(unifiedDiff)` 把 unified diff 文本解析成行范围
（行号取**新文件侧**、1 基闭区间；纯删除 hunk 不产生行范围）。

复审口径：传入上一轮已提发现（`previousFindings`）后，同指纹（或同行距同类别）的发现
**不重复报告**（进 `suppressed`），符合「同类一次修」。

---

## 5. 评测样本集与打分口径

### 5.1 样本集

`REVIEW_TRIAGE_SAMPLES`（`src/agent-platform/workflow/review/samples.ts`）共 **12 条**（要求 ≥ 8），
覆盖：真实缺陷、纯风格噪音、纯诊断噪音、既有问题、复审重复、单路未达阈值、
important 与 nit 混排、相邻行合并、混合样本、阈值可配、既有问题去重、行距超窗（已知限制）。

样本里的文件路径是**专用夹具路径**（`src/sample/**`），不对应仓内任何真实源码 ——
免得把评测结论误读成对真实模块的判断。

### 5.2 打分口径

`scoreRules(samples)`（`src/agent-platform/workflow/review/scoring.ts`）：

| 指标 | 公式 | 含义 |
|---|---|---|
| 准确率 `accuracy` | `TP / (TP + FP)` | 发布出去的结论里有多少是真的 |
| 噪音率 `noiseRate` | `FP / (TP + FP)` | 发布出去的结论里有多少是噪音（= 1 − accuracy） |
| 漏报率 `missRate` | `FN / (TP + FN)` | 该报的结论里有多少没报出来 |

- **计数单位是归并后的结论组**，不是原始发现条数 —— 一次「同类一次修」只算一条，
  否则同一处缺陷被 5 路 reviewer 命中会把指标灌水。
- `TP`：发布的结论命中了样本真值里标 `publish` 的指纹；
- `FP`：发布的结论没命中任何 `publish` 真值（含既有问题泄漏、重复结论泄漏）；
- `FN`：真值里标 `publish` 的指纹没有被任何发布结论覆盖。
- 另记 `preExistingLeak`（既有问题被发布出去 = 错怪本单作者）与 `suppressedLeak`
  （上一轮已提过的结论又被报了一遍）。

### 5.3 当前基线（`npx jest src/agent-platform/workflow/review` 实测）

| 指标 | 值 |
|---|---|
| 样本数 | 12 |
| 发布结论数 | 6 |
| TP / FP / FN | 6 / 0 / 0 |
| 准确率 | 1.0 |
| 噪音率 | 0 |
| 漏报率 | 0 |
| 既有问题正确隔离 / 泄漏 | 2 / 0 |
| 复审去重正确 / 泄漏 | 2 / 0 |

门槛写死在 `src/agent-platform/workflow/review/__tests__/scoring.test.ts`：
准确率 ≥ 0.9、噪音率 ≤ 0.1、漏报率 ≤ 0.1、既有问题泄漏 = 0、复审重复泄漏 = 0。

---

## 6. 已知限制

1. **行距窗口有限**：同一处缺陷若被不同 reviewer 报在相距超过 2 行的位置，不会被合并，
   各路只有 1 票 → 未达阈值被丢弃（样本 `s12-line-distance-out-of-window` 固化了这一行为）。
   窗口可配（`lineTolerance`），但调大会带来同类误合并的风险。
2. **投票按 reviewer 去重**：同一 reviewer 重复报同一处只算一票 —— 单路 reviewer 反复强调的问题
   不会因为「说了很多遍」而升级。
3. **投票阈值对既有问题同样生效**：单路命中的既有问题不会进 `preExisting` 清单
   （避免把单路噪音当成既有问题抛给 owner）。
4. **指纹不含消息**：同一位置同一类别的两条**不同**问题会被合成一条（“同类一次修”的代价）。
5. **样本集是合成夹具**：12 条样本不是真实事故记录；接入真实事故后需要重跑 `scoreRules` 并按结果调阈值。

---

## 7. 与 `code-review` 预设的接入状态（**本单未接入**）

`src/agent-platform/workflow/presets/code-review.ts` **保持原样未改**。原因如下：

- 该预设是**纯声明式**的 `WorkflowPreset`：`definition.sequence` 里只有 4 个 `llm` 步骤
  （`security-reviewer` / `performance-reviewer` / `best-practice-reviewer` / `final-reviewer`）。
- 工作流引擎 `src/agent-platform/orchestration/graph-builder.ts` 只实现了
  `llm` / `router` / `human` / `parallel` 四类节点，**没有 `tool` 节点的实现**
  （`tool` 落到 `default` 分支的空节点）；`WorkflowStepProperties` 里也没有「绑定一个仓内工具」的字段
  （`tools?: string[]` 的语义是 **llm 步骤**的工具白名单，不是工具型步骤的绑定名），
  而 `src/agent-platform/workflow/types.ts` 不在本单写范围内。
- 因此，要让 triage 真正参与预设执行，**必须改引擎或改 `types.ts`** —— 任务合同明令
  「严禁为接入而改引擎」。故本单只交付纯函数模块与文档，接入留给后续单（接入时需要引擎提供
  「工具型步骤」或让 `llm` 步骤的输出能进入后续步骤的上下文）。

本单**没有**为了「看起来接上了」而往预设里塞一个引擎不执行的步骤 —— 那会是一个假接线。
