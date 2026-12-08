# Stratix 开发指南

本文件是本地启动与开发命令的统一说明；普通用户的快速入口见 [README.md](README.md)，贡献纪律见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 1. 准备环境

- **Node.js 23.11+，且保持 23.x**；**npm 10.9+**。
- `.nvmrc` 和 `.mise.toml` 都固定到 Node `23.11.1`；不要另猜版本。
- 当前桌面依赖为 **Electron 33.4.11**。Electron 自带运行时版本与仓库要求的宿主 Node 版本是两件事。
- Linux 运行 Electron 还需要系统图形库；无需图形界面的后端、构建和浏览器冒烟测试不需要桌面会话。

```bash
nvm use                 # nvm 用户
# 或
mise install            # mise 用户；后续使用 mise exec -- <命令>

npm ci                   # 不需要 --legacy-peer-deps
npm run doctor
npm run demo             # 无 API Key 的 Electron 演示
```

`npm ci` 的 `prepare` 会生成可选 Agent 模板索引。没有可选模板不是安装失败；核心代码、必需像素资源和构建仍会被 doctor 检查。

## 2. 一键启动

| 命令 | 行为 |
|---|---|
| `npm run dev` | 后端 + 浏览器前端，打开 `http://127.0.0.1:7523/` |
| `npm run electron:dev` | 后端 + 前端 + Electron 桌面壳 |
| `npm run demo` | 与桌面开发链相同，但使用离线 CLI 和隔离数据 |
| `npm run doctor` | 检查运行时、依赖、必需资源、可选 Agent 和端口 |
| `npm run dev:ports` | 只检查 7523/7524/7525/9222，绝不杀进程 |
| `npm run dev:stop` | 只停止本项目 PID 文件中登记且仍属于本项目的进程树 |
| `npm run smoke:startup` | 启动前后端、等待 readiness，然后自动清理 |
| `npm run smoke:production` | 用隔离数据验证编译后的生产 UI 与 `/health` |
| `npm run smoke:electron` | 额外等待 Electron 页面和 CDP，然后自动清理 |

启动器等待 `/health`、前端和 WebSocket 就绪后再报告成功；Electron 模式显式传入前端 URL，不扫描并误连其他实例。按 `Ctrl+C` 会按进程组清理；Windows 使用进程树清理。旧 `scripts/kill-ports.sh` 保留为兼容包装器：默认仅检查，只有 `--force` 才调用上述受限清理。**任何入口都不会按端口或通用进程名强杀其他项目。**

### 演示模式边界

`npm run demo` 复用真实任务状态机、队列、存储和页面，只把最末端 `claude` CLI 替换为 `e2e-tests/demo-flow/fake-claude.mjs`。其他真实 CLI 在演示模式下会被进程工厂拒绝执行。演示数据位于用户状态目录的 `stratix/demo/`，不碰正常数据，不继承常见模型 API Key。

## 3. 单独运行与构建

```bash
npm run dev:backend      # nodemon + tsx，后端 7524/7525
npm run dev:frontend     # 仅 Vite；另一个终端需已有后端
npm run start:dev        # 不带 watch 的源码后端

npm run typecheck
npm test -- --maxWorkers=1
npm run build            # 后端 + 前端
npm run build:electron
npm run electron:build   # 本机平台安装包，输出 release/，不发布
```

生产/容器模式由 `STRATIX_SERVE_FRONTEND=1 node dist/stratix-gateway/index.js` 同时提供前端和 API。

## 4. 数据、缓存和日志

| 类别 | 默认位置（Linux） | 覆盖方式 |
|---|---|---|
| 业务数据 | `~/.local/share/stratix/` | `DATA_DIR` |
| 可重建缓存 | `~/.cache/stratix/` | `XDG_CACHE_HOME` |
| 运行状态与日志 | `~/.local/state/stratix/` | `XDG_STATE_HOME` / `STRATIX_LOG_DIR` |

macOS 使用 `~/Library/Application Support`、`~/Library/Caches`；Windows 使用 `%APPDATA%`、`%LOCALAPPDATA%`。为兼容升级，若源码目录已有 `stratix-data/` 或 Electron 已有 `userData/data/`，会继续使用旧数据，不会静默新建空库。新启动日志不再写 `/tmp` 或源码根目录。

仓库对 `.log` 的忽略规则有一条例外（`.gitignore` 的 `!**/__fixtures__/**/*.log`）：`__fixtures__/` 目录下的 `.log` 是单测夹具（CLI 日志 / stderr 样本），新增时直接 `git add`，**不需要 `-f`**；`.jsonl` 夹具本来就不被忽略。
运行期日志仍被忽略，不要提交：`logs/`、`npm-debug.log*`，以及不在夹具目录里的 `*.log`。
这条规则由仓规测试 `src/architecture/__tests__/repo-ignore-rules.test.ts` 守着（随 `npm run test:arch` 运行），改动 `.gitignore` 的日志规则时它会失败。

## 5. Docker

```bash
docker compose up --build
docker compose ps
curl --fail http://127.0.0.1:7524/health
docker compose down
```

容器开放 HTTP/World Sync `7524` 和状态 WebSocket `7525`，数据写入命名 volume。`Dockerfile` 分构建和运行阶段；运行阶段只安装生产依赖。Docker daemon 的权限属于宿主机配置，doctor 只检查 Docker CLI，不会假装 daemon 可用。

## 6. 可选 Agent 模板

`vendor/agency-agents/` 是可选内容源，不是启动依赖。缺失时 `prepare` 生成空索引并给出提示。模板维护者可执行：

```bash
npm run templates:generate
npm run templates:generate:strict   # 0 个模板时失败，供模板 CI/维护检查
```

不要把可选模板、NocoDB、Tailscale 或真实 Agent CLI 列为所有用户的硬依赖。

## 7. QA 与资产管线

| 命令 | 作用 |
|---|---|
| `npm run arch:scan` / `npm run arch:scan:strict` | 架构铁律扫描 |
| `npm run dead:scan` | 死代码扫描 |
| `npm run test:arch` | 架构棘轮测试 |
| `npm run fx:bake` / `npm run fx:bake:verify` | 发布特效烘焙 / 校验 |
| `npm run check:lockfile` | 拒绝 lockfile 中的私有/非公共 registry URL |
| `node e2e-tests/probes/probe.mjs` | 运行中的 Electron 世界态探针 |

测试与静态检查遵守 [docs/PERFORMANCE_GUIDELINES.md](docs/PERFORMANCE_GUIDELINES.md)：本机不要并行跑多个 Jest/tsc/ESLint，全量 Jest 显式限制 workers。更多走查剧本见 [e2e-tests/README.md](e2e-tests/README.md)。

## 8. CI 与跨平台构建

- `.github/workflows/ci.yml`：干净 `npm ci`、doctor、lockfile 检查、定向测试、构建和启动冒烟。
- `.github/workflows/release.yml`：Linux AppImage/deb、macOS dmg/zip、Windows nsis/portable；仅上传构建工件，**不创建 GitHub Release、不推送包**。
- Dependabot 每周检查 npm 与 GitHub Actions 更新。
- 当前漏洞基线、兼容修复和剩余大版本事项见 [docs/DEPENDENCY-AUDIT.md](docs/DEPENDENCY-AUDIT.md)。
