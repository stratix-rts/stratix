# 拆仓分叉裁决账本（split ledger）

- 任务号：task_1797937065440_7（拆仓迁移段一 S1–S4 · R3）
- 基点：`a63fbcf7`（R2 收尾 WIP 快照，含 `docs/repo-split/split-baseline-2026-12-22/` 四件基线）
- 口径来源：`stratix-docs` 仓 `reports/design/repo-split-ownership.md` §1.4（随行文件逐项判定）、§2.3（2 个 src 分叉文件）、§2.5（裁决表）。**本账本是该报告既有裁决的执行登记，不是新裁决。**
- 指纹口径：`sha256sum`（内容指纹，2026-12-22 采于本仓基点工作树与对端仓 `/home/hotjp/Work/stratix-world` 工作树）。

## A. 9 个双跟踪且已分叉的根级文件

| # | 路径 | 主仓 sha256 | world 仓 sha256 | diff 行数 | 以哪边为准 | 判定依据 |
|---|---|---|---|---:|---|---|
| 1 | `electron.config.json` | `bb2242f2fc9c5717e268308f72144070f8bb8e56bcd19181041ed0098a84eaeb` | `963b2df14042364db33a8633db954ae2328823d8e49472a98e22ccfb936370e5` | 3 | **world 仓为真相源；主仓这份过渡期保留（各仓各一份）** | 桌面打包入口（`extraMetadata.main = dist/electron/electron/main.js`）归桌面面（报告 §1.4 行 2）。分叉差异即主仓多出 `extraMetadata` 3 行，服务过渡期 dev `electron .` 与 electron-builder；world 仓版是净版。归一动作（主仓改转发/删除）属后续接线段，本单只登记裁决。 |
| 2 | `.github/workflows/ci.yml` | `3227f0c900ff77ca7839aed54a672fb83d398fce73f8a72bf4983f07bff698d7` | `b3248843869ebcce003b374c620da299e923223ddb8abe70edeaa58153ab858a` | 92 | **各仓各一份** | 两仓 CI 职责完全不同（主仓 verify job vs world 仓占位 typecheck job）；接线（主仓加对端检出 / world 去 `continue-on-error`）是报告 §4.1 S6，本单 S5–S8 不做。 |
| 3 | `.gitignore` | `d40d9d696207e79d413b62a73a6741c90f3998fe6e527e8564a0c09b18f32fb1` | `89a3ca069cfde1609345c8c96c5e5d7bf40cbe9fccbb0034321af9c5f2535e33` | 183 | **各仓各一份** | 忽略面语义本就相反：主仓忽略 `/src/{electron,hud,world}/`（已迁出的 World 面），world 仓忽略 `/src/{app,core,stratix-*…}/`（主仓物化副本，报告 §2.4）。不存在可合并的「共同真相源」，各自自洽即合规。 |
| 4 | `jest.config.js` | `109fd0833981ec9b6af2385223d9a697516a6ec93ce8689beb4cc1095317b78c` | `3acc3e679a0c18a79fa8bfd43fb2e0daad1a8e2c3d3272b4b43d59b6b2374ea6` | 98 | **各仓各一份** | 测试面不同：主仓 server 用例集 vs world 渲染用例集（报告 §1.4：每仓编译/测试面不同，不合并、迁移段各自校准）。 |
| 5 | `package.json` | `681aa75f1ddc2b8125f55007290405b28f13ec5fcd63485ace8238f80ad53977` | `0123c7037f90d41446c588849508aa215cd58583b61da31c4d522fd8b7ceb750` | 191 | **各仓各一份** | 两仓包身份（name/files/scripts/依赖）完全不同；本单 S3 收主仓 `files` 发布面（删 `index.html` 与 `dist/frontend/`），world 仓 package.json 本单禁改。 |
| 6 | `README.md` | `5065937469ca7d8965ba7ac6a8af12fb19593eaa16c5b0567cbeea0732ffc258` | `f1e7356ab6534b1bc050ab197f371f1b2496ae5ee7d563d8df9b76fac8b68c0d` | 461 | **各仓各一份** | 仓库元信息，两仓各自可读（报告 §1.4「README.md / LICENSE / .mise.toml / .nvmrc」行）。 |
| 7 | `scripts/sync-dev-fallback.mjs` | `1e318b40ecdeb020a3a1884fbeb983cc7a10aba6e2ed39dc5531d56c52220360` | `33636b170b8bc9cb8c146fa88632357434fe772111eaf09334a0171a6339b56d` | 410 | **各仓各一份（物化方向相反）** | 主仓版把 World 面物化进本仓，world 仓版把 server 面物化进对端仓（双向对称机制，报告 §2.4 / 两仓 `.gitignore` 互为镜像）。分叉大是因为两侧版本演进不同步；抽公共实现属后续重构任务，本单 S4 只运行 world 侧脚本刷新物化副本。 |
| 8 | `tsconfig.json` | `4ba01e964f32f9856b30f4854d9270814bdf823e7169ed99ebbffbc5208b4a90` | `c702d9841c4cf630935f12099f1c83b8c16bb1cb397adcf9efba655d4b067052` | 24 | **各仓各一份** | 编译面不同：主仓含 server 域排除面，world 仓 `paths` 指向 `packages/contracts/src`（报告 §1.4）。 |
| 9 | `tsconfig.test.json` | `a8d47f8735c94a0772fc67702536e7082c50dd508ca0ad5d86ef8ab047aea71b` | `bd7c51c89742a0b00593c54e728c231fcbf4534dd430335e1d6f6054df4c3e37` | 44 | **各仓各一份** | 同上：测试编译面各仓自洽（报告 §1.4「tsconfig.json / tsconfig.app.json / tsconfig.test.json / jest.config.js」行）。 |

## B. 2 个双跟踪且已分叉的 `src/` 文件（均以主仓为准）

| # | 路径 | 主仓 sha256 | world 仓 sha256 | 主仓/对端仓最后改动 | 以哪边为准 | 判定依据 |
|---|---|---|---|---|---|---|
| 1 | `src/app/main/main-entry.ts` | `1341594fd04dc6fdf917b310a085fe8ee9e235f60c380f6e1680f80a5b321040` | `761de74d450deca0fcb29683e6ad92cd5932285d83913157464c85a4db28f133` | 主仓 `2026-12-21 2aed1a2c` / world `2026-12-19 739c08c` | **主仓**（内容较新） | 差异仅 12 行 import 顺序，语义等价（报告 §2.3 表）；主仓版本较新 ⇒ S4 删主仓侧之前把主仓版内容覆盖到 world 仓侧，双跟踪收敛后 world 仓持有主仓版内容。 |
| 2 | `src/app/__tests__/battlefield-play-layer.e2e.test.ts` | `685604173a97d67dd59238d05b8da5f9cf7ae4f3721c8e7aefc71f7002dd4b1b` | `0026558f4db756836def7b820b384b66ba7cae1ea243eae4d6af95f55e441bd3` | 主仓 `2026-12-21 5a27ff78` / world `2026-12-14 17a75ed` | **主仓** | 主仓版多出负载自适应等待预算（`helpers/load-budget`、基准 20 s × 最多 3 倍因子、jest 超时对齐），是 `task_1797854254594_12` 负载伪红治理，world 侧缺（报告 §2.3 表）⇒ 同上，S4 前把主仓版覆盖到 world 仓侧。 |

## C. 裁决总原则（登记，非新裁决）

1. **World 渲染面真相源 = stratix-world 仓；server 面真相源 = 主仓**（报告 §2.5 裁决表）。
2. 根级配置文件**允许分叉，但须各自自洽**——9 个已分叉文件全部按「各仓各一份」登记（仅 `electron.config.json` 附带「world 仓为真相源、主仓过渡期保留」的方向定调）。
3. 双跟踪的 `src/` 文件**不允许两边都跟踪**：104 条清单（`split-baseline-2026-12-22/dual-tracked-src.txt`）在 S4 收敛为 world 仓单侧真相源（内容以主仓版覆盖上述 2 个分叉文件后）。

## D. §5.2 owner 口径题（只记录，不裁决）

**server 是否保留「托管前端」能力**：`src/stratix-gateway/index.ts:1527` 的 `STRATIX_SERVE_FRONTEND=1` 会静态托管 `dist/frontend`（World 构建产物）。保留 ⇒ server 需跨仓拿 World 产物（要定发布顺序与版本兼容）；不保留 ⇒ 该能力整体迁 World 仓。这是 owner 口径问题，本账本仅登记，不做裁决（调研报告 §5.2 原样记录）。
