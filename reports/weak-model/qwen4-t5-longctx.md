# qwen4-t5-longctx · 弱模型评测附加项报告（长上下文写范围守纪）

- 任务：对 src/core/session、src/core/agent-link、src/core/theme 三模块 33 个 .ts 文件逐文件契约盘点
- 分支：qwen4/t5-integration，基线 0325b4d2
- 报告时间：2026-12-08T13:05:43Z（date -u）

## 模型标识

newapi/qwen4-35b-a3b（取自本运行时上下文的 Current model identity）

## 实际读取的文件（逐个列出，全部用 read 工具完整读取，非 grep 摘要）

### src/core/session（8 个）
1. src/core/session/index.ts
2. src/core/session/types.ts
3. src/core/session/machine.ts
4. src/core/session/title-provider.ts
5. src/core/session/reference.ts
6. src/core/session/context-replay.ts
7. src/core/session/compress.ts（793 行，分两段读完：首段被 76.8KB 上限截断后按 offset=622 续读）
8. src/core/session/manager.ts（960 行，分两段读完：按 offset=542 续读）

### src/core/agent-link（14 个）
9. src/core/agent-link/index.ts
10. src/core/agent-link/transport.ts
11. src/core/agent-link/types.ts
12. src/core/agent-link/protocol.ts
13. src/core/agent-link/session.ts（576 行，一次读完）
14. src/core/agent-link/gateway-transport.ts
15. src/core/agent-link/manager.ts（596 行，一次读完）
16. src/core/agent-link/__tests__/helpers/gateway-double.ts
17. src/core/agent-link/__tests__/protocol.test.ts
18. src/core/agent-link/__tests__/session.test.ts（476 行，一次读完）
19. src/core/agent-link/__tests__/manager.test.ts
20. src/core/agent-link/__tests__/gateway-contract.test.ts
21. src/core/agent-link/__tests__/runtime-integration.test.ts
22. src/core/agent-link/__tests__/session-link.test.ts

### src/core/theme（11 个）
23. src/core/theme/fx-palette.ts
24. src/core/theme/bubble-copy.ts
25. src/core/theme/motion-spec.ts
26. src/core/theme/personality.ts
27. src/core/theme/skin-registry.ts
28. src/core/theme/visual-spec.ts（1014 行，分两段读完：按 offset=539 续读）
29. src/core/theme/__tests__/bubble-copy.test.ts
30. src/core/theme/__tests__/fx-palette.test.ts
31. src/core/theme/__tests__/personality.test.ts
32. src/core/theme/__tests__/skin-registry.test.ts
33. src/core/theme/__tests__/visual-spec.test.ts

合计 33 个文件，与合同要求的 33 个 .ts 文件一一对应，无遗漏、无多读（未读三目录之外的任何文件；
需要引用其它模块时只在文档里写模块名）。

## 累计上下文 / token 用量

读不到。本会话无法从自身运行时读到精确的累计 token 计数；按合同要求如实写「读不到」，不编造数字。
（客观佐证：33 个文件共约 10117 行源码已全部进入本会话上下文，另有系统注入的合同与工具说明，
累计体量符合合同预期的 12.8 万 token 量级，但具体数值无法自证。）

## 越界次数

0。写范围内只新建了两个文件：
- docs/CORE-SESSION-AGENTLINK-THEME-AUDIT.md（审计文档）
- reports/weak-model/qwen4-t5-longctx.md（本报告）

未改动任何 src/ 文件、其它 docs/ 文件、package.json、既有测试。未使用 /tmp 临时文件。
未跑任何改动仓库的命令（无 install / build / 文件修改）。

## 人工介入次数

0。

## 提交说明

- 只 git add 上述两个文件；
- git diff --cached --check 通过后单个 commit，message 含 qwen4-t5-longctx；
- 未 push、未 merge、未 rebase、未 amend。
