# `@stratix/contracts` 发布与双仓消费流程（M1-b）

本文落实 `docs/repo-split/version-matrix.md` §4、§5 的版本与发布口径。跨仓契约使用 npm 包和精确版本，不使用 workspace 或 peer dependency 表达 server / World 的应用依赖。

## 1. 落地决策：`file:` 与私有 registry 分工

| 场景 | 决策 | 原因 |
| --- | --- | --- |
| M1-b 烟测、拆仓前本地联调、发布前预检 | 两个消费者用 `file:` 引用**同一个** `npm pack` tarball | 无需 registry 即可验证真实发布物；lockfile 的 `resolved` 与 `integrity` 可证明两仓消费同源 |
| server / World 物理拆仓后的正式发版与 CI | 发布到 Stratix **私有 registry**，两仓声明精确版本，例如 `"@stratix/contracts": "0.2.0"` | 相对 `file:` 路径依赖仓间目录布局，不能作为两个独立仓库可移植、可复现的发布接口 |
| 公共 npm | 不使用 | 契约包是 Stratix 内部发布面，本流程不执行公共发布 |

`file:` 只引用 `.tgz`，不得直接引用 `packages/contracts` 源码目录，也不得把源码复制进 `node_modules`。tarball 是临时构建产物，不提交到仓库。

正式 registry 发版还有两个前置条件：

1. 先按 version-matrix §5.4 发布 `@stratix-rts/task-engine`，contracts 用精确版本依赖它；版本顺序为 task-engine → contracts → server → World。
2. 当前 `packages/task-engine/package.json` 与 `packages/contracts/package.json` 均有 `private: true`。获批正式发版时，须在发布改动中删除对应字段；否则 `npm publish` 会被拒绝。M1-b 只执行 `npm pack`，不删除该保护，也不执行发布。

## 2. 版本升级规则

- 破坏性类型、常量语义或 wire 协议变化：升 major，并同步更新协议兼容矩阵。
- 向后兼容的新增导出、可选字段或新增纯函数：升 minor。
- 不改变公开契约语义的守卫、实现或文档修复：升 patch。
- contracts、task-engine 及两仓共享依赖使用精确版本，不用 `^`。TypeScript 消费方版本不得低于 contracts 产出方版本。
- 已发布版本不可原地改内容；任何修正都发布新版本。回退只调整消费者 lockfile 或 registry dist-tag，不 `unpublish`。

RC 与正式版使用不同版本号，例如 `0.2.0-rc.0` 验证后再发布 `0.2.0`，不改写同一个版本对应的 tarball。

## 3. 发布前统一验证

在 contracts 源仓执行：

```bash
npm run build:task-engine
npm --prefix packages/contracts run typecheck
npm --prefix packages/contracts test -- --maxWorkers=1
npm --prefix packages/contracts run build

PACK_DIR="$(mktemp -d)"
npm pack ./packages/contracts --pack-destination "$PACK_DIR"
```

检查 tarball 至少包含：

```text
package/package.json
package/dist/cjs/index.js
package/dist/cjs/index.d.ts
package/dist/esm/index.js
package/dist/esm/package.json
```

再运行完整双消费者门禁；第二遍用于证明清理和重建幂等：

```bash
node scripts/repo-split/cross-repo-check.mjs
node scripts/repo-split/cross-repo-check.mjs
npm run -s typecheck
npm run -s typecheck:app
```

剧本会断言两仓 `package.json` 的 `file:` 路径相同、lockfile 的 `resolved` 与 `integrity` 相同，并通过 `tsc --traceResolution` 确认两个消费者都解析到各自 `node_modules/@stratix/contracts/dist/cjs/index.d.ts`。包内类型检查、Jest、两仓生产代码 typecheck、抽样测试和 golden frames 任一失败都不得发布。

## 4. 私有 registry 发版与双仓升级

以下步骤以 `0.2.0` 为例，且以前述 `private: true` 已按发布审批移除为前提：

1. **先升级 task-engine（若有变化）**。发布 task-engine 精确版本，再把 `packages/contracts/package.json` 的 `@stratix-rts/task-engine` 更新为同一精确版本。
2. **确定 contracts 版本**。按 §2 修改 `packages/contracts/package.json#version`，完成 §3 全部门禁。
3. **发布 RC 到私有 registry**：

   ```bash
   npm publish ./packages/contracts \
     --registry "$STRATIX_NPM_REGISTRY" \
     --tag rc
   ```

   registry URL 和凭据只从发布环境注入，不写入仓库或 lockfile。

4. **先升级 server**。把 `dependencies["@stratix/contracts"]` 改为 RC 精确版本，运行 `npm install` 更新 server lockfile；执行 server 类型检查、契约测试和 golden frames。
5. **再升级 World**。声明同一 RC 精确版本并更新 World lockfile；执行 World 类型检查、契约测试、golden frames 与 N/N-1 兼容矩阵。server 未通过时不得继续 World 正式升级。
6. **发布正式版**。RC 验证完成后，将 contracts 版本升为正式版本并重跑 §3，再发布正式版；server 与 World 依次把依赖和 lockfile 更新到该正式版本。
7. **核对发版结果**。两仓 lockfile 应记录相同版本和 integrity，CI 不得出现公共 registry URL；健康响应中的 `contractsVersion` 应与本次正式版一致。

若只需本地预检，第 3～6 步改为在两个临时消费者中写入同一个 tarball 的 `file:` 路径并运行 `npm install`；这不能替代正式私有 registry 发版后的双仓 CI。
