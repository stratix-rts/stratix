/home/hotjp/Work/stratix/packages/task-engine/package.json

# mcode 0.8.3 Runtime 配置的 MCP 段查证

- 任务：`task_1797796943059_5` / `mission_1797785431376_85`
- 角色：衡镜
- 基线：`fdda5f91`
- 开工输出：

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797796943059_5/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797796943059_5
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" node -v
v23.11.1
```

## 结论

**`mcode exec --config <path>` 的 Runtime 配置没有可接线的 MCP 段。** 在 `@minimax-ai/code@0.8.3` 中，顶层 `mcpServers` 与 `mcp` 都会被 Runtime 配置加载器丢弃，且 `configIssues` 仍为空；把 Stratix MCP server 写进这份 YAML 不会造成报错，却也不会注册工具。因此不能照 CC 的 `--mcp-config` 方式实现本单要求的覆盖层，交付零代码改动。

mcode 0.8.3 的 MCP 入口是另外两份 JSON：用户级 `<dataDir>/mcp.json`，以及项目主工作目录 `.mcp.json`。后者由 `exec` 自动加载，但它不是 `--config` 文件中的一段。

## 证据链

### 1. CLI 帮助：只承诺“显式 Runtime 配置”，没有 MCP 旗标

实际执行（三条均 exit 0）：

```bash
mise exec node@26.14.0 -- npx -y -p @minimax-ai/code@0.8.3 mcode --help
mise exec node@26.14.0 -- npx -y -p @minimax-ai/code@0.8.3 mcode exec --help
mise exec node@26.14.0 -- npx -y -p @minimax-ai/code@0.8.3 mcode mcp --help
```

`exec --help` 原文：

```text
--config <path>                     use an explicit Runtime config file for
                                    this process
```

该帮助没有任何 MCP 旗标。`mcp --help` 原文为 `Manage MCP server authorization`，子命令只有 `login` / `logout`，不能声明本地 stdio server。

### 2. 包内官方说明：Runtime YAML 与 MCP JSON 是两个配置面

版本来源：`/home/hotjp/.npm/_npx/8b417379897a03ba/node_modules/@minimax-ai/code/package.json:2-4`，确认为 `@minimax-ai/code` `0.8.3`。

同包 `assets/skills/minimax-code-product/references/local-runtime.md:33-42` 明确分栏：

```text
- {{DATA_DIR}}/config.yaml holds providers, API keys and the model whitelist.
- {{DATA_DIR}}/mcp.json holds MCP servers.
```

同包 `README.md:1044-1052` 写明：Runtime 自动加载会话主工作目录的 `.mcp.json`，Desktop、`exec`、ACP 共用这套项目级 MCP 规则；用户 `mcp.json`、项目 `.mcp.json` 与本地插件是并列来源。`README.md:194-198` 还说明 lightweight 模式会省略 MCP schemas，所以替代接线应保持 standard 模式。

宿主 `~/.minimax/config.yaml` 本次只读检索了顶层键与 MCP 键，没有读取或复制凭据；其中也没有 `mcp` / `mcpServers` 段。此现象与包内说明一致，但结论不依赖宿主个人配置。

### 3. 决定性实验：候选 MCP 段在归一化后消失

实验文件放在本工作区 `.stratix-scratch/`，没有修改宿主配置。输入同时放入两个候选段，避免只猜一种键名：

```yaml
mcpServers:
  stratix:
    type: stdio
    command: node
    args: [bin/stratix-mcp.js, --transport, stdio]
mcp:
  servers:
    stratix:
      type: stdio
      command: node
      args: [bin/stratix-mcp.js, --transport, stdio]
```

通过包自己的 `chunks/dist-2E3MOKDA.js` 导出函数 `parseConfigText` 与 `loadConfigFromFile` 加载；后者正是 `chunks/run-exec-command-6WC2IZM5.js` 中 `mcode exec --config` 使用的加载器。实验使用 Node 26.14.0，exit 0，原始回执：

```json
{
  "rawCandidateKeys": [
    "mcpServers",
    "mcp"
  ],
  "normalizedMcp": null,
  "normalizedMcpServers": null,
  "configIssues": []
}
```

这同时证明两件事：YAML 解析器确实读到了两个候选键；Runtime 归一化结果没有保留任何一个。即使传 `invalidSections: 'reject'`，也没有配置问题可报告。故不能用“加一个 `--config` 旗标”宣称认领工具已经接上。

## 替代建议

1. **优先评估项目级 `.mcp.json` 装配。** 在任务工作区主目录提供 `{"mcpServers":{"stratix":{"type":"stdio","command":"…","args":[…],"env":{…}}}}`，mcode `exec` 会自动加载。后续实现前必须先定义既有 `.mcp.json` 的合并、并发与任务结束后的恢复语义，不能直接覆盖用户文件。
2. **用户级 `mcp.json` 适合人工常驻配置。** 它是跨任务共享状态，不适合作为每次 spawn 的隔离覆盖层；本单没有修改它。
3. **保持 `--config` 只负责 Runtime 设置。** 后续即使采用项目级 MCP，也不应把 MCP 段塞进 Runtime YAML 或把“进程 exit 0”当作 MCP 已注册的证据。验收应真实观察 Stratix stdio server 启动及 `stratix_task_claim` 工具可见。

## 本单交付边界

按任务第 3 条“不可行”路径，只落本报告与 `reports/weak-model/task_1797796943059_5.md`；`src/app/services/cli-transport/` 和测试目录零代码改动。
