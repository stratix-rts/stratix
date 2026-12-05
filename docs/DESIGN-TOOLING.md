# DESIGN-TOOLING —— 引入 Impeccable 作为界面设计话术与审查工具

> 来源：owner 2026-12-05 提供 https://github.com/pbakaus/impeccable 。
> 已在本机安装（worktree 项目级 + 引擎 `~/.impeccable/bin/0.1.36/impeccable`）。

## 它解决什么
- **设计话术**：critique / audit / bolder / polish / quieter 等命令，把"好看点"变成可执行的定向操作。
- **反 AI 套路**：62 条确定性规则抓千篇一律的界面病（Inter 全家桶、紫蓝渐变、卡片套卡片、图标方块、灰字彩底），无需 LLM。
- **上下文文件**：PRODUCT.md（给谁用/做什么/约束）+ DESIGN.md（视觉系统），每次命令都读，保证不跑偏。

## 与我们的关系
- **UI-LENSES.md 管"该不该做"（体验与动机），Impeccable 管"做得好不好看/合不合规范"**，互补不替代。
- **UBIQUITOUS-LANGUAGE.md 的术语 + Impeccable 的命令 = 界面需求的标准说法**：例如「critique 任务看板」「audit 演示回放条」。
- G5 界面门在 A/B 拼图之外，增加 **critique/audit 结果留档**；P0 问题不合并。

## 注意（不夸大）
- 我们的主画面是 **Canvas/Pixi 游戏渲染**，不是纯 DOM：62 条规则里 DOM 相关的部分不完全适用，**真看图仍是硬门槛**，工具的通过不代表视觉过关。
- 首次需在各 agent 里执行 `/impeccable init` 生成 PRODUCT.md；DESIGN.md 用 document 命令沉淀现有像素视觉系统。
