# task-1797729270906_42 fixtures（custom 段四面开放的探针脚本）

任务号 task_1797729270906_42（P1 第 4 条「四面开放」：session / stdin / schema / permission）。

本目录是**探针与证据脚本**，不是任何 CLI 的输出样本。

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
| `argv-echo.js` | `synthesized` | **本仓自造的证据脚本**（把 argv[2..] 原样产出一个 JSON 文档） | 面① session：argv 直拼证据（argument-sequence） |
| `stdin-json-echo.js` | `synthesized` | **本仓自造的证据脚本**（stdin 载荷原样回显成 JSON） | 面② stdin：载荷传递证据 |
| `schema-target.js` | `synthesized` | **本仓自造的证据脚本**（吐一个固定 JSON 文档） | 面③ schema：本地 JSON Schema 校验的通过样本 |
| `permission-probe.js` | `synthesized` | **本仓自造的证据脚本**（只回显收到的 argv） | 面④ permission：注册行承诺的记账面 |
| `manifest.json` | `synthesized` | **本仓自造的探针配置**（{ "id": "probe-check" }） | 探针装载的最小注册行样本 |
