# TypeScript 原生编译器（tsgo）性能核查

日期：2026-12-30

## 结论

- 已将 Microsoft 官方 `@typescript/native-preview` 以精确版本 `7.0.0-dev.20260707.2` 锁定为 `devDependency`；安装时的 npm 最新版本即此版本。
- 原项目的三个 tsconfig 均不能直接被当前 `tsgo` 接受，因此 **默认 `typecheck` / `typecheck:app` / `typecheck:tests` 没有切换**，仍由 TypeScript `5.9.3` 的 `tsc` 执行；它们本身就是明确的 tsc 回退入口。
- `build` / `build:backend` / `build:frontend` 均未改，构建继续使用原来的 `tsc` 与 Vite 流程。
- 没有删除或放宽任何类型诊断、ESLint 规则、架构规则，也没有加入排除文件或抑制注释。
- 因三项均不兼容，没有添加看似可用、实则固定报错的 native 默认或可选 script。安装依赖后可直接运行本文列出的 `npx tsgo ...` 命令复测。

## 环境与前准备

- 基线：`6210a2618be8b91893b54d2c768130a002923e80`（与当时 `origin/master` 一致）。
- Node：`v23.11.1`（`.mise.toml` / `.nvmrc`）；npm：`10.9.2`。
- TypeScript：`5.9.3`；tsgo：`7.0.0-dev.20260707.2`。
- World 检出：`/home/hotjp/Work/stratix-world`，同步时提交为 `93326783`。
- 已真实执行 dev-fallback 同步和 task-engine 双模块构建，生成的 dist manifest 含 36 个文件；性能数据不来自缺依赖的运行。

所有 Node/npm/npx 命令均使用以下 PATH 钉法定运行时，并先打印了 `node -v`：

```bash
env PATH="$(mise where node@23.11.1)/bin:$PATH" node -v
env PATH="$(mise where node@23.11.1)/bin:$PATH" STRATIX_WORLD_PATH=/home/hotjp/Work/stratix-world npm run sync:dev-fallback
env PATH="$(mise where node@23.11.1)/bin:$PATH" npm run build:task-engine
```

### GNU time 路径偏差

主机没有 `/usr/bin/time`，第一次三条计时命令均为 exit 127，未计入性能结果。`pkexec pacman -S --needed --noconfirm time` 等待授权 300 秒后超时，未安装系统包。随后从 Omarchy 官方 `extra/time 1.10-1` 包解出同版 GNU time，实际计时器为：

```text
/tmp/tsgo-opt/time-root/usr/bin/time -v
```

它输出了 GNU time 的 wall time、maximum RSS 与 exit status；没有修改系统目录。后续复测若主机已有 `/usr/bin/time`，可直接替换该路径。

## 原配置实测

以下每条均单独运行，不在后台并行。通用形式为：

```bash
/tmp/tsgo-opt/time-root/usr/bin/time -v env PATH="$(mise where node@23.11.1)/bin:$PATH" npx tsc -p <tsconfig> --noEmit
/tmp/tsgo-opt/time-root/usr/bin/time -v env PATH="$(mise where node@23.11.1)/bin:$PATH" npx tsgo -p <tsconfig> --noEmit
```

三个 `<tsconfig>` 依次为 `tsconfig.typecheck.json`、`tsconfig.app.json`、`tsconfig.test.json`。这是准备好的 worktree 上的单次测量，保留项目已有 incremental 状态，不是冷缓存或多次采样中位数。RSS 保留 GNU time 原始 kbytes 单位。

| tsconfig | tsc wall | tsc max RSS | tsc exit | tsgo wall | tsgo max RSS | tsgo exit |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `tsconfig.typecheck.json` | 2.99 s | 820532 KiB | 0 | 0.51 s | 525172 KiB | 1 |
| `tsconfig.app.json` | 15.11 s | 1671180 KiB | 0 | 0.76 s | 970692 KiB | 1 |
| `tsconfig.test.json` | 26.48 s | 2106376 KiB | 0 | 0.70 s | 837600 KiB | 1 |

**这些 tsgo wall time 不是成功门禁的提速**：三次都在配置解析阶段退出，不能用来宣称完成类型检查。

原始诊断：

- typecheck：`TS5090`（非相对 paths 目标）、`TS5102`（`baseUrl` 已移除）、`TS5108`（`moduleResolution=node10` 已移除）。
- app：`TS5090`、`TS5102`。
- test：`TS5108`、`TS5102`、四条 `TS5090`。

## 探索性兼容迁移（未交付）

为区分“配置过旧”和“源码不兼容”，曾临时做双编译器兼容迁移：去掉 typecheck 面的 `baseUrl`，paths 改为 `./...`，typecheck/test 使用 `module=ESNext` + `moduleResolution=bundler`，并显式声明 Jest/Node ambient types。迁移后 tsc 三项仍为 exit 0；tsgo 能进入真实源码检查，但三项均剩下同一诊断：

```text
src/hud/screens/main-screen-controls.ts(586,34): error TS2345:
Argument of type 'string | boolean' is not assignable to parameter of type 'boolean'.
```

对应代码从 `overflowMenu?.hidden ?? true` 得到 `nextOpen`，再传给 boolean 参数。当前 native DOM lib 将 `hidden` 暴露为 `string | boolean`，与 tsc 5.9 的 DOM 类型不同。该文件来自 World 的 dev-fallback，不属于主仓可提交源码；没有修改 World、隐瞒诊断或缩小覆盖。

迁移后单次测量如下，仍全部 exit 1：

| tsconfig | tsgo wall | tsgo max RSS | exit | 诊断数 |
| --- | ---: | ---: | ---: | ---: |
| `tsconfig.typecheck.json` | 1.59 s | 1063980 KiB | 1 | 1 |
| `tsconfig.app.json` | 2.13 s | 1679992 KiB | 1 | 1 |
| `tsconfig.test.json` | 2.70 s | 1665944 KiB | 1 | 1 |

探索改动最终全部撤回，另一个独立原因是既有架构守卫明确钉住根 `paths` 的原值；没有通过修改守卫来绕过。若后续要启用 tsgo，应先在 World 源仓修复该 DOM 类型差异，再单独评审兼容迁移及诊断差分，最后重跑本表；只有对应配置 exit 0 且确实更快才可切换默认 script。

## ESLint / tsgolint 核查

保留现有 ESLint，不安装来源不明的包：

- npm 上查询 `@typescript-eslint/tsgolint` 返回 404，未安装任何同名或替代包。
- 官方仓库 <https://github.com/typescript-eslint/tsgolint> 的 README 将项目定义为早期、非生产就绪、未积极开发的 prototype。
- 官方列出的覆盖仅为 40 条类型感知 typescript-eslint 规则；尚未实现非类型感知规则、配置文件和插件系统，JS 插件不受支持。
- 因而它不能证明覆盖当前 `plugin:@typescript-eslint/recommended` 全量行为，也不能覆盖 `eslint-plugin-import` 的 `import/order` / `import/newline-after-import`、resolver/core-modules 设置、目录 overrides，更不能替代 `npm run test:arch` 的架构守卫。

本次没有改动 `.eslintrc.cjs` 或任何 lint 规则。

## 最终交付面的验证

以下命令均在 Node `v23.11.1` 下执行；需要 World 的命令带同一 `STRATIX_WORLD_PATH`：

| 命令 | 结果 |
| --- | --- |
| `npm ci --dry-run --ignore-scripts` | exit 0 |
| `npm run check:lockfile` | exit 0，lockfile 使用公共 npm registry |
| `npm run typecheck` | exit 0（tsc） |
| `npm run typecheck:app` | exit 0（tsc） |
| `npm run typecheck:tests` | exit 0（tsc） |
| `npm run build` | exit 0；backend 与 frontend 均完成，Vite 509 modules |
| `npm run test:arch -- --runInBand` | exit 0；7 suites / 55 tests 全通过 |
| `npm run lint` | exit 1；既有源码共 259 errors / 74 warnings，未扩散修复 |
| `git diff --check` | 提交前执行 |

未运行全量 Jest。本次交付只改依赖锁与本文档；类型、构建和架构门禁按上表实测，Lint 的存量红不冒充通过。
