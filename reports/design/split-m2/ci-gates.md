# 拆仓 M2 准备② · 五面 CI 门（ci-gates）

> 任务：`task_1797648876305_27`（分支 `stratix/task_1797648876305_27`，基线 `3fa97423`）
> 上游：① `reports/design/split-m2/build-face.md`（构建面结论）、
> 矩阵口径 `reports/design/repo-split/PLAN.md` §客户端—服务端版本兼容矩阵、
> `reports/design/repo-split/M1a-report.md`（`@stratix/contracts` 抽取面）

## 结论

五面（CLI / MCP / REST / SQLite-schema / world-sync）的**契约形状**各有一件最小契约测试，
落在 `tests/contract/`，文件名钉死为 `cli-face.test.ts` / `mcp-face.test.ts` / `rest-face.test.ts` /
`sqlite-schema-face.test.ts` / `world-sync-face.test.ts`。CI 里多一个 `contract` job，
命令 `npx jest tests/contract --runInBand`，本地逐字可复现（见文末「本地复现」）。

**只钉形状，不钉行为**：工具/命令/端点/表的行为语义由各域既有测试负责；本门只回答
「**入口还在不在、清单变了没有、版本口径还对不对**」这三个拆仓前必须先冻结的问题。

---

## 五面清单

### ① CLI 面

- **被测入口**：`scripts/stratix-cli.mjs`（薄 CLI 主入口）、`bin/stratix-mcp.js` +
  `src/stratix-gateway/mcp/bin/stratix-mcp.ts`（stdio MCP bin）、`scripts/stratix-ledger.mjs`、
  `scripts/stratix-usage.mjs`。
- **契约点**：
  1. 上述入口文件全部在位；
  2. 顶层命令面 = 9 项（`ready` / `claim` / `heartbeat` / `complete` / `fail` / `task` /
     `status` / `merge-train` / `doctor`），**逐项逐序**等于清单；
  3. `task` 子命令面 = 3 项（`list` / `show` / `reset`）；
  4. 失败原因码封闭 5 项（`spec_unclear` / `cannot_reproduce` / `out_of_scope_blocked` /
     `environment` / `other`）；
  5. 入口**真能起来**：`--help` 退出码 0 且列出全部顶层命令（不只验文件在位）；
  6. **版本协商矩阵（MCP 层）**：CLI 握手用的 `PROTOCOL_VERSION` 与 MCP 面
     `MCP_PROTOCOL_VERSION` 同一口径（`2024-11-05`）—— CLI 与 server 分仓后，
     握手版本对不上是最隐蔽的一种断链；
  7. **CLI 调用的 MCP 工具在注册表在册**（CLI 实际调用 8 个工具：`stratix_task_claim` /
     `stratix_task_heartbeat` / `stratix_task_complete` / `stratix_task_fail` /
     `stratix_task_list` / `stratix_task_status` / `stratix_task_cancel` /
     `stratix_driver_status`）；
  8. CLI 默认 MCP 端点路径 = `/mcp`（与 gateway 挂载点同口径，见 ③ 的交叉断言）。
- **why 读源码文本而不 import**：`scripts/*.mjs` 是 ESM，jest 的 `moduleFileExtensions` 不含
  `mjs`、ts-jest 的 transform 也不吃 `.mjs` ⇒ 只能读文本钉形状，再用子进程跑 `--help`
  证明入口真能起来。

**本地复现**

```console
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" npx jest tests/contract/cli-face.test.ts --runInBand --silent
PASS tests/contract/cli-face.test.ts
  CLI 面契约
    ✓ 入口文件在位 (2 ms)
    ✓ 顶层命令面与契约清单一致
    ✓ task 子命令面与契约清单一致 (1 ms)
    ✓ 失败原因码词表在位（封闭 5 项）
    ✓ 入口真能起来：--help 退出码 0 且列出全部顶层命令 (100 ms)
    ✓ 握手用的 MCP 协议版本与 MCP 面同一口径 (1 ms)
    ✓ CLI 调用的 MCP 工具在注册表里在册 (1 ms)
    ✓ 默认 MCP 端点路径是 /mcp（与 gateway 挂载点同口径）

Test Suites: 1 passed, 1 total
Tests:       8 passed, 8 total
```

### ② MCP 面

- **被测入口**：`src/stratix-gateway/mcp/server.ts`、`registry.ts`、`worker.ts`（stdio 视图）、
  `copilot.ts`（Atlas 副驾视图）、`transport/http.ts`、`transport/stdio.ts`、
  `mcp/bin/stratix-mcp.ts`、`bin/stratix-mcp.js`。
- **契约点**：
  1. 上述入口文件全部在位；
  2. **注册表形状**：工具名唯一、集合与工具清单一致、**两次构建同序**（`tools/list` 顺序是
     客户端提示词缓存的一部分，抖动即掉缓存）；
  3. **发现口唯一**：`tools/list` 的返回面 == 注册表（不许有「注册了但发现不了」的工具）；
  4. **握手面**：`initialize` 回固定 `protocolVersion` + `serverInfo.name/version` +
     `capabilities.tools.listChanged=false`；
  5. JSON-RPC 五个标准错误码齐全（`-32700/-32600/-32601/-32602/-32603`）；
  6. **视图面各自封闭**：worker 视图（stdio 白名单 10 项）与副驾视图（Atlas 副驾白名单）
     的工具面**恰等于**各自白名单，白名单里的每个名字都必须在册；
  7. **版本协商矩阵（MCP 层）**：实现的握手版本与规范文档（`docs/AGENT-COMPAT.md`）
     声明的「当前握手固定 `2024-11-05`」一致。
- **为什么不钉工具件数**：仓里已有 4 处件数钉子（registry / transport / bearer-auth /
  character-edit）会随加工具变陈旧。本门钉的是**不变量**（注册表 == `tools/list` == 清单集合），
  件数是这条不变量的推论，不是独立钉子。

**本地复现**

```console
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" npx jest tests/contract/mcp-face.test.ts --runInBand --silent
PASS tests/contract/mcp-face.test.ts
  MCP 面契约
    ✓ 入口文件在位 (2 ms)
    ✓ 注册表形状：工具名唯一、与清单同集、构建确定 (13 ms)
    ✓ 发现口唯一：tools/list 的返回面 == 注册表 (9 ms)
    ✓ 握手面：initialize 回固定协议版本与 serverInfo (5 ms)
    ✓ JSON-RPC 错误码齐全（五个标准码）
    ✓ worker 视图：白名单在册且工具面恰为白名单 (1 ms)
    ✓ 副驾视图：白名单在册且工具面恰为白名单 (2 ms)
    ✓ 版本协商矩阵（MCP 层）：实现与规范文档声明的握手版本一致

Test Suites: 1 passed, 1 total
Tests:       8 passed, 8 total
```

### ③ REST 面

- **被测入口**：`src/stratix-gateway/index.ts`（组合根 / 端点挂载面）、
  `src/stratix-gateway/service/health-routes.ts`（活体健康路由）。
- **契约点**：
  1. 上述入口文件全部在位；
  2. **关键端点清单在位**（25 条）：`/mcp`、`/mcp/copilot`（两个 MCP 挂载点）+
     `/api/lra`、`/api/tasks`、`/api/agents`、`/api/agents/orchestration`、`/api/skills`、
     `/api/atlas`、`/api/storage`、`/api/needs-you`、`/api/team-plans`、`/api/team-previews`、
     `/api/drivers`、`/api/rate-limit`、`/api/copilot-events`、`/api/escalation-chain`、
     `/api/stratix/agent`、`/api/stratix/command`、`/api/stratix/config/agent`、
     `/api/stratix/config/template`、`/api/stratix/texture`、`/api/stratix/openclaw`、
     `/api/agent` + 静态面 `/textures` + 发布核实面 `/health`；
  3. **版本协商矩阵（REST 层）**：**当前无 URL 版本** —— 任何 `/api/vN` 形态的挂载点都不许出现
     （矩阵口径：破坏性变更另立 `/api/v2`，旧面至少保留一个 server 大版本 ⇒ 「还没立」是现状契约）；
  4. **交叉断言**：CLI 默认 MCP 端点路径（`/mcp`）必须落在 gateway 的挂载面里
     （CLI 面与 REST 面同口径）；
  5. **健康端点响应信封形状固定**：`GET /api/health` ⇒ 200，字段集合恰为
     `{status, booted, version, commit, timestamp}`；取值器缺席时如实回 `unknown` / `null`
     （不编数）；注入口齐全时回填 `version` / `commit`。
- **why 不 import `index.ts`**：它末尾有
  `if (process.env.STANDALONE_MODE === 'true' || !module.parent)` 的自启动闸 ——
  jest 里 import 会**真的起一个 gateway 进程**。端点面改静态读源码钉，
  健康响应则直接 import 那条独立的路由工厂实测。

**本地复现**

```console
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" npx jest tests/contract/rest-face.test.ts --runInBand --silent
PASS tests/contract/rest-face.test.ts
  REST 面契约
    ✓ 入口文件在位 (1 ms)
    ✓ 关键端点清单在位
    ✓ 版本协商矩阵（REST 层）：当前无 URL 版本
    ✓ CLI 默认 MCP 端点路径在 gateway 的挂载面里
    ✓ 健康端点响应信封形状固定 (16 ms)
    ✓ 健康端点在注入口齐全时回填运行身份 (2 ms)

Test Suites: 1 passed, 1 total
Tests:       6 passed, 6 total
```

### ④ SQLite schema 面

- **被测入口**：`src/stratix-database/schema-version.ts`（版本事实源 leaf）、
  `src/stratix-database/StratixDatabase.ts`（库门面）、`src/stratix-database/sqlite-adapter.ts`
  （sql.js 适配层）。
- **契约点**：
  1. 上述入口文件全部在位；
  2. **版本 leaf 零依赖**：不含 `import` / `require` —— `scripts/sac-doctor.mjs` 与
     `scripts/stratix-ledger.mjs` 直接 import 它，依赖一旦引入这条路径就废；
  3. **schema 版本是单一事实源**：全仓（`src/` + `scripts/`）只有一处
     `TARGET_SCHEMA_VERSION = <数字>` 定义，且必须落在那个 leaf 上；
  4. **三方同源**：库门面 / doctor / ledger 三方都指向那一个 leaf；
  5. **新库口径**：临时目录里起一个新库 ⇒ `MAX(schema_version.version) == TARGET_SCHEMA_VERSION`、
     **21 张核心表**在位（`schema_version` / `tasks` / `sessions` / `session_events` /
     `session_external_refs` / `agents` / `agent_messages` / `agent_health_events` /
     `custom_agents` / `characters` / `character_tasks` / `character_id_map` / `unit_positions` /
     `task_timeline` / `task_flow` / `templates` / `programs` / `pipelines` / `projects` /
     `context_archives` / `command_logs`）、**重复初始化幂等**（表集合与版本都不许变）。
- **为什么不钉版本号本身**：版本号会随迁移长。契约要钉的是「**版本与表由同一个事实源说了算**」，
  不是那个数字；数字钉死就等于每次迁移都要改契约。

**本地复现**

```console
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" npx jest tests/contract/sqlite-schema-face.test.ts --runInBand --silent
PASS tests/contract/sqlite-schema-face.test.ts
  SQLite schema 面契约
    ✓ 入口文件在位 (1 ms)
    ✓ 版本 leaf 是零依赖模块（scripts/*.mjs 直接 import 它）
    ✓ schema 版本是单一事实源：全仓只有一处定义 (88 ms)
    ✓ 门面 / doctor / ledger 三方同源（都指向那一个 leaf） (1 ms)
    ✓ 新库初始化后：版本 == 事实源、核心表在位、重复初始化幂等 (274 ms)

Test Suites: 1 passed, 1 total
Tests:       5 passed, 5 total
```

### ⑤ world-sync 面

- **被测入口**：`packages/contracts/src/world-sync/protocol.ts`（**协议事实源**）、
  `src/stratix-gateway/api/websocket/world-sync/protocol.ts`（gateway 侧 shim）、
  `.../session.ts`（单连接会话）、`.../endpoint.ts`（端点）。
- **契约点**：
  1. 上述入口文件全部在位；
  2. **契约包是唯一事实源**：gateway 侧 shim 与契约包**逐项同值**（协议版本 / 最低版本 /
     路径 / 起始 seq / ack 超时 / 消息型词表 / 错误码词表）—— shim 只是再导出，不许各写一份；
  3. **版本协商矩阵（world-sync 层）**：`MIN(1) ≤ v ≤ CURRENT(3)` 逐值判定
     （0 与 4+ 一律不受支持；矩阵口径：高于 server 当前版 ⇒ 越界，不静默降级）；
  4. **封闭词表**：消息型 7 项、错误码 6 项，各项不重复；`unsupported_version` 在错误码词表内；
  5. **文档—实现一致**：`docs/WORLD-SYNC.md` §2.1 消息表与 §6 错误码表**逐项在册**，
     §7.3 声明的「当前版本：3」「MIN 仍是 1」与实现一致；
  6. **会话级版本裁决**：越界 hello ⇒ `error{code:'unsupported_version'}` + **关闭码 1002**；
     区间内 hello（MIN 与 CURRENT 都验）⇒ 注册成功 + 立刻回一份 `snapshot`。
- **为什么契约包是事实源**：M1-a 已把 world-sync 协议抽到 `@stratix/contracts`，
  gateway 侧只剩一行 shim。这条「逐项同值」的断言就是拆仓前最后一根保险丝。

**本地复现**

```console
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" npx jest tests/contract/world-sync-face.test.ts --runInBand --silent
PASS tests/contract/world-sync-face.test.ts
  world-sync 面契约
    ✓ 入口文件在位 (2 ms)
    ✓ 契约包是唯一事实源：gateway 侧 shim 与契约包逐项同值 (1 ms)
    ✓ 版本协商矩阵：MIN ≤ v ≤ CURRENT 逐值判定（越界即不受支持） (1 ms)
    ✓ 封闭词表：消息型 7 项、错误码 6 项
    ✓ 规范文档逐项在册（消息表 / 错误码表） (1 ms)
    ✓ 规范文档声明的当前版本与实现一致 (1 ms)
    ✓ 越界 hello：回 unsupported_version 并以 1002 关闭（不静默降级）
    ✓ 区间内的 hello：注册并立刻回一份 snapshot（MIN 与 CURRENT 都认） (1 ms)

Test Suites: 1 passed, 1 total
Tests:       8 passed, 8 total
```

---

## CI 门

`.github/workflows/ci.yml` 新增**独立 job** `contract`（不动既有 `verify` job）：

```yaml
  contract:
    runs-on: ubuntu-24.04
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 23.11.1
          cache: npm
      - run: npm ci
      - run: npx jest tests/contract --runInBand
```

### 为什么是独立 job，而不是 `verify` 里加一步

1. **反馈时延**：契约面只依赖源码（不依赖 `build` / `build:electron` / `smoke:production`）。
   塞进 `verify` 就排在重步骤后面 —— 契约破了要等十几分钟才看到红；独立 job 与 `verify`
   **并行**，分钟级出结果。
2. **状态检查粒度**：独立 job 是一个可单独挂进分支保护的状态检查。拆仓后 server 仓与
   world 仓各带一份同名 job —— 跨仓契约面值得单独一个门，而不是埋在综合门里看不见。
3. **拆仓可移植**：这条命令与工作流其余部分零耦合（不依赖 build 产物、不依赖 electron），
   搬到新仓照抄即用 —— 契合 PLAN 阶段 0「先生成跨仓契约测试并在原仓跑通」的次序。
4. **代价可控**：多一次 `npm ci` + 一个 runner，且与 `verify` 并行 ⇒ 不占 `verify` 的
   20 分钟预算；总墙钟时间几乎不变。

### 门命令的一个已知副作用（如实记）

`npx jest tests/contract --runInBand` 的路径模式是**子串正则**，`tests/contracts` 含
`tests/contract` ⇒ 它会**顺带收编** `packages/contracts/tests/contracts.test.ts`
（`@stratix/contracts` 冒烟面，10 例）。这是无害的顺带命中（该套件本就与契约面同源），
但读 CI 输出时要知道「6 套件」里有一个不是五面之一。

---

## 本地复现（CI job 的命令逐字跑）

```console
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" npx jest tests/contract --runInBand --silent
PASS tests/contract/cli-face.test.ts
PASS tests/contract/mcp-face.test.ts
PASS tests/contract/rest-face.test.ts
PASS tests/contract/sqlite-schema-face.test.ts
PASS tests/contract/world-sync-face.test.ts
PASS packages/contracts/tests/contracts.test.ts

Test Suites: 6 passed, 6 total
Tests:       46 passed, 46 total
Snapshots:   0 total
Time:        5.622 s
```

五面合计 **35 例**（8 + 8 + 6 + 5 + 8）；第 6 个套件是上面说的顺带命中（10 例）。

---

## 已知缺口（本门**不**钉的部分，以及为什么）

| 缺口 | 出处 | 本门为什么不钉 |
|---|---|---|
| `negotiatedProtocol` 能力裁剪（协商成功后按版本裁剪下游消息） | `reports/design/repo-split/PLAN.md`（阶段 0 待办） | 尚未实现 ⇒ 钉了就是钉一个不存在的契约 |
| `scripts/check-version-parity.mjs`（版本一致性脚本门） | `docs/repo-split/version-matrix.md` §4.4 | 脚本尚不存在 ⇒ 契约测试不能依赖一个不存在的脚本 |
| REST 健康响应带 `apiVersion=1` / `serverVersion` / `contractsVersion` | M0 项（矩阵 REST 行） | 尚未落地 ⇒ 本门钉的是**现状信封**；M0 落地时必须同步改 `rest-face.test.ts` 的字段集合断言（门会红 —— 那正是门该干的事） |
| CLI 横幅文案「10 命令」 | `scripts/stratix-cli.mjs` 的 `USAGE` | 横幅数与分派面（9 个顶层 case）本来就不一致 ⇒ 钉**分派面**，不钉文案 |
| MCP 工具件数 76 | 既有 4 处件数钉子已会陈旧 | 钉不变量（注册表 == `tools/list` == 清单集合），件数是推论 |
| SQLite 全量表清单（46 张） | 随迁移增删 | 只钉 21 张核心表 + 「版本 == 事实源」；全量表集合钉死会变成陈旧钉子 |
| `src/app/**`、`src/hud/**` 等他单写域 | 派单禁区 | 未触碰 |
