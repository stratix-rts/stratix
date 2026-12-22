# task-1797964724440_7 fixtures（dsh 第二层沙箱 `--add-dir` 能力证据）

本目录收藏 dsh 0.3.0-rc.4 headless 帮助文本的**真机实采**，作为 dsh adapter
`extraWritableDirs → --add-dir` 接线（task_1797964724440_7）的能力证据：
旗标存在、语义原文（「allow an additional physical absolute directory under
workspace-write (repeatable)」）与官方示例行都在 help 原文里。

采集命令（本机 mise 安装的 dsh 0.3.0-rc.4；DSH_HOME 用 headless profile 副本）：

```bash
DSH_HOME=/tmp/dsh-home dsh --profile headless --help
```

## 真实性标注（real-machine | synthesized）

> 两值互斥，**每份 fixture 必标**。词表与纪律同 `mission-1796622577507-9/README.md`：
> `synthesized` 样例只能进契约测试重放，不得充当能力声明的实测证据；
> 守卫 `src/app/__tests__/cli-transport-compat-contract-p0.test.ts` 逐目录逐文件核对。

## 文件清单

| 文件 | 真实性 | 出处 | 用途 |
|------|--------|------|------|
| `dsh-0.3.0-rc.4-headless-help.txt` | `real-machine` | 本机真机 dsh 0.3.0-rc.4 `--profile headless --help` 实采（首两行是采集者加的注释头，其余为 help 原文一字未改） | `--add-dir` 能力证据：存在性 / 语义原文 / 可重复性 / 官方示例行 |
