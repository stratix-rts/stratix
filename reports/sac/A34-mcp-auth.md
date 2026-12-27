# A34 · MCP HTTP 端点可选 Bearer token 鉴权 交付报告

> 任务：给引擎 HTTP MCP 端点（POST /mcp）加可选 Bearer token 鉴权（P0 安全）。
> 分支 `sac/a34-mcp-auth`（基线 master 头 `ef3cf566`）；工作目录为本 worktree，未切分支未 push 未 merge。
> 改动：新增 `bearer-auth.ts` + `bearer-auth.test.ts`，改 `transport/http.ts`、组合根 `index.ts`、`docs/MCP-SPEC.md`（v1.45）；报告本文件。

## 结论

`/mcp` 与 `/mcp/copilot` 支持可选 Bearer token 门：**未配置 token = 门不存在**（端点行为与未鉴权时代逐字一致，既有快照与 OpenClaw 集成零改动）；**配置了 = 全部请求**（不限方法）须带 `Authorization: Bearer <token>`，缺 / 错 / 非 Bearer 形状一律 HTTP 401 + `WWW-Authenticate` + JSON-RPC error 帧（`-32000`，不回显凭据）。tools/list 默认**同样保护**（豁免须显式配，且只豁免单对象帧）；回环豁免开关缺省关。比对走 SHA-256 摘要 + `timingSafeEqual`。新增用例 25 条全绿；定向 jest 111/111；全量 **10784 通过 / 19 skip / 0 失败**；五条门禁真实跑全绿。

## 交付了什么

### 1. 鉴权门模块（`src/stratix-gateway/mcp/transport/bearer-auth.ts`，新增）

| 件 | 语义 |
|---|---|
| `resolveMcpAuthToken` / `resolveMcpAuthConfig` | SecretRef 风格配置解析：显式入参优先 → 环境变量 `STRATIX_MCP_TOKEN` 后备 → 都无（或 trim 后空白）⇒ null = 不装门；开关/豁免名单按「显式 `??` 环境 `??` 保守缺省」收齐（`STRATIX_MCP_AUTH_ALLOW_LOOPBACK`：`1`/`true` 开；`STRATIX_MCP_AUTH_EXEMPT_METHODS`：逗号分隔、trim、去空白项、去重） |
| `createMcpBearerAuthGate` | express 中间件：① 带 Bearer 凭据 ⇒ 常数时间比对（SHA-256 摘要 + timingSafeEqual），对 ⇒ 放行，错 ⇒ 401（**回环也不豁免显式错凭据**）；② 没带凭据 + 回环豁免开 + 来源回环（`127.0.0.0/8` / `::1` / IPv4-mapped，只认 `req.socket.remoteAddress`）⇒ 放行；③ 方法豁免名单命中**单对象帧**（按帧 `method` 判；批量数组帧、畸形 body 不豁免；只在 token 校验已失败时才解析 body —— 带对凭据的请求零额外开销）；④ 都不中 ⇒ 401 |
| 401 形状 | HTTP 401 + `WWW-Authenticate: Bearer realm="stratix-mcp"` + JSON-RPC error 帧（`id: null`，code `-32000` = 实现自定义 server error 区段，**不进附录 A 业务码总表**）；`data.received_authorization` 只报 `missing` / `malformed` / `bearer` 三种**形状**，凭据原文不回显（被拒的凭据可能是贴错的真密钥） |
| `isLoopbackRemoteAddress` / `extractBearerCredential` | 纯函数导出（单测直钉）；scheme 大小写不敏感（RFC 7235），凭据原文不 trim（手滑空格 = 错凭据，hint 指路） |

### 2. 收帧层接线（`transport/http.ts`）

`createMcpHttpRouter(server, options?)`：第二参可选（`McpHttpRouterOptions.auth`），**缺省 = 与旧签名逐字一致**（既有 6 处调用点零改动）。配置了 token 时在 `raw()` 之后、协议分发之前 `router.use(gate)` —— 门对**全部方法**生效（没过门连 GET 的 405 都看不见，"全部 /mcp 请求"口径）。

### 3. 组合根注入（`index.ts`）

`GatewayServiceOptions` 新增三件：`mcpAuthToken`（SecretRef 风格显式注入口）、`mcpAuthAllowLoopback`、`mcpAuthExemptMethods`，各有环境变量后备。`startGatewayService` 启动时经 `resolveMcpAuthConfig` 读定一次（systemd `LoadCredential=` 凭据在 boot 早期已导入进程环境，自然生效；改 token 需重启）。**`/mcp` 与 `/mcp/copilot` 两个挂载点传同一份配置** —— 留一个不设防的兄弟端点等于门白装。未配置时传 `{}`，两个端点与此前逐字一致。

### 4. 测试（`__tests__/bearer-auth.test.ts`，新增 25 条）

按任务的验收清单四块全覆盖：
- **未配置行为不变（快照）**：initialize/tools/list（49 件）/未知工具 -32602/畸形 JSON -32700/GET 405 五路断言 + 空串/纯空白 token = 不装门；另有对照用例钉住"未配门时 §4.5 scope guard 行为不变"（`st_` 令牌照常回 `task_scope_violation` 信封而不是 401）。
- **配置了 token 三路**：对（200）/错（401）/缺（401），外加非 Bearer 形状（Basic / 光秃 Bearer → 401 `malformed`）、scheme 小写认、差一字符 401、GET 带 token 405 / 不带 401；401 的 WWW-Authenticate、帧形状（`-32000`、id null）、**不回显凭据** 都有断言。
- **回环豁免开关**：开 + 不带凭据放行 / 开 + 带错凭据仍 401 / 关 + 不带凭据 401；`isLoopbackRemoteAddress` 纯函数 13 形（含 `::ffff:127.0.0.1` 认、`::ffff:192.168.1.1` / `fe80::1` / 空 / 非字符串不认）。
- **tools/list 豁免**：配名单后 tools/list 单帧放行、别的方法 401、批量数组帧不豁免、畸形 body 不豁免；未配名单时 tools/list 401（默认保护）；名单是通用机制（豁免 ping 同理）。
- **配置解析**：显式 > 环境 > 无、trim、空白算没配、`0`/`TRUE`/显式入参覆盖环境等口径。

### 5. SPEC（`docs/MCP-SPEC.md` v1.44 → **v1.45**）

新增 **§4.6 端点鉴权（可选 Bearer token）**（配置矩阵 / 凭据来源 / 两个豁免开关 / 与 §4.5 scope guard 的关系 / 比较实现约束）；§4.4 三处同步：安全边界段补 v1.45 指针、"传输层错误信封"表加 401 行、硬约束 1 补"唯一例外是 401（资源门拦在帧读取之前，不是协议错误）"；§4.5 结尾补一句"端点门把裸 POST 再收一道"；目录加 §4.6 链接；§5.5 演进表加 v1.45 行（只加不删）。GETTING-STARTED 按任务说明不动。

## 设计读场记录（任务点名的三个先读项）

1. **`grep SecretRef` = 0 命中**（全仓 src/docs 均无）——"SecretRef" 在这个引擎里**没有既有实现**。改按任务括号里的真意"引擎既有配置怎么存敏感值就怎么接"落地：现场的敏感值惯例 = **进程环境**（`NOCO_JWT_SECRET` / `OPENAI_API_KEY`）+ **systemd `LoadCredential=` 凭据目录导入**（`service/credential-import.ts`：unit 属性只有路径、值不落明文、不落配置文件）+ 组合根**显式入参注入**（`GatewayServiceOptions` 的既有模式）。故 token 配置 = 显式入参优先 + `STRATIX_MCP_TOKEN` 环境变量后备，凭据值全程不进配置文件、不进日志。
2. **收帧层**（http.ts）：既有纪律"文案必须与真实触发条件一一对应""协议级失败一律 JSON-RPC 帧、状态码恒 200"。401 是刻意引入的**唯一**状态码例外 —— 资源门拦在帧被读取之前，不是协议失败；已在 §4.4 硬约束 1 写明例外口径，401 帧体仍是 JSON-RPC 信封（client 有可读形状）。
3. **组合根**：MCP 挂载在 `startGatewayService` 内（boot 之后、全局 body 解析器之前）；本改动在挂载点前 12 行解析配置，两个挂载点共用一份。

## 与任务的偏差与取舍

1. **SPEC 版本递增 v1.43 → v1.45**：任务写"v1.43 递增"，但现场基线已在 v1.44（W1 扇出闸占 v1.43、W4 program 占 v1.44 —— 与 memory「编号都占」同款撞车）。按"只加不删、从现场递增"取 **v1.45**。
2. **SecretRef 不存在**（见读场记录 1）：不发明新机制，按现场同族模式落地并如实记录。
3. **`/mcp/copilot` 同一把尺**：任务字面只点名 POST /mcp；副驾端点暴露同一批工具面（含 pull 结局三件），只护 `/mcp` 不护兄弟端点等于门白装。未配置时两端点零改动，开启是部署方显式选择（SPEC §4.6 写明）。
4. **回环豁免只豁"没带凭据"**：带了凭据（哪怕错）仍 401 —— 显式给错的凭据不该被豁免悄悄放行（豁免开着的部署里，401 也是客户端 bug 的有效信号）。任务只说"回环豁免开关"，语义取保守侧并写进 SPEC。
5. **tools/list 豁免只认单对象帧**：批量数组帧与畸形 body 不豁免 —— JSON-RPC 2.0 批量形态本就被协议层拒（-32600），豁免口子没必要为它开；畸形 body 看不清方法名就不开门。
6. **`-32000` 不进附录 A**：鉴权拒绝是传输层资源门不是业务失败，JSON-RPC 2.0 把 -32000..-32099 留给实现自定义 server error；附录 A 的业务码总表零改动（不触发"错误码段序"钉子）。
7. **端点 token 撞 `st_` 前缀的边界**：端点 token 若以 `st_` 开头，过门后在 scope guard 会被按作用域令牌校验（必拒）。不为此改代码，SPEC 写明"端点 token 不要用 `st_` 前缀"（该前缀自 v1.26 起保留给作用域令牌）。
8. **worktree 环境建设**（与任务无直接关系的既有坑，如实记录）：本 worktree 是新检出无 node_modules，按 memory 纪律 `cp -al` 硬链主检出（891M，秒级）+ 重指 `@stratix-rts/task-engine` 软链到本检出 + 重建 dist（fingerprint b801d49e…，9 文件）——「重指 + 重建」两步缺一不可（W7 报告同款）。未重跑 LPC 素材安装（本切片用不到，对应测试在夹具里照常 skip，与全量基线一致）。

## 门禁（五条真实跑，cpu-lock 串行，Node 23.11.1）

| # | 门禁 | 结果 |
|---|------|------|
| 1 | `npm run typecheck` | ✅ exit 0 |
| 2 | `npm run typecheck:app` | ✅ exit 0 |
| 3 | `npm run typecheck:tests` | ✅ exit 0 |
| 4 | `npx eslint --cache src/stratix-gateway/mcp/transport/bearer-auth.ts src/stratix-gateway/mcp/transport/http.ts src/stratix-gateway/index.ts` + 定向 jest（bearer-auth / transport / error-envelope / scope-guard 四套件 `--maxWorkers=1`） | eslint 首跑 1 error（http.ts `import/order` 分组）→ 补空行复跑 **clean（0 error 0 warning，无输出）**；定向 jest ✅ **111 passed**（25 新 + 86 既有） |
| 5 | 全量 `npx jest --maxWorkers=4` + `git diff --check origin/master` | 全量 ✅ **10784 通过 / 19 skip / 0 失败**（627 套件，87.3s，首跑即绿）；diff --check ✅ 无空白错误 |

过程记录（真实失败与修复，非一次跑绿）：

- 门禁 4 eslint 首跑红：http.ts 新增的 `./bearer-auth` import 与 `'../server'` 组之间缺空行（`import/order` 分组规则）—— 补空行后 clean。
- 无其它首跑失败；定向与全量 jest 均一次绿。

## 已知尾巴

- **组合根接线未单独 e2e**：`startGatewayService` 的 12 行接线（解析 + 两挂载点传参）靠 typecheck + 单测覆盖同一装配形状（`createMcpHttpRouter(server, { auth })` 与 `resolveMcpAuthConfig` 都有真机 express 实例的用例）；整机 boot 冒烟（`STRATIX_MCP_TOKEN=… npm run demo` 后 curl 三路）留给真机验收，本报告未跑（要起全套服务，属 R3-09 例行冒烟范围）。
- **改 token 需重启**：token 与开关都在启动时读定（组合根一次性解析），不逐请求读环境 —— 与 dotenv / 凭据导入的启动时序一致；热轮换 token 不在本次范围。
- **带 `Authorization: Bearer st_…` 头的 worker 部署**：开启端点 token 后该头载体会被 401（SPEC §4.6 写明：这类部署 worker 改带端点 token（scope guard 视为 legacy）或换入参 `scope_token` 载体）。
- **多 token / 轮换 / 撤销**：单 token 静态比对，无多凭据与吊销面 —— 端点门定位是"车库门锁"，细粒度凭据治理归 §4.5 作用域令牌体系。
