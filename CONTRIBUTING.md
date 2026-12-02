# 参与 Stratix

## 开始之前

1. Fork 并克隆仓库，按 [DEV.md](DEV.md) 使用 Node 23.11.1 与 npm 10.9。
2. 运行 `npm ci && npm run doctor`；不需要私有 registry、API Key 或全局 LRA 才能安装和启动。
3. 不熟悉功能时可先运行 `npm run demo`，它不会调用真实模型。
4. 修改前阅读 [CLAUDE.md](CLAUDE.md) 和 [docs/PERFORMANCE_GUIDELINES.md](docs/PERFORMANCE_GUIDELINES.md)。项目内部任务使用 LRA 管理。

## 修改原则

- 保持变更聚焦；不要顺手重构无关模块。
- 世界态、服务边界和端口等既有真相源见 README 与 `docs/SERVICE-SPLIT-PLAN.md`。
- 不提交 `.env`、凭据、运行数据、日志、缓存或构建产物。
- 不提交指向私有 registry 的 lockfile；用 `npm run check:lockfile` 验证。
- 不修改 `docs/rubric/SOLO_OBE_*.md` 和 `docs/rubric/eval_*.md`。

## 提交前验证

按改动范围选择，不必为文档改动跑全量测试：

```bash
npm run check:lockfile
npm run typecheck
npm test -- --maxWorkers=1
npm run build
npm run smoke:production
npm run smoke:startup
# 有桌面会话时：npm run smoke:electron
```

不要并行运行多个 CPU 密集型检查。若无法运行某项，在 PR 中明确说明原因和未覆盖范围，不把未执行写成通过。

## 分支与 Pull Request

```bash
git checkout -b feature/short-description
# 审查 diff 和测试后提交，再推送自己的 fork 并创建 PR
```

PR 请说明：问题、方案、行为变化、实际执行的验证，以及数据迁移或平台限制。发布 workflow 只产生构建工件；维护者不会通过普通 PR 自动发布 Release。
