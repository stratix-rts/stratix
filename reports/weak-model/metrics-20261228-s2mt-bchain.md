# 弱模型通道指标 · 2026-12-28 自动驾驶轮（S2M-t 收尾 + B 链 R2/R3 + S3a 开批）

记录口径：docs/WEAK-MODEL-EVAL.md。实际上游以各任务战报自报为准。

| 任务 | 通道/自报 | 结果 | 一次通过 | 返修轮 | 越界 | 备注 |
| --- | --- | --- | --- | --- | --- | --- |
| task_1798439231276_43 S2M-t 8 红收尾（mission_41） | dsh（试锋） | completed→合并 9be4db55（已推 origin） | ✅ | 0 | 0 | 合同修订回路首秀成功：envelope-v3.ts 不在写面 → contract-question 提问 → 父 steer 补授权 → 按已复核语义修合并残留（S2c 生成器行覆盖 S2b 嵌套源）；另自捡 4 文件合并残留破损 8 红一并修复；写范围外 8 红如实报备（主检出复证=环境噪音，非模型债） |
| task_1798433609919_21 B 链 R2 首发（mission_16） | 试墨 | failed | — | infra | 0 | cli_error 零交付零 diff，通道死非模型败 |
| task_1798433744191_26 B 链 R2 重试（mission_16） | dsh（试锋） | failed（idle_timeout） | — | 通道 | 0 | 判死于通道失联，留非空 WIP 37a982f7（+57 行验收①②钉子测试，测试设计合格保留）；死因在通道不在工作质量 |
| task_1798442887934_48 B 链 R3 返修（mission_16） | glm（照野） | 见后续 | — | — | — | --continue-from 37a982f7；SPEC 给出 master 接线现状对账（需求①主体已随 task_27 落 master），剩验收③判死后真停+留痕 |
| task_1798442602098_46 S3a 第一批（mission_50） | dsh（试锋） | 见后续 | — | — | — | task 域 8 action + escalate 闭环 + 级联语义钉 |

轮次小结：模型原因失败 0；通道死 2（cli_error 零交付 / idle_timeout 留合格 WIP）。合同修订回路
（contract-question → 父补授权）真机闭环首例，worker 没有硬写越界、父没有放宽门禁，按设计工作。
