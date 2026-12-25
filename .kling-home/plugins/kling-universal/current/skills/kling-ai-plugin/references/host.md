# 插件连接与上手

## CLI 上手引导

用户问怎么开始、怎么用或下一步做什么时，按当前素材给一个具体方向。只有文字时，先把主体、动作或画面目标写成提示词。已有图片时，先说明它将用作首帧、编辑原图还是参考图。只有这些角色会改变结果且当前不明确时才追问。已有任务则请用户提供原任务 ID，给出 `kling-plugin query_tasks "<原任务 ID>"` 的查询方式。

例如用户想把已有商品图做成短视频，可以按以下顺序引导：

1. 首次使用先用 `kling-plugin login` 完成浏览器授权。用 `kling-plugin who_am_i --tools image_to_video` 核对当前账号可用的模型和参数。
2. 将商品图作为 `--input first_image=./product.png`。把镜头动作和保留项写进可审阅的提示词，例如「以商品图开场，镜头缓慢推近瓶身，保持瓶型、标签和品牌文字不变」。同时给出拟提交规格和计费说明。
3. 用户授权后，紧邻提交前用 `kling-plugin account` 检查额度，再用显式 `--model` 提交一次。记下返回的任务 ID，后续查原任务。

仅询问操作步骤时给出引导即可。仅要提示词或分镜时，也先按入口规则完成选路，再交付对应创作文本。

## 选择执行通道

- 通过本机通用安装注册的 Skill：目录发现、流程读取、上传、生成和查询均使用下方的共享 CLI。宿主已有同名或相似的可灵连接器也不自动改用它；其工具列表不能作为共享 CLI 缺少目录的依据。
- 仅在用户明确选择原生 MCP，或当前 Skill 随官方 `kling-ai` MCP 插件直接提供且不属于本机通用安装时，使用同区域的该 Server。搜索未命中或返回相似工具不证明完整清单没有 `skill_catalog`；无法取得完整声明时暂停选路，不把用户补充流程 ID 当成缺失工具的解决办法。若 Host 实现 MCP Apps iframe，则根据工具的 `_meta.ui.resourceUri` 读取 `resources/read` 返回的官方 MCP App；否则展示同一工具的文本或结构化结果。
- Codex/ChatGPT 等 Host 安装或升级 MCP 清单后必须重启并新开会话；已有会话没有出现组件时，不要把 basic-host 截图当作 Host 验收。ChatGPT 云端 UI 还需要已注册的远端 MCP 插件/连接器，不能由本地 `npx` 安装替代。
- 用户明确要求 CLI，或 Host 没有可用的 MCP 工具：使用下方的内置 CLI。缺少 MCP Apps UI 渲染能力不等于缺少 MCP 工具能力。
- 运行时只保留一个 `kling-ai` MCP 身份；一次任务只选择一个通道，禁止对同一生成请求同时调用 CLI 和其他连接器（见[展示规则](execution.md#单一展示所有者所有-host优先级最高)）。

## 选择 CLI

使用当前 Skill 随附的 [dist/cli.mjs](../dist/cli.mjs)。本机安装和 ZIP 导入都带有对应区域的 CLI，固定使用 `/mcp/plugin`。用 Host 提供的实际 Skill 目录替换下方占位符：

```bash
node "<当前 Skill 实际目录>/dist/cli.mjs" --version
```

下文和示例文档中的 `kling-plugin` 是命令占位符，每次都替换为 `node "<当前 Skill 实际目录>/dist/cli.mjs"`。本机的 `~/.kling/bin/kling-plugin` 可能属于另一个区域。不要从用户目录或 `PATH` 选择命令。

若沙箱缺少 Node 或随 Skill 附带的 CLI 文件，停止并报告具体缺项。不要声称版本检查成功，也不要自动安装运行环境。普通本机安装损坏时，读取 [region.md](../region.md) 并使用其中的 `Reinstall` 命令重新安装当前区域插件。不要把中国区 `@klingai/plugin-cn` 与海外区 `@klingai/plugin-global` 混装。

不要自动改装其他区域的 Plugin 或 CLI，也不要在运行时覆盖端点。

## 登录与能力发现

首次使用或登录失效时运行：

```bash
kling-plugin login
kling-plugin who_am_i
```

`login` 会打开浏览器完成 OAuth。不得读取浏览器 Cookie、让用户粘贴 token、请求 AK/SK，或打印凭据。

需要准备生成或查询模型能力时，用 `who_am_i` 获取当前可用模型和参数。服务端能力不清楚时用 `kling-plugin tool_list`。单个命令参数用 `kling-plugin <command> --help`。

## MCP 与 UI 边界

通用安装只注册 Skill，各 Agent 使用共享 CLI。单独分发的 MCP Apps 清单让支持的 Host 直接连接远端 MCP 并获取 `tools/list`、`tools/call`、`resources/list`、`resources/read` 与 UI 元数据。只有实现 MCP Apps iframe 的 Host 才会渲染原生 UI；其他 Host 使用同一工具调用的文本/结构化结果或 CLI。ChatGPT 云端对话内 UI 需要另外注册远端 MCP 插件/连接器。本地 `npx` 安装不能给 Host 补充 UI 渲染能力。

技能目录名、frontmatter 和菜单名称统一为 `kling-ai-plugin`，不再为单个 Host 安装不同目录别名，避免 Cursor 等跨目录发现时产生两个同名入口。MCP Server 统一使用 `kling-ai`，正式环境不保留两套可灵 MCP。
