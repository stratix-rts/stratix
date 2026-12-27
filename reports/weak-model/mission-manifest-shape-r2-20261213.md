```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797121740569_12/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797121740569_12
```

# Adapter Manifest 投影形状钉子 R2 返修

## 口径判断

`src/stratix-gateway/service/agent-manifest-routes.ts:2-4` 明确约定将 Adapter Manifest「原样吐给客户端」，`:62-63` 直接执行 `res.json({ manifests: detection.manifests })`。投影层没有「只外发稳定六字段」的白名单或相反约定，因此选择只补测试期望列表，不增加过滤层、不改实现。

## 全仓排查清单

- `src/stratix-gateway/service/__tests__/agent-manifest-routes.test.ts:137`：`Object.keys(manifest.capabilities).sort()` 后逐字比较，原列表缺 `canCommit`、`deliveryMode`，本单补齐。
- `src/app/__tests__/cli-transport-manifest.test.ts:121`、`:124`、`:140`：同一能力的严格键集断言；R1 已包含 `canCommit`、`deliveryMode`，无需改动。
- `src/app/__tests__/agent-manifest-client.test.ts:30-36`：客户端读回 fixture，不是严格形状键列表；无同类缺口。
- `src/hud/__tests__/character-capabilities.test.ts:45-54`：HUD 能力 fixture，不是严格形状键列表；无同类缺口。
- 全仓 `*.test.*`、`*.spec.*` 中检索 `drivability`，并检索 `Object.keys(...capabilit...)`、`capabilityKeys`、`capabilities).sort`；另检索 `*.snap` 的 `capabilities` / `drivability` / `finalStructuredOutput`。未发现第三处严格能力键列表或相关快照。

## 改动映射

- `src/stratix-gateway/service/__tests__/agent-manifest-routes.test.ts:135`：注释由六项能力改为八项能力。
- `src/stratix-gateway/service/__tests__/agent-manifest-routes.test.ts:137-148`：保留 `Object.keys(...).sort()` 与 `toEqual([...])` 的严格比较，按排序结果加入 `canCommit`、`deliveryMode`。
- `src/app/__tests__/cli-transport-manifest.test.ts`：R1 已符合八项能力口径，本单零改动。
- 实现文件：零改动；未使用 `expect.arrayContaining` 等放宽断言。

## 验证原始输出

### 1. `npm run typecheck`

```text
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit


> stratix@0.1.0 build:task-engine
> npm --prefix packages/task-engine run build


> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')" && node scripts/write-dist-manifest.mjs

[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797121740569_12/worktree/packages/task-engine/dist/build-manifest.json fingerprint=3850c0c0016c21c638f86a95d9764240cfb96a6357ef371b1fcafcf5ad494d5b files=9
```

退出码 0。

### 2. `npx jest src/stratix-gateway/service/__tests__/agent-manifest-routes.test.ts src/app/__tests__/cli-transport-manifest.test.ts --silent`

```text
PASS src/app/__tests__/cli-transport-manifest.test.ts
  Adapter Manifest：七家内置同形投影
    ✓ roster 完整：AGENT_KINDS 七家一家不少，且 kind/binary/outputMode 与真实 adapter 一致 (5 ms)
    ✓ 七家形状键集完全一致（同形合同，不许某家多字段少字段） (1 ms)
    ✓ 本机事实字段在探测前为 unknown/null（不编值）；诊断为空数组 (1 ms)
    ✓ custom 段不在合同内（七家内置计数不含 custom） (13 ms)
  证据状态词表：五值互斥，缺证据不自动 verified
    ✓ 词表五值齐全且互斥 (1 ms)
    ✓ 五种状态都可表达为一条声明且互不相等
    ✓ 七家 Manifest 的每个状态都在词表内；verified/documentd 必须带证据引用 (5 ms)
    ✓ 缺证据不会自动变 verified：adapter 存在 ≠ 能力已证实（codex 无模型证据）
    ✓ known blockers 可表达：MiniMax 认证阻塞是 blocked（不是 unsupported / unknown） (1 ms)
  Kimi 2.9.0 合同：stream-json / text / 错误样例
    ✓ stream-json（**普通 worker 缺省**，task_217_02_02）：3 事件 → message + session + done（无 result 信封） (2 ms)
    ✓ stream-json 事件不含 model 字段（事件级模型自证不存在 —— 适配器需知悉的口径）
    ✓ text 兼容面（显式 streamJson=false）：stdout 整段为最终文本，session 从 stderr 收尾行收割 (1 ms)
    ✓ 非法模型别名（K4 负向对照 fixture）：非 0 退出 → error{nonzero_exit}，不补 done (5 ms)
    ✓ Manifest 行与 fixture 口径互相印证（kimi：verified ×4 + unknown 视觉 + auth unknown）
  MiniMax mcode 合同：受控执行 + 诚实阻塞
    ✓ 负向样例（缺登录态）：stderr 认成明确 cli_error（带 `mcode login` 恢复路径） (1 ms)
    ✓ 缺凭据 + 非 0 退出：整轮只有 error（不产成功 done） (1 ms)
    ✓ Manifest：auth/drivability 按实测为 blocked；无真实样例处 documented / unknown
    ✓ binary / outputMode 与真实 adapter 实例一致（启动器 = mise）
  Claude 2.1.337 合同：stream-json 机器事件 / result 信封 / 模型证据
    ✓ stream-json（--verbose）：init/session → assistant 文本 → result 不重复上送 → done (2 ms)
    ✓ result 信封（G1 fixture）：result=PONG-217-GLM + session_id + is_error=false；模型 glm-5.3-flash 自证
    ✓ 模型证据（stream fixture）：init.model 与 assistant.message.model 都是 glm-5.3-flash (1 ms)
    ✓ Manifest 行与 fixture 口径互相印证（claude：verified ×5 + unknown 视觉 + auth unknown） (5 ms)
  其余四家 Manifest：documented / unknown 不冒充 verified
    ✓ codex：无本任务真实证据 ⇒ drivability/session documented、model/vision unknown (1 ms)
    ✓ opencode：策略有出处 ⇒ documented；无真实 fixture ⇒ 不升 verified
    ✓ openclaw / dsh：既有真实样例可重放 ⇒ verified；视觉仍 unknown
    ✓ 证据引用真实性：七家全部 evidence 引用（文件 + probe.json 片段）逐条存在 (6 ms)
  withProbeFacts：探测读回 → Manifest 本机事实
    ✓ 已装（mise 路径 + 版本）：launchPath/installSource/version 落 verified，auth 与能力声明原样保留
    ✓ 未装（which 明确无二进制）⇒ launchPath/installSource 是 unsupported（不是 unknown） (1 ms)
    ✓ 超时/失败/版本读不出 ⇒ unknown（未确认 ≠ 没装，绝不自动升 verified）
    ✓ 未知来源模式（other）⇒ installSource unknown（路径真实但来源未定）
    ✓ dsh 读回：which npx 的路径分类为 npx-runner（运行器口径）
    ✓ 种类不一致的读回拒绝合并（防错挂） (1 ms)
  isCapabilityEvidenceStatus：词表外一律不认
    ✓ 非词表值 123 返回 false
    ✓ 非词表值 {} 返回 false
    ✓ 非词表值 [] 返回 false
    ✓ 非词表值 "verify" 返回 false
    ✓ 非词表值 "DOCUMENTED" 返回 false
    ✓ 非词表值 "" 返回 false
    ✓ 全部词表值返回 true 且 narrowing 后可当 CapabilityEvidenceStatus 用

PASS src/stratix-gateway/service/__tests__/agent-manifest-routes.test.ts (6.294 s)
  Adapter Manifest 只读 HTTP 投影（GET /api/agents/manifests）
    ✓ 真实探测接缝 → 七家稳定形状 + 本机事实合并（path / installSource / version） (33 ms)
    ✓ 逐条更新：第一家探到的事实先落位，后面那家还在探测中（不是整轮结束才回填） (8 ms)
    ✓ 探测未启用：503 + 结构化 unavailable（不返回空数组冒充已探测） (33 ms)

Test Suites: 2 passed, 2 total
Tests:       42 passed, 42 total
Snapshots:   0 total
Time:        6.805 s
```

退出码 0。

### 3. `npx jest --silent`

目标用例与末尾汇总原始输出如下；完整控制台日志（15778 行）保存在任务运行日志 `bash-sndpciy4/output.log`。

```text
PASS src/stratix-gateway/service/__tests__/agent-manifest-routes.test.ts
  Adapter Manifest 只读 HTTP 投影（GET /api/agents/manifests）
    ✓ 真实探测接缝 → 七家稳定形状 + 本机事实合并（path / installSource / version） (25 ms)
    ✓ 逐条更新：第一家探到的事实先落位，后面那家还在探测中（不是整轮结束才回填） (8 ms)
    ✓ 探测未启用：503 + 结构化 unavailable（不返回空数组冒充已探测） (34 ms)

PASS src/app/__tests__/cli-transport-manifest.test.ts
  Adapter Manifest：七家内置同形投影
    ✓ roster 完整：AGENT_KINDS 七家一家不少，且 kind/binary/outputMode 与真实 adapter 一致 (2 ms)
    ✓ 七家形状键集完全一致（同形合同，不许某家多字段少字段） (1 ms)
    ✓ 本机事实字段在探测前为 unknown/null（不编值）；诊断为空数组 (1 ms)
    ✓ custom 段不在合同内（七家内置计数不含 custom） (11 ms)
  证据状态词表：五值互斥，缺证据不自动 verified
    ✓ 词表五值齐全且互斥 (1 ms)
    ✓ 五种状态都可表达为一条声明且互不相等
    ✓ 七家 Manifest 的每个状态都在词表内；verified/documentd 必须带证据引用 (13 ms)
    ✓ 缺证据不会自动变 verified：adapter 存在 ≠ 能力已证实（codex 无模型证据）
    ✓ known blockers 可表达：MiniMax 认证阻塞是 blocked（不是 unsupported / unknown）
  Kimi 2.9.0 合同：stream-json / text / 错误样例
    ✓ stream-json（**普通 worker 缺省**，task_217_02_02）：3 事件 → message + session + done（无 result 信封） (2 ms)
    ✓ stream-json 事件不含 model 字段（事件级模型自证不存在 —— 适配器需知悉的口径）
    ✓ text 兼容面（显式 streamJson=false）：stdout 整段为最终文本，session 从 stderr 收尾行收割 (1 ms)
    ✓ 非法模型别名（K4 负向对照 fixture）：非 0 退出 → error{nonzero_exit}，不补 done (4 ms)
    ✓ Manifest 行与 fixture 口径互相印证（kimi：verified ×4 + unknown 视觉 + auth unknown）
  MiniMax mcode 合同：受控执行 + 诚实阻塞
    ✓ 负向样例（缺登录态）：stderr 认成明确 cli_error（带 `mcode login` 恢复路径）
    ✓ 缺凭据 + 非 0 退出：整轮只有 error（不产成功 done） (1 ms)
    ✓ Manifest：auth/drivability 按实测为 blocked；无真实样例处 documented / unknown
    ✓ binary / outputMode 与真实 adapter 实例一致（启动器 = mise）
  Claude 2.1.337 合同：stream-json 机器事件 / result 信封 / 模型证据
    ✓ stream-json（--verbose）：init/session → assistant 文本 → result 不重复上送 → done (1 ms)
    ✓ result 信封（G1 fixture）：result=PONG-217-GLM + session_id + is_error=false；模型 glm-5.3-flash 自证 (1 ms)
    ✓ 模型证据（stream fixture）：init.model 与 assistant.message.model 都是 glm-5.3-flash
    ✓ Manifest 行与 fixture 口径互相印证（claude：verified ×5 + unknown 视觉 + auth unknown）
  其余四家 Manifest：documented / unknown 不冒充 verified
    ✓ codex：无本任务真实证据 ⇒ drivability/session documented、model/vision unknown
    ✓ opencode：策略有出处 ⇒ documented；无真实 fixture ⇒ 不升 verified
    ✓ openclaw / dsh：既有真实样例可重放 ⇒ verified；视觉仍 unknown (1 ms)
    ✓ 证据引用真实性：七家全部 evidence 引用（文件 + probe.json 片段）逐条存在 (6 ms)
  withProbeFacts：探测读回 → Manifest 本机事实
    ✓ 已装（mise 路径 + 版本）：launchPath/installSource/version 落 verified，auth 与能力声明原样保留
    ✓ 未装（which 明确无二进制）⇒ launchPath/installSource 是 unsupported（不是 unknown）
    ✓ 超时/失败/版本读不出 ⇒ unknown（未确认 ≠ 没装，绝不自动升 verified）
    ✓ 未知来源模式（other）⇒ installSource unknown（路径真实但来源未定） (1 ms)
    ✓ dsh 读回：which npx 的路径分类为 npx-runner（运行器口径）
    ✓ 种类不一致的读回拒绝合并（防错挂）
  isCapabilityEvidenceStatus：词表外一律不认
    ✓ 非词表值 123 返回 false
    ✓ 非词表值 {} 返回 false
    ✓ 非词表值 [] 返回 false
    ✓ 非词表值 "verify" 返回 false
    ✓ 非词表值 "DOCUMENTED" 返回 false
    ✓ 非词表值 "" 返回 false
    ✓ 全部词表值返回 true 且 narrowing 后可当 CapabilityEvidenceStatus 用

Test Suites: 1 skipped, 702 passed, 702 of 703 total
Tests:       19 skipped, 11565 passed, 11584 total
Snapshots:   1 passed, 1 total
Time:        169.262 s
```

退出码 0。

### 4. `git diff --check`

```text
```

无输出，退出码 0。
