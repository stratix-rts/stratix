# task_1797973256428_18 fixtures（dsh 第二层沙箱 policy 接线 · 真机采集）

任务号 task_1797973256428_18（extra_rw 沙箱洞 R3：dsh 第二层 policy 接线 ——
`--add-dir` 的根要进 dsh-headless 的 sandbox-policy，需要 `inject: [headlessStartup]` 接线行）。

## 真实性标注（real-machine | synthesized）

> 两值互斥，**每份 fixture 必标**。标注落在本 README 的旁注列里，**不改文件名** ——
> 真机样例「一字未改」正是它存在的理由，改名会改掉引用它的声明与文档。
>
> | 标注 | 含义 |
> |------|------|
> | `real-machine` | 本机真机执行该 CLI（或其上游）的**原始输出**，一字未改入仓。 |
> | `synthesized` | 本仓**自造**的合成样例（按某版本事件合同人工构造），或本仓自造的探针/证据脚本 —— **不是** CLI 原始输出。 |
>
> 纪律：
>
> 1. `synthesized` 样例只能进**契约测试重放**，**不得**充当能力声明
>    （capability-registry / manifest）的实测证据 —— 守卫
>    `src/app/__tests__/cli-transport-compat-contract-p0.test.ts` 会逐条查。
> 2. 守卫逐目录断言：本目录每个 fixture 文件都在下表清单里、真实性列是这两个值之一
>    （漏标 / 标错 / 清单里写着一个不存在的文件 ⇒ 红）。

## 文件清单

| 文件 | 真实性 | 出处 | 用途 |
|------|--------|------|------|
| `dsh-headless-0.3.0-rc.4-sandbox-policy-row.yml` | `real-machine` | 本机真机安装 `~/.local/share/mise/installs/npm-deepseek-ai-dsh/0.3.0-rc.4/node_modules/.mise/@deepseek-ai+dsh-headless@0.3.0-rc.4_4a630e5f5ec4bfecdd84cc355f44ddd1/node_modules/@deepseek-ai/dsh-headless/cordis.patch.yml` 的 sandbox-policy 行**逐字拷贝**（含注释行；采集自 dsh 0.3.0-rc.4 实装 bundle，非文档转述） | dsh-headless 第二层沙箱 policy 的**接线行基准** —— `renderDshSandboxPatch()` 逐字镜像它（守卫测试③以此对齐），保证 `--add-dir` 给出的根经 `ctx.headlessStartup.additionalWritableRoots` 进得去 policy |
