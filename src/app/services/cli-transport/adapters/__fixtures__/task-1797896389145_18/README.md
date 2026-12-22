# task-1797896389145_18 fixtures（Omarchy 探测链端到端实证）

任务号 task_1797896389145_18（AGENT-COMPAT §8 P0-6：Omarchy 只接**公开探测与来源分类**；「安装 / 登录入口」归属 OS 与原 CLI 一侧，本仓不实现；执行仍走受控 Adapter）。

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
| --- | --- | --- | --- |
| `omarchy-install-source-paths.json` | `synthesized` | 路径形态取自 docs/AGENT-COMPAT.md §6（本机 Omarchy 4.5.0 / Arch 系）与 `src/app/services/agent-detector.ts` 的 `OMARCHY_PATH_MARKERS` / `SYSTEM_PATH_PREFIXES` 判据 | 真实路径形态样例：`classifyInstallSource` 判 `omarchy`；**判据优先级守卫** —— 同路径形态下 mise / npm-global / system-path 判据不回退（竞品判据在同一形态下**确实是活的**，否则守卫空转） |
| `omarchy-probe-trace.json` | `synthesized` | 命令形状取自 `src/app/services/agent-detector.ts` 的 `probeAgentRecord`（locate：`which <binary>`；version：`<解析出的绝对路径> <versionArgs>`） | 探测链的**预期命令集**：「只探不执行」正面守卫的基准 —— 探测链只发这两条命令，多一条即红 |

## 边界

- 本目录只含**路径形态**与**命令形状**两类静态样例，**不含**任何登录态 / 账号 / 用量数据 ——
  登录与账号归 Omarchy 与各 CLI 自己管（AGENT-COMPAT §6.3、§9「未验证」清单），本单不做登录态实测。
- 夹具里的 `stdout` 版本文本是**合成**的（`2.1.348 (Claude Code)`），只为让版本解析有确定输入；它不是本次采到的真机输出。
- 本单**不接** Omarchy 的任何私有 / hidden 命令（`account exec/home/state/transfer` 等不作公共依赖，见 AGENT-COMPAT §6.3）。
