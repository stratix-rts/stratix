# 依赖安全审计

## 2026-12-02 基线

- 初次清理后的审计：63 项（2 low / 10 moderate / 45 high / 6 critical）。
- 执行兼容范围内的 `npm audit fix --package-lock-only --ignore-scripts`，随后重新执行完整 `npm ci`。
- 当前结果：18 项（1 low / 7 moderate / 10 high / **0 critical**）。
- 未使用 `npm audit fix --force`。

剩余项主要受 Electron 33、TypeScript ESLint 6、Electron Builder/nodemon 的传递依赖约束。npm 给出的部分方案要求跨大版本升级（例如 Electron 45），会改变桌面运行时与应用兼容面，因此不在启动体验改造中盲目执行。后续应单独升级、跑完整测试与桌面回归。

CI 在每次干净安装后执行：

```bash
npm audit --audit-level=critical
npm run check:lockfile
```

这会阻止新增 critical 漏洞和私有 registry URL；当前非 critical 剩余项不会被隐瞒为“零漏洞”。
