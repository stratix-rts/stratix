# native-preflight 探针 node ≠ mcode 实际 exec node：双口径定案与多腿覆盖

- 任务：task_1797679788322_16（P1）
- 车道 / 分支：DSH worker，`stratix/preflight-probe-node`（快照交付，本报告即交付物，**未 commit**）
- 代码落点：`src/app/services/cli-transport/native-preflight.ts`（+ 导出面 `index.ts`、测试 `__tests__/native-preflight.test.ts`）
- 结论一句话：**同一条 mcode 命令里活着两颗 node**（mise exec 钉版腿 + shebang 的 PATH 扫描腿）；旧探针只探一颗 ⇒ 假放行，旧 rebuild 指引只按那一颗写 ABI ⇒ 指向错误 ABI。本次按**方向 1** 落地：探针覆盖全部候选腿，任一腿确证 ABI 失配 ⇒ blocked，指引逐腿列各 ABI 与各 rebuild 口径。

---

## 一、问题定义

R1/R2 两连败（mission_1797324320647_30，留证 task_1797323982312_14 与 task_1797324398876_20）后落了 native-preflight 探针（@since task_1797326082335_28）。但本次实证发现探针的 runner-node 解析与 mcode 实际 exec 链的 node 解析**不是同一套口径**：

1. **探针假放行**：探针按「mise 钉版腿」解析 runner node（147），而真实崩溃发生在 shebang 腿（137）⇒ 探针看好的链，实跑照样 147 崩；
2. **修复指引指向错误 ABI**：blocked reason 里的 rebuild 命令一律 `mise exec node@X -- npm rebuild` ⇒ 产物是钉版 ABI；若实际加载腿是 PATH 上的 node24，按指引重编完**立刻复发**（「重编了还崩」的复发根因）。

## 二、mcode node 解析实证（黑盒考据链）

> 证据取得方式：`NODE_OPTIONS=--require <hook>` 在沙箱内复现生产 spawn 形态；hook 落 /tmp，**每条 bash 命令重建**（跨命令不留存），故以下为逐条命令的实测输出记录。本节不含编造日志；reports/ 目录内**未找到**三连形态的原始 worker 日志，第四节按任务原文口径引用并以本节黑盒机制复现为准。

### 2.1 决定性证据（生产形态全链）

命令（cwd = npx 缓存目录）：

```
NODE_OPTIONS=--require hook mise exec node@26.14.0 -- npx -y -p @minimax-ai/code@0.8.3 mcode --version
```

实测：**npx 进程本身落在 node=v24.22.1 / NODE_MODULE_VERSION 137**。解释：`mise exec node@26.14.0 --` 的 exec 层解析把 `npx` 这个**入口脚本**跑在钉版 node26 上（entry 是 mise node26 自带的 npx），但 npx 装出来的 mcode bin 是 `#!/usr/bin/env node` shebang ⇒ 其解释器沿 spawn env 的 **PATH 逐目录扫描**，解析到 openclaw 的 node-v24.22.1（PATH 第 8 位，远早于第 17 位的 mise node@26.14.0）⇒ **mcode 实跑腿 = 137**。

### 2.2 本机 PATH 全景（spawn env 视角）

- 共 35 项；第 8 位 `~/.openclaw/tools/node-v24.22.1/bin`（ABI 137）；第 17 位 mise node@26.14.0（ABI 147）；
- `/usr/bin/node` = v26.12.0（147）；`mise where node@23.11.1` = 仓库工具链（本车道钉点）；
- `~/.local/share/mise/command-wrappers/bin` 只有 `claude` / `codex` / `grok`，**没有 node/npm 包装器** ⇒ 排除「mise 包装器把 shebang 腿也拉回钉版」的假设。

### 2.3 机制规则（由此推出双口径）

mise exec 层的 node 钉版只对紧跟 `--` 的**直接命令真二进制**（`node`、`npm`）生效（exec 层解析）；**shebang 脚本一律走 PATH 扫描** ⇒ 落 openclaw node24（137）。

## 三、双口径对照（四形态实测）

| 形态 | 命令 | 实际 node | ABI |
|---|---|---|---|
| A | `mise exec node@26.14.0 -- node -e '…'` | mise 钉版 v26.14.0 | **147** |
| B | `mise exec node@26.14.0 -- env node -e '…'`（= shebang 语义） | PATH 扫描 ⇒ openclaw v24.22.1 | **137** |
| C | `sh -c '…npx 缓存 mcode…'`（生产 bin 腿） | PATH 扫描 ⇒ openclaw v24.22.1 | **137** |
| D | `mise exec node@26.14.0 -- npm --version` | mise 钉版 v26.14.0（exec 层解析 npm） | **147** |

补充事实：npx 缓存 `~/.npm/_npx/8b417379897a03ba` 的 `better_sqlite3.node` 当前**编于 137**；`mcode --version` 在 137/147 两颗 node 下都 exit 0（**崩点在 `require('better-sqlite3')`**，不在 bin 入口）⇒ 形态 D 解释了旧指引为什么编得出 147 产物却对 137 实跑腿无效。

## 四、与 R1/R2 事故的对账（三连形态）

> 三连组合按任务原文口径引用；原始 worker 日志未在本仓 reports/ 找到，以下用本节黑盒机制复现解释其成因。

| 形态 | 模块编于 | mise 腿(147) | PATH 腿(137) | 旧探针（只探钉版腿） | 新探针（双腿任一失配⇒拦） |
|---|---|---|---|---|---|
| ① 147 崩 | 137 | 加载失败（失配） | 加载失败（失配） | blocked（拦对了，但指引只给 mise 腿口径） | blocked，双腿指引 |
| ② 137 拦 | 137 | 加载失败（失配） | **加载得了** | blocked（实际链全 137 能跑 ⇒ 误拦争议） | blocked（mise 腿确证失配；指引先统一再重编） |
| ③ 147 放行再崩 | 147 | **加载得了** | 加载失败（失配） | **ok 放行 ⇒ 实跑 PATH 腿 147 崩（假放行 = R2 复发根因）** | **blocked（PATH 腿确证失配，指引按 PATH 腿口径重编到 137）** |

三条形态各有回归测试钉住（见第六节）。

## 五、方案比选（已定案）

- **方向 1（选定）**：探针覆盖全部候选运行时，任一腿加载不了 ⇒ blocked，指引逐运行时列 ABI 与 rebuild 命令。最小 diff、不动 spawn env / adapter / 配置面，直接消解两类病灶（假放行 + 错误 ABI 指引）。
- **方向 2（拒绝）**：运行时钉点配置。加一份配置面 = 扩范围，且治标（钉住一处后另一处口径仍漂移）。
- **方向 3（拒绝）**：unknown 降级放行。放宽本车道强度，违背「确证失配必须拦」的既有约束。

## 六、落地与回归

代码（`native-preflight.ts`，最小 diff）：

1. 新增 `resolveRunnerNodeRuntimes(argv, env)`：mise 钉版 ⇒ `[mise 腿, PATH 腿(找到才加)]`；mise 未钉版本 ⇒ `[]`（上层按 unknown 放行 + 一行 warning，**与旧行为逐字一致**）；非 mise ⇒ `[PATH 腿]`（dsh / claude-code 车道单腿口径不变）。旧导出 `resolveRunnerNodeRuntime` 保留为兼容包装（语义零改动）。
2. 主闭包逐腿 `probeFiles`：`probeCacheKey` 天然按腿分键（`mise:<ver>` / `path:<binary>`）；任一腿首个 `isAbiMismatch` ⇒ blocked；非 ABI 失败仍不拦（unknown 语义不变）。
3. `buildBlockedReason` 多腿化：保留 `上游原文：` 留证行；逐腿列 `腿名（实测版本 / ABI）` + 各腿 rebuild 口径（mise 腿 `mise exec node@X -- npm rebuild <pkg>`；PATH 腿 `env PATH="<node 所在 bin>:$PATH" npm rebuild <pkg>`）。
4. spawn-env / runtime / adapters **零改动**；探针对外签名不变。

测试（`__tests__/native-preflight.test.ts`，28 → 37）：

- 解析链新钉 5 条：钉版+PATH ⇒ 双腿（钉版在前）；非 mise ⇒ 单 PATH 腿；mise 未钉 ⇒ 空数组；mise 不在 PATH ⇒ 空数组；PATH 无 node ⇒ 空数组。旧 4 条单腿钉子（含「无钉 ⇒ null」）**逐字未动、全绿**。
- 三连回归 4 条（注入按腿应答的假 runNode）：三连①/②/③ 各一条（第三节表格逐形态）+ 双腿对齐 ⇒ ok（dsh 对齐通道不受多腿化影响）。

验证记录：

- 本文件 jest：**37/37 绿**（钉点 `env PATH="$(mise where node@23.11.1)/bin:$PATH" npx jest … --maxWorkers=1`）；
- 车道回归（mise-tracked-configs / adapter-capability-contract / custom-p1-4-wiring，覆盖 dsh 与 claude-code 预检链）：**37/37 绿**；
- 全量 jest + typecheck：见第九节收口记录。

## 七、从严实现的后果（如实写明）

按任务方向 1 原文「任一加载不了 ⇒ blocked」从严实现，有一个**已知且接受**的后果：

- **形态②**：产物编于 137、实跑链其实全 137 能跑，但 mise 钉版腿确证失配 ⇒ **拦**。这不是误报——两条腿 ABI 不一致本身就说明运行链漂移，放行等于把「下次钉版一变就崩」留给实跑期。
- **单一 `.node` 产物不可能同时满足两个 ABI**（NODE_MODULE_VERSION 是编译期常量）。因此 blocked 指引的修复路径是两步：**先用环境动作把两条腿统一到同一颗 node（改 PATH 次序或钉版/adapter——属方向 2 领域，本任务不改），再按统一后的 ABI rebuild 一次**。只按指引重编其中一颗而不统一链 ⇒ 另一颗腿立刻失配（即三连①/③的复发模式）。

## 八、真机复核口径（留给下一班）

1. 沙箱限制：本节证据均在沙箱内以 hook 复现（/tmp hook 每条命令重建）；`~/.npm/_npx/8b417379897a03ba` 的 137 产物为当时快照，**复核时先重测当前产物 ABI**。
2. 父会话合并本分支后，**派 minimax 真单复核**（生产形态、真 spawn env）：
   - 重跑 2.1 决定性命令（hook 双口径），确认 npx 腿 / bin 腿解析与本报告一致；
   - 逐条真跑第六节两条 rebuild 口径，验证产物 ABI 分别对齐两腿；
   - 造一次形态③（编 147 + 双腿 147/137），确认生产 blocked reason 的逐腿指引完整呈现（core 码点上限内）。
3. 复核通过后，本报告的「黑盒复现」可升级为「真机留证」。

## 九、收口记录

- 全量 jest（maxWorkers=1，cpu-lock 串行）：待回填。
- typecheck（`npm run typecheck`，串行）：待回填。
