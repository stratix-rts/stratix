# 拆仓 M2 准备⑤ · f70ffc75 发版验收（真机 + 新鲜构建）

> 任务：`task_1797652238038_1`（分支 `stratix/task_1797652238038_1`，基线 master `f70ffc75`）
> 上游：`reports/design/split-m2/build-face.md`（构建面）、`reports/design/split-m2/ci-gates.md`（五面 CI 门）
> 角色：织云（受控实验执行员）——判定依据只取**命令真实退出码**与**HTTP 响应**，不采信任何模型自述。
> **零业务代码改动**：本单只读仓内代码、只跑命令、只写 `reports/**`。

---

## 0. 开工坐标（机器输出，原样贴）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797652238038_1/worktree

$ git rev-parse --abbrev-ref HEAD
stratix/task_1797652238038_1

$ git log --oneline -1
f70ffc75 Merge stratix/task_1797648876305_27: 拆仓M2准备②五面CI门契约测试（mission_1797643739312_10 / 衡宇；tests/contract 五面 46 例 + ci.yml 独立 contract job；沿用 M0 版本协商守卫；父验 jest tests/contract 6 套件 46 例绿）。

$ env PATH="$(mise where node@23.11.1)/bin:$PATH" node -v
v23.11.1

$ env PATH="$(mise where node@23.11.1)/bin:$PATH" npm -v
10.9.2
```

> 运行时钉法逐条前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`（**未**用 `mise exec --`）。
> `mise where` 会打一条 `tracking config: failed to ln -sf … Read-only file system (os error 30)` 告警 ——
> 那是 mise 试图给本 worktree 的 `.mise.toml` 建软链失败，**与命令执行无关**，每条命令的退出码不受影响。

---

## 1. 验收项①：版本逐字（真机 `/health`）

```console
$ curl -s http://127.0.0.1:7724/health
{"status":"ok","timestamp":1797652608600,"mode":"standalone","services":{"http":"running","websocket":"running","dataStore":"initialized","sqlite":"initialized"},"commit":"f70ffc752c62651092d4d500859db6e76193074b","startedAt":1797652194907,"build":{"taskEngine":{"packageName":"@stratix-rts/task-engine","status":"fresh","fresh":true,"sourceFingerprint":"aec64f6301626c5c9ee90c3ef1438ad3e96628c56373ff25e1d026dc7173d523","distFingerprint":"aec64f6301626c5c9ee90c3ef1438ad3e96628c56373ff25e1d026dc7173d523","packageDir":"/home/hotjp/Work/stratix-autopilot/packages/task-engine","detail":"dist 指纹与源码指纹一致：aec64f6301626c5c9ee90c3ef1438ad3e96628c56373ff25e1d026dc7173d523"}}}
EXIT=0
```

**断言逐条对照**

| 断言项 | 期望 | 实测 | 判定 |
|---|---|---|---|
| `commit` | `f70ffc752c62651092d4d500859db6e76193074b` | `f70ffc752c62651092d4d500859db6e76193074b` | ✅ 逐字相等 |
| `build.taskEngine.fresh` | `true` | `true` | ✅ |
| `build.taskEngine.status` | `fresh` | `fresh` | ✅ |
| `sourceFingerprint` == `distFingerprint` | 相等 | 两者均 `aec64f63…3d523` | ✅ |

> 交叉印证：本单在本 worktree 里**新鲜构建**出来的 task-engine 产物指纹
> （`[task-engine dist] 清单已写入 … fingerprint=aec64f6301626c5c9ee90c3ef1438ad3e96628c56373ff25e1d026dc7173d523`）
> 与真机 `/health` 报的 `sourceFingerprint` **逐字相同** ⇒ 真机跑的 task-engine 与本仓源码同代，不存在「陈旧 dist 冒充 fresh」。

---

## 2. 验收项②：`smoke:server-pack` 真跑（本轮新能力）

### 2.0 前置：新鲜构建（pack 的入口是 `dist/stratix-gateway/index.js`）

本 worktree 开工时 `dist/` 与 `packages/*/dist/` **不存在**（独立 worktree，不继承主检出产物），
故先按仓内既有口径构建：

```console
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" npm run -s build:backend > /tmp/accept-build-backend.log 2>&1
EXIT=0
$ tail -3 /tmp/accept-build-backend.log
[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797652238038_1/worktree/packages/task-engine/dist/build-manifest.json fingerprint=aec64f6301626c5c9ee90c3ef1438ad3e96628c56373ff25e1d026dc7173d523 files=21
$ ls dist/stratix-gateway/index.js
dist/stratix-gateway/index.js
```

### 2.1 先 pack

```console
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" npm run -s pack:server > /tmp/accept-pack.log 2>&1
PACK_EXIT=0
$ head -14 /tmp/accept-pack.log
{
  "outDir": "/tmp/stratix-server-pack",
  "stageDir": "/tmp/stratix-server-pack/stage",
  "tarball": "/tmp/stratix-server-pack/stratix-service-0.1.0.tgz",
  "tarballBytes": 3384601,
  "entry": "dist/stratix-gateway/index.js",
  "closure": {
    "total": 560,
    "distFiles": 529,
    "embeddedPackageFiles": 62,
    "byOwnership": {
      "server": 519,
      "stratix-world": 7,
      "contracts": 3
    }
  },
```

> `unresolvedRelativeRequires: []`（静态 require 闭包无悬空相对引用）⇒ 打包闭包自洽。

### 2.2 再喂 `--tarball`（缺参 = 假通过，不许）

```console
$ T=$(ls -t /tmp/stratix-server-pack/*.tgz | head -1)
$ echo $T
/tmp/stratix-server-pack/stratix-service-0.1.0.tgz

$ env PATH="$(mise where node@23.11.1)/bin:$PATH" node scripts/repo-split/smoke-server-pack.mjs \
    --tarball "$T" --work-dir /tmp/release-accept-smoke --port 7841 --ws-port 7842
SMOKE_EXIT=0
```

烟测三步的机器输出（原文摘录）：

```json
{
  "tarball": "/tmp/stratix-server-pack/stratix-service-0.1.0.tgz",
  "workDir": "/tmp/release-accept-smoke",
  "port": 7841,
  "wsPort": 7842,
  "dataDir": "/tmp/release-accept-smoke/data",
  "steps": [
    { "step": "install", "exitCode": 0, "tail": "added 115 packages in 8s" },
    { "step": "require", "exitCode": 0,
      "stdout": "{\"packageName\":\"@stratix/service\",\"packageVersion\":\"0.1.0\",\"contractExports\":164,\"sampleExports\":[\"DEFAULT_MISSION_PRIORITY\",…],\"gatewayExports\":[\"app\",\"server\",\"startGatewayService\"]}",
      "stderr": "" },
    { "step": "serve", "health": { "status": 200,
      "body": "{\"status\":\"ok\",\"booted\":true,\"version\":\"0.1.0\",\"commit\":null,\"timestamp\":1797652373925}" },
      "logTail": "…\nStratix Gateway running on 127.0.0.1:7841 (standalone mode)\nWebSocket status sync running on port 7842\n…" },
    { "step": "shutdown", "stillRunning": false },
    { "step": "port-released", "listeners": "0" }
  ],
  "installedRoot": "/tmp/release-accept-smoke/node_modules/@stratix/service",
  "binLink": true
}
```

**断言逐条对照**

| 断言项 | 期望 | 实测 | 判定 |
|---|---|---|---|
| 烟测退出码 | 0 | `SMOKE_EXIT=0` | ✅ |
| `binLink` | true | `true` | ✅ |
| 健康检查 | HTTP 200 | `health.status = 200`，body `status:"ok"` | ✅ |
| 端口释放 | 无监听 | `stillRunning: false`；`ss -ltn \| grep ":7841 "` → 无输出（exit 1） | ✅ |
| 先 pack 再喂 tarball | 是 | `PACK_EXIT=0` 之后 `T=$(ls -t …/*.tgz \| head -1)` 取到本次产物 | ✅ |

**补充证据：装出来的包里确实含本轮新能力**（不是「装了个空壳也报绿」）

```console
$ ls /tmp/release-accept-smoke/node_modules/@stratix/service/dist/stratix-gateway/service/ | grep -i probe
probe-dispatch-config.d.ts
probe-dispatch-config.js
probe-dispatch.d.ts
probe-dispatch.js

$ ls /tmp/release-accept-smoke/node_modules/@stratix/service/dist/core/needs-you/ | grep -i checklist
report-checklist.d.ts
report-checklist.js

$ ls -l /tmp/release-accept-smoke/node_modules/.bin/stratix-service
lrwxrwxrwx 1 hotjp hotjp 42 12月19日 11:52 /tmp/release-accept-smoke/node_modules/.bin/stratix-service -> ../@stratix/service/bin/stratix-service.js
```

---

## 3. 验收项③：失联探测配置面（缺省零变化）

### 3.1 用例

```console
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" npx jest src/stratix-gateway/service/__tests__/probe-dispatch.test.ts --silent --maxWorkers=2
EXIT=0
PASS src/stratix-gateway/service/__tests__/probe-dispatch.test.ts
  失联判据（probe-dispatch）
    ✓ 判据① timeout：距最后活动超过阈值 ⇒ 出结构化失联事件（last_activity_at = startedAt 基线）
    ✓ 判据① 边界：正好达到阈值才判（差 1ms 不判）+ 会话 lastEventAt 优先于 startedAt
    ✓ 判据② stalled：连续 stalledSweeps 拍无推进 ⇒ 出事件；第 4 拍仍不重复发
    ✓ 判据③ session_vanished：running 但 task_run 会话 interrupted / closed ⇒ 出事件（带会话现场）
    ✓ 同型只发一次 ……
  直投语义与失败面
    ✓ 直投同步可达：sweep 的同步段就把事件投进 sink（不进任何排队面）
    ✓ 失败面：重试耗尽 ⇒ 死信台账落一行 …
  失联探测集成（真执行环 + 直投断言）
    ✓ 任务钉在半路 ⇒ sweep 直投 sink 收到结构化事件；store.notices 零新增（不走 pushNotice / 排队）
  配置面（resolveLostContactProbeConfig）
    ✓ 缺省：一个键都没给 ⇒ 返回 undefined（boot 不起探测器，零变化）
    ✓ 显式入参全量进 resolved；enabled: false 显式关
    ✓ 环境变量后备：没显式入参时全走 env
    ✓ 优先级：显式入参 > 环境变量；非法 env 值 = 没配置（不猜）+ 各留一条告警
    ✓ 布尔环境变量词表：1/true/yes/on = 开；0/false/no/off = 关；其它 = undefined（不猜）
    ✓ 数值环境变量口径：严格十进制整数；0 只在 allowZero 时通过；越界 / 非法 = undefined
    ✓ 缺省常量口径：与文档注释钉死的数值一致（配置面缺省的唯一出处）
Test Suites: 1 passed, 1 total
Tests:       21 passed, 21 total
Time:        3.93 s
```

### 3.2 缺省语义复述（**引用实现行号**）

> **不设 `STRATIX_PROBE_ENABLED`（及同族 6 个环境变量）时，boot 不起探测器 ⇒ 行为与现状逐字不变（零变化）。**

链条逐段（文件 : 行号均为本 worktree `f70ffc75` 实测行号）：

1. **配置面**（`src/stratix-gateway/service/probe-dispatch-config.ts`）：
   - `:130` `resolveLostContactProbeConfig(input)` —— 纯函数，把「显式入参 + 环境变量」翻译成 boot 参数块；
   - `:81-88` `parseProbeBooleanEnv`：认得的四态给布尔，认不出 / 空串 ⇒ `undefined`（**不猜**）；
   - `:99-111` `parseProbeNumberEnv`：只认 `^\d+$` 且落在约束内，否则 `undefined`（**不猜**）；
   - `:199-201` `firstOf(explicit, fallback)`：**显式入参 > 环境变量**；
   - `:231-239` 每个键只在解析出值时才进 `resolved`（`...(x !== undefined ? {x} : {})`）；
   - **`:241` `return Object.keys(resolved).length > 0 ? resolved : undefined;`**
     ⇒ **一个键都没有 ⇒ 返回 `undefined`**（这就是「全空 ⇒ undefined」的实现行）。
2. **组合根**（`src/stratix-gateway/index.ts:600`）：`const lostContactProbe = resolveLostContactProbeConfig({config: options.lostContactProbe, env: process.env, logger: …})`
   ⇒ 解析结果为 `undefined` 时，**这个键压根不进 boot 参数块**。
3. **boot**（`src/stratix-gateway/service/boot.ts:1542-1544`）：
   `const lostContactProbe = (() => { const schedule = options.lostContactProbe; if (!schedule || schedule.enabled === false || !options.dataDir) return null; … })()`
   ⇒ 参数块缺席 ⇒ 返回 `null` ⇒ **探测器根本不被创建**（`probe.start()` 在 `:1568`，永不执行到）。

### 3.3 缺省语义的**运行时实证**（不只靠读码）

对本单新鲜构建出的 `dist/` 产物直接调纯函数：

```console
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" node /tmp/accept-default-check.mjs
probe: env={} => undefined
probe: no args => undefined
probe: STRATIX_PROBE_ENABLED unset in process.env? true
reclaim: env={} => undefined
reclaim: BRANCH_SWEEP_DELETE unset? true
EXIT=0
```

⇒ 空 env ⇒ `undefined`（⇒ 组合根不传键 ⇒ boot 不起探测器）**机器实证成立**。

---

## 4. 验收项④：删支闸配置面（上轮新能力复验）

### 4.0 测试文件定位（按 SPEC 的 grep 口径）

```console
$ grep -rn "deleteBranches\|STRATIX_RECLAIM_BRANCH_SWEEP_DELETE" src/ --include=*.ts -l
src/stratix-gateway/service/boot.ts
src/stratix-gateway/service/retained-workspace-reclaim.ts
src/stratix-gateway/service/__tests__/branch-sweep.test.ts
src/stratix-gateway/service/branch-sweep.ts
src/stratix-gateway/service/__tests__/retained-workspace-reclaim-config.test.ts
src/stratix-gateway/service/retained-workspace-reclaim-config.ts
```

⇒ **配置面测试** = `src/stratix-gateway/service/__tests__/retained-workspace-reclaim-config.test.ts`；
**判据本体测试** = `src/stratix-gateway/service/__tests__/branch-sweep.test.ts`。两个都跑。

### 4.1 配置面用例（19 例全绿）

```console
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" npx jest src/stratix-gateway/service/__tests__/retained-workspace-reclaim-config.test.ts --silent --maxWorkers=2
EXIT=0
PASS src/stratix-gateway/service/__tests__/retained-workspace-reclaim-config.test.ts
  保留工作区回收 · 配置接线（纯函数层）
    ✓ 缺省（不配置）⇒ 解析结果 undefined ⇒ 组合根一个键都不传（缺省零变化的前半段）
    ✓ 配置 honorExplicitRetain=false ⇒ 解析出 false（显式入参这一路）
    ✓ 环境变量后备：STRATIX_RECLAIM_HONOR_EXPLICIT_RETAIN=false ⇒ 解析出 false
    ✓ 显式入参优先于环境变量（显式 true + 环境变量 false ⇒ true）
    ✓ 认不出来的环境变量值 ⇒ 按「没配置」处理并留一条告警（不猜、不改生产口径）
    ✓ 布尔环境变量解析口径：认得的值给布尔，认不出的 / 空的给 undefined
    ✓ 其它子键也照原样带过去（enabled / intervalMs / graceMs / limit / dryRun）
  保留工作区回收 · 删支闸配置接线（branchSweep.deleteBranches · 纯函数层）
    ✓ 环境变量四态之一：STRATIX_RECLAIM_BRANCH_SWEEP_DELETE=true ⇒ resolved.branchSweep.deleteBranches === true
    ✓ 环境变量四态之二：=false ⇒ resolved.branchSweep.deleteBranches === false（显式关也是配置）
    ✓ 环境变量四态之三：= 非法值 ⇒ 无 branchSweep 键（= 没配置）且留一条 [reclaim-config] 告警（不猜）
    ✓ 环境变量四态之四：未设 ⇒ 无 branchSweep 键（删支闸缺省关 = 只出清单不删）
    ✓ 显式入参 config.branchSweep.deleteBranches=true ⇒ resolved 真收到 true
    ✓ 显式入参 config.branchSweep.deleteBranches=false ⇒ resolved 真收到 false（显式关也是配置）
    ✓ 显式入参与环境变量同时给 ⇒ 显式赢（双向都钉）
    ✓ 缺省钉：config 与 env 全不设 branchSweep ⇒ 无 branchSweep 键、其余键照旧；全无键 ⇒ undefined（与现状逐字一致）
  保留工作区回收 · 配置接线（真链路：配置 → boot → 判据 → 回收动作）
    ✓ 配置 honorExplicitRetain=false ⇒ 判据收到 false ⇒ 显式保留的工作区被回收（接线真的通了）
    ✓ 缺省（不配置）⇒ boot 走既有缺省 ⇒ 显式保留的工作区不被回收（零变化钉）
  保留工作区回收 · 配置接线（组合根接线钉 · 源码级）
    ✓ index.ts 组装 boot 参数时真的把 retainedWorkspaceReclaim 传下去了
    ✓ GatewayServiceOptions 暴露了 retainedWorkspaceReclaim 配置键（schema 面）
Test Suites: 1 passed, 1 total
Tests:       19 passed, 19 total
Time:        5.977 s
```

### 4.2 判据本体用例（18 例全绿，含 gate2 恒关）

```console
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" npx jest src/stratix-gateway/service/__tests__/branch-sweep.test.ts --silent --maxWorkers=2
EXIT=0
PASS src/stratix-gateway/service/__tests__/branch-sweep.test.ts
    ✓ gate2：链尾已并才判取代；链尾自身不走 gate2（设计稿 §2.2 反例一）
    ✓ gate2 恒关：链尾已并也只出清单、不删（设计稿 §6.3-2）
    ✓ gate2 · 各轮持不同 taskId（真机形态）+ 血缘证据 ⇒ 判取代（闸关只出清单不删）
    ✓ gate2 · 无血缘证据 ⇒ 不判取代（fail-closed，进 triage 桶而不是删支清单）
Test Suites: 1 passed, 1 total
Tests:       18 passed, 18 total
Time:        7.09 s
```

### 4.3 断言：**gate2 不接线**

| 断言 | 机器事实（文件:行号） |
|---|---|
| **配置面不收 `gate2Enabled`** | `src/stratix-gateway/service/retained-workspace-reclaim-config.ts:53-60`：`branchSweep` 的配置类型**只有** `deleteBranches?: boolean`；`:55` 注释明写「`branchSweep.limit` / `gate2Enabled` 不从配置面接」 |
| **组合根解析器不产出 `gate2Enabled`** | 同文件 `:146-157`：`deleteBranches` 是唯一被解析的分支清扫子键；`:160` `return Object.keys(resolved).length > 0 ? resolved : undefined;` |
| **boot 的选项块同样只收 `deleteBranches`** | `src/stratix-gateway/service/boot.ts:464-469`：`readonly branchSweep?: { readonly deleteBranches?: boolean; }`（`:465` 注释：「`limit` / `gate2Enabled` 不从配置面接」） |
| **判据本体默认 gate2 恒关** | `src/stratix-gateway/service/branch-sweep.ts:801` `const gate2Enabled = options.gate2Enabled === true;` ⇒ 不给即 `false`；`:1165` `const gateOpen = deleteGateOpen && !tagOnlyMode && (gate === 'gate1' || gate2Enabled);` ⇒ gate2 不放闸时 gate2 命中项**只出清单不删** |
| **回收器兜底审计也记 gate2 关** | `src/stratix-gateway/service/retained-workspace-reclaim.ts:708` `gate2Enabled: false,` |

⇒ **gate2 从配置面到 boot 到判据全链路都不接线，缺省恒关。**

### 4.4 断言：**缺省零变化**

- 纯函数层：`resolveRetainedWorkspaceReclaimConfig({ env: {} })` ⇒ `undefined`（§3.3 运行时实证）；
- 组合根层：`src/stratix-gateway/index.ts:593` 解析结果 `undefined` ⇒ 不传 `retainedWorkspaceReclaim` 键；
- 真链路层：用例「缺省（不配置）⇒ boot 走既有缺省 ⇒ 显式保留的工作区不被回收（零变化钉）」绿。

---

## 5. 验收项⑤：查证清单（本轮新能力）

```console
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" npx jest src/core/needs-you/__tests__/report-checklist.test.ts --silent --maxWorkers=2
EXIT=0
PASS src/core/needs-you/__tests__/report-checklist.test.ts
  「无运行中任务」汇报：强制查证清单（生成层）
    ✓ 负例：缺 agent list 段 ⇒ 拒绝产出汇报（并回补救命令）
    ✓ 负例：缺子进程枚举段 ⇒ 拒绝产出汇报
    ✓ 负例：压根没给查证输出 ⇒ 拒绝产出汇报（两份都缺）
    ✓ 负例：枚举工具不可用（查不了）⇒ 当作缺清单 ⇒ 拒绝产出汇报
    ✓ 正例：两清单齐备（都为空）⇒ 产出汇报且两份清单嵌在正文里
    ✓ 正例：两清单齐备且查出了进程 ⇒ 仍产出汇报，但结论改成 running_detected（不许说「无」）
    ✓ 入参直接给已解析好的清单时，缺哪份拒哪份（不靠解析猜）
  查证清单命令化：单条命令产出两份清单
    ✓ 命令里含两个分段标记，且一次跑完两节
    ✓ 模式可覆盖（调用方换口径，闸不变）
    ✓ 解析：标记之前的内容不认（不猜哪段是哪段）
    ✓ 解析：`(none)` 不算条目，空行也不算
  `pgrep -f` 自匹配排除（回归）
    ✓ 纯函数：命令行含枚举命令自身的行被丢掉；selfPid 命中的行被丢掉
    ✓ 纯函数：枚举命令自己的默认字面量是 `pgrep -af`（不是 `pgrep -f`）
    ✓ 真跑命令：发起方确实会命中自己，解析后清单里没有它
    ✓ 真跑命令：解析出来的清单能直接喂给汇报生成层（两节齐备 ⇒ 放行）
Test Suites: 1 passed, 1 total
Tests:       15 passed, 15 total
Time:        3.375 s
```

⇒ **EXIT=0 / 15 例全绿**。（计数以机器输出 **15** 为准，与合并 commit 标题里的「22 例」不符 —— 以机器输出为准。）

---

## 6. 验收项⑥：看板终态保真（本轮新能力）

```console
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" npx jest src/app/__tests__/task-shell-ledger.test.ts --silent --maxWorkers=2
EXIT=0
PASS src/app/__tests__/task-shell-ledger.test.ts
  task-shell-ledger · 回收路径
    注入 2 个永不退出的孤儿 shell
      ✓ 两条都被回收，且进程确实不再存活 (118 ms)
      ✓ 结算即出账：同一批残留只结算一次 (57 ms)
  task-shell-ledger · 端到端（真实孤儿 ⇒ 状态行不回退）
    注入 2 个永不退出的孤儿 shell，任务落终态后状态行仍显示终态
      ✓ 收不掉 ⇒ 显式标注「非任务活动」，状态行仍不回退成等待/进行中 (11 ms)
      ✓ 收得掉 ⇒ 附注写「已回收残留进程 ×2」，状态行同样不回退 (108 ms)
  task-shell-ledger · 标注路径（非任务活动）
    ✓ 信号发不出去 ⇒ 显式标注「非任务活动」，不写「已回收」
    ✓ TERM/KILL 都发了仍不死 ⇒ 显式标注「非任务活动」 (1 ms)
    ✓ 显式标注口：调用方已知的非本任务进程只标注、不动刀
    ✓ 附注按 TTL 过期：过期后不再进状态行 (1 ms)
  task-shell-ledger · 有界
    ✓ 单任务登记条数封顶：超出部分丢弃并记账 (2 ms)
    ✓ 台账任务条数封顶：超出后淘汰最老的一条
  task-shell-ledger · 回收例程
    ✓ 在办任务登记后代进程、终态任务结算残留 (1 ms)
    ✓ 后代清单取自 /proc 的 ppid 树（读不到 ⇒ 空表，不编造） (1 ms)
Test Suites: 1 passed, 1 total
Tests:       12 passed, 12 total
Time:        3.521 s

$ env PATH="$(mise where node@23.11.1)/bin:$PATH" npx jest src/hud/__tests__/task-status-line.test.ts --silent --maxWorkers=2
EXIT=0
PASS src/hud/__tests__/task-status-line.test.ts
  task-status-line · 相位只由 status 决定
    ✓ 终态 + 残留活动 ⇒ 状态行仍是终态标签（不回退成等待/进行中）
    ✓ failed 终态同样不被残留活动改写
    ✓ 在办相位就是非终态（没有被附注带偏）
    ✓ 附注把「收掉了」与「没收掉」分开说
    ✓ 终态判定单源：completed / failed / cancelled
  看板卡 · 终态保真
    ✓ completed 卡带残留附注时，列归属与状态标签都还是终态
    ✓ failed 卡带残留附注时同样留在异常阻断列
    ✓ 没有残留读数时，状态标签逐字不变（既有行为零回归）
  agent list · 终态保真
    ✓ 终态任务行标 terminal=true，标签是终态标签
Test Suites: 1 passed, 1 total
Tests:       9 passed, 9 total
Time:        3.542 s
```

⇒ **两条各 EXIT=0（12 + 9 = 21 例全绿）**。

### 6.1 五套件合并跑（交叉验证）

```console
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" npx jest \
    src/stratix-gateway/service/__tests__/probe-dispatch.test.ts \
    src/stratix-gateway/service/__tests__/retained-workspace-reclaim-config.test.ts \
    src/core/needs-you/__tests__/report-checklist.test.ts \
    src/app/__tests__/task-shell-ledger.test.ts \
    src/hud/__tests__/task-status-line.test.ts --silent --maxWorkers=2
JEST_EXIT=0
PASS src/stratix-gateway/service/__tests__/probe-dispatch.test.ts (8.425 s)
PASS src/app/__tests__/task-shell-ledger.test.ts
PASS src/core/needs-you/__tests__/report-checklist.test.ts
PASS src/hud/__tests__/task-status-line.test.ts
PASS src/stratix-gateway/service/__tests__/retained-workspace-reclaim-config.test.ts (13.044 s)
Test Suites: 5 passed, 5 total
Tests:       76 passed, 76 total
```

---

## 7. 验收项⑦：运行态失联必达父单状态（如实记录，不粉饰）

### 7.1 真机读回（`stratix_mission_status`，HTTP JSON-RPC，POST `http://127.0.0.1:7724/mcp`）

父单 `mission_1797644469925_20`（debug 投影）关键字段：

```json
{
  "id": "mission_1797644469925_20",
  "title": "运行态失联必达：静默停止显式投递 + 看板终态保真 + 无任务汇报必附查证清单",
  "phase": "pending",
  "children": [
    {"key": "probe-dispatch",    "id": "mission_1797645371664_27", "phase": "done"},
    {"key": "board-fidelity",    "id": "mission_1797645371664_28", "phase": "cancelled"},
    {"key": "report-checklist",  "id": "mission_1797645371664_29", "phase": "done"},
    {"key": "docs-regression",   "id": "mission_1797645371664_30", "phase": "done"}
  ],
  "aggregation": {
    "allowed": false,
    "reason": "children-incomplete",
    "incomplete_child_ids": ["mission_1797645371664_28"]
  }
}
```

cancelled 子单与缺口单：

```console
$ # stratix_mission_status mission_1797645371664_28
{ "id": "mission_1797645371664_28", "phase": "cancelled", "title": "看板终态保真+孤儿 shell 回收（并行）" }

$ # stratix_mission_status mission_1797649846301_46
{ "id": "mission_1797649846301_46", "phase": "running",
  "title": "cancelled 子任务堵死父编组聚合门：返修重落地链路无法回挂父单" }
```

### 7.2 如实结论

- 父单 `mission_1797644469925_20` **仍 `pending`，未关单**；
- 聚合门 **`allowed:false` / `reason=children-incomplete`**，
  唯一卡点是**已 `cancelled` 的子单 `mission_1797645371664_28`**（其余三子单均 `done`）；
- 缺口单 `mission_1797649846301_46`（`phase: running`）已立，标题即
  「cancelled 子任务堵死父编组聚合门：返修重落地链路无法回挂父单」；
- 根因（读口事实）：R2 返修按纪律立成**无父新单** `mission_1797648141956_39`（已 `done`、已并 master `535bdc6d`），
  原父单的 `decomposition.children` 里仍挂着那个 `cancelled` 的 R1 子单 ⇒ 聚合永不收敛。

**证据补强（结算台账 + 判据源码）**

```console
$ grep "mission_1797645371664_28" /home/hotjp/Work/stratix-autopilot-data/mission-settlements.jsonl
{"v":1,"missionId":"mission_1797645371664_28","phase":"cancelled","settledAt":1797648052826}
```

- `src/core/mission/machine.ts:63-95` `evaluateParentMissionCompletionWithSettlementRuling`：
  「**cancelled 算已结算**」的裁决版（`isSettledPhase` 命中即放行；名册缺失时查持久收尾台账）；
  但**读回面**（`src/core/mission/manager.ts` 导出注释明写「保持原样包函数 —— 证据口径 … 含 cancelled」）
  仍如实列出全部未 `done` 的子单 ⇒ **读回与放行口径不同源，这是本单 §7 卡点的机制来源**；
- `src/core/mission/manager.ts:1749-1757`：`complete` 动作在聚合门失败时 `outcome.code = 'children-incomplete'`、
  `outcome.incomplete = decision.incompleteChildIds` 并**拒绝关单**。

⇒ **本单不粉饰**：父单没关，聚合门仍卡，缺口单在跑。本轮发版验收**不因这条卡点被记成「全绿关单」**。

---

## 8. 零业务代码改动自查

```console
$ git status --porcelain
（空）
```

本 worktree 相对 `f70ffc75` 的改动**只有**本报告与 `reports/weak-model/task_1797652238038_1.md`。
`dist/`、`packages/*/dist/` 是 `.gitignore` 忽略项（构建产物），不入库。`src/**`、`scripts/**`、
`package.json`、`.github/**` **零改动**。

---

## 9. 汇总表

| # | 验收项 | 命令 | 退出码 | 判定 |
|---|---|---|---|---|
| ① | 版本逐字 | `curl -s http://127.0.0.1:7724/health` | 0 | ✅ commit 逐字相等 + `fresh=true` |
| ② | `smoke:server-pack` 真跑 | `npm run -s pack:server` → `node scripts/repo-split/smoke-server-pack.mjs --tarball … --port 7841 --ws-port 7842` | 0 / 0 | ✅ binLink / 健康 200 / 端口释放 |
| ③ | 失联探测配置面 | `npx jest src/stratix-gateway/service/__tests__/probe-dispatch.test.ts --silent` | 0（21 例） | ✅ 缺省 undefined ⇒ boot 不起探测器（引用行号 + 运行时实证） |
| ④ | 删支闸配置面 | `npx jest …/retained-workspace-reclaim-config.test.ts` + `…/branch-sweep.test.ts` | 0（19 + 18 例） | ✅ gate2 不接线、缺省零变化 |
| ⑤ | 查证清单 | `npx jest src/core/needs-you/__tests__/report-checklist.test.ts --silent` | 0（15 例） | ✅ |
| ⑥ | 看板终态保真 | `npx jest src/app/__tests__/task-shell-ledger.test.ts src/hud/__tests__/task-status-line.test.ts --silent` | 0（12 + 9 例） | ✅ |
| ⑦ | 父单状态记录 | `stratix_mission_status` ×3（真机 MCP） | 200 | ⚠️ **如实记录卡点**：父单仍 `pending`，聚合 `allowed:false`（`children-incomplete`，卡在 cancelled 子单 `…_28`），缺口单 `mission_1797649846301_46` 在跑 |

**总判定**：本轮发版（`f70ffc75`）在**真机**与**新鲜构建**两侧的**技术能力项（①–⑥）全部通过**；
**⑦ 是治理卡点，不粉饰** —— 父单至今未自动关单，原因与处置单已如实记入本文 §7。

### 环境说明（避免被误读）

- `mise where` 每次会打 `Read-only file system (os error 30)` 告警（mise 给本 worktree 建 tracked-config 软链失败），
  **不影响**任何命令的退出码 —— 本文所有退出码均为实测值。
- `git status --porcelain` 为空 ⇒ 本单零业务代码改动。
