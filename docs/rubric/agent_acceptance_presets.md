# 受影响面验收预设（派单方写 brief 时查）

> 建立者：照野（openclaw · task_1798565207495_26 · mission_1798565126900_23）· 2026-12-30
> 性质：**派单方纪律**（文档层，零运行时强制）。派单方写编组任务 brief 的「验证命令」与「写范围」时，
> 先拿拟定的 allowedPaths 对照 §3 触发判据；命中就按表配套，未命中零动作。
> 术语按 `docs/UBIQUITOUS-LANGUAGE.md`（任务合同 / 写范围 / 门禁 / 合同一致性预检）。

## 1. 为什么要有这张表（事故实证）

2026-12-30 收割 task_1798562255951_13（名册归档查询面 · mission_1798562221891_15）：

- brief 的改动面含 `src/stratix-gateway/mcp/tools/mission-archive.ts`（新）与
  `src/stratix-gateway/mcp/copilot.ts`（副驾白名单）；
- brief「验证命令」只列了 `npm run typecheck` 与
  `npx jest src/core/mission src/app/services/persistence src/stratix-gateway/mcp/__tests__`
  —— **没列 `tests/contract/mcp-face.test.ts`**；
- worker 自验清单照 brief 全绿 ⇒ 任务 completed；
- 父会话全量 jest 才发现「副驾视图：白名单在册且工具面恰为白名单」红——契约测试的 known 集合
  漏拼 `MISSION_ARCHIVE_MCP_TOOLS` 源，把合法上架误报「未注册」，master 一度红；父会话 `841da03c` 修复。

**根因不是 worker 偷懒，是派单合同漏了一道网。** 契约测试的 known 集合是「已知源清单」——
每新增一个进副驾白名单的工具源，它就得同步拼一源（先例：`PIPELINE_MCP_TOOLS` 三件、
`MISSION_ARCHIVE_MCP_TOOLS` 一件）。brief 不要求跑它，worker 就不会跑；不跑就不知道要拼。

## 2. 现有机制为什么没拦住（缺口定位）

| 机制 | 方向 | 对这次事故 |
| --- | --- | --- |
| 派单合同一致性预检（`src/stratix-gateway/mcp/tools/contract-consistency.ts`，阻断型） | 验收命令里 jest 的位置参数 → 必须落在 allowedPaths 内 | 验收命令没提契约测试 ⇒ 无引用可判 ⇒ 零告警 |
| 合同↔验收一致性预检（MCP-SPEC §2.2 v1.83 · `contract_acceptance_consistency`，非阻断） | 验收命令 + 交付要求 → 反推必须动的触点 → 与 allowedPaths 求差 | 同上：没提契约测试 ⇒ 不推 ⇒ 零告警 |
| 缺省门禁表 `CODE_LIGHT_GATES`（`src/core/pipeline/gate-table.ts`） | 固定清单（typecheck×3 + eslint-changed + jest-arch），**不按受影响面分域** | 不含任何契约测试 |

两道预检都是**从验收命令反推写范围**；**没有一道从写范围反推验收命令**。
所以「改了 MCP 面却漏列契约测试」在派单入口是静默的。本表补的就是这个方向——
以派单方纪律的形式（文档层），不动运行时。

## 3. 预设表（按受影响面分域）

### 3.1 MCP 面

**触发判据**：拟定的 allowedPaths 含以下任一路径（路径段前缀包含或精确相等——
与写范围门禁同一把尺 `isPathPrefix`）。五处都是契约测试 `tests/contract/mcp-face.test.ts`
头注释钉着的面：白名单 / 清单源一动，known 集合同样会漏。

| 路径 | 属于哪类 |
| --- | --- |
| `src/stratix-gateway/mcp/tools/` | 工具源（新工具 / 改既有工具） |
| `src/stratix-gateway/mcp/copilot.ts` | 副驾白名单 |
| `src/stratix-gateway/mcp/worker.ts` | worker 白名单 |
| `src/stratix-gateway/mcp/registry.ts` | 注册表 |
| `src/stratix-gateway/mcp/server.ts` | 工具清单源（`DEFAULT_MCP_TOOLS`）与握手面 |

**命中后 brief 必须同时改三处**（缺一不可）：

| 处 | 写什么 | 为什么是硬的 |
| --- | --- | --- |
| 验证命令 | 追加 `npx jest tests/contract/mcp-face.test.ts` | 这就是那道网 |
| 写范围（allowedPaths） | 并入 `tests/contract`（或精确到 `tests/contract/mcp-face.test.ts`） | ① 不并入 ⇒ 派单合同一致性预检**零副作用拒派**（验收命令引用了无权路径；实证 task_1797527722434_1：白烧 10 分钟 + 编组连坐 cancelled）；② 并入后 worker 跑红契约测试时**有权修** known 集合（拼源），不必绕提问通道 |
| 交付须知 | 一句：「改 MCP 面必须自跑 `npx jest tests/contract/mcp-face.test.ts`；红了不是跳过——新工具源进白名单时，契约测试的 known 集合要同步拼源（照 `PIPELINE_MCP_TOOLS` / `MISSION_ARCHIVE_MCP_TOOLS` 的先例）」 | 告诉 worker 这条不是可选项，以及红了该修哪 |

**不追加什么**：不追加 `npx jest`（全量）。契约测试 + 域单测（`src/stratix-gateway/mcp/__tests__`，
按改动面列）够了；全量由父会话收割门禁承担。

**权威锚点**：`docs/MCP-SPEC.md` §4.3 Step 5「测试（最低要求）」表末行（v1.113 起明文）。

### 3.2 非 MCP 面

**零变化。** 不命中 §3.1 触发判据的任务，验收命令与写范围一字不动——
本表不扩散、不加冗余全量跑。

## 4. 后续派单如何引用

父会话（副驾）写 brief 时三步：

1. 拿拟定的 allowedPaths 对照 §3.1 触发判据；
2. 命中 ⇒ 验证命令追加 + allowedPaths 并入 `tests/contract` + 交付须知写那一句；
3. 未命中 ⇒ 零动作。

brief 里可写一行指回本表（例：「验收预设：`docs/rubric/agent_acceptance_presets.md` §3.1」），
收割时对照有据。

**真机验证判据**（父会话另派一条 MCP 面小改任务时看三点）：
① brief 验证命令段含 `npx jest tests/contract/mcp-face.test.ts`；
② 合同 allowedPaths 含 `tests/contract`（派单入口没被拒）；
③ worker 战报里契约测试真跑且绿。

## 5. 边界（本表不做什么）

- **不是运行时强制**：引擎不会按本表自动追加验收命令。要自动，得在派单入口加一道
  「写范围 → 验收命令」的反推预检（与 v1.83 那道对称），那是代码改动，另立单。
- **只管验收命令与写范围的配套**：不改 G1–G5 门禁语义、不改 G2 事后裁决。
- **只列已出过事故的域**：MCP 面是第一节。别的域（REST 面 `tests/contract/rest-face.test.ts`、
  CLI 面 `tests/contract/cli-face.test.ts` 等）出事故或派单方判断有需要时再加行——
  加行格式照 §3.1（触发判据 / 验收命令 / 写范围配套 / 交付须知），别凭空加冗余。

## 6. 维护

新增受影响面域 ⇒ 在 §3 加一节（格式照 §3.1）；触发路径变了 ⇒ 改 §3.1 表
（只改表，不改 §1 事故实证）。改动随单走 `docs/rubric/**` 写范围。
