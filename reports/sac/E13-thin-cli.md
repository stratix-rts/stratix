# E13 薄 CLI（收敛版 10 命令）—— 交付报告（2026-12-11）

> 任务：给已有引擎 API 包命令行壳：`scripts/stratix-cli.mjs`（bin 名 `stratix`），十命令，
> HTTP MCP 唯一后端，零模型调用。合同 `specs/E13-thin-cli.md`（owner 2026-12-11 16:24 批准的收敛方案）。
> 检出：`/home/hotjp/Work/stratix-sac-e13`（分支 `sac/e13-thin-cli`，基线 master 头 `76725567`）。
> 交付：`scripts/stratix-cli.mjs` + `tests/stratix-cli.test.ts`（37 用例）+ 本报告。

## 0. 结论

- 十命令全部落地：worker 四拍（ready / claim / heartbeat / complete / fail）+ 救场三件（task list / show / reset）+ 运维两件（status；merge-train / doctor 转发）。
- 工具映射先探测后写死：2026-12-11 对生产端点 `http://127.0.0.1:7724/mcp` 实测 `tools/list` 返回 46 工具，claim / heartbeat / complete / fail / list / status / cancel / driver_status 的 schema 逐一对过（入参名、枚举、范围），CLI 只做薄封装，零新功能。
- 门禁五条全绿（§6）；mock 端点 37 用例全过；真机只读链路（status / ready / task list / task show）+ 全部错误路径实测通过，含 bin 符号链接用法。

## 1. 交付物

| 文件 | 内容 |
|---|---|
| `scripts/stratix-cli.mjs` | 十命令；JSON-RPC over HTTP 的 MCP 客户端（先 initialize 再 tools/call，会话头带回传）；session.json 读/写/清；人性化渲染 + `--raw`；转发器；纯函数全部 `export` 供用例直测；只用 node 内置模块 |
| `tests/stratix-cli.test.ts` | 37 用例：本地 mock MCP 端点（node:http）逐命令核请求形状、session 往返、错误路径、转发透传、纯函数 |

## 2. 十命令 → MCP 工具映射（实测 46 工具里的名字与参数）

| CLI 命令 | MCP 工具 | 入参（CLI → 线上） | 说明 |
|---|---|---|---|
| `ready [--limit 1-3] [--worker-id] [--ticket] [--driver]` | `stratix_task_claim` | `claim:false`；`--limit`→`limit`；`--ticket`→`wake_ticket` / `--worker-id`→`worker_id`（都没给时自报 `stratix-cli`）；`--driver`→`driver` | 候选对每名 worker 不一样，所以没票也给身份；`--limit` 不给就不传（服务端默认 1，不改它） |
| `claim [--ticket] [--worker-id] [--driver]` | `stratix_task_claim` | `claim:true`；票/自报身份同上 | 回执落 `.stratix/session.json`（0600） |
| `heartbeat` | `stratix_task_heartbeat` | 会话的 `task_id` + `scope_token` | 成功后刷新会话里的 `lease_until`（续租不改 epoch） |
| `complete --summary <文本> [--commit]` | `stratix_task_complete` | `task_id`、`summary`、会话身份四件（`wake_ticket` ‖ `worker_id`）+ `claim_epoch` + `scope_token` | 成功后清会话 |
| `fail --reason <码> --detail <文本>` | `stratix_task_fail` | `reason_code`（枚举客户端先校验：spec_unclear / cannot_reproduce / out_of_scope_blocked / environment / other）、`detail`、身份四件同上 | 成功后清会话 |
| `task list [--phase active\|done\|failed]` | `stratix_task_list` | `--phase`→`view`（枚举校验） | 渲染读线上 camelCase（taskId / goalTitle / failureCode） |
| `task show <task_id>` | `stratix_task_status` | `task_id` | 状态 / 阶段 / 工作区 / 验证 / output 摘要 / plan |
| `task reset <id> <cancelled\|failed> [--reason] [--detail]` | `stratix_task_cancel` ‖ `stratix_task_fail` | 见 §4 取舍 4 | cancelled 走 cancel；failed 会话对上走 fail（缺省 `other`），否则受控停止（也收 failed） |
| `status` | `stratix_driver_status` + `stratix_task_list`×2 | 一次进程三调用：driver 全量 + view=active(limit 100) + view=failed(limit 5) | 一屏：在线 + 驱动者 + 在办数 + 最近失败 |
| `merge-train […]` / `doctor […]` | ——（不经过 MCP） | spawn `scripts/sac-merge-train.mjs` / `scripts/sac-doctor.mjs`，`stdio: inherit`，退出码透传 | doctor 目标不存在时人话点名 D12（§4 取舍 1） |

错误处理（合同要求的三类 + 实测补全）：连接拒绝（带真实 errno，如 `ECONNREFUSED`）/ fetch 规范的 bad port / 请求超时（`STRATIX_MCP_TIMEOUT_MS`，缺省 30s）/ HTTP 401（鉴权人话）/ 其他非 2xx / MCP isError 信封（码 + 文案 + 下一步 + details）/ JSON-RPC 协议错误 / 缺参与非法枚举（客户端先拒）—— 一律人话 + exit 1。

## 3. session.json（认领回执的第二载体，R3-09 实证路径）

位置 `<cwd>/.stratix/session.json`（`STRATIX_SESSION_FILE` 可覆盖），文件 0600、目录 0700：

```json
{
  "version": 1,
  "task_id": "…", "identity": "wake_ticket | driver-fallback", "worker_id": "…",
  "wake_ticket": "…（仅带票认领时存）",
  "scope_token": "st_… | null", "claim_epoch": 1,
  "workspace": { "path": "…", "branch": "…", "baseCommit": "…" } | null,
  "lease_until": 1796…, "claimed_at": "2026-12-11T…Z"
}
```

生命周期：claim 写入 → heartbeat 读出（task_id + scope_token）并刷新 lease_until → complete / fail 读出（身份四件）并在成功后删除（会话关闭）。字段名与 `PullClaimReceipt` 线上名一致（`src/app/services/task-service.ts:1955`），`workspace` 原样存 `path / branch / baseCommit`。scope_token 是凭据，只写 0600 文件；人话输出一律脱敏（头 6 尾 4），`--raw` 才透全量。

## 4. 与 SPEC 的偏差 / 取舍（COMMON：按最一致的解释做，报告写明）

1. **`doctor` 转发目标尚不存在**：`scripts/sac-doctor.mjs` 由 D12 交付，而 `sac/d12-capability-doctor` 分支与 master 相同（未实现，`git diff master` 为空）。CLI 照合同做纯转发；目标缺失时人话报错（点名 D12、指向合并对象）+ exit 1，不自己实现七项检查（不做 MCP/D12 没有的新功能）。merge-train 转发已对真实脚本验证（用法输出与 rc=2 原样透传）。
2. **bin 名不在 package.json 登记**：合同给 bin 名 `stratix`，但 E13 边界是「纯 scripts/ + tests/」。登记 bin 要动根 `package.json`，故不改；脚本带执行位 + realpath 守卫，`ln -s <repo>/scripts/stratix-cli.mjs ~/bin/stratix` 后 `stratix <命令>` 直接可用（真机验证过，见 §5）。集成者要登记的话是 package.json 一行 `bin`。
3. **`--driver` 透传（ready / claim）**：合同旗标只有 `--ticket` / `--worker-id`。真机实测：本项目副本由 `external:xunji` 编排，无票认领的 driver 授权回退会被拒（`driver_not_active`，R3-09 同款行为）。`driver` 是 claim 工具 schema 里的一等参数（「只在没有票时用于鉴权」），透传它 CLI 才能在外部编排的副本上工作 —— 是既有参数的旗标化，不是新功能。
4. **`task reset <id> <状态>` 的语义收窄**：MCP 写口没有通用 set-state（LRA 的 `lra set` 没有对应物），只有两条收尾流转 —— `stratix_task_cancel`（排队→撤掉；在跑→受控停止后按既有语义收 failed）与 `stratix_task_fail`（自己持有的在办 pull 任务显式报失败）。故 reset 只接受 `cancelled` / `failed` 两个目标：failed 优先走 fail（会话里正是这条任务时，`--reason` 缺省 `other`），否则走 cancel；其他目标一律客户端拒（不做 MCP 没有的新功能）。
5. **`ready` 缺省身份**：claim 工具要求票或 worker_id 二选一（`claim:false` 也一样：「候选对每名 worker 不一样」）。都不给时 CLI 自报 `worker_id=stratix-cli`（driver-fallback 路径，回执如实标注）。
6. **`status --raw` 的形状**：三份 data 合成一个 `{ok:true, data:{driver, active, failed}}`——status 本身不是单一工具，raw 输出取「一次进程三调用」的合成信封。

## 5. 真机证据（生产端点 127.0.0.1:7724，master 头部署；只做只读 + 本地错误路径，不动真实任务）

```
=== status ===
服务：在线（http://127.0.0.1:7724/mcp）
活跃驱动者：wsp_sandbox → external:xunji（外部编排）
在办任务（view=active）：1 条
  - task_1796958702164_4 [queued] 评审：对任务 task_1796958684059_1 的交付做跨模型评审
最近失败（近 5 条）：5 条
  - task_1796981377147_4（失败码 cancelled） …（略 4 条）
rc=0

=== ready --driver external:xunji ===
待领候选 0 条（池里共 0）：
池子里没有能领的活 —— 下一步：等入队，或用 task list 看全库
rc=0

=== task list --phase failed ===
任务（view=failed）20 条（还有下一页，--raw 取 next_cursor）：
  - task_1796981377147_4 [cancelled] [sac-doctor] 通道连通测试 · 取消拍（失败码 cancelled）
  …
rc=0

=== task show task_1796981377147_4 ===
任务 task_1796981377147_4
状态：cancelled
----- 结果摘要 -----
任务在排队时被取消
rc=0

=== task show（排队中任务，MCP 读口如实拒）===
stratix: MCP 工具 stratix_task_status 报错（task_not_found，不可重试）：任务「task_1796958702164_4」不存在
  下一步：用 stratix_world_snapshot 确认任务 id
rc=1

=== 连接拒绝 ===
stratix: 连不上 MCP 端点 http://127.0.0.1:59999/mcp（ECONNREFUSED）：服务没起来？…或用 STRATIX_MCP_URL 指到正确端点
rc=1

=== merge-train 转发（无参）===
缺 --repo …（sac-merge-train 自己的用法）rc=2（CLI 原样透传）

=== doctor（目标未合入）===
stratix: 转发目标不存在：…/scripts/sac-doctor.mjs
（doctor 七项自检由 D12 切片交付 scripts/sac-doctor.mjs；当前检出还没合入 —— 先合并 sac/d12-capability-doctor）
rc=1

=== bin 符号链接 ===
$ ln -s scripts/stratix-cli.mjs /tmp/e13-bin-stratix && /tmp/e13-bin-stratix --help
stratix —— 薄 CLI（10 命令，HTTP MCP 唯一后端，零模型调用）
```

claim → complete / fail 全链不在真机打（会消费真实池任务）；该链由 mock 端点 37 用例覆盖（请求形状逐字段核对），真机侧的凭据/租约/第二载体行为已有 R3-09 报告闭环。

## 6. 门禁五条（cpu-lock 串行真实跑，PATH=mise node@23.11.1）

1. typecheck 三连：`npm run typecheck` rc=0；`npm run typecheck:app` rc=0；`npm run typecheck:tests` rc=0（本切片只动 scripts/ + tests/，未进 tsconfig.test.json 的 scripts 白名单，与 sac-release / sac-merge-train 同口径）。
2. eslint：`npx eslint scripts/stratix-cli.mjs tests/stratix-cli.test.ts -f json` → exit 0，errorCount=0；两文件均在 `.eslintrc.cjs` ignorePatterns（第 59 行 `'scripts'`、第 64 行 `'tests'`，E16 报告附录 B 同款说明）；`git diff --name-only origin/master` 无 src/ 文件。
3. 定向 jest：`npx jest tests/stratix-cli.test.ts --runInBand` → **37 passed**（Test Suites: 1 passed）；`npx jest src/architecture --runInBand` → 5 suites / 31 tests passed。
4. 全量 jest：`npx jest --maxWorkers=4` → **Test Suites: 1 skipped, 614 passed, 614 of 615 total；Tests: 19 skipped, 10501 passed, 10520 total，0 失败**（rc=0；末次跑对应最终代码，含 errno 测试的最后一次修订）。
5. `git diff --check origin/master..HEAD` → 干净（无空白错误，rc=0）。

## 7. 过程里踩的两个坑（给后面写「CLI + 同进程 mock」用例的人）

1. **spawnSync 会饿死同进程的 mock HTTP 端点**：mock 跑在 jest 的事件循环里，spawnSync 阻塞循环 → mock 的请求处理器永远轮不到执行（请求只是堆在内核缓冲）→ CLI 干等 30s 超时，第一批用例全红。解法：`runCli` 改异步 `spawn` + Promise 包 close 事件，每个用例 `await`。真机Smoke 一直绿（CLI 与 mock 是两个进程），所以这个坑只在 jest 里显形。
2. **CLI 模块被 import 时不能触发 main()**：纯函数直测走「node -e 里 import 真模块」（jest CJS 不能直接 import .mjs，sac-release 同口径）——import 会执行顶层 `main(process.argv.slice(2))`，把 usage 文本打进 stdout 污染 callPure 的 JSON 协议。解法：加 `invokedAsScript()` 守卫（argv[1] 经 realpathSync 后与 `fileURLToPath(import.meta.url)` 比对；realpath 一层是给符号链接 bin 用的）。

## 8. 给集成者的提示

- 工具映射只对 2026-12-11 的 46 工具面写死；若后续切片改了 claim/complete/fail 的入参名（MCP-SPEC §5.3 不许改语义，但新增入参可能），CLI 的 `identityArgs()` / `buildSessionFromReceipt()` 是唯二要动的地方。
- session.json 是凭据载体：0600 + 交付/失败后即删。若 D12 的 doctor 要做「worker 会话卫生」检查，可直接复用 `sessionFile()` 的位置约定（`<cwd>/.stratix/session.json`，`STRATIX_SESSION_FILE` 可覆盖）。
- doctor 接入零改动：`sac-doctor.mjs` 一旦落进 scripts/，`stratix doctor` 即通（转发器已按名字解析 + 透传 + 退出码透传）。
- merge-train 转发不加持锁：CPU 锁仍由调用方按 COMMON 自理（sac-merge-train 自己读 `SAC_CPU_LOCK`）。

## 9. 没做的事（显式）

- 没动 package.json（bin 登记留给集成，见 §4 取舍 2）。
- 没做 MCP 之外的新功能：无缓存、无重试、无 --driver 之外的鉴权旁路；task reset 只收两条 MCP 真实存在的流转。
- 没做 `task show --output`（include_output=true 取全文）与 `task list` 的 `--instance / --cursor / --driver` 透传：合同命令清单没点名，超出即砍；`--raw` 已能拿到全量与翻页游标。
- 没在真机跑 claim/heartbeat/complete/fail 全链（会消费生产池任务）；mock 用例 + R3-09 真机报告共同覆盖该链。
- node_modules 是从 `stratix-sac-d10` 检出 `cp -al` 硬链接复制的（package-lock 与本检出逐字节相同），未重下。
