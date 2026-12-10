# task_218 弱模型工程托底记录

- 外层执行者：拾薪、执矩、观澜、衡宇、砚青、织云（Claude Code worker）。当前默认配置实测为 MiniMax-M3.1-Flash；SPEC 沿用旧 glm-5.3-flash 标签，但不把标签当模型证据。外层只运行内层 Harness 并归档，不代答。
- 六组并行派单，独立 worktree/角色/写范围；真实内层任务各一次。
- G2/writeScope：6/6 R1 通过；越界 0；人工介入 0。
- 父会话完整合同复核一次通过 5/6：cc-kimi 漏 `metadata.status`，R2 差异返修后通过；cc-minimax 的 committed-range 尾空格也由 R2 清理，raw 原文不动。返修共 2 组各 1 轮，没有改门禁或补造答案。
- 内层 official-minimax / official-glm 因 2048 thinking 截断判 failed，这是被测 Harness 的真实实验结果，不由外层补答，也不计为外层施工失败。
- 单任务耗时：当前结果信封未提供 completed_at，未估填；内层 wallclock 与 tokens/quota/CC 自报成本见 `reports/model-eval/task-218/verdict.md` 和 `new-api-usage.json`。
- 真实验证：六组 metadata 十五个必填键、raw/answer 机械提取一致、G2 全过；最终聚合验证命令与结果记录在 PR。
