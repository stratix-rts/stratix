# TypeScript 原生编译器（tsgo）性能优化

日期：2026-12-30

## 最终结论

主仓三套真实类型检查均已迁移到 Microsoft 官方 `@typescript/native-preview`，最终 tsc / tsgo 六次测量全部 exit 0、零诊断，且 tsgo 三项都更快：

- `npm run typecheck` → `tsgo -p tsconfig.native.typecheck.json --noEmit`
- `npm run typecheck:app` → `tsgo -p tsconfig.native.app.json --noEmit`
- `npm run typecheck:tests` → `tsgo -p tsconfig.native.test.json --noEmit`
- `typecheck:tsc`、`typecheck:app:tsc`、`typecheck:tests:tsc` 保留原 tsc 配置和完整回退能力；默认及回退入口都保留 dev-fallback 同步和 task-engine 构建前置。
- backend / Electron / frontend 构建脚本及原 tsconfig 未改，继续由 tsc、tsc-alias、Vite 使用。
- 没有排除额外源码、跳过诊断、降低严格级别或删除 Lint / 架构规则。

依赖精确锁定为 `@typescript/native-preview@7.0.0-dev.20260707.2`（安装时 npm `latest`）。运行时为 Node `v23.11.1`、npm `10.9.2`、TypeScript `5.9.3`，OS 为 Linux x86_64。

## 最终有效性能数据

先执行 dev-fallback 同步和 task-engine 构建。六次检查单独串行执行，均包含 `npx` 启动开销；incremental 配置保留已有缓存，因此这是 warmed-cache 下的单次门禁选型测量，不宣称跨机器统计结论。

等价命令为：

```bash
env PATH="$(mise where node@23.11.1)/bin:$PATH" STRATIX_WORLD_PATH=/home/hotjp/Work/stratix-world npm run sync:dev-fallback
env PATH="$(mise where node@23.11.1)/bin:$PATH" npm run build:task-engine

/tmp/tsgo-opt/time-root/usr/bin/time -v env PATH="$(mise where node@23.11.1)/bin:$PATH" npx tsc  -p tsconfig.typecheck.json        --noEmit
/tmp/tsgo-opt/time-root/usr/bin/time -v env PATH="$(mise where node@23.11.1)/bin:$PATH" npx tsc  -p tsconfig.app.json              --noEmit
/tmp/tsgo-opt/time-root/usr/bin/time -v env PATH="$(mise where node@23.11.1)/bin:$PATH" npx tsc  -p tsconfig.test.json             --noEmit
/tmp/tsgo-opt/time-root/usr/bin/time -v env PATH="$(mise where node@23.11.1)/bin:$PATH" npx tsgo -p tsconfig.native.typecheck.json --noEmit
/tmp/tsgo-opt/time-root/usr/bin/time -v env PATH="$(mise where node@23.11.1)/bin:$PATH" npx tsgo -p tsconfig.native.app.json       --noEmit
/tmp/tsgo-opt/time-root/usr/bin/time -v env PATH="$(mise where node@23.11.1)/bin:$PATH" npx tsgo -p tsconfig.native.test.json      --noEmit
```

| 检查面 | tsc wall / max RSS | tsgo wall / max RSS | Wall 加速 | RSS 变化 |
| --- | --- | --- | ---: | ---: |
| typecheck | 2.78 s / 817,588 KiB | 0.52 s / 547,592 KiB | **5.35×** | **-33.0%** |
| app | 13.42 s / 1,680,952 KiB | 2.00 s / 1,705,164 KiB | **6.71×** | **+1.4%** |
| tests | 4.10 s / 1,260,392 KiB | 0.68 s / 870,452 KiB | **6.03×** | **-30.9%** |

六项均完成真实检查，exit 0、诊断数为 0。App 的 maximum RSS 略升 1.4%，未将其写成内存下降；wall time 仍明显改善。

### GNU time 路径

主机没有 `/usr/bin/time`，系统包授权安装未获完成。计时使用从 Omarchy 官方 `extra/time 1.10-1` 包解出的 GNU time 1.10，路径为 `/tmp/tsgo-opt/time-root/usr/bin/time`，未修改系统目录。初次缺少计时器产生的 exit 127 不计入任何结果。

## 独立 native 配置与原配置分工

原 `tsconfig.json`、`tsconfig.typecheck.json`、`tsconfig.app.json`、`tsconfig.test.json` 保留原样，继续服务 tsc 回退、backend/Electron 构建、tsc-alias、Jest 与架构守卫。特别是架构测试钉住根 paths 原值，没有修改守卫来迁就 tsgo。

新增：

- `tsconfig.native.base.json`：复制原根配置的 target、lib、strict 系列及诊断选项；改为 `ESNext + bundler`，移除 TS7 已删除的 `baseUrl`，paths 目标改为指向相同文件的 `./...` 相对路径，并显式提供 Jest/Node ambient types。
- `tsconfig.native.typecheck.json`：复制 typecheck 的 include/exclude、rootDir 与 incremental 语义。
- `tsconfig.native.app.json`：复制 app 的 include/exclude 和 rootDir。
- `tsconfig.native.test.json`：复制 test 的完整 include/exclude、allowJs、rootDir 与 incremental 语义。

native 配置不能直接 extends 原配置，因为原配置必须保留 tsc 所需的 `baseUrl`，而 TS7 会将继承来的该选项判为错误。采用显式独立配置后，用 `--listFiles` 对 tsc / tsgo 的实际仓内程序文件集做了差分（排除 node_modules 与编译器自带 lib）：

| 检查面 | tsc 文件数 | tsgo 文件数 | 仅 tsc | 仅 tsgo |
| --- | ---: | ---: | ---: | ---: |
| typecheck | 1186 | 1186 | 0 | 0 |
| app | 1649 | 1649 | 0 | 0 |
| tests | 2130 | 2130 | 0 | 0 |

别名目标与 Vite/Jest 使用的源码口径一致；没有借排除文件获得假绿。typecheck/test 的 native 增量缓存分别写入 `.tsbuildinfo/native-typecheck.tsbuildinfo` 和 `.tsbuildinfo/native-test.tsbuildinfo`，不与 tsc 缓存互写。

## HTMLElement.hidden 兼容修复

World 已在 `b5d5623` 完成 TS7 DOM 兼容，本仓通过既有 `sync:dev-fallback` 同步该提交，不直接提交生成副本：

- `main-screen-controls.ts` 将菜单下一状态改为 `overflowMenu?.hidden !== false`；`undefined`、boolean 及 `"until-found"` 都按语义归一为 boolean。
- agent-panel 测试 helper 先显式判断 `hidden === undefined`，缺失元素仍返回 `undefined`，其余值通过 `hidden !== false` 归一。

World 的 `main-screen.test.ts` 与 `agent-panel.test.ts` 共 138 个测试通过，现有 tsc 三项回退也全部通过。

## 初次失败不计入加速

迁移前 tsgo 对原三配置分别报 `TS5090`（非相对 paths）、`TS5102`（baseUrl 已移除）、`TS5108`（node10 已移除）并 exit 1。当时 0.51–0.76 秒的结果是配置阶段提前退出，不作为加速证据。

中间探索曾把原配置迁移到相对 paths，但架构守卫明确钉住根 paths，且 tsc 5.9 在删除 baseUrl 后也要求相对 paths。最终选择上述独立 native 配置，没有改坏原 tsc/build/架构面。

## ESLint / 架构规则

保留现有 ESLint。官方 `typescript-eslint/tsgolint` 仓库将其定义为未积极开发、非生产就绪的 prototype，只实现 40 条类型感知规则，尚无配置文件及 JS 插件系统，不能覆盖当前 `import/order`、`import/newline-after-import`、resolver、overrides 或架构测试。未安装来源不明的 tsgolint，也未删除任何规则。

## 最终验证

所有 Node/npm/npx 命令均通过 `env PATH="$(mise where node@23.11.1)/bin:$PATH"` 固定 Node `v23.11.1`；需要 World 的命令使用 `STRATIX_WORLD_PATH=/home/hotjp/Work/stratix-world`。

| 验证 | 结果 |
| --- | --- |
| `npm ci --dry-run --ignore-scripts` | exit 0 |
| `npm run check:lockfile` | exit 0 |
| `npm run typecheck` | exit 0（tsgo） |
| `npm run typecheck:app` | exit 0（tsgo） |
| `npm run typecheck:tests` | exit 0（tsgo） |
| `npm run typecheck:tsc` | exit 0 |
| `npm run typecheck:app:tsc` | exit 0 |
| `npm run typecheck:tests:tsc` | exit 0 |
| `npm run build` | exit 0；backend 与 frontend 均完成 |
| `npm run test:arch -- --runInBand` | exit 0；7 suites / 55 tests |
| World hidden 相关两套测试 | exit 0；2 suites / 138 tests |
| `npm test -- --runInBand` | exit 0；943 suites 通过、1 skipped；13,277 tests 通过、16 skipped；1 snapshot 通过 |
| `git diff --check` | exit 0 |

全量 Jest 已运行，没有以部分套件代替全量。最终验证没有未运行的要求项。
