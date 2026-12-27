# 发布后核实门

`verify:post-release` 只核实同一台正在运行的 gateway 及其已完成验证任务；它不会派单、等待任务、重启进程或修改服务状态。

## 使用顺序

1. 用目标发布提交重启目标 gateway 实例。**启动必须走带构建指纹核实的入口**（见下节「构建指纹门禁」）：

   ```bash
   npm run start:verified
   ```

   它依次执行**七道门**：⓪ **node 版本对账**（运行时 `process.version` 必须满足根 `package.json` 的 `engines.node`，当前 `>=23.11.0 <24` 钉定 23.11.x；不符即拒启并给出期望范围与实际版本，留痕 `[start:verified] node 版本对账： vX.Y.Z ✓ engines`；`--version-check-only` 只跑这道门）→ ① `npm run build:task-engine`（构建 workspace 包并写入 dist 指纹清单）→ ② `npm run verify:task-engine-dist`（stale 检查，非 fresh 即非零退出、不起服务）→ ③ **python 自测**（`node scripts/check-python-selftests.mjs`：scripts/tests/*.py 与 scripts/__tests__/*.py 全套件跑，直跑 + `python3 -m unittest` 模块两种形态；任一红即非零退出、不起服务）→ ④ **网关 dist 新鲜度**（`src/stratix-gateway` ↔ `dist/stratix-gateway` 的 mtime 对账，排除 `*.test.ts` / `*.spec.ts`；源码比 dist 新即判 stale，先**自动重编一次** `npm run build:backend` 并复检，仍 stale 才拒启；连续 3 次 stale 拒启后熔断不再自动重编——防 systemd 重启循环反复 build 烧 CPU——改报手动修法「`npm run build:backend` + `systemctl --user restart stratix-autopilot`」，任一次门④绿即清零护栏）→ ⑤ **@stratix 软链族**（`node_modules/@stratix/<短名>` 必须在位；必需集合从 `packages/*/package.json` 的 `name` 推导，坏软链算缺失；缺失即拒启并逐条给 `ln -sfn` 修法）→ ⑥ **src 树产物守卫**（`node scripts/check-no-src-artifacts.mjs`：扫 `packages/*/src/` 与 `src/` 下的 `*.js` / `*.d.ts`；口径：`*.d.ts` 一律算产物，`*.js` 与同名 `.ts`/`.tsx` 并存或缺位即算产物，合法的手写声明/夹具在守卫脚本豁免清单显式列出；发现即非零退出并逐条点名文件路径，拒启）。七道门全绿后才 spawn gateway：**`node dist/stratix-gateway/index.js`**（stdio/信号透传，参数原样续接）。

   第 ③ 步的门禁细节、收编范围与报告位置见 [RELEASE-ACCEPTANCE.md](RELEASE-ACCEPTANCE.md)「python 自测门禁」一节。
   服务启动时解析一次完整 git HEAD；也可显式设置合法的 40 位 hex `STRATIX_GIT_COMMIT`。非法环境值或 git 读取失败都会令 `health.commit=null`，不会猜测。
2. 通过该实例的同一个 MCP URL 实际派出验证任务，并用 `stratix_task_wait` 等到终态。记录任务 id。
3. 运行门禁：

```bash
npm run verify:post-release -- \
  --mcp-url http://127.0.0.1:7724/mcp \
  --expected-commit 6d00d40b14f8cd75af4dbc63494081bf9d8a1f43 \
  --task-id task_实际验证任务 \
  --audit-file reports/post-release/verification.json
```

可用重复的 `--required-tool <name>` 指定工具清单；未指定时默认要求：

- `stratix_task_result`
- `stratix_driver_status`
- `stratix_task_wait`

## 核实内容

门禁从 `--mcp-url` 同源推导 `/health`，然后依次读取 health、`tools/list` 和 `stratix_task_result`，检查：

- 运行 commit 与目标提交一致，`startedAt` 是有限数字；
- **`health.build.taskEngine` 构建证据在位，且 `fresh===true`**（task_238）；
- 所有必需工具在线；
- 返回结果属于指定任务，状态为 `completed` 且 `failureCode=null`；
- `workspace.baseCommit` 与目标提交一致；
- `g2.status`、`writeScope.status` 均为 `passed`；
- 至少一条 G2 验证，且每条 `exitCode=0`、`timedOut=false`。

只有全部检查满足时退出码为 0。网络、协议、字段或任务证据不满足时退出码非零，stderr 逐项列出失败检查与原因；此时不得宣告交付。

无论核实结果如何，门禁都会尽力写 JSON 审计。审计包含观察到的 commit、工具、任务状态、`observedTaskEngineBuild` 构建证据快照及逐项检查，不记录 prompt、Key 或 token。写入采用同目录临时文件加 rename，避免半截文件。审计目标目录会被创建，调用方应选择允许写入的位置。

## 构建指纹门禁（task_238）

**事故背景**：`4c093207` 发布时 checkout 已切到新 commit、`health.commit` 正确、post-release 审计 `ok=true`，但 `@stratix-rts/task-engine` 的 exports 指向 `dist`，dist 仍是旧构建 —— 运行包跑的是旧代码，且当时没有任何机制能发现。

**机制**：

- **构建期**：`npm run build:task-engine` 的最后一步由 `packages/task-engine/scripts/write-dist-manifest.mjs` 把 `src/` 全部文件的确定性内容摘要（sha256，按路径排序，无 mtime/时间戳/git 信息）写进 `packages/task-engine/dist/build-manifest.json`。同一源码重复构建得到字节级相同的清单。
- **运行期**：gateway 启动时经 `require.resolve`（走 realpath）定位**本进程真实加载**的 task-engine 包目录，重算当前 `src/` 指纹，与 dist 清单对比。证据 = 进程启动时见到的磁盘状态；重建 dist 后必须重启服务，证据才会更新。
- **核实门**：`health.build.taskEngine.fresh === true` 是发布核实的硬条件；其余一切状态都拒绝。

### `/health` 字段

```jsonc
{
  "commit": "…",            // 既有字段，不变
  "startedAt": 123456,      // 既有字段，不变
  "build": {
    "taskEngine": {
      "packageName": "@stratix-rts/task-engine",
      "status": "fresh | stale | dist-manifest-missing | dist-manifest-unreadable | source-missing | source-unreadable | package-unresolved",
      "fresh": true,        // true=已核实一致；false=stale；null=无法核实
      "sourceFingerprint": "<64位hex，运行期从 src 重算>",
      "distFingerprint": "<64位hex，来自 dist/build-manifest.json>",
      "packageDir": "<实际参与核对的包目录（realpath）>",
      "detail": "<人类可读的原因>"
    }
  }
}
```

语义纪律：**`fresh=null`（缺 manifest / 不可读 / 无源码 / 包未定位）表示「无法核实」，不是 fresh**。核实门按 `fresh!==true` 一律拒绝 —— 「无法检查」永远不得冒充通过。

### 失败处置

| status | 含义 | 处置 |
|---|---|---|
| `stale` | 旧 dist + 新 src（事故形态本身） | 重新 `npm run build:task-engine` 后重启服务，重跑核实门 |
| `dist-manifest-missing` | dist 早于指纹门禁构建，或构建链被绕过 | 同上：重建 + 重启。首次落地本机制后的第一次启动必然经历此状态 |
| `dist-manifest-unreadable` | 清单损坏或 algorithm 不符 | 重建；若复现，检查是否有人手改/回灌 dist |
| `source-missing` | 包目录下没有 `src/`（无源码拓扑，如打包产物） | 该拓扑**无法核实**，核实门必失败 —— 发布核实必须在有源码的 checkout 拓扑进行 |
| `source-unreadable` | src 存在但读取失败 | 修复文件系统/权限后重建重启 |
| `package-unresolved` | 无法定位 task-engine 包（未构建/未安装） | `npm ci` + `npm run build:task-engine`；多 checkout 机器可用 `STRATIX_TASK_ENGINE_DIR` 显式指定包目录 |

### 手动核对命令

```bash
npm run verify:task-engine-dist   # --check：fresh 退出 0；stale/缺清单/损坏退出非零并给原因
node packages/task-engine/scripts/write-dist-manifest.mjs            # 只写清单（构建链已内含）
node packages/task-engine/scripts/write-dist-manifest.mjs --check --package-dir <其他包目录>
```

两条命令都被 `npm run start:verified` 内含；任何绕过启动器、直接 `node dist/stratix-gateway/index.js` 的启动方式都可能复现事故形态 —— 核实门是最后一道闸，不是第一道。

## python 自测门禁（task_1797440603134_10）

**事故背景**：`282ac09a` 上 `python3 -m unittest tests.test_stratix_dispatch` 是 4 failures + 6 errors（红），
而当时的验收链只有 typecheck + jest —— python 派单自测从不进验收链，红着也能发版。

**机制**：`npm run start:verified` 序列的第 ③ 步跑 `node scripts/check-python-selftests.mjs`：

- 收编 `scripts/tests/*.py` 与 `scripts/__tests__/*.py`；
- 每个套件跑两种形态 —— 直跑 `python3 <文件>` 与模块 `python3 -m unittest <点号模块>`；
- 任一适用形态红 / 超时 ⇒ 退出码非零 ⇒ **服务不起、发版挡住**；报告落 `<STRATIX_DATA_DIR>/artifacts/release-acceptance/python-selftests-<时间戳>.md` + `.json`
  （运行产物，不入 git；仓内旧路径 `reports/release-acceptance/` 只作兜底并被忽略 —— 手写文档落点见 [RELEASE-ACCEPTANCE.md §5](RELEASE-ACCEPTANCE.md#5-手写文档落点约定git-边界)）。

**与构建指纹门禁同性质**：都是「发布前必须过的机器可判的门」，都不是「事后才知道」。
门禁清单与排障口径见 [RELEASE-ACCEPTANCE.md](RELEASE-ACCEPTANCE.md)。
