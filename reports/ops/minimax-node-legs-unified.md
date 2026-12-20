# minimax 通道的 node 两腿统一：解禁 mcode 车道（task_1797724261162_19）

- 任务：task_1797724261162_19（mission_1797693098495_84）
- 车道 / 分支：minimax worker（试墨 · mcode 通道），`stratix/task_1797724261162_19`
- 代码落点：`src/app/services/cli-transport/adapters/minimax.ts`（+ 新测试 `src/app/services/cli-transport/__tests__/minimax-node-legs-unified.test.ts`）
- 证据落点：`reports/ops/minimax-node-legs-unified/evidence.json`（由 `probe-legs.ts` 真机跑出，可复跑）
- 结论一句话：**mcode 命令里活着两颗 node，两腿必须落到同一颗；本单把两腿都钉到 `node@26.14.0`
  （ABI 147）**，并在真机上测得两腿各自的版本 / ABI 与原生模块可加载性。

---

## 一、问题与基线实测

minimax 的 spawn 命令：

```
mise exec node@26.14.0 -- npx -y -p @minimax-ai/code@0.8.3 mcode exec <prompt> --output-format stream-json
```

它同时牵出两条 node 腿（既有事实见 `reports/ops/preflight-probe-vs-exec-node.md` §二）：

| 腿 | 解析口径 | 基线实测（2026-12-20 07:59，production 形态 spawn） |
|---|---|---|
| **mise 钉版腿** | mise exec 层解析的 `node@26.14.0` | v26.14.0 / ABI **147** |
| **shebang 腿**（npx 入口与 mcode bin） | `#!/usr/bin/env node` 沿**子进程 PATH** 逐目录扫描第一个 `node` | v24.22.1（`~/.openclaw/tools/node-v24.22.1/bin/node`）/ ABI **137** |

基线实测（`evidence.json` 的 `baseline.legs`）：**npx 腿与 mcode bin 腿都落在 openclaw 的
node-v24.22.1（ABI 137）** —— 因为 `npx` 本身也是 `#!/usr/bin/env node` 的 shebang 脚本，
于是「钉版腿」在真实链路里根本没被用上（只有 `mise exec node@X -- node …` 这种直接跑真二进制的
形态才是 147）。

⇒ 链路上同时存在 **147（钉版腿）与 137（shebang 腿）** 两个 ABI 口径，而 npx 缓存里那份
better-sqlite3 原生产物**只能满足一个**。

## 二、本机当前的产物 ABI（为什么「重编了还崩」）

`evidence.json` 的 `nativeArtifact`：

| 项 | 值 |
|---|---|
| 产物 | `~/.npm/_npx/8b417379897a03ba/node_modules/better-sqlite3/build/Release/better_sqlite3.node` |
| mtime | 2026-12-19T23:40:00Z（= 本地 2026-12-20 **07:40**，即合同里那次 rebuild） |
| 编译时 ABI | **NODE_MODULE_VERSION 131**（node 23.x；仓内工具链 node 23.11.1） |
| node@26.14.0（ABI 147）加载 | **失败**（`was compiled against a different Node.js version … NODE_MODULE_VERSION 131`） |
| node-v24.22.1（ABI 137）加载 | **失败**（同上） |

⇒ 当前产物**两颗候选 node 都加载不了**：ABI 131 是上一次 rebuild 时用的 node（23.11.1）编出来的。
这解释了「rebuild 一腿覆盖另一腿」：谁 rebuild 谁就变成那次的 ABI，而另一条腿立刻失配。

## 三、关键发现：光把 PATH 首位钉到 mise 的 node 目录**不够**（mise 会改写子进程 PATH）

合同给的动作是「把 PATH 首位钉到 `mise where node@26.14.0` 的 bin」。本单**照做并实测**，
结论是：**这个动作单独用会被 mise 抵消**。

实测（`evidence.json` 的 `misePathRewrite`）：

- `mise exec node@26.14.0 -- env` 的内层 PATH，与「把 `installs/node/26.14.0/bin` 垫到外层 PATH 首位」
  时的内层 PATH **逐字节相同**（`identical: true`）⇒ mise 会把「自己管的 node 目录」从子进程 PATH 里
  **摘掉**再按自己的次序插回去（默认插在原 node 目录的位置 ≈ 第 17–18 段）。
- 而外层 PATH 里第 8–10 段是 `~/.openclaw/tools/node-v24.22.1/bin` ⇒ shebang 腿仍然落到**外来 node**。
- 别名目录（`installs/node/26.14/bin`、`installs/node/latest/bin`、`installs/node/global/bin`）同样被摘
  （mise 按 realpath 去重）⇒ 换别名写法没用。
- 非 mise 管理的目录（例如自建软链目录）**能**留在内层 PATH 里 —— 说明限制来自 mise 的 PATH 改写，
  不是「PATH 里不能有别的东西」。

mise 自己的文档写明了这件事（`mise exec --help`，本机 mise 2026.11.16）：

> By default, `PATH` entries that come before mise's shims directory stay ahead of mise's tool
> directories in the command's environment. `mise exec -- node` looks the program up with mise's tools
> first, but a child that searches `PATH` itself, such as `/usr/bin/env node` or a `-c` command, finds
> those entries first. **Set `activate_aggressive` to put mise's tool directories first for that run.**

⇒ 开关 `activate_aggressive` 正是为「让子进程自己的 PATH 扫描也先看到 mise 的工具目录」准备的。

## 四、修法（两个动作，各挡一类，缺一不可）

落在 `src/app/services/cli-transport/adapters/minimax.ts` 的 `prepare`（**只动 minimax 一家**，
与 dsh 通道「在 prepare 里垫 PATH」同一形态；其余通道的 spawn env 逐字不变）：

1. **PATH 首位钉到钉版腿的 node bin 目录**（`mise where node@26.14.0` 的 bin，即
   `~/.local/share/mise/installs/node/26.14.0/bin`）
   ⇒ 这是 **native 预检**看到的 PATH 腿（预检读 spawn env 的 PATH，见 `native-preflight.ts` 的
   `resolveRunnerNodeRuntimes`）⇒ 预检的 PATH 腿 = 钉版腿。
2. **注入 `MISE_ACTIVATE_AGGRESSIVE=1`**（`MISE_ACTIVATE_AGGRESSIVE_ENV_VAR`）
   ⇒ mise 改写子进程 PATH 时把工具目录排到最前 ⇒ **shebang 腿**（`#!/usr/bin/env node`）解析到同一颗。
   边界：只写进**这一次 spawn 的 env**（不改 mise 配置文件、不改全局环境）。

另：**定位不到 mise 数据目录就抛**（`resolveMinimaxNodeBinDir`）—— 那时连「该垫哪个目录」都算不出来
⇒ runtime 报 `error{code:'spawn_failed'}` 带可读原因与修复指引（`mise install node@<版本>`），
好过放行一个注定失败的 spawn。

### ⚠️ 一个必须守住的约束：本文件零 Node 内建依赖

`adapters/minimax.ts` 在**客户端静态导入图**里（`main-entry → health-monitor → agent-detector →
adapters/minimax.ts`），门禁 `src/app/main/__tests__/client-import-graph.test.ts` 禁止该图上出现
Node 内建导入（渲染层 bundle 装不了 fs）。**本单第一版实现用了 `fs`/`os`/`path`（做存在性检查），
门禁当场变红**（`minimax.ts:84 imports fs` 等 3 条违规）⇒ 改成**纯字符串拼接**的路径计算：

- 路径 = `<mise 数据目录>/installs/node/<版本>/bin`（数据目录取 `MISE_DATA_DIR` → `XDG_DATA_HOME/mise`
  → `$HOME/.local/share/mise`，与 dsh 通道的 `resolveDshGlobalNodeBinDir` 同一套口径）；
- **不做存在性检查**（那要 fs）：「这个版本装没装」的真答案由 mise 自己给
  （`mise exec node@26.14.0` 会报未安装 / 自动装，可读且直指 `mise install node@<版本>`）⇒
  本模块不必重复它；退化时（算出的目录不存在）PATH 垫首位只是「垫了个不存在的目录」（无害），
  而**运行时的两腿统一仍由 ② 兜住**（mise 始终把自己的工具目录排最前）。

### 为什么钉「mise 钉版腿」而不是别的

命令行里已经写死了 `node@26.14.0`（包声明 `engines: >=22.19 <23 || >=24 <27`，本机默认 node 23.11.1
被排除，见文件头「node 门槛」）⇒ **两腿必须服从它**；改钉版腿等于改 engines 契约。
本机 mise 的 `installs/node/global` 恰好也指向 26.14.0（与 dsh 通道钉的那颗一致），但实现**只认钉版**，
不依赖这个巧合。

## 五、真机复核段（证据：`reports/ops/minimax-node-legs-unified/evidence.json`）

**手段**：`NODE_OPTIONS=--require reports/ops/minimax-node-legs-unified/leg-probe-hook.cjs` 挂进
**每一个** node 进程（npx 腿、mcode bin 腿、npm 腿），hook 把「这一腿的 process.version /
NODE_MODULE_VERSION / process.execPath / 原生模块能不能加载」逐行写进 JSONL；
spawn env 用**生产代码** `adapter.prepare()` 的产物（不是手搓的 env）。复跑命令：

```bash
node_modules/.bin/tsx --tsconfig tsconfig.test.json \
  reports/ops/minimax-node-legs-unified/probe-legs.ts > reports/ops/minimax-node-legs-unified/evidence.json
```

| 形态 | 腿 | node 版本 | ABI | execPath | 原生模块（better-sqlite3，编于 131） |
|---|---|---|---|---|---|
| **基线**（未注入统一 env） | npx 腿 | v24.22.1 | **137** | `~/.openclaw/tools/node-v24.22.1/bin/node` | load-fail（要 137，产物是 131） |
| **基线** | mcode bin 腿 | v24.22.1 | **137** | `~/.openclaw/tools/node-v24.22.1/bin/node` | load-fail |
| **钉版后**（adapter.prepare 的 env） | npx 腿 | **v26.14.0** | **147** | `~/.local/share/mise/installs/node/26.14.0/bin/node` | load-fail（要 147，产物是 131） |
| **钉版后** | mcode bin 腿 | **v26.14.0** | **147** | `~/.local/share/mise/installs/node/26.14.0/bin/node` | load-fail（要 147，产物是 131） |

⇒ **两腿现在解析到同一颗 node（26.14.0 / ABI 147）**；两腿对原生模块的结论也**一致**
（都要 147，产物是 131 ⇒ 拦）。这就是「同一份 .node 只需满足一个 ABI」的达成态。

钉版后 spawn env 的实测值：`PATH` 首位 = `/home/hotjp/.local/share/mise/installs/node/26.14.0/bin`，
`MISE_ACTIVATE_AGGRESSIVE=1`。

### 生产探测器（native 预检）在钉版 env 下的结论

`evidence.json` 的 `nativePreflight`：`kind = blocked`，reason 里两条腿**都列成 v26.14.0 / 147**：

```
worker native 依赖 ABI 失配：better-sqlite3 的原生模块不能被本次运行用的 node 加载 ⇒ 已在拉起前拦截…
上游原文：… was compiled against a different Node.js version using NODE_MODULE_VERSION 131.
          This version of Node.js requires NODE_MODULE_VERSION 147. …
修复：cd /home/hotjp/.npm/_npx/8b417379897a03ba && mise exec node@26.14.0 -- npm rebuild better-sqlite3
  · mise exec node@26.14.0 腿（实测 v26.14.0 / NODE_MODULE_VERSION 147）（本次失配的腿）
  · PATH node /home/hotjp/.local/share/mise/installs/node/26.14.0/bin/node 腿（实测 v26.14.0 / NODE_MODULE_VERSION 147）
```

⇒ 预检的「多腿」模型现在看到的是**同一颗 node 的两条腿** ⇒ 拦得对（产物确实不是 147），
且指引就指向「按钉版腿的 ABI 重编」——与合同第 ⑤ 条一致。

### rebuild 口径已实测（合同第 ⑤ 条的命令确实编 147）

`mise exec node@26.14.0 -- npm --version` 的 npm **跑在 v26.14.0 / ABI 147 上**
（`evidence.json` 的 `rebuildTarget.npmLegs`）⇒ 合同给的 rebuild 命令产出的是**钉版腿的 ABI**。
（对照：`mise exec node@26.14.0 -- npx …` 里的 npx 是 shebang 脚本 ⇒ 跑在 PATH 腿上 ⇒ 137 ——
这正是「rebuild 互覆盖」的机制：rebuild 用 npm（exec 层解析，147），而运行时的 mcode 用 shebang 腿；
两腿不统一时，重编谁都不对。）

## 六、单测钉子

新文件 `src/app/services/cli-transport/__tests__/minimax-node-legs-unified.test.ts`（10 例，全绿）：

1. **PATH 次序**：假 factory 捕获 spawn env ⇒ PATH 首位 = 钉版腿的 node bin 目录；命令行逐字不变
   （`mise` / `node@26.14.0`）。
2. **mise 内层 PATH 的开关**：`MISE_ACTIVATE_AGGRESSIVE=1` 进了 spawn env（缺了它，shebang 腿会落外来 node）。
3. **两腿解析同一颗 node**：用**生产同款**解析算法（`native-preflight` 的 `resolveExecutableInPath`
   = `#!/usr/bin/env node` 的扫描口径）解 PATH 腿 ⇒ 必须等于钉版腿那颗 node 的绝对路径；
   夹具里另造一颗「外来 node」放在更靠前的位置，断言 PATH 腿**不是**它。
4. **不钉版本时零行为变更**（`nodeVersion` 为空 ⇒ PATH 逐字不动、开关不注入、binary 仍是 `npx`）。
5. **幂等**：PATH 首位已经是该 bin 目录 ⇒ 不重复垫。
6. **定位不到 mise 数据目录就抛**：prepare 抛可读原因（runtime 报 `spawn_failed`），且**子进程压根
   没起来**（假工厂未被调用）；文案带 `mise install node@26.14.0`。
7–10. **解析器的布局口径**（纯路径计算，三种定位变量的优先级 + 定位不到就抛）。

## 七、验证记录（本机实跑）

| 命令 | 结果 |
|---|---|
| `npx jest src/app/services/cli-transport/__tests__/minimax-node-legs-unified.test.ts --silent` | **10/10 passed** |
| `npx jest src/app/services/cli-transport/__tests__/native-preflight.test.ts --silent`（只跑不改） | **37/37 passed** |
| `npx jest src/app/services/cli-transport --silent` | **34 套件 / 344 passed / 1 skipped** |
| `npx jest src/app/main/__tests__/client-import-graph.test.ts --silent`（本单第一版实现把它弄红了 ⇒ 改纯路径计算后复绿） | **1/1 passed** |
| `npx tsc -p tsconfig.build-backend.json --noEmit` | **0 错**（exit 0） |
| `npm run typecheck`（= `tsc -p tsconfig.typecheck.json --noEmit`；仓内**没有** `tsconfig.build-tests.json`，按合同「以 npm run typecheck 实际脚本为准」） | **0 错**（exit 0） |
| `npx eslint --cache --max-warnings 200 src/app/services/cli-transport/adapters/minimax.ts` | **0 问题**（exit 0；顺带清掉该文件 HEAD 上就有的 1 个 `import/order` 存量错） |

## 八、本机解禁两步（**确切命令，按合同不代执行**）

```bash
# ① 统一两腿 —— 本单代码（合并本分支后即生效；无需额外动作）
#    adapter.prepare 会把 PATH 首位钉到 ~/.local/share/mise/installs/node/26.14.0/bin
#    并注入 MISE_ACTIVATE_AGGRESSIVE=1 ⇒ 两腿都落到 node@26.14.0（ABI 147）

# ② 按统一后的 ABI 重编一次（当前产物编于 131 ⇒ 必须重编）
cd ~/.npm/_npx/8b417379897a03ba && mise exec node@26.14.0 -- npm rebuild better-sqlite3

# ③ 复核（应看到 NODE_MODULE_VERSION 147 加载成功）
/home/hotjp/.local/share/mise/installs/node/26.14.0/bin/node -e \
  "const D=require('/home/hotjp/.npm/_npx/8b417379897a03ba/node_modules/better-sqlite3'); new D.Database(':memory:').exec('create table t(a)'); console.log('load-ok abi='+process.versions.modules)"
```

why ② 必须是「统一之后再重编」：重编决定的是**产物的 ABI**，两腿不统一时重编谁都不对
（07:40 那次重编编出了 131，正是「在 node 23.11.1 下重编」留下的）。

## 九、遗留 / 给上游的一条观察（**本单未改**）

- `native-preflight.ts` 的 blocked reason 里有一句「本次 spawn 实际会用到 **2 颗不同的 node**」。
  两腿统一后这句话其实已经不准确（两腿是同一颗 node，只是「按两种口径解析」）。
  本单**不动该文件的判定语义**（合同明令），只在此留证供上游决定要不要改文案。
- 探针（本单新增的 hook / probe 脚本）只读、不 rebuild、不碰凭据；`evidence.json` 可复跑。
