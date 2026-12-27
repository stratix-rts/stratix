# A0 · 标签词表 + 能力登记表 —— 交付报告

> 调度代码化（SAC）批次 1 · 切片 A0。合同：`specs/COMMON.md` + `specs/A0-labels-capability.md`；设计背景 `DESIGN.md` §4、§5.1。
> 现场：worktree `/home/hotjp/Work/stratix-sac-a0`，分支 `autopilot/sac-a0-labels-capability`，基线 `origin/master` = `a950f387`。Node `v23.11.1`，npm `10.9.2`，2026-12-10。
> 读法：先看 §0；评审看 §5（偏差）与 §6（门禁）；集成前看 §8。
> 路径约定：省略前缀 `src/`（`core/labels/vocabulary.ts` 即 `src/core/labels/vocabulary.ts`）；`docs/`、`tests/`、`packages/` 写全。`specs/` 与 `DESIGN.md` 指合同目录 `/home/hotjp/.openclaw/workspace/research/designs-2026-12-09/sac/` 下的文件。file:line 以 `4f3684b4` 为准（之后的提交只加本报告）。

## 0. 结论

1. **合同做完并落盘**：两个纯模块（`core/labels`、`core/capability`）、两个原子写落盘 store、三件 MCP-only 工具（`stratix_label_define` / `stratix_capability_get` / `stratix_worker_profile_set`）、两个新错误码（`unknown_label` / `capability_not_found`）、MCP-SPEC §2.26–§2.28。A0 自带 10 个测试文件 245 例，全过。
2. **五条门禁在代码定稿提交 `4f3684b4` 上全过**：typecheck 三条 0 错；eslint 19 个改动的源码文件 0 问题；定向 jest 35 套 623 例 + 架构 5 套 31 例；全量 556 套 9249 例 0 失败（19 skipped，与基线一致）；`diff --check` 无输出。输出见 §6。
3. **留给集成与后续切片的三件事**：引用计数端口 `countLabelReferences` 没接真实实现（现在词表里任何标签都能移除）；三件工具不在副驾白名单、也只挂在公共 `/mcp` 的 host 上；MCP-SPEC 的版本号 / 节号 / 排序位与工具件数断言会与 A1 / A2 / A3 撞车。见 §8。

没有 push、没有开 PR、没有 merge、没有 amend、没有切分支；没有在 `/home/hotjp/Work/stratix` 与 `/home/hotjp/Work/stratix-autopilot` 两个检出里改任何东西。一处不合规矩的地方要说明：收尾时为了核对这句话，对这两个检出各跑了一次 `git rev-parse` 与 `git status --short`。它们是只读查询，不改工作树、分支与引用，但 `git status` 可能刷新了各自的 index 缓存，而且这违反了「git 一律 `git -C` 本 worktree」的字面要求；本接手其余的 git 命令都只对本 worktree 执行。

## 1. 现场与接手情况

### 1.1 提交

| 提交 | 内容 | 规模 |
|---|---|---|
| `b163e6e0` | 接手时已在分支上：前两任子 agent 的成果落成的基线提交 | 23 文件 +3508 / −1 |
| `30f34705` ① | 接手收尾 ①：定向测试转绿；`labels` 改为原样读入；补齐落盘 / patch / 词表工具的测试；工具件数断言 31 → 34 | 11 文件 +1067 / −25 |
| `a0683b05` ② | 接手收尾 ②：两件能力登记表工具的单测（71 例）；`via_tool` 键名提示 | 2 文件 +921 / −1 |
| `4f3684b4` ③ | MCP-SPEC 追加 §2.26–§2.28 与配套登记（v1.26） | 1 文件 +287 / −8 |
| `6fbf917a` ④ | 交付报告：改动清单、偏差与取舍、五条门禁输出、给集成者的提示 | 1 文件 +339 |
| 本提交 | 报告更正：§0 末句写准对两个禁碰检出的处理 | 1 文件 |

到 `4f3684b4` 合计 33 文件 +5761 / −13（新建 24、修改 9）。

### 1.2 任务书与现场不符的地方

任务书写的是「worktree 里全是未提交改动……没有提交」。实际情况（已核对 git log 与接手时的日志）：

- 分支上**已有**基线提交 `b163e6e0`（02:13），把前两任的成果落了盘。本接手没有 amend 它，也没有重做。
- 基线之上另有一层**未提交的半截改动**。已改未提交 5 个：`core/capability/patch.ts`、`core/capability/registry.ts`、`stratix-gateway/mcp/__tests__/character-edit.test.ts`、`stratix-gateway/mcp/__tests__/registry.test.ts`、`stratix-gateway/mcp/__tests__/transport.test.ts`。未跟踪 5 个：`app/__tests__/persistence/capability-store.test.ts`、`app/__tests__/persistence/label-store.test.ts`、`core/capability/__tests__/patch.test.ts`、`core/capability/text.ts`、`stratix-gateway/mcp/__tests__/labels.test.ts`。
- 半截状态：`npm run typecheck` 与 `typecheck:app` 通过；`typecheck:tests` 挂 3 处（`stratix-gateway/mcp/__tests__/labels.test.ts` 第 86 / 100 / 119 行，TS2352：`handlePayload` 返回 Promise，三处 `tools/list` 漏了 `await`）；定向 jest 是 `Test Suites: 2 failed, 32 passed, 34 total`、`Tests: 3 failed, 545 passed, 548 total`，挂在 `stratix-gateway/mcp/__tests__/labels.test.ts` 两例（漏 `await`；标签被 trim 洗白）与 `core/capability/__tests__/patch.test.ts` 一例（剧本删光后 `templates` 键该消失而没消失）。两件能力登记表工具当时没有任何测试。
- 处置：补完这一层，不重写 —— ① 让定向转绿并补齐 store / patch / 词表工具的测试，② 补两件能力登记表工具的测试，③ 写 MCP-SPEC，④ 本报告。

## 2. 改了什么（文件清单）

### 2.1 新建的源码（14 个，2548 行）

| 文件 | 行 | 内容 |
|---|---|---|
| `core/labels/vocabulary.ts` | 292 | 词表类型、`parseLabel` / `isLabel` / `formatLabel`、`validateLabels`、起始词表、`addLabel` / `removeLabel`、引用计数端口与恒回 0 的缺省实现 |
| `core/labels/index.ts` | 13 | 桶文件 |
| `core/capability/types.ts` | 152 | 档位 / 任务族 / 模态 / 证据 / 记录 / 登记表的类型（`ModalitySupport` 也在这里，见 §5 第 4 条） |
| `core/capability/tier.ts` | 124 | `deriveTier` / `applyTrackRecord` / `tierCovers`、缺省阈值 |
| `core/capability/modality.ts` | 85 | `hasModality` / `isModalityAvailable` / `supportedModalities` / `parseModalitySupport` |
| `core/capability/match.ts` | 59 | `canTakeDifficulty` / `modalityGap` |
| `core/capability/registry.ts` | 328 | 键的解析（`<通道>+<模型>`）、记录的落盘校验、排序、查找、各上限常量 |
| `core/capability/patch.ts` | 436 | `applyCapabilityPatch`：给了的字段才动、映射逐键合并、`null` 清除，以及各条拒绝路径 |
| `core/capability/text.ts` | 27 | `isTemplateText`（章程 / 剧本正文的形状判据，registry 与 patch 共用） |
| `core/capability/index.ts` | 21 | 桶文件 |
| `app/services/persistence/label-store.ts` | 180 | `createNodeLabelStore`（`load` / `save`）与文件形状的纯函数 |
| `app/services/persistence/capability-store.ts` | 170 | `createNodeCapabilityStore`（`load` / `save`）与文件形状的纯函数 |
| `stratix-gateway/mcp/tools/labels.ts` | 211 | `stratix_label_define` |
| `stratix-gateway/mcp/tools/capability.ts` | 450 | `stratix_capability_get`、`stratix_worker_profile_set`，以及线上格式（snake_case）与领域格式（camelCase）的互转 |

### 2.2 新建的测试（10 个，2838 行，245 例）

| 文件 | 例数 |
|---|---|
| `core/labels/__tests__/vocabulary.test.ts` | 23 |
| `core/capability/__tests__/tier.test.ts` | 21 |
| `core/capability/__tests__/modality.test.ts` | 11 |
| `core/capability/__tests__/match.test.ts` | 18 |
| `core/capability/__tests__/registry.test.ts` | 11 |
| `core/capability/__tests__/patch.test.ts` | 32 |
| `app/__tests__/persistence/label-store.test.ts` | 19 |
| `app/__tests__/persistence/capability-store.test.ts` | 18 |
| `stratix-gateway/mcp/__tests__/labels.test.ts` | 21 |
| `stratix-gateway/mcp/__tests__/capability.test.ts` | 71 |

### 2.3 修改的既有文件（9 个）

`docs/MCP-SPEC.md`（+287 / −8）、组合根 `stratix-gateway/index.ts`（+12）、共享文件 4 个（`stratix-gateway/mcp/server.ts`、`stratix-gateway/mcp/envelope.ts`、`stratix-gateway/mcp/types.ts`、`stratix-gateway/mcp/context.ts`），COMMON 点名的共享测试 2 个（`stratix-gateway/mcp/__tests__/registry.test.ts`、`stratix-gateway/mcp/__tests__/transport.test.ts`），以及一个不在共享文件清单里的测试（`stratix-gateway/mcp/__tests__/character-edit.test.ts`）。逐项增量见 §7。

## 3. 对照 SPEC：做成了什么

### 3.1 「要做」五项

| SPEC 条目 | 落点 |
|---|---|
| 1 词表：形式、`parseLabel` / `isLabel` | `core/labels/vocabulary.ts:18`、`:47`、`:55`（依次是 `LABEL_NAMESPACES`、`parseLabel`、`isLabel`）；正则 `^(kind\|lang\|domain\|skill):([a-z0-9-]+)$` |
| 1 `validateLabels`：不在词表的回 `unknown_label` 并列出 | `core/labels/vocabulary.ts:141` → `{ valid: true }` 或 `{ valid: false, code: 'unknown_label', unknown }` |
| 1 起始词表（21 个） | `core/labels/vocabulary.ts:114`、`:122`（依次是 `INITIAL_LABEL_VOCABULARY`、`createInitialVocabulary`） |
| 1 `addLabel` / `removeLabel`，移除前查引用计数；端口恒回 0 的缺省实现 | `core/labels/vocabulary.ts:214`、`:251`、`:160`、`:167`（依次是 `addLabel`、`removeLabel`、端口 `LabelReferenceCounter`、恒回 0 的缺省实现 `noLabelReferences`；`:167` 处的注释写明由后续切片接上） |
| 2 `core/capability/types.ts`：档位、任务族、模态、`CapabilityRecord` | `core/capability/types.ts:21`、`:27`、`:40`、`:125` |
| 2 `core/capability/tier.ts`：`deriveTier`、`applyTrackRecord`，阈值是入参 | `core/capability/tier.ts:58`、`:88`；缺省 `DEFAULT_TIER_THRESHOLDS`（`core/capability/tier.ts:40`）= 0.6 / 0.05 / 0.7 / 0.8 / 2 / 20 |
| 2 `core/capability/modality.ts`：`hasModality`、`isModalityAvailable` | `core/capability/modality.ts:43`、`:54`（`ModalitySupport` 的位置见 §5 第 4 条） |
| 2 `core/capability/match.ts`：`canTakeDifficulty`、`modalityGap` | `core/capability/match.ts:36`、`:53` |
| 3 落盘 `load` / `save`，坏文件降级并打日志 | `app/services/persistence/label-store.ts:132` / `:159`；`app/services/persistence/capability-store.ts:122` / `:149`（词表的降级取值见 §5 第 2 条） |
| 4 三件 MCP 工具 | `stratix-gateway/mcp/tools/labels.ts:124`（排序位 29.1）；`stratix-gateway/mcp/tools/capability.ts:281`（29.2）、`:354`（29.3） |
| 4 组合根接线（照 `evalLoops` 的先例） | 先例是「组合根造好实现 → 传进 `createCoreMcpHost` → 工具经 `host.<端口>` 用」（`stratix-gateway/index.ts:411` 的 `evalLoops: booted.evalLoops`）。A0 同款：`stratix-gateway/index.ts:399-400` 造两个 store，`:407-408` 传给 host；`stratix-gateway/mcp/context.ts:219-220` 没给就不挂键，工具遇到端口不在如实报 `internal_error` |
| 4 鉴权 | 见 §4.2 |
| 5 新错误码 | `stratix-gateway/mcp/types.ts:219`、`:224`；`stratix-gateway/mcp/envelope.ts:146-155` |

SPEC 没点名、为工具与落盘所需而加的：`core/capability/registry.ts`（键解析、记录校验、上限）、`core/capability/patch.ts`（`stratix_worker_profile_set` 的核心）、`core/capability/text.ts`，以及 `supportedModalities`、`parseModalitySupport`、`tierCovers`、`emptyVocabulary` / `normalizeVocabulary` / `listLabels` / `hasLabel` / `countLabels` / `formatLabel`。

### 3.2 「验收」四行

| SPEC 验收 | 用例 |
|---|---|
| 词表：四种命名空间 | `core/labels/__tests__/vocabulary.test.ts:41` |
| 词表：未知标签被拒并列出 | `core/labels/__tests__/vocabulary.test.ts:157`、`:166`；工具面 `stratix-gateway/mcp/__tests__/capability.test.ts:692`；`stratix-gateway/mcp/__tests__/labels.test.ts:270` |
| 词表：有引用的标签不能移除 | `core/labels/__tests__/vocabulary.test.ts:223`、`:234`；工具面 `stratix-gateway/mcp/__tests__/labels.test.ts:282`、`:294` |
| 档位：四条规则各一例 | `core/capability/__tests__/tier.test.ts:48`、`:54`、`:59`、`:64` |
| 档位：连败降档一例 | `core/capability/__tests__/tier.test.ts:119`（`:123`–`:185` 另有十例边界） |
| 模态：具备且通道可用 → 可用；具备但通道不可用 → 不可用；未具备 → 不可用 | `core/capability/__tests__/modality.test.ts:60`、`:64`、`:68` |
| 工具：三个工具的 schema 与回执形状 | schema：`stratix-gateway/mcp/__tests__/labels.test.ts:87`、`:103`；`stratix-gateway/mcp/__tests__/capability.test.ts:205`、`:216`、`:420`、`:430`。回执：`stratix-gateway/mcp/__tests__/labels.test.ts:142`、`:165`、`:260`；`stratix-gateway/mcp/__tests__/capability.test.ts:238`、`:248`、`:329`、`:513` |
| 工具：落盘往返 | `app/__tests__/persistence/label-store.test.ts:50`；`app/__tests__/persistence/capability-store.test.ts:87`；工具面 `stratix-gateway/mcp/__tests__/labels.test.ts:165`；`stratix-gateway/mcp/__tests__/capability.test.ts:556` |
| 工具：坏文件降级 | 落盘件：`app/__tests__/persistence/label-store.test.ts:118-131`（七种坏文件各一例：不是合法 JSON、顶层不是对象、版本号不认识、缺 savedAt、labels 不是对象、命名空间不是数组、名字不合法）、`:133`（读不出来）、`:140`（下一次落盘把坏文件盖掉）；`app/__tests__/persistence/capability-store.test.ts:140-154`（八种坏文件）、`:156`。工具面：`stratix-gateway/mcp/__tests__/labels.test.ts:312`、`:324`；`stratix-gateway/mcp/__tests__/capability.test.ts:858`、`:874`、`:888` |

三件工具的完整 schema、回执样例与错误表在 `docs/MCP-SPEC.md` §2.26–§2.28。样例取自真 server + 真落盘（临时目录）的实跑回执；文档与线上的一致性用一次性脚本对账过（三件工具的 description 逐行、`inputSchema`、代码围栏可解析）。

## 4. SPEC 点名要写明的两件事

### 4.1 原子写的先例

- 先例：`app/services/rate-limit-breaker-store-node.ts:80-98` 的 `save`（文件名带 `-store-node` 后缀，不是 SPEC 里写的 `rate-limit-breaker`）。
  - `app/services/rate-limit-breaker-store-node.ts:81`：临时文件名 `<目标>.<pid>.<随机数>.tmp`，随机数是 `Math.random()` 的十六进制。
  - `app/services/rate-limit-breaker-store-node.ts:83`：先 `fs.mkdirSync(dataDir, { recursive: true })` 建目录。
  - `app/services/rate-limit-breaker-store-node.ts:84-85`：`fs.writeFileSync` 写临时文件 → `fs.renameSync` 改名。
  - `app/services/rate-limit-breaker-store-node.ts:87-92`：失败时删临时文件；`:93` 的注释写明**写失败只记日志、不抛**。
- A0 的两个 store 照这个做：`app/services/persistence/label-store.ts:159-178`、`app/services/persistence/capability-store.ts:149-168`（同样先建目录、再写临时文件、再改名，失败时清临时文件）。与先例有两处不同：① `writeFileSync` 带 `flag: 'wx'`：临时文件已存在就失败，不覆盖（失败后的清理会删掉这个同名临时文件；名字里带 `randomUUID()`，撞名可以忽略）；② **写失败记日志后抛错**（`app/services/persistence/label-store.ts:176`、`app/services/persistence/capability-store.ts:166`），理由见 §5 第 3 条。
- 用的都是同步 IO，与先例一致；体量与耗时见 §5 第 10 条的实测。

### 4.2 鉴权怎么判的

1. 读 `stratix_driver_status` 的实现：`stratix-gateway/mcp/tools/driver.ts:16-43`。handler 里先取端口：`stratix-gateway/mcp/tools/driver.ts:31` 的 `const service = drivers(host)`；`drivers(host)`（`stratix-gateway/mcp/tools/driver.ts:7-14`）只做一件事：`host.drivers` 端口不在就抛 `internal_error`，在就返回。整个工具没有调用 `authorize`，也不读任何调用方身份。同文件的写工具 `stratix_driver_claim`（`stratix-gateway/mcp/tools/driver.ts:45` 起）一样只查端口在不在。
2. 全仓交叉核对：`authorize` 在工具层只有三处调用 —— `stratix-gateway/mcp/tools/task.ts:509`、`:560`、`:956`（带 `driver` 身份的派单 / 停止类工具，被拒抛 `driver_not_active`）。其余配置类工具同 `stratix_driver_status`：`stratix_context_get` / `_append` / `_compact` 也只查端口（`stratix-gateway/mcp/tools/context-file.ts:28-35`）。
3. 所以「现行做法」= **工具层不做调用方鉴权，边界在传输层**：`/mcp` 默认只绑 `127.0.0.1`（`stratix-gateway/index.ts:191`，`BIND_ADDRESS` 可改），MCP 的 HTTP 传输层只读 `content-type` 与 `accept` 两个头（`stratix-gateway/mcp/transport/http.ts:145`、`:167`），没有入站鉴权。`driver` 是自报字符串，`authorize` 也只是「这个自报的 driver 是不是本项目的活跃 driver」的编排者仲裁（`app/services/task-driver.ts:34` 接口、`:116` 实现），不是身份认证。
4. 三件 A0 工具照此办理：不调 `authorize`、不读身份，只查端口在不在（没接 store ⇒ `internal_error`）。没有另立一套鉴权口径 —— 那会成为本切片自定、与现有工具不一致的规则。
5. 这意味着：**现在任何能连上 `/mcp` 的进程都能改词表、改画像声明**。这是既有配置类工具的同款现状，不是 A0 新开的口子；真正的调用方鉴权是 A3 的事（作用域令牌 + 中央 scope guard）。A3 的任务 principal 白名单里有 `stratix_capability_get`、没有两件写工具，即 worker 会话只能读登记表、不能改调度配置，与这两件的定位一致，A0 不需要为 A3 预改什么。

## 5. 与 SPEC 的偏差与取舍

1. **任务书与现场不符**：见 §1.2。
2. **词表的坏文件降级到起始词表，不是空词表。** SPEC 写「坏文件降级为空并打日志」。登记表照做（坏文件 ⇒ 空表 + 日志）；词表没有照字面做：坏文件 ⇒ 起始词表（21 个内置标签）+ 日志。理由是「空」对词表不是中性状态 —— 词表空了，`kind:tests` 这类内置标签全部变成 `unknown_label`，一个损坏文件就会让所有带标签的任务和画像被拒，直到有人把 21 个标签手工加回去。文件不存在时也回起始词表（首次启动的正常状态，不记日志）。降级只丢后加的标签；下一次成功落盘会把坏文件盖掉（`app/__tests__/persistence/label-store.test.ts:140`、`stratix-gateway/mcp/__tests__/labels.test.ts:324`）。
3. **写失败抛错，不吞。** 先例 `app/services/rate-limit-breaker-store-node.ts:93` 写失败只记日志；这里两个 store 记日志后抛，工具层翻成 `internal_error`。理由：这是写工具唯一的落点，调用方拿到成功回执就必须真的落了盘；先例是「结算顺带存快照」，存不下不影响本轮，语义不同（`app/__tests__/persistence/label-store.test.ts:100`、`stratix-gateway/mcp/__tests__/capability.test.ts:900`）。
4. **`ModalitySupport` 定义在 `core/capability/types.ts:58`，不在 `core/capability/modality.ts`。** SPEC 把它列在 modality.ts 下。`CapabilityRecord`（`core/capability/types.ts:134`）要引用它，放在 modality.ts 会与 types.ts 成环（`core/capability/modality.ts:12` 的注释写明了）。函数仍在 `core/capability/modality.ts`。
5. **`stratix_label_define` 带 `action` 枚举。** 形状是 SPEC 逐字给的，但与 MCP-SPEC §1.1 ③ 及附录 C「禁止 `action` 万能参数」不一致。按切片合同实现，并在 §2.26 里与 §5.5 版本行里标了 ⚠️，留给评审裁决。
6. **`stratix_worker_profile_set` 的词序是「域_资源_动词」。** 名字是 SPEC 逐字给的；MCP-SPEC §1.1 ① 的形态是 `stratix_<域>_<动词>_<资源>`。既有工具里有同款词序的先例（`stratix_atlas_dispatch_status`，`stratix-gateway/mcp/tools/atlas.ts:235`）。没有改名；MCP-SPEC §4.2 的动词登记里写了理由。
7. **多了两个文件型持久化面。** MCP-SPEC §3.1 写「MCP 不新增持久化表」。A0 SPEC 明确要求 `<dataDir>/label-vocabulary.json` 与 `<dataDir>/capability-registry.json`，既有的项目上下文文件（MCP-SPEC §2.23–§2.25）是同类先例（文件型、不进 WorldState 与 SQLite）。按 A0 SPEC 做；§3.1 的表没有改（改它等于替评审改铁律的措辞），改在 §5.5 版本行里标了 ⚠️。这一条宜在批次层面统一裁决：A2（`dispatch-policy.json` 与审计 `.jsonl`）、A3（`task-claim-credentials.json`）是同样的做法。
8. **新错误码只加了 SPEC 点名的两个，其余拒绝都走 `invalid_arguments`。** core 层的失败码比线上多（`invalid_label` / `duplicate_label` / `label_capacity_exceeded` / `label_in_use` / `invalid_key` / `invalid_patch` / `registry_full`）。到了工具层：`unknown_label` 原样出；`label_in_use` 带引用计数（`details.tasks` / `details.profiles`）走 `invalid_arguments`；其余同样走 `invalid_arguments`。SPEC 说「有引用的标签不能移除」但只点名两个新码，所以没有自创第三个。`internal_error` 只用于端口未接与写失败。
9. **引用计数端口没接真实实现。** 组合根（`stratix-gateway/index.ts:402`）没有传 `countLabelReferences`，工具用 `core/labels` 恒回 0 的缺省实现。后果：**现在词表里任何标签都能移除，包括画像正在用的**。「有引用不能移除」的逻辑在 core 里有用例（`core/labels/__tests__/vocabulary.test.ts:223`、`:234`），工具层也按端口注入测过（`stratix-gateway/mcp/__tests__/labels.test.ts:282`、`:294`），接上真实计数即生效。没接的原因：任务记录还不带标签（A1 的事），任务侧没有可数的引用；画像侧现在就能数，见 §8 第 2 条。
10. **加了一组上限（SPEC 没给）。** 按仓库的硬约束（数据要有上界、列表默认有界）定的，位置在 `core/capability/registry.ts:42-60`、`core/labels/vocabulary.ts:32`、`core/capability/modality.ts:22-24`、`stratix-gateway/mcp/tools/labels.ts:35`（通道名长度 64 没有独立常量，写在 `core/capability/registry.ts:63` 的正则里）：

    | 上限 | 值 |
    |---|---|
    | 每个命名空间的标签数 | 128 |
    | 单次 add / remove 的标签条数 | 64 |
    | 登记表记录数 | 64 |
    | 每条记录的标签数 | 64 |
    | 每条记录的剧本份数 / 章程码点数 / 单份剧本码点数 | 16 / 6000 / 3000 |
    | key 长度 / 通道名长度 | 200 / 64 |
    | 模型名长度 / `via_tool` 长度 / `probe` 长度 | 128 / 128 / 500 |
    | `pool` 长度 / `concurrency` | 64 / 64 |
    | 每个任务族的后验结果条数 | 256 |

    超限的拒绝：词表侧 core 报 `label_capacity_exceeded`、登记表满 core 报 `registry_full`，线上都是 `invalid_arguments`（登记表的 hint 说明没有删除工具）。

    **实测的代价**（一次性脚本：真 store 写临时目录，11 次取中位）：

    | 场景 | 文件 | `save` | `load` |
    |---|---|---|---|
    | 登记表按上限填满（64 条，每条章程 6000 码点 + 16 份 × 3000 码点，全中文） | 18.9 MiB | 105 ms | 132 ms |
    | 登记表现实用量（64 条，每条章程 60 字 + 4 份 × 80 字，每族 20 条后验） | 866 KiB | 3.9 ms | 3.7 ms |
    | 词表填满（4 × 128 个标签） | 8 KiB | 0.37 ms | 0.12 ms |

    读是整文件同步读 + 校验，每次调用都会阻塞 service 进程这段时间。日常用量在毫秒级；上限是理论最坏值，要有人把每条画像的模板都写满才碰得到。要收紧只动 `core/capability/registry.ts` 的三个模板上限（代码、测试、MCP-SPEC §2.28 的 `maxLength` 一起改）。
11. **线上键名与落盘键名不同。** 线上（工具入参与回执）用 snake_case：`via_tool` / `first_pass` / `out_of_scope` / `evaluated_at` / `modalities_supported` / `playbook_count`；落盘与 core 用 camelCase：`viaTool` / `firstPass` / `outOfScope` / `evaluatedAt`。转换只在工具层。SPEC 没规定键名风格，这里是跟现有工具的线上格式走。副作用：core 的拒绝话里写的是 `viaTool`，工具层对这类拒绝的 hint 点明线上写法是 `via_tool`（`stratix-gateway/mcp/__tests__/capability.test.ts:788`）。
12. **读盘对「不认识但无害」的内容宽容，只对真坏的文件降级。** 多余字段不致命；不认识的枚举键（以后版本新增的模态 / 任务族）跳过；缺席的任务族按 `unknown`。降级会丢数据，只该留给真坏的文件（JSON 解析失败、形状不对、记录的 key 重复）（`core/capability/__tests__/registry.test.ts:190`、`app/__tests__/persistence/capability-store.test.ts:163`、`app/__tests__/persistence/label-store.test.ts:151`）。
13. **`stratix_capability_get` 不分页。** SPEC 把入参定成 `{ key? }`、「缺省列全部」，所以没有加分页参数；列表回摘要，回执带 `returned` / `total` / `truncated`，但 `truncated` 恒为 `false`。实测回执体量（真 server 实跑）：64 条 × 每条 64 个标签 ⇒ 113 KiB；64 条 × 每条 6 个标签 ⇒ 33 KiB —— 条数到上限时都远超 MCP-SPEC §1.4 ④「单次默认响应 ≤ 约 800 token」的缺省目标，条数少时按比例小。要收窄有两个纯增量的做法：加可选 `limit`（超出时 `truncated: true`），或列表摘要不带 `labels`。两者都改回执形状，属于规范决定，没有在本切片自作主张。
14. **MCP-SPEC 除了追加，原地处改了 8 行。** 抬头版本号（v1.25 → v1.26）、目录、§3.4 的只读 / 写清单三处、§4.2 的域清单一行、附录 A 两行 —— 为保持文档为真而改；其余 279 行全是追加。
15. **`stratix_label_define` 的 `labels` 原样读入，不 trim。** `stratix-gateway/mcp/args.ts` 的 `optionalStringArray` 会把每一项 trim 掉；而标签形式明确不许空白，trim 之后带空白的标签会被悄悄洗成另一个标签。所以在 `stratix-gateway/mcp/tools/labels.ts` 里自带 `readLabels`。`key` 走通用的 `requireString` / `optionalString`（会 trim），与其它工具一致。
16. **工具件数断言 31 → 34，动了一个不在共享文件清单里的测试。** `stratix-gateway/mcp/__tests__/character-edit.test.ts:278-280` 有全局 `registry.size` 断言，不在 COMMON 列的共享文件里，但不改它全量门禁过不了；只改了标题里的件数与那个数字（+2 / −2）。`stratix-gateway/mcp/__tests__/registry.test.ts` 与 `stratix-gateway/mcp/__tests__/transport.test.ts` 各在位次清单末尾追加三个名字；它们的用例标题原本写「二十七件」（清单实际是 31 件，标题早已过期），一并改成「三十四件」。
17. **文件不存在时不记日志。** SPEC 只说坏文件要打日志；「从没写过」是事实不是故障，两个 store 都不记（`app/__tests__/persistence/label-store.test.ts:44`、`app/__tests__/persistence/capability-store.test.ts:82`）。
18. **值没变的 patch 仍会落盘一次。** 对同一条记录重发同样的 patch，回执是 `created: false`、`changed: []`，但文件会重写（只有 `savedAt` 变）。`stratix_worker_profile_set` 的成功路径上只有一次 `saveRegistry`（`stratix-gateway/mcp/tools/capability.ts:437`），没有为「无变化」加分支。
19. **一处注释说得比事实绝对。** `stratix-gateway/mcp/tools/labels.ts:13` 与 `stratix-gateway/mcp/tools/capability.ts:14` 写「边界在端点：/mcp 只绑 127.0.0.1」—— 这是缺省值，设了 `BIND_ADDRESS` 可以改（`stratix-gateway/index.ts:191`）。它复述的是 MCP-SPEC §5 的安全边界要求；工具行为不依赖这句话（不做鉴权，见 §4.2），但靠这句话判断安全边界的人需要知道缺省值可以被改掉。

## 6. 五条门禁（真实输出）

五条都跑在 `4f3684b4` 上（最后一次改到源码 / 测试 / `docs/MCP-SPEC.md` 的提交），经 `cpu-lock.sh` 串行，Node `v23.11.1`。之后的提交只动本报告这一个 Markdown 文件：已核对没有任何 jest 测试读取仓根 `reports/` 目录（`src/**`、`tests/**`、`packages/**`、`scripts/**` 的测试文件里出现的 `reports/` 全是字符串字面量或 Playwright 截图的输出路径，Playwright 不在 jest 的 `testMatch` 里；也没有测试全仓扫 md 文件），所以 ①–④ 的结果不受它影响。报告提交 `6fbf917a` 上复跑了 ⑤（仍为空输出，退出码 0）与 ③ 的原命令（仍是 35 套 623 例、架构 5 套 31 例）；之后的更正提交也只动本报告。

### ① typecheck

```
$ bash /home/hotjp/.openclaw/workspace/tmp/sac/cpu-lock.sh bash -c 'set -e; npm run typecheck && npm run typecheck:app && npm run typecheck:tests'
[cpu-lock] 开始：bash -c set -e; npm run typecheck && npm run typecheck:app && npm run typecheck:tests
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit
> stratix@0.1.0 build:task-engine
> npm --prefix packages/task-engine run build
> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')" && node scripts/write-dist-manifest.mjs
[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-sac-a0/packages/task-engine/dist/build-manifest.json fingerprint=ae8a857d2b1ca6fe959e2113faaa09316cdcf12495538e952e935b52daf84044 files=9
> stratix@0.1.0 typecheck:app
> npm run build:task-engine && tsc -p tsconfig.app.json --noEmit
> stratix@0.1.0 build:task-engine
> npm --prefix packages/task-engine run build
> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')" && node scripts/write-dist-manifest.mjs
[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-sac-a0/packages/task-engine/dist/build-manifest.json fingerprint=ae8a857d2b1ca6fe959e2113faaa09316cdcf12495538e952e935b52daf84044 files=9
> stratix@0.1.0 typecheck:tests
> npm run build:task-engine && tsc -p tsconfig.test.json --noEmit
> stratix@0.1.0 build:task-engine
> npm --prefix packages/task-engine run build
> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')" && node scripts/write-dist-manifest.mjs
[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-sac-a0/packages/task-engine/dist/build-manifest.json fingerprint=ae8a857d2b1ca6fe959e2113faaa09316cdcf12495538e952e935b52daf84044 files=9
[cpu-lock] 结束 exit=0：bash -c set -e; npm run typecheck && npm run typecheck:app && npm run typecheck:tests
```

### ② eslint（只列改动的源码文件，19 个，不含测试文件）

```
$ bash /home/hotjp/.openclaw/workspace/tmp/sac/cpu-lock.sh bash -c 'set -e; cd /home/hotjp/Work/stratix-sac-a0; npx eslint --max-warnings 0 --format json --output-file /tmp/sac-a0-takeover/gate2-final.json $(cat /tmp/sac-a0-takeover/changed-sources.txt)'
[cpu-lock] 开始：bash -c set -e; cd /home/hotjp/Work/stratix-sac-a0; npx eslint --max-warnings 0 --format json --output-file /tmp/sac-a0-takeover/gate2-final.json $(cat /tmp/sac-a0-takeover/changed-sources.txt)
[cpu-lock] 结束 exit=0：bash -c set -e; cd /home/hotjp/Work/stratix-sac-a0; npx eslint --max-warnings 0 --format json --output-file /tmp/sac-a0-takeover/gate2-final.json $(cat /tmp/sac-a0-takeover/changed-sources.txt)
```

19 个文件即 `git diff --numstat origin/master..HEAD` 里的全部 ts 源码文件（§2.1 的 14 个，加 `stratix-gateway/index.ts`、`stratix-gateway/mcp/server.ts`、`stratix-gateway/mcp/envelope.ts`、`stratix-gateway/mcp/types.ts`、`stratix-gateway/mcp/context.ts`）。eslint 干净时不往 stdout 打印，所以用 `--format json` 落文件再数：

```
files linted = 19 | errors = 0 | warnings = 0 | fatal = 0 | problems = 0
```

### ③ 定向 jest + 架构

```
$ bash /home/hotjp/.openclaw/workspace/tmp/sac/cpu-lock.sh bash -c 'set -e; npx jest src/core/labels src/core/capability src/stratix-gateway/mcp src/architecture --runInBand && echo "=== TARGETED PASS ===" && npx jest src/architecture --runInBand'
[cpu-lock] 开始：bash -c set -e; npx jest src/core/labels src/core/capability src/stratix-gateway/mcp src/architecture --runInBand && echo "=== TARGETED PASS ===" && npx jest src/architecture --runInBand
    ✓ 账本里没有过期条目（配置已收掉 ⇒ 失败，提示去删账本条目）

Test Suites: 35 passed, 35 total
Tests:       623 passed, 623 total
Snapshots:   0 total
Time:        8.23 s, estimated 10 s
Ran all test suites matching /src\/core\/labels|src\/core\/capability|src\/stratix-gateway\/mcp|src\/architecture/i.
=== TARGETED PASS ===
PASS src/architecture/__tests__/lint-waivers.test.ts
  lint 豁免账本（QA-03）
    ✓ 账本里的每条豁免都写清了理由与后续处置 (3 ms)
    ✓ 编号不重复
    ✓ 配置里的每处豁免都在账本里登记了（未登记豁免 ⇒ 失败） (1 ms)
    ✓ 账本里没有过期条目（配置已收掉 ⇒ 失败，提示去删账本条目）

Test Suites: 5 passed, 5 total
Tests:       31 passed, 31 total
Snapshots:   0 total
Time:        5.576 s, estimated 6 s
Ran all test suites matching /src\/architecture/i.
[cpu-lock] 结束 exit=0：bash -c set -e; npx jest src/core/labels src/core/capability src/stratix-gateway/mcp src/architecture --runInBand && echo "=== TARGETED PASS ===" && npx jest src/architecture --runInBand
```

A0 的 10 个测试文件单跑：`Test Suites: 10 passed, 10 total`、`Tests: 245 passed, 245 total`。SPEC 点名的定向命令覆盖不到两个 store 的测试（它们在 `src/app/__tests__/persistence/` 下），这两个文件靠 ④ 覆盖。

### ④ 全量 jest

```
$ bash /home/hotjp/.openclaw/workspace/tmp/sac/cpu-lock.sh bash -c 'npx jest --maxWorkers=4 --colors=false'
PASS src/architecture/__tests__/architecture-laws.test.ts
  本仓架构铁律现状
    ✓ 铁律 LAW-1：未豁免违规为 0（有违规 = 测试失败）
    ✓ 铁律 LAW-2：未豁免违规为 0（有违规 = 测试失败）
    ✓ 铁律 LAW-3：未豁免违规为 0（有违规 = 测试失败）
    ✓ 铁律 LAW-4：未豁免违规为 0（有违规 = 测试失败） (1 ms)
    ✓ 铁律 LAW-5：未豁免违规为 0（有违规 = 测试失败）
    ✓ 豁免账本账实一致：账本里的每条都还对应着一条真实违规
    ✓ 豁免账本没有重复键

Test Suites: 1 skipped, 556 passed, 556 of 557 total
Tests:       19 skipped, 9249 passed, 9268 total
Snapshots:   0 total
Time:        63.805 s
Ran all test suites.
[cpu-lock] 结束 exit=0：bash -c npx jest --maxWorkers=4 --colors=false
```

0 失败。19 skipped 与 COMMON 记的基线一致，全部在既有测试文件里（13 条分布在 `tests/asset-pipeline/lpc-assets-pipeline.test.ts`、`tests/stratix-agent/SkillExecutors.test.ts`、`tests/stratix-orchestration/AgentMessageRouter.test.ts`、`tests/agent-platform/workflow/WorkflowStore.test.ts`，其余在一个整套跳过的 suite 里）；A0 的 10 个测试文件里没有任何 skip 标记，分支 diff 也没有新增 skip 标记。

### ⑤ diff --check

```
$ git -C /home/hotjp/Work/stratix-sac-a0 diff --check origin/master..HEAD
$ echo $?
0
```

输出为空，退出码 0。

## 7. 动过的共享文件

全部是追加式最小增量；行号以 `4f3684b4` 为准。

| 文件 | 增量 | 位置 |
|---|---|---|
| `stratix-gateway/mcp/server.ts` | +5 | import 两行（`:17`、`:23`）；三件工具追加在 `DEFAULT_MCP_TOOLS` 末尾（`:111-113`） |
| `stratix-gateway/mcp/envelope.ts` | +10 | `MCP_ERROR_CATALOG` 末尾追加 `unknown_label`（`:146`）、`capability_not_found`（`:151`） |
| `stratix-gateway/mcp/types.ts` | +36 / −1 | `McpErrorCode` 末尾追加两码（`:219`、`:224`；原末行的分号挪到新末行，即那 1 行删除）；`McpHost` 追加 `labelStore`（`:381`）、`capabilityStore`（`:386`）、`countLabelReferences`（`:394`）三个可选端口；三个 `import type` |
| `stratix-gateway/mcp/context.ts` | +15 | `CoreMcpHostOptions` 追加同名三个可选键（`:86`、`:88`、`:90`）；`createCoreMcpHost` 里没给就不挂键（`:219-221`）；三个 `import type` |
| `stratix-gateway/mcp/__tests__/registry.test.ts` | +4 / −1 | 位次清单末尾追加三个名字（`:97-99`）；用例标题「二十七件」→「三十四件」 |
| `stratix-gateway/mcp/__tests__/transport.test.ts` | +4 / −1 | 位次清单末尾追加三个名字（`:114-116`）；注释「二十七件」→「三十四件」 |
| `stratix-gateway/mcp/__tests__/character-edit.test.ts` | +2 / −2 | 不在 COMMON 的共享文件清单里：`registry.size` 断言 31 → 34 与用例标题（`:278-280`） |
| `docs/MCP-SPEC.md` | +287 / −8 | 追加：§2.26 / §2.27 / §2.28 三节、§2.0 错误码映射三行、§5.5 v1.26 版本行、§3.4 / §4.2 / 附录 A 的登记。原地 8 行见 §5 第 14 条 |
| `stratix-gateway/index.ts`（组合根，属 SPEC 写范围里的「组合根接线」） | +12 | import 两行（`:31`、`:40`）；注释与两个 store（`:393-400`）；传给 `mcpHost`（`:407-408`） |

COMMON 点名的共享文件里没动的：`stratix-gateway/mcp/__tests__/tool-contract.test.ts`、`packages/task-engine/src/types.ts`（本切片没有需要改它们的地方）。

没有重排、没有改格式、没有顺手重构。`stratix-gateway/mcp/server.ts:56`、`:70`、`:420` 三处仍写「二十七件」的旧注释是 A0 之前就过期的，没动。

## 8. 给集成者的提示

1. **副驾白名单与副驾 host 没接这三件工具。** `stratix-gateway/mcp/copilot.ts:19-52` 的 `ATLAS_COPILOT_MCP_TOOL_NAMES` 不含三件工具，而 `DESIGN.md:212-214` 把三件都列为副驾工具。`stratix-gateway/mcp/copilot.ts` 不在 A0 写范围，没动。要放开需要两步：白名单加三个名字；给 `copilotMcpHost`（`stratix-gateway/index.ts:418`）也传 `labelStore` / `capabilityStore` —— 现在只传给了公共 `/mcp` 的 `mcpHost`（`stratix-gateway/index.ts:407-408`），不传的话副驾端点上三件工具会如实报 `internal_error`。A1 的 SPEC 本来就要改这个白名单（加 `enqueue`），可以一并处理。
2. **接引用计数。** 在 `stratix-gateway/index.ts:402` 的 `createCoreMcpHost({ … })` 里加 `countLabelReferences`。画像侧现在就能数：`capabilityStore.load().records` 里 `labels` 含该标签的记录数；任务侧等 A1 的任务记录带上 `labels`。若副驾 host 也挂了 store（第 1 条），两处都要传这个端口。接上之前不要把「有引用的标签不能移除」当成已生效的保证。
3. **A1 的 `labelValidator`。** A1 的 `enqueue` 缺省只查标签形状，留了可注入的 `labelValidator` 端口。接法：在组合根注入 `validateLabels(labelStore.load(), labels)`（`core/labels/vocabulary.ts:141`），不通过时翻成 `unknown_label` + `details.unknown`，与 `stratix_worker_profile_set` 同一口径。A1 不许改 `core/labels/**` 与两个 store，所以这根线要在组合根或 A1 自己的工具文件里接。
4. **合并时会撞车的地方**（四个切片都在同类清单末尾追加）：
   - `docs/MCP-SPEC.md`：A0 占了 `Spec v1.26`、§2.26–§2.28、工具排序位 29.1 / 29.2 / 29.3；A1 / A2 也会追加新节与新版本行。合并后统一重排版本号、节号、排序位，并检查 §3.4 的只读 / 写清单、§4.2 的域与动词清单、附录 A 的错误码表是否各自都齐。
   - `stratix-gateway/mcp/server.ts:111-113`（`DEFAULT_MCP_TOOLS` 末尾）：三件追加在这里；`tools/list` 的位次断言（`stratix-gateway/mcp/__tests__/registry.test.ts:97-99`、`stratix-gateway/mcp/__tests__/transport.test.ts:114-116`）与件数断言（`stratix-gateway/mcp/__tests__/character-edit.test.ts:280` 的 34）按合并后的实际改。
   - `McpErrorCode`（`stratix-gateway/mcp/types.ts:219`、`:224`）与 `MCP_ERROR_CATALOG`（`stratix-gateway/mcp/envelope.ts:146-155`）：A0 各追加两条，A1 追加四条、A3 追加一条，合并时都保留。
   - `McpHost`（`stratix-gateway/mcp/types.ts:381`、`:386`、`:394`）与 `CoreMcpHostOptions`（`stratix-gateway/mcp/context.ts:86-90`、`:219-221`）：各追加三个端口。
5. **§3.1「不新增持久化表」宜在批次层面裁决**（§5 第 7 条）：按各切片 SPEC 所写，批次 1 一共新增五个文件型持久化面。
6. **后续的泵读登记表时别每轮整文件读。** 读是同步整文件读 + 校验，现实用量约 4 ms、上限填满约 130 ms（§5 第 10 条）。泵若每轮都读，建议在 service 层加一层写后失效的缓存。
7. **`stratix_capability_get` 列全部的体量**（§5 第 13 条）：若泵或副驾要频繁列全部，先决定要不要加 `limit`。
8. **数据目录多了两个文件。** 如有列举 `dataDir` 内容的文档、备份或清理脚本，需要补 `label-vocabulary.json` 与 `capability-registry.json`。登记表没有删除工具：要删记录只能停 service 后手工编辑文件。
9. **A3 不需要 A0 配合改动。** A3 的任务 principal 白名单有 `stratix_capability_get`、没有两件写工具（§4.2 第 5 点）。
10. **线上与落盘键名不同**（§5 第 11 条）：写迁移脚本或直接读文件时注意 `via_tool` 与 `viaTool`。

## 9. 没做的事

- 不接泵；不改 `CharacterTask`。`packages/task-engine/**`、`core/task/**`、`app/services/task-service.ts`、`core/dispatch-policy/**`、scope guard、`stratix-gateway/mcp/copilot.ts`、`docs/rubric/` 对基线的 diff 均为空。SPEC 禁改的 `stratix-gateway/mcp/tools/pull.ts` 在本分支上不存在（它是 A1 要新建的文件）。
- 不实现评测执行（`stratix_capability_eval` 留给后续切片），不做匹配打分。证据（`evidence`）只能由后续的评测切片写入，`stratix_worker_profile_set` 的 patch 里没有它的入口。
- 没挂真实的引用计数（§5 第 9 条）；没改副驾白名单与 `copilotMcpHost`（§8 第 1 条）。
- 没改 MCP-SPEC §3.1 的表（§5 第 7 条）；没给 `stratix_capability_get` 加分页（§5 第 13 条）；没加删除登记表记录的工具。
- 没有在真实 gateway 进程里手工调这三件工具。验证靠 jest（真 server + 真落盘到临时目录）与一次性脚本（同款装配）；没有做 UI / HUD 侧的任何展示。
- 没跑 `lra`（任务管理归编排方，本接手按任务书只动 worktree）。
- 一次性脚本（文档对账、实跑样例、体量与耗时测量）在 `/tmp/sac-a0-takeover/`，没有入库。
