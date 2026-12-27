# SAC wave-a · 第三轮评审（REVIEW-R3）

> 评审对象：`sac/wave-a` 头 `1d88380f`（FIX2 `7eaa92dd`、FIX3 `bef0c505`、B05b `c3c6e40b`、C07 `1d88380f` 四次合并之后）。
> 分支 `sac/review-wave-a-r3`：**只提交本报告，不改任何源码**；行号一律按 `1d88380f`。
> 上一轮：`reports/sac/REVIEW2-wave-a.md`（request_changes；0 blocker / 13 major / 61 minor）。
> 文中的「实测」都是我拿仓库里的真实模块或原样命令跑出来的；脚本与原始输出在仓外的 `/tmp/sac-r3-e1e2-8Lf5BD/`、`/tmp/sac-r3-e4/`，没有入库（§8、§9）。

## 0. 总裁决

**request_changes**。blocker **0**，major **10**，minor **20**。

**十三条 major 的去向**：真修 7（F-02 / F-23 / F-04 / F-03 / F-22 / F-06 / A2-5）、修了个样子 3（F-05 / F-01 / F-11）、未修 1（F-07）、按父会话裁决关闭但代码未修 2（A1-1 / A1-2）。逐条证据见 §1。

**为什么还是 request_changes：**

1. **缺省产品路径是坏的，而且是这一轮四个交付合起来才坏的**（R3-01）。FIX2 把泵改成缺省开，B05b 把真唤醒做成缺省关，FIX2 的 unmatched 修正又把「被瞬态门挡住」的任务从报警里摘掉。三者单独看都对，合起来是：泵给同一个任务签一张 25 分钟的真票、票占着池的并发位、没有任何进程会被叫起来、被挡住的任务也不报警。我用真实组合根跑了 26 分钟：3 条任务全程 `queued`、`unmatched` 事件 0 条、同一个任务在第 26 分钟被第二次点名（§9 E4-A）。
2. **C07 的门禁一接到真实交付上就会误伤，而且是在沙箱外跑 worker 写的代码**（R3-04 ～ R3-07）。缺省表在本仓实测：改动里只要有 `.md` / `.json`（本仓每个切片都改文档）`eslint-changed` 必挂；子目录文档里的相对链接必被报断链；清单里有已删除的文件必挂。超时只杀 `bash` 本身，孙进程活着时整条管线陪它等到自然退出。返修会把上一轮的工作区和分支删掉。
3. **真唤醒的最后一环没有证据**（R3-02 / R3-09）。e2e 闭环的是协议链（票 → 认领 → 交付），不是真 worker：被叫起来的进程怎么连回 Stratix 的 MCP 没有接线、没有文档、没有真机记录；进程退出没人观察，`runPullTaskRound` 至今零调用方。
4. **一条任务只要「等副驾」，池就跟着停**（R3-10）。阻塞提问和门禁转副驾都落在 `running` + `needs_copilot`，泵把它算作在办。两处都实测了：阻塞提问（提问超时注入 8 秒）之后与门禁转副驾之后，泵都是 `pool_full`、不给排队的任务签票，到点任务按失败收之后才签。生产缺省是 4 小时，而这段时间里没有任何回答 / 续跑入口（R3-02）；和 R3-05 叠起来：两轮交付只要都碰到文档，就是转副驾 ⇒ 池停 4 小时。

**该给实现者的公道话**：四个交付都没有违反各自的合同。FIX2 报告主动写了「`runPullTaskRound` 没有生产调用方（等 B05b 的唤醒适配器）」（`reports/sac/FIX2-wave-a-r1.md:242`），FIX3 报告主动写了范围裁剪与 F-50（`reports/sac/FIX3-wave-a.md:48-54, 124-134`），C07 报告主动披露了覆盖 task_051 文件的事故（我逐字节核过，恢复是干净的，§3.4）。十条 major 里：合同写了、做出来的东西在本部署上不成立的有 2 条（R3-05 / R3-06）；合同没要求、实现者自己加的有 1 条（R3-07 里的销毁工作区）；其余 7 条是合同之间的缝，或合同没覆盖的集成面（R3-10 也是：C07 合同要求复用 B04 的 task_question 通道，那个通道落在 `running` 上，B05 又按 `running` 计负载）。我复跑了定向 16 个套件 371 个用例，全绿（§8）。

| 严重度 | REVIEW2 留下 | 本轮闭环 | 本轮新提 | 仍然成立 |
|---|---|---|---|---|
| blocker | 0 | — | 0 | **0** |
| major | 13 | 7 真修 + 2 按裁决关闭 | 6 | **10** = 承接 4（F-07 / F-05 / F-01 / F-11）+ 新提 6 |
| minor | 61 | 未逐条重数（§8） | 13 | **20** = 新提 13 + 承接 7 条（对应旧编号 F-08 / F-10 / F-17 / F-18 / F-22 / F-50 / A1-3 / A2-2；这 7 条是我本轮亲自核过的） |

## 1. REVIEW2 十三条 major 的闭环情况

| 编号 | REVIEW2 的问题 | **本轮判定** | 依据（行号按 `1d88380f`） | 遗留去向 |
|---|---|---|---|---|
| F-01 | 令牌签发了，却到不了任何 worker 手里 | **修了个样子**（投递通了，「约束」没通） | 投递：票密钥进开工 prompt（`src/app/services/wake-adapter.ts:76-92`）→ 票换令牌（认领回执）→ 入参载体过守门（`src/stratix-gateway/mcp/scope-guard.ts:99-103, 124`）；e2e 走真协议链 claim → complete（`src/stratix-gateway/service/__tests__/wake-e2e.test.ts:250-275`）。约束：没带令牌就是 legacy 全权（`scope-guard.ts:124-125, 268`）；白名单十件里四件已实现的工具不声明 `scope_token`（`scope-guard.ts:172-180` 对 `src/stratix-gateway/mcp/tools/task.ts:601-603, 671-695`）；不带令牌、只自报 `worker_id` + `claim_epoch` 就能替持有者交付（实测 E6-6） | **R3-03** |
| F-02 | 令牌与租约不同寿 | **真修** | 令牌宽限 5 分钟（`src/app/services/task-service.ts:2205`）；心跳续租时同步续令牌且只延不缩（`task-service.ts:2929-2938`、`src/app/services/task-claim-credential.ts:412-428`） | N-04 / N-05（不挡验收） |
| F-03 | 阻塞提问没有超时 | **真修**（有副作用） | 缺省 4 小时（`src/core/task/worker-result.ts:217, 225-234`）；超时按 `question_timeout` 失败收（`task-service.ts:2992, 3031`） | N-07 |
| F-04 | 结局不带 epoch 即可绕过 fencing | **真修** | 认领记录上有 epoch 而调用没带 ⇒ 拒（`worker-result.ts:144-151`）；令牌里的 epoch 补成缺省 `claim_epoch`（`scope-guard.ts:335-343`） | 无令牌路径仍靠自报（实测 E6-6：自报 `claim_epoch: 1` 即可替别人交付），归 R3-03 |
| F-05 | 「回合结束不算交付」没有调用方 | **修了个样子** | `runPullTaskRound` 新增（`task-service.ts:3487`）但零生产调用方（只有 `:5334-5335` 的导出）；真唤醒起的进程句柄被丢掉（`wake-adapter.ts:212`）；租约过期只标过期、不重排（`task-service.ts:3014-3044`） | **R3-02** |
| F-06 | 调度泵在集成态下根本没起 | **真修** | `src/stratix-gateway/service/stratix-service.ts:710`（缺省建泵）、`:733`（`pump.start()`）；生产唯一调用方 `src/stratix-gateway/service/boot.ts:533` | 它让 F-07 成了缺省，见 R3-01；N-14 / N-19 |
| F-07 | 签真票 + 唤醒口只打日志 ⇒ 任务对真实 worker 隐身 | **未修**（只加了缺省关的开关） | `STRATIX_DISPATCH_WAKE` 只有 `1` 才开（`src/app/services/dispatch-pump-service.ts:92-96`）；关着时 wake 仍是 `logOnlyWake`（`:362-368`），票照签、TTL 25 分钟（`:68, 503-507`） | **R3-01** |
| F-11 | 没有 `pool` 的能力记录绕过整套池规则 | **修了个样子**（派单只裁了其中一半） | FIX3 做的是评审族排除（`src/core/dispatch/match.ts:353-392`）；池归属仍是 `record.pool ?? record.key`（`match.ts:420`），`pool` 仍可选（`src/core/capability/types.ts:138`）；FIX3 报告自陈另一半不在本单（`FIX3-wave-a.md:48-49, 129-130`） | **R3-08**、N-16、N-18 |
| F-22 | unmatched 把瞬态门当成「没人能领」 | **真修** | 八条瞬态门任一命中就不计 unmatched（`src/core/dispatch/pump.ts:746-756, 1086`）；对照实验证明通道是好的（§9 E4-对照） | N-13；与 R3-01 叠加会静音 |
| F-23 | 唤醒票比租约短 5 分钟 | **真修** | 泵签的票 TTL 25 分钟（`dispatch-pump-service.ts:68`）；换过任务的票过期进留档（`src/core/task/wake-ticket.ts:46, 158`；`task-service.ts:3280`） | 无 |
| A1-1 | 认领原子性只在单进程内成立 | **按裁决关闭，代码未修** | `docs/SAC-INVARIANTS.md` §1（陈述、反对意见留痕、回头补的两个触发条件） | 验收意见见 §7.1 |
| A1-2 | 50 并发用例的证明面窄 | **按裁决关闭，代码未修** | 同上 §1.2；用例标题已写明「同一事件循环里」 | 同 §7.1 |
| A2-5 | 两份合同打架（池的唤醒间隔） | **真修** | 策略池可写 `wakeIntervalMs`，没写回落泵的全局可调项（`pump.ts:531`；`src/core/dispatch-policy/validate.ts:505-508`） | N-15 |

### 派单点名要特别复核的四条

**F-06 —— 真修，但它把 F-07 的前提变成了缺省。** `createStratixService` 里 `options.dispatchPump !== false` 就建泵并起拍，生产唯一调用方 `boot.ts:533` 走的正是这条缺省；总闸是 `STRATIX_DISPATCH_PUMP`。REVIEW2 说的「泵在集成态下根本没起」不存在了。遗留两句：`stratix-service.ts:709` 的注释还写着「wake 端口仍是日志实现（B05b 接真适配器）」；读口路由仍然没挂（N-14）。

**F-07 —— 未修。** B05b 加的是一个缺省关的开关，开关关着时的行为和 REVIEW2 评审时逐字一样：票是真的，唤醒只打一行日志。也就是说 REVIEW2 描述的那个组合从「泵接进组合根之后会出现」变成了「装上就是如此」。B05b 的合同写的是「缺省关（仍是日志实现）。开关关闭时的行为与现状逐字一致」——实现者照做了；问题是「现状」里就带着 F-07。实测见 R3-01。

**F-05 —— 修了个样子。** 函数本身是对的：`runPullTaskRound` 跑一轮 transport，一结束（done / error / 流结束 / 抛错）就调 `endPullTaskRound`（`task-service.ts:3543`）。但它没有调用方。FIX2 报告写了「等 B05b 的唤醒适配器」，而 B05b 的 wake adapter 是直接 `factory('openclaw', …)` 起一个游离进程、`handle.exit.then(release)` 之后句柄就丢了（`wake-adapter.ts:204-212`）——没有走 transport，没有碰 `runPullTaskRound`，B05b 报告里也没有一句「不归我做」。于是 `adjudicateWorkerRoundEnd`（`worker-result.ts:327-346`）这条 B04 的招牌规则，到现在仍然没有生产触发点。

**F-22 —— 真修。** `TRANSIENT_MATCH_BLOCKS` 把 `claim_grace` / `pool_throttled` / `pool_backoff` / `pool_breaker_open` / `pool_half_open` / `pool_full` / `worker_busy` / `modality_unavailable` 摘出 unmatched，REVIEW2 实测的「3 个 worker 闲着、17 条被报成无人可领」不会再出现。我做了对照：同一个夹具里放一条需要 `hard` 档的任务（登记表只有 medium），6 秒后被报 `unmatched`、原因 `tier`——通道本身是好的。遗留两条 minor（N-13）。**要提醒的是**：这条修正和 R3-01 叠在一起有副作用——缺省路径里被幽灵票挡住的任务，原因恰好全是瞬态门，于是全部静音。R3-10 的整池停摆是同一个道理。

## 2. B05b：真唤醒

### 2.1 `scope_token` 入参载体的安全面

| 场景 | 结果 | 依据 |
|---|---|---|
| 假令牌（真令牌改一位） | 拒，`task_scope_violation` | 实测 E4-C（§9）；`wake-e2e.test.ts:259-267` |
| `scope_token: 42`（非字符串） | 拒（守门取空串 ⇒ 判格式不合法） | 实测 E4-C；`scope-guard.ts:99-103` |
| `scope_token: ''` | 拒 | 实测 E4-C |
| 他任务的令牌 | 拒，`task_scope_violation`（`task_id_mismatch`）：「入参 task_id=「…_3」与令牌绑定的任务「…_1」不符」 | **实测 E6-3 / E6b-3c**；`scope-guard.ts:293-302`；`scope-guard.test.ts`（在我复跑的 16 个套件内） |
| 令牌调白名单外的工具 | 拒 | 实测 E4-C（`stratix_dispatch_policy_get`） |
| 头与入参双载体 | 头里有令牌形状的凭据就只看头；头无效不会被入参救回；头不是令牌形状、或没有头，才看入参 | `scope-guard.ts:124`（`scopeTokenFromAuthorization(authorization) ?? scopeTokenFromCallArgs(callArgs)`）。静态结论：`handlePayload` 这条路带不了 `Authorization` 头 |
| **没带令牌** | **legacy 全权** | `scope-guard.ts:124-125, 268`；实测 E4-C：`stratix_task_status` 不带令牌 ⇒ ok |
| **别的调用方自报 `worker_id` + `claim_epoch`，不带令牌** | **交付成功**：`stratix_task_complete` ⇒ `ok=true`，任务 `completed` / `delivered`，output 是它自己写的摘要 | **实测 E6-6**；`scope-guard.ts:268`。两个自报值都猜得出：`worker_id` = 登记表键 + `#<位序>`（`pump.ts:441`），`claim_epoch` 从 1 起每次认领 +1（`task-machine.ts:186`） |
| **心跳不带任何身份** | **续租成功**：`ok=true`，`lease_ms: 900000` | **实测 E6-2b**；`task-service.ts:3202-3216`（N-05） |
| **带着真令牌调 `stratix_task_status`** | **`invalid_arguments`「参数 scope_token 不是已知字段」** | 实测 E4-C；`tools/task.ts:601-603, 671-695` 没声明这个键，schema 门 `additionalProperties: false` |

守门本身是扎实的，「宁拒不提权」从第一轮 A3-2 到现在都成立。不成立的是「令牌是约束」这句话：对 B05b 叫起来的这种无头 worker，带令牌会被 schema 门挡在只读工具外面，不带令牌就是全权。最刺眼的一条实测：不带令牌的调用方只要自报 `worker_id` 和 `claim_epoch: 1`，就能替持有者把任务交付掉（E6-6）——F-04 补上的 fencing 在无令牌路径上只是一个自报的计数。⇒ R3-03。

### 2.2 argv / prompt / TMPDIR / 重试

| 项 | 合同要求 | 实际 | 判定 |
|---|---|---|---|
| argv | 恒 B06a 的 exec 形态 | `agent exec --cwd … --model … --config-override <JSON> --json -- <prompt>`（`src/app/services/cli-transport/adapters/openclaw.ts:373-385`）；bwrap `--unshare-pid/uts/ipc --bind / / --proc /proc --dev /dev --die-with-parent`（`src/app/services/cli-transport/pid-namespace-command.ts:38-50`）；e2e 断言了命令、前两个参数与 `--cwd` 的值（`wake-e2e.test.ts:221-229`） | ✅ |
| prompt | ≤4000 字、四件事 | 票 id + 密钥、任务 id + 标题、worktree 路径、协议四句（`wake-adapter.ts:76-92`）；不含任务正文 | ✅ |
| TMPDIR | 每任务独立、隔离内可见 | `<dataDir>/tmp`；e2e 断言环境恰为 `{ TMPDIR }`（`wake-e2e.test.ts:227`） | ✅ |
| 重试 | 失败重试一次 | 外层 catch 后再调一次 `wakeOnce`（`wake-adapter.ts:239-251`） | ✅（`channel_not_supported` 也重试，N-02） |

三处合同没写、但开开关之前绕不过去的（R3-09 与 N-01 / N-03）：

1. **worker 怎么连回 MCP**：wake adapter 里除了 `:16` 一句注释「进程自己跑完自己经 MCP 认领 / 交付」，没有任何入口信息；`openclaw.ts` 也没有给 exec 传 MCP 服务器的代码；B05b 报告与 `docs/SAC-PUMP.md` 全文没有一句说明「前提是 openclaw 侧已经挂好 Stratix MCP」。
2. **`--cwd` 在唤醒那一刻是空目录**：worktree 路径只做了 `mkdir -p`（`wake-adapter.ts:186-191`），仓库文件要到认领成功后的工作区准备才出现。agent 启动时看到的是空目录，没有 `CLAUDE.md`、没有源码。
3. **进程退出没人观察**：句柄的 `exit` 只用来释放 `active` 表（`:212`），没有 `killTree`，没有退出码判断，也没有接到 `endPullTaskRound`。

### 2.3 e2e 是否真闭环

**协议链闭环，产品链没有闭环。**

- 闭环了的部分（`wake-e2e.test.ts`）：真组合根（`createStratixService`）、真 pump、真 wake adapter、真 MCP server；泵签票 → adapter 起「worker」→ 票密钥在 prompt 里 → 经 `tools/call` 认领拿到 `st_` 令牌 → 伪令牌被守门拒 → 真令牌入参交付放行。这条链我信。
- 没闭环的部分：进程工厂是测试替身，回一个永不退出、什么都不干的句柄（`:63-85`）；文件头明写「openclaw 二进制在本文件里一次都没被调用」（`:12`）。任务没有工作区 ⇒ C07 的门禁管线一次都没被触发。第二个用例（`:278-294`）把「缺省路径照常签票排计划、但零进程」钉成了预期行为。
- 所以 B05b 报告标题里的「F-01 / F-07 收口」要打折：F-01 收的是投递（R3-03 还开着），F-07 没收（R3-01）。

## 3. C07：交付门禁

### 3.1 门禁执行器的命令来源边界

**字面合规，实际没防住。** 合同第 6 条要的是「命令来自配置文件与 delivery 合同，不来自 worker 输出；写明这一边界」。实现确实做到了命令串不拼任何 worker 输出：改动文件走清单文件（`src/core/pipeline/gate-table.ts:60-65`），`SAC_TASK_ID` 走环境变量且先过 `SAFE_TASK_ID`（`src/app/services/delivery-gate-service.ts:312`），文档也写明了边界。

但缺省表的命令是 `npm run typecheck` ×3、`npx eslint`、`npx jest src/architecture --runInBand`（`gate-table.ts:66-76`），它们**全部从工作目录加载代码和配置**：`package.json` 的 scripts、eslint 配置、`jest.config`、架构测试本身、`node_modules/.bin`（工作区里的 `node_modules` 是指向源仓库的软链，`src/app/services/task-workspace-lifecycle-node.ts:127-128`，而软链本身在 worker 可写目录里）。执行器是 `spawn('bash', ['-lc', command], { cwd, env: { ...process.env, … } })`（`delivery-gate-service.ts:149-153`）——不经 ProcessFactory、不经 bwrap，带着网关进程的完整环境变量。B06a 把 worker 关进了沙箱，C07 又把它写的东西放出来，以网关用户的身份、不设防地跑一遍；`package.json` 还不在保护路径里（`gate-table.ts:116-122` 只有 `package-lock.json`），改脚本连风险都不升。⇒ R3-04。

### 3.2 证据文件路径与形状

- 路径：`<dataDir>/task-artifacts/<taskId>/gates/` 下 `r<attempt>-<n>.log`、`gates.json`、`changed-files-r<attempt>-<runIndex>.txt`（`delivery-gate-service.ts:336-339, 391, 409`）。路径形状没问题（任务 id 先校验、attempt 进文件名）。
- 形状有两处与文档不符：① `.log` 的正文只有 `gate.logTail`（≤4000 码点的尾部，`src/core/pipeline/gate-executor.ts:143`），而代码注释（`delivery-gate-service.ts:59, 405, 520`）和 `docs/SAC-GATES.md:79` 写的是「全量封顶输出（1MB）」——1MB 只是 spawn 的缓冲上限（`:60, 158-164`），这份封顶后的全文被截成尾部之后就从没落过盘；② `gates.json` 是固定文件名，每一轮覆盖上一轮（`:439`）。
- 返修附注取的是「失败门禁名 + `logTail` 首行」（`gate-executor.ts:153-158`），截到 600 码点（`delivery-gate-service.ts:67, 475`）。对一个失败 200 行的 jest 输出来说，尾部第一行多半不是原因所在。⇒ 并入 R3-07、N-19。

### 3.3 返修轮 ≤ 2 与 epoch 递增的相互作用

**这一块是对的。** `attempts` 由状态机在每次认领时 +1（`packages/task-engine/src/task-machine.ts:193`），返修本身不动它；第一次交付失败时 `attempts = 1` ⇒ `1 + 1 ≤ 2` 开返修，第二次认领后 `attempts = 2` ⇒ 再失败就转副驾（`worker-result.ts:364, 389-394`）。返修把 `claim.epoch + 1` 并写 `expiredAt`（`delivery-gate-service.ts:491`），下一次认领机器再 +1（`task-machine.ts:186`）⇒ epoch 单调；旧 worker 手里的令牌、票、自报 epoch 的结局都被挡住；worker 没有任何办法绕开轮次上限。

两点要记：

- **返修销毁上一轮的交付**（R3-07）。合同只说「把任务重置为 queued（同一任务可再认领，claim.epoch 递增）」，没要求回收工作区。实现在开返修之前调了 `recycleTaskWorkspace`（`:480`）：`worktree remove --force`、`worktree prune`、**`branch -D`**、`fs.rm`（`:254-265`）。第二轮从基点的干净工作区起步，手里只有 ≤600 码点的附注。worker 若自报过提交号，`pipeline.commit` 里还留着 SHA，对象在被 gc 回收前理论上可以捞回来，但没有任何东西告诉第二轮的 worker 这么做。
- **预算按累计认领次数算，不是按门禁轮次算**（N-08）。一条任务如果先经历过两次「回合结束无结果」（`attempts` 同样 +1），它第一次交付就撞门禁失败时 `attempts + 1 = 3 > 2`，直接转副驾，零返修。

### 3.4 task_051 同名文件的恢复：逐字节验证通过

C07 的 `95f8da10` 触及了 `src/app/services/pipeline-service.ts` 与 `src/app/__tests__/pipeline-service.test.ts`（task_051 的文件）。我自己 diff 的结果（§9 E5）：

| 文件 | `7eaa92dd`（C07 之前） | `1d88380f`（HEAD） | `sac/c07-gates` | `origin/master` |
|---|---|---|---|---|
| `src/app/services/pipeline-service.ts` | `a732c623…` | `a732c623…` | `a732c623…` | `a732c623…` |
| `src/app/__tests__/pipeline-service.test.ts` | `31acfad8…` | `31acfad8…` | `31acfad8…` | `31acfad8…` |

四处 blob 全等，`git diff --quiet origin/master 1d88380f -- <两个文件>` 退出码 0。同一个提交里 `task-service.ts` 相对 `7eaa92dd` 的差异恰是 +9 行（import 与 `runDeliveryGatePipeline` 的调用）。**恢复是干净的。**

### 3.5 缺省门禁表与超时：实测

| 实验 | 做了什么 | 结果 |
|---|---|---|
| E1a | `npx eslint <不存在的路径>`（清单里有一个被删 / 改名的 `.ts` 文件时就是这个样子） | `No files matching the pattern`，退出码 2 |
| E1d | 缺省 `eslint-changed` 命令原样跑，清单 = `package.json` + `README.md` + 一个 `.ts` | `README.md` / `package.json` 各报 `Parsing error … The extension for the file is non-standard`，xargs 退出码 123 |
| E2a | 缺省 `md-links` 命令原样跑（479 字节，从源码常量取），`docs/sub/a.md` 里两条相对所在文件合法的链接 | 报两条「断链」，退出码 1（目标按 cwd = 仓库根解析，`gate-table.ts:94`） |
| E2b | 清单里有已删除的 `docs/gone.md` | `Error: ENOENT … open 'docs/gone.md'`，退出码 1（`gate-table.ts:89` 对已删文件直接读） |
| E3 | 镜像 `spawnGateCommand`，命令 `sleep 4; echo done`，超时 300ms | 304ms 杀 bash；305ms 收到 `exit`；**4014ms 才收到 `close`**——执行器在那里才 resolve |

后果：`code-light` 的任务改动清单是 `git diff --name-only <基点>..HEAD` 的全部文件、不过滤扩展名（`delivery-gate-service.ts:361-382`），所以任何碰到文档或 `package.json` 的代码交付 `eslint-changed` 必挂；`docs-only` 的任务只要改了子目录文档或删过文档 `md-links` 必挂。必挂 ⇒ 开返修 ⇒ 第二轮同样挂 ⇒ 转副驾，4 小时后按 `question_timeout` 失败（这 4 小时里它还占着池位，R3-10）。超时那条违反 CLAUDE.md 的硬件保护（「子进程失控 = 身体发烧，不可接受」），而仓库里现成的 `createNodeProcessFactory` 就带 `detached` + `killTree`。

## 4. FIX3 与 A2-5：池语义有没有第三套口径

**没有第三套口径，但 `modelFamilies` 现在名不副实，F-11 的主体还开着。**

- **池归属没变**：仍是 `record.pool ?? record.key`（`match.ts:420`）。FIX3 没有引入新的归属规则。
- **A2-5 字面闭环**：策略的池可以写 `wakeIntervalMs`（`src/core/dispatch-policy/types.ts` 的池字段 `modelFamilies` / `concurrency` / `wakeIntervalMs`），泵按 `policy.pools[pool].wakeIntervalMs ?? tuning.poolWakeIntervalMs` 取（`pump.ts:531`）。B05 SPEC 第 4 条那句「每个池的唤醒间隔与在办上限来自策略」现在成立了。小出入：池级必须是正数，不能写 0 关节流，而全局可调项可以是 0（N-15）。
- **`modelFamilies` 的消费者只做了一件事**：评审任务若带 `reviewOf { family?, pool? }`，实现者同族的 worker 被排除（`match.ts:353-392`，拦下的原因记 `family_conflict`）。这不是「worker 属于哪个池看它落在哪一族」——那条类型注释（REVIEW2 F-10）仍然与实现相反。而且这段代码在生产里是死路：`reviewOf` 没有生产者（只有 `packages/task-engine/src/types.ts:125, 138` 与 `task-machine.ts:101, 132` 的透传；FIX3 报告 `:124` 自己写了），策略里没有这个池时也不排除（`match.ts:367-369, 390`）。⇒ N-16。
- **F-11 的主体没动**：没有 `pool` 的记录照样落进策略不认识的池。FIX3 报告如实写了「派单把 F-11 重定义为 modelFamilies 复活，那半不在本单」（`:48-49`）。实现者没错，是派单漏了；这条 major 只能继续开着（R3-08）。认领侧不读策略（F-50）也仍在（N-18）。

## 5. 跨切片的新组合问题

| # | 组合 | 结果 | 去向 |
|---|---|---|---|
| X-1 | FIX2 泵缺省开 × B05b 真唤醒缺省关 × FIX2 瞬态门不计 unmatched | 缺省路径每 25 分钟给同一个任务签一张没人消费的票；票占并发位 25 分钟；同池其余任务被 `pool_full` 挡住且不报警 | **R3-01** |
| X-2 | B05b 一次性 `agent exec` × F-03 四小时超时 × C07 转副驾 | 进程退出无人观察 ⇒ 僵尸 `running`；阻塞提问 / 门禁转副驾之后没有人能续跑，只能等 4 小时超时失败 | **R3-02**、**R3-10**、N-07 |
| X-3 | FIX2 令牌身份 × A3 白名单十件 × B05b 只给五件声明了 `scope_token` | 真 worker 带令牌调不了状态 / 结果，只能把令牌扔了 | **R3-03** |
| X-4 | B06a 把 worker 关进沙箱 × C07 在沙箱外、带网关环境跑工作区里的代码 | worker 可控代码以网关身份执行 | **R3-04** |
| X-5 | C07 返修回收工作区 × 泵重新点名 × 真唤醒 | 第二轮是一个新进程，从空目录重做 | **R3-07**、R3-09 |
| X-6 | needs_copilot 不计租约（`task-service.ts:3017-3019, 3031`）× 泵把「在办 + 认领未过期」计入负载（`pump.ts:820-832`）× C07 转副驾把相位拉回 `running`（`delivery-gate-service.ts:498-512`） | 这条任务在等回答的整段时间里一直占着那个并发位，并发为 1 的池整池停摆，被挡住的任务也不进 unmatched。**实测 E6c / E7**：阻塞提问（提问超时注入 8 秒）与门禁转副驾两种情形下，等待期间泵都是 `pool_full`、不签票，到点失败后才放开；生产缺省是 4 小时 | **R3-10**、N-07 |
| X-7 | F-06 真修 × F-17 / F-18 仍未接 | 泵缺省跑了，但 unmatched 只进事件与 `snapshot()`，没有「需要你」投影也没有路由——报了也没人看见 | N-14 |

## 6. findings

结构：`{ area, file, line, severity, note }`。行号按 `1d88380f`。「实测」的原始输出见 §9。

### 6.1 major（10 条）

| # | area | file | line | severity | note |
|---|---|---|---|---|---|
| **R3-01**<br>（= F-07 未修） | B05 × B05b × FIX2<br>跨切片 | `src/app/services/dispatch-pump-service.ts`；`src/core/dispatch/pump.ts`；`src/stratix-gateway/service/stratix-service.ts` | 369-377, 503-507, 528；746-756, 1086；710 | **major** | **缺省产品路径：签真票、不叫人、不报警。** 泵缺省开、真唤醒缺省关 ⇒ 日志实现下照样签 25 分钟的真票。**实测 E4-A**（真实组合根，池并发 1，入队 3 条）：`t0` 给任务 1 签票；`t0+1.5s` 无票 worker 看候选只见 `["3"]`，任务 1 是 `held_for_other`；`t0+10s` 起 `freeWorkers=0`、`blocked={"pool_full":2}`、`unmatched=0`；`t0+100s` 到 `t0+24min` 三条任务全是 `pool_full`；`t0+26min` 又给任务 1 签票；全程 `task.unmatched` 事件 0 条（瞬态过滤 `pump.ts:1086`）。同池后入队的任务饿死，日志每 25 分钟打一行「唤醒 worker=…」。无票的自报 worker 90 秒后仍能领（实测 `t0+93s` 候选 `["1"]`），所以不是全死，是泵这一半在空转。`docs/SAC-PUMP.md:246-253` 如实写了「票是真的 / 90 秒软预留 / 25 分钟占并发位」，但没写同池其余任务会被挡住且不报警。**建议**：真唤醒关着时不签票（或票随启动确认窗口收缩）；两个开关绑成一组由父会话裁口径；`wake-e2e.test.ts:278-294` 那条用例要跟着改。 |
| **R3-02**<br>（= F-05 未闭环） | B04 × B05b | `src/app/services/wake-adapter.ts`；`src/app/services/task-service.ts` | 204-212；3014-3044, 3017-3019, 3487 | **major** | **worker 进程退出没人管，回合结束规则仍然没有调用方。** 真唤醒起的进程只拿 `exit` 释放 `active` 表（`wake-adapter.ts:212`），不接 `endPullTaskRound`；`runPullTaskRound`（`task-service.ts:3487`）零生产调用方；租约过期只标过期 + epoch + 1，「相位不变、不重排、不收进程」（`:3014-3044`）。**实测 E6b-2c/2d**：租约（1.5 秒）过期并巡检后，任务停在 `running` / `lease_expired`；泵不再把它计入负载（下一拍给别的任务签了票），但没有任何东西把这条任务收尾。⇒ worker 认领后崩掉 / 用完上下文 / 提了阻塞问题就退出 ⇒ 任务永久 `running`。`sweepPullLeases` 的注释写着「拿到回答后 worker 一心跳就续上租」（`:3019`）——这预设 worker 还活着，一次性 exec 形态下没人续，也没有任何「回答后重新拉起 worker」的代码（`task-service.ts` 里没有回答 / 续跑入口）。**建议**：`handle.exit.then(...)` 里调 `endPullTaskRound`（stdout 尾部现成）；票过期 / 租约过期后由泵收尾；阻塞提问在真唤醒形态下的续跑路径要单独出设计。 |
| **R3-03**<br>（= F-01 未闭环，A1-3 / A3-3 升格） | A3 × B05b | `src/stratix-gateway/mcp/scope-guard.ts`；`src/stratix-gateway/mcp/tools/task.ts`；`src/stratix-gateway/mcp/tools/pull.ts` | 124-125, 172-180, 268；601-603, 671-695；667 | **major** | **令牌到了 worker 手里，却仍然约束不了它。** 白名单十件里 `scope_token` 只声明了五件（claim / heartbeat / complete / fail / question，`pull.ts:711, 795, 949`）；`stratix_task_status` / `stratix_task_result` / `stratix_registry` / `stratix_capability_get` 没声明，`stratix_review_submit` 尚未实现。**实测 E4-C**：`stratix_task_status + scope_token` ⇒ `invalid_arguments`「参数 scope_token 不是已知字段」。而认领回执的说明文字（`pull.ts:667`）偏偏在教 worker「以 scope_token 入参随每次调用携带 …… 查状态 / 结果」。没带令牌 = legacy 全权（`scope-guard.ts:124-125`）。**实测 E6-6**：另一个调用方不带令牌，只自报 `worker_id`（认领回执里的值）与 `claim_epoch: 1`（这正是 `task-service.ts:3305-3316` 的 `driver-fallback` 身份，两个值都猜得出），调 `stratix_task_complete` ⇒ `ok=true`，任务 `completed` / `delivered`，output 是它自己写的摘要；心跳不带任何身份也续租成功（E6-2b）。结果是守门只对「自愿带令牌」的调用成立，而真 worker 在第一件只读工具上就会被逼着把令牌摘掉。**建议**：其余四件工具补 `scope_token`（或让 schema 门对这个键放行后剥掉）；真唤醒形态下收紧「不带令牌 = 全权」；`scope-guard.ts:5` 的头注释与 `SAC-PUMP` 的说明同步改。 |
| **R3-04** | C07 × B06a<br>安全 | `src/app/services/delivery-gate-service.ts`；`src/core/pipeline/gate-table.ts` | 149-153；66-75, 116-122 | **major** | **门禁在沙箱外、带着网关完整环境变量，执行 worker 可控的代码与配置。** `spawn('bash', ['-lc', command], { env: { ...process.env } })`，不经 ProcessFactory / bwrap；`npm run` 读工作区的 `package.json`，`npx eslint` / `npx jest` 读工作区的配置与测试，`node_modules` 是 worker 可替换的软链（`task-workspace-lifecycle-node.ts:127-128`）。合同第 6 条的字面（命令串不来自 worker 输出）满足，意图（别执行 worker 的东西）没满足。`package.json` 不在保护路径里，改脚本连风险都不升。**建议**：经 ProcessFactory（B06a 的 bwrap 形态）起门禁；环境变量给白名单；`package.json` 进 `DEFAULT_PROTECTED_PATHS`。这条要父会话裁（环境白名单的范围）。 |
| **R3-05** | C07 | `src/core/pipeline/gate-table.ts` | 72；83-97 | **major** | **缺省门禁表在本部署上对正常交付必挂。** ① `eslint-changed` 把改动清单原样交给 eslint：清单里有 `.md` / `.json` ⇒ `Parsing error … non-standard`（**实测 E1d**，xargs 123）；有被删 / 改名的文件 ⇒ `No files matching the pattern`，退出码 2（**实测 E1a**）。改动清单不过滤扩展名（`delivery-gate-service.ts:361-382`）。② `md-links` 的目标用 `fs.existsSync(target)` 按 cwd 解析而不是按所在文件（`gate-table.ts:94`）：子目录文档里的相对链接全被报断链（**实测 E2a**）；清单里有已删除的 `.md` 时 `readFileSync` 直接抛 `ENOENT`（`:89`，**实测 E2b**）。必挂的后果链：返修 → 再挂 → 转副驾 → 4 小时后失败。**建议**：eslint 只收存在着的 `.js/.jsx/.mjs/.cjs/.ts/.tsx`；链接目标按 `path.dirname(f)` 解析、已删文件跳过；表里补这几条用例。 |
| **R3-06** | C07 | `src/app/services/delivery-gate-service.ts` | 147-184（170-173, 178-182） | **major** | **超时只杀 `bash`，不杀进程树，管线等孤儿。** 超时 `child.kill('SIGKILL')` 只打到直接子进程，而结果挂在 `'close'` 上——孙进程（jest 的 worker、tsc、`npm run` 底下的 node）还握着管道时 `close` 不来。**实测 E3**：300ms 超时，304ms 杀 bash，**4014ms 才 resolve**。超时因此不封顶：一个卡死的 jest 会让这条任务的门禁无限期挂着，CPU 照烧。合同写的是「timeout 到点 kill 并记 timeout: true」，`timeout: true` 记了，kill 没杀干净。**建议**：`detached` + 杀进程组（`killTree`），或直接复用 `createNodeProcessFactory`；超时后不必等 `close` 即可裁决。 |
| **R3-07** | C07 | `src/app/services/delivery-gate-service.ts` | 238-279（261）；473-497（480, 492） | **major** | **返修 = 销毁上一轮交付、从零重做。** 开返修前先 `recycleTaskWorkspace`：`worktree remove --force` / `prune` / **`branch -D`** / `fs.rm`。合同只要求「重置为 queued（同一任务可再认领）」。第二轮拿到的是基点的干净工作区加一条 ≤600 码点的附注（失败门禁名 + `logTail` 首行，`gate-executor.ts:153-158`），上一轮改了什么、为什么没过，基本无从得知；证据 `.log` 只有 ≤4000 码点尾部，`gates.json` 每轮覆盖（§3.2）。真唤醒下第二轮还是另一个进程。**建议**：返修不回收工作区（保留分支，下一轮接着改）；附注带上 `gates.json` 与各 `.log` 的路径；若确需回收，把上一轮提交号写进附注。这条要父会话裁。 |
| **R3-08**<br>（= F-11 主体未修） | A0 / A2 / B05 | `src/core/dispatch/match.ts`；`src/core/capability/types.ts` | 420；138 | **major** | **没有 `pool` 的能力记录仍然绕过整套池规则。** 池归属仍是 `record.pool ?? record.key`，`pool` 仍可选。FIX3 只做了评审族排除，报告自陈另一半不在本单（`FIX3-wave-a.md:48-49`）。REVIEW2 的实测（不写 `pool` ⇒ 策略的并发上限不生效）在本基线上没有被任何改动触及，本轮我没有重跑。**建议**：A0 侧 `pool` 必填，或登记时校验「不写 pool 则键名 ∈ 策略池名」。需父会话重新派单或裁决。 |
| **R3-09** | B05b<br>集成前置 | `src/app/services/wake-adapter.ts`；`src/stratix-gateway/service/__tests__/wake-e2e.test.ts` | 16, 76-92, 186-191；63-85 | **major**<br>（集成前置，非实现缺陷） | **真唤醒的最后一环没有证据：被叫起来的 worker 能不能连回 MCP 并真的认领。** 合同的验收只要求假 shim 的 e2e，实现者做到了；但 prompt 里没有 MCP 入口，代码里没有给 exec 传 MCP 服务器，文档里没写「openclaw 侧要先挂好 Stratix MCP」这个前提，也没有任何真机记录。另外 `--cwd` 在唤醒那一刻是空目录（仓库文件要到认领后才出现）。在拿到一条真机记录（真 openclaw、真 MCP、认领 → 交付 → C07 门禁全程）之前，`STRATIX_DISPATCH_WAKE=1` 不应当在任何真实数据目录上打开——否则就是 R3-02 的僵尸场景。 |
| **R3-10** | B04 × C07 × B05 | `src/app/services/task-service.ts`；`src/core/dispatch/pump.ts`；`src/app/services/delivery-gate-service.ts` | 3016-3031；820-832（824）；498-512 | **major** | **一条任务「等副驾」，池位就跟着被占，一直到 4 小时超时；同池被挡住的任务不进 unmatched。** 阻塞提问与门禁转副驾都落在 `running` + `needs_copilot`；租约巡检豁免这一阶段（`task-service.ts:3016-3031`），认领记录不标过期；泵把「在办 + 认领未过期」计入负载（`pump.ts:824-826`）。**实测 E6c**（真 MCP 路径提问，池 mini 并发 1，提问超时注入 8 秒）：提问后 +2.6 秒（租约 1.5 秒已过、已巡检）`claim.expiredAt` 未标；泵 `queued=1 blocked={"pool_full":1} plans=[]`；到点后任务 `failed`、`lastError="question_timeout"`，下一拍才给排队的任务签票。同池被挡住的排队任务原因是 `pool_full`——瞬态门（`pump.ts:746-756`），按 `:1086` 的过滤不会进 unmatched（E4-A 在 26 分钟里实测到同一条规则）。生产缺省 4 小时，其间没有回答 / 续跑入口（R3-02）；一次性 exec 形态下 worker 早已退出，位子上其实没有人。门禁转副驾是同一落点（`delivery-gate-service.ts:498-512`），**实测 E7**（真协议路径认领 + 交付后直接调 C07 管线，`attempts` 记 2，命令口与 git 口是假的）：交付不清认领记录（`packages/task-engine/src/task-machine.ts:144-150`；返修那一支要显式标过期 `:491`，转副驾这一支没有，实现者自己的用例也断言了这一点——`src/app/__tests__/delivery-gate-service.test.ts:290`），转副驾后任务 `running` / `needs_copilot`、`claim={epoch:1, 未标过期}`；租约过后巡检不动它；泵 `queued=1 blocked={"pool_full":1} plans=[]`。与 R3-05 叠加：两轮交付只要都碰到文档或 `package.json`，就走到转副驾 ⇒ 池停 4 小时。**建议**：转副驾 / 提问期间不计入池负载（或别用 `running` 相位）；等待超过几分钟仍无回答时发一条事件；转副驾的超时与提问超时分开定。这条要父会话裁。 |

### 6.2 minor（20 条）

| # | area | file | line | severity | note |
|---|---|---|---|---|---|
| N-01 | B05b | `src/app/services/wake-adapter.ts` | 216-236 | minor | 启动确认窗口内「退出且非 0」才算失败；**窗口内 `exit 0` 算成功**。**实测 E4-B**：shim 300ms 内 `exit 0` 且从不认领 ⇒ 只有 `task.wake_planned` / `task.wake_spawned`，没有 `wake_failed`，票活满 25 分钟。一个一起来就正常退出的 worker（比如模型什么都没做）会被当成唤醒成功。至少应要求「窗口内退出」一律算失败。 |
| N-02 | B05b | `src/app/services/wake-adapter.ts`；`src/app/services/dispatch-pump-service.ts` | 176-181, 239-251；528-546 | minor | `channel_not_supported` 也走「重试一次」；这类任务既不进 unmatched 也没有人处理，每拍重来。wake 失败无退避：泵只从自己的票据日志撤票，A1 票台那张活票还在，下一拍是 `ticket_pending`，软预留过期后再签一张新的（票台上限 512，`wake-ticket.ts:38`）。 |
| N-03 | B05b | `src/app/services/wake-adapter.ts`；`src/app/services/cli-transport/adapters/openclaw.ts` | 204；373-385 | minor | 票密钥在 argv 最后一位（prompt 是 exec 的位置参数），同用户的 `ps` 可见。合同允许「密钥只进 prompt」，单机场景可接受，记一笔；更稳的是经 stdin 交给 `openclaw agent exec`（如果上游支持）。 |
| N-04 | A3（F-02 遗留） | `src/app/services/task-service.ts` | 3017-3019 | minor | needs_copilot 期间不计租约、也没人心跳 ⇒ 令牌在「租约 + 5 分钟」后过期，而任务可以活 4 小时。回答之后原 worker 手里的令牌已经死了，只能走无令牌路径（又回到 R3-03）。 |
| N-05 | B04（A1-3 仍在） | `src/app/services/task-service.ts` | 3202-3216 | minor | `heartbeatPullTask(taskId, leaseMs)` 只收任务 id，不校验持有者 ⇒ 任何知道 task_id 的无令牌调用都能续租，FIX2 之后还会连带续令牌。**实测 E6-2b**：`stratix_task_heartbeat {task_id}` ⇒ `ok=true`、`lease_ms: 900000`。 |
| N-06 | A3（F-08 仍在） | `src/app/services/task-claim-credential.ts` | 479 | minor | `revokeTaskClaimCredential` 仍然零生产调用（全仓只有定义与 `mcp/types.ts:440` 的注释）。任务终态后令牌在 TTL 内继续有效。 |
| N-07 | C07 × F-03 | `src/app/services/delivery-gate-service.ts`；`src/core/task/worker-result.ts`；`src/app/services/task-service.ts` | 498-512；237-245；2992-3004 | minor | 门禁转副驾复用了阻塞提问的落点，兜底是 F-03 的 4 小时超时：到点后按 `question_timeout` 失败收，`lastError` 从门禁失败摘要被改成 `question_timeout`，真实原因只剩 `pipeline.question.text`（E6c-6 在阻塞提问上实测到同一次覆写；等待期间占着池位，见 R3-10）。另外同一认领在 needs_copilot 期间再调一次 `stratix_task_complete`，会重置 `askedAt` 并**再跑一整轮门禁**（管线没有「已裁决」防重入，`attempts` 不变）——worker 可以无限次触发这批 CPU 重活。 |
| N-08 | C07 | `src/core/task/worker-result.ts`；`packages/task-engine/src/task-machine.ts` | 359-364, 389-394；193 | minor | 返修预算按累计认领次数算：前面有过两次无结果回合的任务，第一次交付就门禁失败 ⇒ 直接转副驾，零返修。注释写的是「轮 = 认领并交付的一轮」，与实际计数不符。 |
| N-09 | C07 | `src/app/services/task-service.ts`；`docs/SAC-GATES.md` | 3361-3367；121, 125 | minor | 文档说 `dataDir` 与 `knownKinds`「在接线处显式传」「可经 knownKinds 注入」，但唯一的调用处两个都没传，`createTaskService` 的依赖里也没有这两个口 ⇒ 外部注不进去。今天生产两边都取 `resolveRuntimePaths()` 所以同源，只是潜在不一致。 |
| N-10 | C07 | `src/app/services/task-service.ts`；`src/app/services/delivery-gate-service.ts` | 3361-3367；443-457 | minor | 门禁管线是 `void` 发起的内存任务，裁决落库走非严格 persist、异常只打日志。门禁跑到一半进程退出，这一轮的裁决不会补做（没有重启后的续跑）。 |
| N-11 | C07 | `src/app/services/delivery-gate-service.ts`；`src/core/pipeline/gate-table.ts` | 379-383；116-122 | minor | 改动清单取不到（`git diff` 失败）时按空清单继续 ⇒ 保护路径检查被跳过（fail-open）；缺省保护清单不含 `package.json`。 |
| N-12 | C07 × 集成 | `src/app/services/delivery-gate-service.ts` | 147-184 | minor | 门禁执行没有互斥 / 排队：两条任务同时交付就是两套 typecheck ×3 + jest 并行。合同明文「不管 CPU 串行」，合规；但集成侧必须接上 cpu-lock 一类的东西，否则与 CLAUDE.md「CPU 密集型同一时间只能有一个」冲突。 |
| N-13 | B05（F-22 遗留） | `src/core/dispatch/pump.ts` | 713-714；1087-1088 | minor | `dependency_unmet` / `scope_conflict` 仍映射成 `mutex`，而它们会自己消散，超时后照样被报 unmatched；「持续超过」仍用入队时长近似。 |
| N-14 | B05 / 集成（F-17 / F-18 仍在） | `src/app/services/dispatch-pump-service.ts`；`src/stratix-gateway/service/stratix-service.ts` | 563；322 | minor | unmatched 仍没接进「需要你」（`TODO(B05 → 集成者)` 还在），`GET /api/dispatch/pump` 路由仍未挂。泵缺省开之后这两条的分量变重了：即使报了 unmatched，用户也看不见。 |
| N-15 | FIX3（A2-5 出入） | `src/core/dispatch-policy/validate.ts` | 505-508 | minor | 池级 `wakeIntervalMs` 必须是正数，不能写 0 关节流；全局 `tuning.poolWakeIntervalMs` 可以是 0。同一个量两种约束。 |
| N-16 | FIX3 | `src/core/dispatch/match.ts` | 353-392（367-369, 390） | minor | `family_conflict` 这条路在生产里走不到：`reviewOf` 没有生产者（FIX3 报告 `:124`）；策略里没有这个池时 `reviewerPoolFamilies` 回 `undefined` ⇒ 不排除（fail-open）。REVIEW2 F-10（`modelFamilies` 的类型注释与实现相反）没改。 |
| N-17 | A2-2 | `src/stratix-gateway/mcp/tools/pull.ts` | 225-234 | minor | `authorizeDriver` 在 `host.drivers` 缺席时是空操作（fail-open）。生产已接（`src/stratix-gateway/index.ts:450`），测试组合根里就是放行。 |
| N-18 | A1（F-50 仍在） | `src/app/services/task-service.ts` | 3046-3130 | minor | 认领侧不读策略、不做族排除。**实测 E4 run1**：登记表外的 `real-worker` 无票 `claim:true` 成功。 |
| N-19 | 文档 / 注释 | `src/stratix-gateway/service/stratix-service.ts`；`src/app/services/delivery-gate-service.ts`；`docs/SAC-GATES.md`；`src/stratix-gateway/mcp/scope-guard.ts` | 709；405, 521；79；5 | minor | 四处文字与实现不符：`stratix-service.ts:709`「wake 端口仍是日志实现（B05b 接真适配器）」（B05b 已接，现在是开关控制）；`delivery-gate-service.ts:405, 521` 与 `SAC-GATES.md:79`「全量封顶输出（1MB）」（落盘的是 ≤4000 码点尾部）；`scope-guard.ts:5`「worker 会话只能操作它认领的那一个任务」（无令牌调用不受约束，R3-03）。 |
| N-20 | B05（robustness） | `src/core/dispatch/match.ts` | 306-309 | minor | `tierFloorFor` 对词表外的难度值抛 `TypeError`，整拍 `decision=null`（「这一拍出错：Cannot read properties of undefined (reading 'includes')」）。**实测**：我的对照实验第一次误用了不存在的 `expert`，泵每一拍都报废，而任务一直排队。公开入口到不了（MCP 工具不暴露 `difficulty`，DAO 读口按词表筛 `task-record-dao.ts:599`），只有进程内的类型化调用方写错才会触发；记一笔，建议 `tierFloorFor` 对表外值回空数组。 |

## 7. 对 REVIEW2 遗留三件事的验收意见

### 7.1 A1-1（及同体的 A1-2）的裁决 —— **验收通过，附一条建议**

- 裁决已由父会话作出并留痕：`docs/SAC-INVARIANTS.md` §1 陈述了「拉取式认领的原子性只在单个服务进程内成立」，§1.2 摘了代码与文档的原话，REVIEW2 §1.3 的反对意见一并留痕，§1.5 写了必须回来补的两个触发条件（产品形态允许同 dataDir 起两个及以上 service 进程；认领路径挪到 service 以外的进程）。这正是 REVIEW2 要的表述方式——「这是一个已被裁决的场景」，而不是收修单自己认定的「系统不变量」。
- 我核了裁决的前提今天是否成立：生产里 `createStratixService` 只有一个调用方（`boot.ts:533`，另一个是 `scripts/smoke-service.ts`），Electron main 不建 service。成立。
- **建议**：前提没有任何东西守着。泵的 leader 租约只保护泵自己；认领、A3 的令牌登记表、C07 的门禁裁决都是无锁的读-判-写。同 dataDir 起第二个 service 进程时，REVIEW2 §1.3 末尾写的「同一个 taskId 上出现两枚有效令牌」今天照样会发生。建议把 §1.5 的触发器做成自动的：service 启动时对 dataDir 取一个廉价文件锁，或至少检测到已有持有者时告警。这样「已裁决」才不是「靠自觉」。
- A1-2 同体：用例标题已诚实（「同一事件循环里」），缺口记在 §1.2。按「已裁决、未修」关闭，不计入本轮未闭环 major。

### 7.2 令牌与租约同寿（F-02 / F-23） —— **验收通过**

- 主路径成立：令牌宽限 5 分钟（`task-service.ts:2205`），心跳续租时同步续令牌、只延不缩（`task-service.ts:2929-2938`、`task-claim-credential.ts:412-428`）；泵签的票 TTL 25 分钟 = 租约 + 10 分钟（`dispatch-pump-service.ts:68`），换过任务的票过期进留档（`wake-ticket.ts:46, 158`）。REVIEW2 实测的「干过 15 分钟令牌先死」「票比租约短 5 分钟」都不再成立。
- 遗留四条，都不挡验收：① needs_copilot 期间令牌会先于任务过期（N-04），任务本身还占着池位（R3-10）；② 心跳不校验持有者，续租连带续令牌（N-05）；③ `revokeTaskClaimCredential` 零调用，收尾不吊销（N-06）；④ 留档被 512 张挤掉后，很老的票会从「已消费」退回「无效」——极端抖动下才会发生，影响只是错误码从「票已消费」变成「票无效」。

### 7.3 A2-2 鉴权 —— **验收通过（端点级）**

- `stratix_dispatch_policy_get` / `_set` 都先过 `authorizeDriver(host, callerDriver(host))`（`tools/dispatch-policy.ts:85, 139`），读也拦、预览也拦，判法与 `stratix_task_assign` 是同一份（`tools/pull.ts:225-234`）；`drivers` 端口生产有接线（`index.ts:450`）。REVIEW2 担心的「策略读写无鉴权」闭环。
- 保留两点：鉴权粒度是「端点的缺省 driver」，不是调用方——与活跃 driver 同端点的无令牌调用者分不出来，这部分只能靠 R3-03 解决；`host.drivers` 缺席时是空操作（N-17）。调用方级身份不在本条范围。

## 8. 评审方法与证据边界

**读了什么**：REVIEW2 全文；FIX2 / FIX3 / B05b / C07 四份交付报告；COMMON、B05b、C07 三份合同；四片 diff（FIX2 `77882ca1..sac/fix2-wave-a`、FIX3 `77882ca1..sac/fix3-wave-a`、B05b `77882ca1..sac/b5b-real-wake`、C07 `7eaa92dd..sac/c07-gates`）；以及报告里引用到的源码上下文。

**实测了什么**（脚本在 `/tmp`，仓库工作树自始至终干净）：

| 编号 | 方法 | 结论 |
|---|---|---|
| E1a / E1d | 在本 worktree 里原样跑缺省 `eslint-changed` 的两种输入 | R3-05 |
| E2a / E2b | 从 `gate-table.ts` 源码常量取 `DEFAULT_MD_LINK_CHECK_COMMAND`（479 字节，逐字一致），在临时夹具仓库里跑 | R3-05 |
| E3 | 镜像 `spawnGateCommand` 的 spawn / 超时 / `close` 写法 | R3-06 |
| E4-A | `npx --no-install tsx` 直接 import 仓内真实模块，与 `wake-e2e.test.ts` 同一套组合根接线；缺省开关；用 `tick(at)` 拨时钟跑 26 分钟 | R3-01 |
| E4-B | 同上，`STRATIX_DISPATCH_WAKE=1`，注入的进程工厂 300ms 后 `exit 0` | N-01、R3-02 |
| E4-C | 同上，走真 MCP 协议路径（`server.handlePayload`） | R3-03、§2.1 |
| E4-对照 | 同 E4-A 的夹具，任务需要 `hard` 档而登记表只有 medium | F-22 的通道是好的 |
| E5 | `git rev-parse <rev>:<path>` 比四处 blob | §3.4 |
| E6 / E6b | 同 E4-C 的夹具：无票自报认领后走真协议路径，试他任务令牌、无身份心跳、自报身份冒充交付；E6b 另看租约过期之后任务与泵的状态 | §2.1、R3-03、N-05、R3-02 |
| E6c | 同上并接上提问口，提问超时经 `taskExecution.questionTimeoutMs` 注入 8 秒（`boot.ts` 不设 ⇒ 生产是缺省 4 小时） | R3-10 |
| E7 | 真协议路径认领 + 交付后，直接调 `runDeliveryGatePipeline`（工作区登记手写、`attempts` 记 2、命令口与 git 口注入假实现），再看巡检与泵 | R3-10 |

- E4 run1 里池节流参数没设对，挡住任务的原因显示成 `pool_throttled`；e4b 改正后是 `pool_full`。两者都是瞬态门，结论不受影响。
- E4-C 里 `stratix_dispatch_policy_get` 不带令牌回 `internal_error`，那是我的夹具没接 `dispatchPolicy` 端口，不是产品问题，本报告没有引用。
- **复跑的测试**：`npx --no-install jest --runInBand --silent`，定向 16 个套件（wake-adapter / wake-e2e / delivery-gate-service / dispatch-pump-service / `src/core/dispatch` / `src/core/pipeline` / scope-guard / pull / pull-result / dispatch-policy / dispatch-pump-wiring），371 个用例全过，10.5 秒，经 cpu-lock。**没有跑**全量 jest、全量 typecheck、eslint——四个交付报告自述的五条门禁我只有这一份旁证。
- **对本报告自己跑的两条 docs-only 检查**（经 cpu-lock）：`git diff --check 1d88380f..HEAD` 退出码 0；缺省 `md-links` 命令（源码常量原样）对本报告退出码 0——报告里没有任何 Markdown 链接，无可检项。
- `@stratix-rts/task-engine` 走的是 dist，dist 构建于 13:18、晚于 HEAD 的提交时间，是新鲜的。

**没验的**：

- 真机：没有起过真的 `openclaw agent exec`，R3-09 正是因此而来。
- REVIEW2 的 61 条 minor 没有逐条重数；§6.2 里承接旧编号的 7 条（N-05 / N-06 / N-13 / N-14 / N-16 / N-17 / N-18）是我这轮亲自核过的，其余的不代表已闭环。
- F-11 的 REVIEW2 实测（不写 `pool` ⇒ 并发上限不生效）本轮没有重跑，R3-08 的依据是「相关代码行没有被任何改动触及」。
- 双载体优先级是静态结论（`handlePayload` 带不了头，协议路径上没法实测；§2.1 已标注）。
- R3-10 的两个分支都是在夹具里实测的：提问超时是注入的 8 秒；转副驾那支的 `attempts: 2` 是手工设的（免走返修那支的真 git 回收），门禁命令口与 git 口是假的。生产的 4 小时与真实的两轮返修没有跑。

**模型披露**：派单称本评审跑在 glm-5.4（旗舰）上、实现者多为 glm-5.3-flash。我能核实的只有本会话的环境变量 `ANTHROPIC_MODEL=glm-5.4`；实现者实际跑在哪个模型上我无从核实，本报告也不按模型归因。本轮我没有派任何 sub-agent，全部结论是我自己读码与实测得出的。

**过程留痕**：E2 第一步因为我把清单路径写错连错了三次（违反「同一失败操作不超过 2 次」），改正后跑通；E4 的对照实验第一次用了词表外的难度值，重来了一次。两处都不影响结论，实测都留了第二次运行的输出。E6 跑了三版才对：第一版我把提问参数名写成 `text`（正确是 `question`），那一版的第 5 步作废；第二版夹具没接提问口，提问没进去，那一版的第 4 步「冒充」因租约已过期被拒，不能当冒充的证据；第三版（E6c）跑通，它的生成脚本另有一次因缩进没匹配上而没生成文件。E7 第一次因为夹具里任务的 kind 是 `code`（缺省门禁表里没有这个 kind，管线回 `no_gates`）而没触发门禁，改成 `code-light` 后跑通。报告只引用各自成立的那几步。

## 9. 附：实测记录摘录

**E1a / E1d / E2 / E3**（`/tmp/sac-r3-e1e2-8Lf5BD/rerun.log`，第二次运行）

```
== E1a
No files matching the pattern "/tmp/sac-r3-e1e2-8Lf5BD/does-not-exist.ts" were found.
exit=2
== E1d
  0:0  error  Parsing error: ESLint was configured to run on `<tsconfigRootDir>/README.md` using `parserOptions.project`:
  0:0  error  Parsing error: ESLint was configured to run on `<tsconfigRootDir>/package.json` using `parserOptions.project`:
✖ 2 problems (2 errors, 0 warnings)
exit=123 (xargs: 123 = some invocation exited 1)
== E2a: both links valid relative to docs/sub/a.md; cwd = repo root; list=docs/sub/a.md
断链 docs/sub/a.md -> ../b.md
断链 docs/sub/a.md -> sub/a.md
exit=1
== E2b: changed list names a .md that was deleted (docs/gone.md)
Error: ENOENT: no such file or directory, open 'docs/gone.md'
exit=1
== E3: command 'sleep 4; echo done'; timeout 300ms
[  304ms] timeout -> child.kill('SIGKILL')
[  305ms] event exit code=null signal=SIGKILL
[ 4014ms] event close code=null  <= executor resolves here
```

**E4-A：缺省开关，池 mini 并发 1，入队 t1 / t2 / t3**（`/tmp/sac-r3-e4/e4b.log`）

```
PUMP_WAKE_TICKET_TTL_MS=1500000（25 分钟）；tuning.poolWakeIntervalMs=9000；policy.unmatchedTimeoutMs=5000
[A t0] plans=["1"] ticketed=0 freeWorkers=0 blocked={} unmatched=0 | 任务 1:queued 3:queued 5:queued
A t0+1.5s 无票 worker claim:false 候选=["3"] excluded=["1:held_for_other"]
[A t0+10s] plans=[] ticketed=1 freeWorkers=0 blocked={"pool_full":2} unmatched=0 | 任务 1:queued 3:queued 5:queued
[A t0+20s] / [A t0+60s] 同上（ticketed=1，blocked={"pool_full":2}，unmatched=0）
A ……等软预留 90s 过期……
A t0+~93s 无票 worker claim:false 候选=["1"] excluded=[]
[A t0+100s] plans=[] ticketed=0 freeWorkers=0 blocked={"pool_full":3} unmatched=0 | 任务 1:queued 3:queued 5:queued
[A t0+5min] plans=[] ticketed=0 freeWorkers=0 blocked={"pool_full":3} unmatched=0 | 任务 1:queued 3:queued 5:queued
[A t0+24min] plans=[] ticketed=0 freeWorkers=0 blocked={"pool_full":3} unmatched=0 | 任务 1:queued 3:queued 5:queued
[A t0+26min] plans=["1"] ticketed=0 freeWorkers=0 blocked={} unmatched=0 | 任务 1:queued 3:queued 5:queued
[A t0+26min+10s] plans=[] ticketed=1 freeWorkers=0 blocked={"pool_full":2} unmatched=0 | 任务 1:queued 3:queued 5:queued
A 全程事件类型计数：{"task.wake_planned":2}
A 全程 unmatched 事件：0
```

**E4-对照：任务需要 hard 档，登记表只有 medium**（`/tmp/sac-r3-e4/e4c-hard.log`）

```
[对照 t0] decision={"queued":1,"considered":1,"workers":1,"freeWorkers":1,"candidates":0,"plans":0,…,"blocked":{"tier_insufficient":1},"unmatched":0,…}
[对照 t0+6s] decision={…,"blocked":{"tier_insufficient":1},"unmatched":1}
[对照 t0+6s] unmatched=[{"queuedMs":6000,"reason":"tier","blocks":["tier_insufficient"],"detail":"没有任何 worker 可领：tier_insufficient"}] 事件=task.unmatched
```

**E4-B：真唤醒开，shim 300ms 内 exit 0、从不认领**（`/tmp/sac-r3-e4/e4-run1.log`；该轮池节流参数未设对，原因显示为 `pool_throttled`）

```
[B t0] 事件：task.wake_planned,task.wake_spawned
[B t0+10s] ticketed=1 freeWorkers=0 blocked={"pool_throttled":1} unmatched=0
[B t0+20min] ticketed=0 freeWorkers=0 blocked={"pool_throttled":2} unmatched=0
B 全程事件类型计数：{"task.wake_planned":1,"task.wake_spawned":1}
B 任务相位：["queued","queued"]
```

**E4-C：入参令牌载体**（`/tmp/sac-r3-e4/e4-run1.log`）

```
C 认领 ok=true task=task_1796881352346_1 token=st_XN3…
C stratix_task_status + scope_token => ok=false code=invalid_arguments msg=参数 scope_token 不是已知字段
C stratix_task_status 不带令牌     => ok=true（无令牌 = legacy 全权 principal）
C stratix_dispatch_policy_get + scope_token => ok=false code=task_scope_violation msg=作用域越界：工具「stratix_dispatch_policy_get」不在作用域令牌的白名单内
C complete + 伪令牌 => ok=false code=task_scope_violation
C complete + scope_token=42（非字符串）=> ok=false code=task_scope_violation msg=作用域令牌格式不合法（应为 st_<id>.<secret>）
C complete + scope_token='' => ok=false code=task_scope_violation
```

**E4 run1 顺带**：无票 worker `claim:true` ⇒ `ok=true`（N-18）。

**E6：令牌是不是约束**（`/tmp/sac-r3-e4/e6.log`；第 5 步因我把提问参数名写错而作废，不在摘录里）

```
1. A 无票自报认领 t1 => ok=true identity=driver-fallback worker=openclaw+mini#0 token=st_… claim_epoch=1
2a. heartbeat + A 的令牌 => ok=true … lease_ms:900000
2b. heartbeat 完全不带身份（任何调用方） => ok=true … lease_ms:900000
3. complete t2 + A(t1) 的令牌（他任务令牌） => ok=false code=task_scope_violation msg=作用域越界：入参 task_id=「…_3」 与令牌绑定的任务「…_1」不符
4. status t1 + A 的令牌 => ok=false code=invalid_arguments msg=参数 scope_token 不是已知字段
6. B 冒充 A：complete t1，无令牌，worker_id=openclaw+mini#0 + claim_epoch=1 => ok=true … status:completed stage:delivered
7. 末了 t1：status=completed stage=delivered output="B 冒充 A 交付"
```

**E6b：同一夹具，先看租约过期之后**（`/tmp/sac-r3-e4/e6b.log`；这一版的提问没进去——夹具没接提问口——所以任务停在 implementing）

```
2c. 租约(1.5s)过后（已触发巡检）t1：status=running stage=lease_expired claim.expiredAt=1796883048226
2d. 泵这一拍：freeWorkers=0 blocked={} plans=["3"]
3a. heartbeat + A 的令牌 => ok=false code=task_not_claimable msg=…不在认领持有中（当前相位 running，租约已过期），无法续租
3b. heartbeat 完全不带身份 => ok=false code=task_not_claimable（同上）
3c. complete t2 + A(t1) 的令牌 => ok=false code=task_scope_violation
3d. status t1 + A 的令牌 => ok=false code=invalid_arguments
4. B 自报 worker_id=A + claim_epoch=1 => ok=false code=claim_epoch_mismatch（租约已过期 ⇒ 这一步不构成冒充的证据）
5. 末了 t1：status=running stage=lease_expired output=""
```

**E6c：阻塞提问期间占不占并发位**（`/tmp/sac-r3-e4/e6c.log`；提问超时注入 8 秒）

```
1. A 无票自报认领 t1（租约 1.5 秒）=> ok=true claim_epoch=1
2. stratix_task_question（blocking:true）+ A 的令牌 => ok=true
3. 提问后 t1：status=running stage=needs_copilot claim.expiredAt=未标过期 lastError=null attempts=1
4. 租约(1.5s)过后 +2607ms t1：status=running stage=needs_copilot claim.expiredAt=未标过期 lastError=null attempts=1
5. +2607ms 泵这一拍：freeWorkers=0/1 queued=1 blocked={"pool_full":1} unmatched=0 plans=[]
6. 提问超时(8s)到点后 +8404ms t1：status=failed stage=needs_copilot claim.expiredAt=未标过期 lastError="question_timeout" attempts=2
7. +8404ms 泵这一拍：freeWorkers=0/1 queued=1 blocked={} unmatched=0 plans=["3"]
8. 事件：["task.wake_planned"]
```

`freeWorkers` 是本拍签票之后的读数（`pump.ts:1028` 给刚签票的位记 1），第 7 步的 0 不表示位子还占着——`plans=["3"]` 才是证据。第 5 步的 `unmatched=0` 不构成证据（那时入队才 2.6 秒，低于夹具的 5 秒阈值）。

**E7：门禁转副驾之后占不占并发位**（`/tmp/sac-r3-e4/e7.log`；真协议路径认领 + 交付，C07 管线直接调，`attempts` 记 2，命令口 / git 口是假的）

```
1. A 认领（租约 1.5 秒）后经 MCP 交付 => ok=true； t1：status=completed stage=delivered claim={epoch:1, expiredAt:未标过期} attempts=1 lastError=null
2. C07 门禁管线 => outcome={"action":"needs_copilot",…,"riskEscalated":false} 日志=["[delivery-gate] … 门禁两轮未过，转副驾（needs_copilot）"]
3. 转副驾后 +9ms t1：status=running stage=needs_copilot claim={epoch:1, expiredAt:未标过期} attempts=2 lastError="typecheck：still broken"
4. 租约(1.5s)过后 +2603ms t1：status=running stage=needs_copilot claim={epoch:1, expiredAt:未标过期} attempts=2 lastError="typecheck：still broken"
5. +2603ms 泵这一拍：queued=1 blocked={"pool_full":1} unmatched=0 plans=[]
6. 事件：[]
```

**E5：task_051 两个文件的 blob**

```
src/app/services/pipeline-service.ts        7eaa92dd / 1d88380f / sac/c07-gates / origin/master 均为 a732c6235250b771d4748d87bf20293ca5785cb0
src/app/__tests__/pipeline-service.test.ts  同上四处均为 31acfad84b6645f5b74798c412936fc5a05feb5a
git diff --quiet origin/master 1d88380f -- <两个文件>  exit=0
git diff --numstat 7eaa92dd 1d88380f -- src/app/services/task-service.ts  9	0
```
