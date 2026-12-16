# 策略写面的 driver 鉴权入参：活跃身份可写 + 非活跃仍拒

任务：task_1797397222440_6（SPEC：mission_1797391352772_8）　执行：试墨（minimax）　日期：2026-12-16

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797397222440_6/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797397222440_6
```

## 0. 结论（三句）

1. **缺口属实**（真机证据齐）：`stratix_dispatch_policy_get` / `stratix_dispatch_policy_set` **没有 driver 入参**，身份只能取端点缺省（公共端点 `external:mcp`）；真机上 `wsp_sandbox` 的活跃 driver 是 `external:xunji` ⇒ 父会话（编排者本人）**连读带写**都被 `driver_not_active` 挡死，`dispatch-policy.json` 的 `pools` 至今是 `{}`。
2. **已补**：两件工具各加**一个可选 `driver` 入参**，身份取「**driver 入参 → 端点缺省**」，形状与 `stratix_task_cancel` **同一把尺**（同一份形状校验 `normalizeTaskDriver`、同一个判定函数 `authorizeDriver`、同一枚错误码 `driver_not_active`）；**守卫一字未松** —— 非活跃身份照样拒（不可重试），预览与落盘都要过。
3. **SPEC 有一处考据不实**（如实记录，未据此改代码）：`stratix_worker_profile_set` **根本没有 driver 守门**（文件头自认「不做 per-tool 的 driver 守门」）⇒ 它从来不会被 `driver_not_active` 拒；它当时的真实卡点是 `unknown_pool`（策略 `pools` 为空 ⇒ 任何池名都对不上），是**策略面被拒的下游后果**，本单修好策略面即解（详见 §1、§7）。

## 1. 考据对照表（SPEC 说的 / 代码事实 / 出处）

| SPEC 说的 | 代码事实 | 出处 |
| --- | --- | --- |
| 策略两件「无 driver 鉴权入参」 | **属实**：`inputSchema` 只有 `policy / reason / confirm`，身份写死取端点缺省 `host.defaultDriver ?? DEFAULT_EXTERNAL_TASK_DRIVER`（= `external:mcp`） | 改前 `src/stratix-gateway/mcp/tools/dispatch-policy.ts:40-43`、`:74`、`:112` |
| 缺省身份 `external:mcp` 被拒（driver_not_active） | **属实**：`authorizeDriver` → `host.drivers?.authorize(activeInstanceId, driver)` ⇒ 非活跃身份抛 `driver_not_active`（不可重试） | `src/stratix-gateway/mcp/tools/pull.ts:262-272`（判定只有这一份） |
| 活跃 driver 是 `external:xunji` | **属实**（真机）：`drivers.json` 里 `wsp_sandbox` → `external:xunji`，接管时刻 2026-12-15 16:10（UTC+8） | `/home/hotjp/Work/stratix-autopilot-data/drivers.json` |
| `dispatch-policy.json` 的 pools 至今为空 | **属实**（真机）：`"pools": {}`、`"weights": {}`、`"priority": {"default": []}` | `/home/hotjp/Work/stratix-autopilot-data/dispatch-policy.json` |
| `stratix_worker_profile_set` 同样「鉴权被拒（driver_not_active）」 | **不属实**：该工具**没有 driver 守门**（文件头第 13 行明写「不做 per-tool 的 driver 守门」）⇒ 它**从来不会被** `driver_not_active` 拒；它当时的真实卡点是 `unknown_pool`（`patch.pool` 必须逐字命中策略 `pools` 的键名，而 `pools` 为空 ⇒ 任何池名都对不上）—— 属策略面被拒的**下游后果** | `src/stratix-gateway/mcp/tools/capability.ts:13`、`:104-112`、`:375` |
| 先读清单第 2 条「`src/stratix-gateway/mcp/worker.ts` —— worker_profile_set 的写面与鉴权」 | **定位有偏**：`mcp/worker.ts` 是 **worker 视图**的装配（白名单九件，**不含** worker_profile_set）；worker_profile_set 的实现落在 `mcp/tools/capability.ts` | `src/stratix-gateway/mcp/worker.ts:38-56`（白名单） |
| 参照形状：`stratix_task_cancel` 已支持 driver 入参 | **属实**：`driver` 是可选字符串入参，缺省取端点身份，过 `normalizeTaskDriver` + `host.drivers?.authorize` ⇒ `driver_not_active` | `src/stratix-gateway/mcp/tools/task.ts:2601` 起（`driver` 入参 / 归一 / 鉴权三段） |

## 2. 事故证据（真机，2026-12-16 读）

```text
$ cat /home/hotjp/Work/stratix-autopilot-data/drivers.json
{ "version": 1,
  "drivers": [
    { "instanceId": "wsp_sandbox", "driver": "external:xunji", "updatedAt": 1797322238850 },
    { "instanceId": "wsp_demo",    "driver": "external:xunji", "updatedAt": 1797206234875 } ] }

$ head -8 /home/hotjp/Work/stratix-autopilot-data/dispatch-policy.json
{ "version": 1,
  "pools": {},
  "priority": { "default": [], "byKind": {} },
  "reserve": {}, ...

$ cat /home/hotjp/Work/stratix-autopilot-data/dispatch-policy-audit.jsonl
{"at":1797188307739,"actor":"external:mcp","reason":"owner 加速令 2026-12-12 20:53：并行 3-4 车道清板；47 号新能力首次实战",
 "diff":[{"path":"missionWip","kind":"added","after":{"limit":4}}]}
```

**时间线（把事故讲成一串因果）**：

| 时刻（UTC+8） | 事实 | 出处 |
| --- | --- | --- |
| 2026-12-14 02:58 | 最后一次成功的策略写入，`actor=external:mcp`（当时 `external:mcp` 就是活跃 driver，守卫放行） | `dispatch-policy-audit.jsonl`（`at=1797188307739`） |
| 2026-12-15 16:10 | `external:xunji` 显式接管 `wsp_sandbox`（`stratix_driver_claim`）⇒ 公共端点缺省身份 `external:mcp` **失权** | `drivers.json`（`updatedAt=1797322238850`） |
| 2026-12-15 16:10 之后 | 父会话在公共端点调 `stratix_dispatch_policy_get` / `_set` ⇒ 一律 `driver_not_active` ⇒ 策略面**只读不写**，`pools` 至今为空 | `dispatch-policy.json`（`"pools": {}`）＋ 守卫代码 `pull.ts:262` |
| 2026-12-16 13:00 | 本单派工（`task_1797397222440_6`，`driver=external:xunji`、`instanceId=wsp_sandbox`） | `atlas-copilot-audit.jsonl` |

**根因一句话**：端点缺省身份是**端点属性**，不是**调用方属性** —— 公共端点被外部 agent（父会话）复用时，拿到的却是 `external:mcp` 这个已经失权的身份；写面没有「我以谁的身份行使」这个入参，父会话就**没有任何合法姿势**可以配置池。

## 3. 修复（改了什么）

### 3.1 代码（唯一改动文件：`src/stratix-gateway/mcp/tools/dispatch-policy.ts`）

**改前**（HEAD）：

```ts
/** 调用方身份：这两个工具没有 driver 入参，取当前 MCP 端点的缺省身份（公共端点 external:mcp，副驾端点 ui-copilot）。 */
function callerDriver(host: McpHost): string {
  return host.defaultDriver ?? DEFAULT_EXTERNAL_TASK_DRIVER;
}
// 读面：authorizeDriver(host, callerDriver(host));
// 写面：authorizeDriver(host, callerDriver(host)); …… actor: callerDriver(host),
```

**改后**：

```ts
/**
 * 调用方身份（@since task_1797397222440_6）：**入参 driver 优先**，缺省取当前 MCP 端点的缺省身份
 * （公共端点 external:mcp，副驾端点 ui-copilot）。
 * 形状照 stratix_task_cancel（同一把尺）：driver 入参 → 端点缺省 → 内置缺省 external:mcp。
 */
function resolveCallerDriver(args: Readonly<Record<string, unknown>>, host: McpHost): string {
  const explicit = args.driver;
  const raw = explicit === undefined || explicit === null
    ? (host.defaultDriver ?? DEFAULT_EXTERNAL_TASK_DRIVER)
    : explicit;
  if (typeof raw !== 'string') {
    throw new McpToolError('invalid_arguments', '参数 driver 必须是字符串');
  }
  const driver = normalizeTaskDriver(raw);
  if (!driver) {
    throw new McpToolError('invalid_arguments', 'driver 不能含空白与控制字符，且最长 100 字');
  }
  return driver;
}
```

写面（`stratix_dispatch_policy_set`）：

```ts
const driver = resolveCallerDriver(args, host);
authorizeDriver(host, driver);          // 守卫一字未改：同一个 authorizeDriver、同一枚 driver_not_active
const meta = { actor: driver, reason: requireString(args, 'reason') };  // 审计留痕记的是**过鉴权的那个身份**
```

读面（`stratix_dispatch_policy_get`）：同样 `authorizeDriver(host, resolveCallerDriver(args, host))`。

**入参形状**（两件工具同款，`inputSchema` 各加一个**可选**属性，`additionalProperties: false` 不变）：

```ts
driver: {
  type: 'string', minLength: 1, maxLength: MAX_TASK_DRIVER_LENGTH,
  description: '项目活跃驱动者标识；缺省使用当前 MCP 端点身份（公共端点 external:mcp，副驾端点 ui-copilot）。',
},
```

### 3.2 身份解析口径（一条表，三处来源）

| 来源 | 优先级 | 形状校验 | 典型场景 |
| --- | --- | --- | --- |
| 入参 `driver` | 1（最高） | `normalizeTaskDriver`（trim 后 1..100 码点、不含空白与控制字符）；不合规 ⇒ `invalid_arguments`，**不静默回落** | 父会话以 `external:xunji` 身份行使 |
| 端点缺省 `host.defaultDriver` | 2 | 同上 | 副驾端点 `ui-copilot` |
| 内置缺省 `DEFAULT_EXTERNAL_TASK_DRIVER` | 3（兜底） | 同上 | 公共端点 `external:mcp` |

守卫仍是**同一把尺**：`authorizeDriver`（`pull.ts:262`）—— 非活跃身份 ⇒ `driver_not_active`（不可重试）；**没有新增错误码、没有放宽任何判定**。

### 3.3 修复前后对照（同一台真机状态：端点缺省 `external:mcp`、活跃 driver `external:xunji`、实例 `wsp_sandbox`）

| 调用 | 改前 | 改后 |
| --- | --- | --- |
| `dispatch_policy_get {}` | ❌ `driver_not_active`（读不到策略，连「有哪些池」都看不了） | ❌ `driver_not_active`（**守卫不变**） |
| `dispatch_policy_get { driver: "external:xunji" }` | ❌ 无此入参 ⇒ schema 门拒（`additionalProperties:false` ⇒ `invalid_arguments`） | ✅ 读到策略（`source=file/default`） |
| `dispatch_policy_set {policy, reason}` | ❌ `driver_not_active` | ❌ `driver_not_active`（**守卫不变**） |
| `dispatch_policy_set {policy, reason, confirm:true}` | ❌ `driver_not_active`（`pools` 因此一直是 `{}`） | ❌ `driver_not_active`（**守卫不变**） |
| `dispatch_policy_set {policy, reason, driver:"external:xunji"}` | ❌ 无此入参 ⇒ `invalid_arguments` | ✅ `policy_preview`（只回 diff，不落盘） |
| `dispatch_policy_set {policy, reason, confirm:true, driver:"external:xunji"}` | ❌ 无此入参 ⇒ `invalid_arguments` | ✅ `policy_applied`：策略落盘 + 审计行 `actor=external:xunji`（**留痕**） |
| `dispatch_policy_set {…, driver:"external:other-agent"}` | ❌ 无此入参 ⇒ `invalid_arguments` | ❌ `driver_not_active`（非活跃身份仍拒，不可重试） |
| `dispatch_policy_set {…, driver:"two words"}` | ❌ 无此入参 ⇒ `invalid_arguments` | ❌ `invalid_arguments`（形状门在鉴权之前，**不静默回落成端点身份**） |
| 不给 `driver`、端点缺省身份恰是活跃 driver（内置副驾 `ui-copilot`） | ✅ 放行，审计 `actor=ui-copilot` | ✅ **逐字不变**（回归钉子） |

**父会话怎么用**：`stratix_dispatch_policy_set { policy, reason, confirm: true, driver: "external:xunji" }`（预览那次也带同一个 `driver`）⇒ 策略可写、审计行的 actor 就是 `external:xunji`。

## 4. 守卫清单

### 4.1 本单新增：`src/stratix-gateway/mcp/__tests__/dispatch-policy-driver-auth.test.ts`（7 例，真 server + 真落盘 + 真驱动者服务）

| # | 用例 | 钉住什么 |
| --- | --- | --- |
| 1 | **守卫例一**：活跃 driver 带自己的身份写入成功**并留痕** | 策略文件落盘 = 发过去那份；审计行 `actor=external:xunji`（**不是**端点缺省身份） |
| 2 | **守卫例二**：缺省 `external:mcp` 仍拒 | `driver_not_active` + 不可重试；策略文件与审计账本**都不出现**；驱动者注册表不被改（不隐式接管） |
| 3 | 显式给了别的（非活跃）身份同样拒 | 守卫认的是**身份**，不是「有没有带 driver 入参」 |
| 4 | 预览也要过守卫 | 活跃身份看得见 diff（不落盘）；非活跃身份连 diff 都看不到 |
| 5 | 形状门在鉴权之前 | `two words` / 全空白 / 非字符串 / 超长 ⇒ `invalid_arguments`，**不静默回落**成端点身份、不落盘 |
| 6 | **回归钉子**：不给 `driver` 时行为与改前逐字不变 | 端点缺省身份恰是活跃 driver 时照旧放行，`actor` 仍记端点身份 |
| 7 | 身份对了才谈内容 | 策略不合规仍报 `dispatch_policy_invalid`，文件不动 |

### 4.2 既有守卫：**一字未删、未弱化**

`src/stratix-gateway/mcp/__tests__/dispatch-policy.test.ts`（A2-2 活跃 driver 判定，16 例）**原样通过** —— 其中 5 条正是「非活跃身份仍拒」的断言（读 / 预览 / 落盘三面 + 副驾降级 + 形状门在前）。

## 5. 自验（真实输出）

```text
$ npm run typecheck          # exit=0（tsc --noEmit 0 错）
$ npm run typecheck:tests    # exit=0（tsc -p tsconfig.test.json --noEmit 0 错）

$ npx jest src/stratix-gateway/mcp/__tests__ --testPathPattern="dispatch-policy|worker" --maxWorkers=1
Test Suites: 70 passed, 70 total
Tests:       1212 passed, 1212 total

$ npx jest src/stratix-gateway/mcp/__tests__/dispatch-policy-driver-auth.test.ts --maxWorkers=1
Test Suites: 1 passed, 1 total
Tests:       7 passed, 7 total

$ npx jest src/stratix-gateway/mcp/__tests__/dispatch-policy.test.ts --maxWorkers=1   # 既有守卫套件
Test Suites: 1 passed, 1 total
Tests:       16 passed, 16 total

$ npx eslint --cache --max-warnings 200 src/stratix-gateway/mcp/tools/dispatch-policy.ts \
    src/stratix-gateway/mcp/__tests__/dispatch-policy-driver-auth.test.ts
✖ 1 problem (0 errors, 1 warning)   # warning = __tests__ 在 eslint 忽略名单里（既有约定），0 error
```

## 6. 边界遵守（逐条自查）

- ✅ **只写 3 个文件**（零越界）：`src/stratix-gateway/mcp/tools/dispatch-policy.ts`（改）、
  `src/stratix-gateway/mcp/__tests__/dispatch-policy-driver-auth.test.ts`（新）、
  `reports/weak-model/dispatch-policy-driver-auth-20261216.md`（新，本报告）。
- ✅ **不 push / 不开 PR / 不 merge / 不写主检出**：改动只在本 worktree（分支 `stratix/task_1797397222440_6`），未提交、未推送。
- ✅ **门禁不放宽**：既有 A2-2 守卫断言一字未改且全绿；没有新增错误码、没有旁路 `authorizeDriver`、没有把 `driver_not_active` 降级成可重试。
- ✅ **不造数据**：本单**没有替父会话写策略**（`dispatch-policy.json` 的 `pools` 仍是 `{}` —— 那是父会话的运营动作，本单只把门打开）。
- ✅ **术语按 docs/UBIQUITOUS-LANGUAGE.md**：活跃 driver / driver_not_active / 调度策略写面 / 缺省身份 / 审计账本。

## 7. 没做的事 & 留给父会话（诚实清单）

1. **没改 `stratix_worker_profile_set`**（`mcp/tools/capability.ts`）。理由两条：
   ① **考据**：它没有 driver 守门（`capability.ts:13` 自认），从来不会被 `driver_not_active` 拒；事故里它的卡点是 `unknown_pool`（`pools` 为空），策略面能写之后它照原样可用 —— 本单修好上游即解，不必为它改代码；
   ② **写范围**：SPEC 的「先读」把 worker_profile_set 定位在 `mcp/worker.ts`（实为 worker 视图装配，实现在 `mcp/tools/capability.ts`），本单写范围是**策略写面**；动它属于越界风险。
   **建议另开一单**（是**收紧**，不是本单的必办项）：给 `stratix_worker_profile_set` 补同一把尺的 `driver` 守门 + 审计 actor，让「谁能改画像」也落到活跃 driver 身上。
2. **没改 `docs/MCP-SPEC.md`**（§2.26 / §2.27 的工具契约与 §5.5 版本行）：写范围外，且本仓惯例是文档随下一轮切片统一补。**待补**：两件工具的入参各新增一个可选 `driver`（缺省取端点缺省身份）、错误码表不变（`driver_not_active` 已在表内）。
3. **没跑全量 jest**：自验口径只要求定向套件（已跑，70 套 1212 例全绿）；全量由门禁/G2 跑。
4. **没替父会话写策略**：`m4new` 池的 `pools` 定义与 `stratix_worker_profile_set` 的池归属，都是父会话带 `driver: "external:xunji"` 的运营动作。

## 8. 交付物清单

| 文件 | 动作 | 说明 |
| --- | --- | --- |
| `src/stratix-gateway/mcp/tools/dispatch-policy.ts` | 改 | 两件工具加可选 `driver` 入参；身份取「入参 → 端点缺省」；守卫与错误码不变；审计 actor = 过鉴权的身份 |
| `src/stratix-gateway/mcp/__tests__/dispatch-policy-driver-auth.test.ts` | 新 | 7 例守卫（活跃可写 + 留痕 / 缺省仍拒 / 形状门 / 回归钉子） |
| `reports/weak-model/dispatch-policy-driver-auth-20261216.md` | 新 | 本报告（证据 + 前后对照 + 考据 + 自验输出） |
