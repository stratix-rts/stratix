# 「需要你」收件箱 S3b-3：真浏览器几何返修 · 执行报告

- 任务号：task_1796786282032_10（编组任务 mission_1796770596007_7）
- 分支：autopilot/needs-you-inbox-s3b3-geometry
- 执行者：砌墨（openclaw 通道）· 自报模型标识：newapi/qwen4-35b-a3b
- 耗时：一律以 Stratix 时间戳为准，本报告不自记起止时间。

## 开工现场

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796786282032_10/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/needs-you-inbox-s3b3-geometry
```

运行时（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，未用 `mise exec --`）：

- `node -v` → v23.11.1
- `npm -v` → 10.9.2（mise node 自带；系统默认 npm 为 11.19.1，验收一律走钉住 PATH 下的 10.9.2）

## 基线与漂移

- 分支基于 3e6ee342（S3b-2 提交，尚未进 master）；开工时 `git log --oneline origin/master..HEAD` 只有这一条，工作区干净。
- origin/master（e0dbebdb）领先分支点 4 个提交：PR #190/#191 两个合并 + 两份发版验收核对报告（d8649bf3、a32d2ccc），全部只动 `reports/weak-model/*.md`，不碰 src/ 与本单写范围；新增报告文件名与本单不同，无冲突。未 rebase、未改基线。
- 基线验收（改动前，全绿）：scoped jest 8 suites / **162 tests**；typecheck ×3 退出码 0；eslint 两源码文件 0 问题；全量 jest 545 suites / **8988 tests**（19 skipped），67s。

## 改动文件

| file | line | 改动 |
|---|---|---|
| src/hud/panels/needs-you-inbox.ts | 58、60 | 新增 `NEEDS_YOU_MINIMAP_GAP_PX = 8`、`NEEDS_YOU_MIN_USABLE_PX = 160` |
| 同上 | 138-142 | `.ny-count`：`line-height: 1.5` → `var(--srf-line-height)`，加 `box-sizing: border-box` + `height: calc(var(--srf-line-height) * 1em)` —— 徽标整体高 = 字号 × 行高比，不再撑高行盒（其余声明未动） |
| 同上 | 594、602-618 | 新增 `NeedsYouBox` 接口 + 纯函数 `needsYouMaxHeightBelow`（封顶规则：null / 水平不重叠 / 上沿不高于槽位上沿 ⇒ null；`cap = minimap.top − slot.top − gap`；`cap < minUsable` ⇒ null；否则 `Math.floor(cap)`） |
| 同上 | 637 | `NeedsYouInboxDeps` 加可选 `measure` |
| 同上 | 660-674 | 新增 `defaultMeasure`（宿主 `getBoundingClientRect()` + `document.querySelector('strat-minimap')`，量不到小地图回 null） |
| 同上 | 855-882 | `applyMinimapCap`（856）+ `setOpen`（863）：打开时量一次、把 cap 写进 `hosts.panel.style.maxHeight`（859；null ⇒ `''`），并 `addEventListener('resize')`（875）；收起时清空内联样式（878）并退订（879） |
| 同上 | 904-907 | `unmount`：清空内联 `maxHeight` + 幂等退订 `resize` |
| src/hud/screens/main-screen-style.ts | 451-456 | 注释更新（原注释「45% 封顶，规则未动」与代码 60vh 不符，一并修正）；`.hud-needs-you-slot` 的 `max-height` 60vh → **45%**（461），`flex / min-height / overflow` 未动 |
| 同上 | 466-474 | 新增 `.hud-rail-right:has(.hud-needs-you-slot:not([hidden])) .hud-status-slot { display: none; }`（474）+ 让位注释；≤700px 容器查询块未动 |
| src/hud/__tests__/needs-you-inbox.test.ts | 21-22 | import 块扩 2 行（`needsYouMaxHeightBelow`、`type NeedsYouBox`，新用例所需）；既有用例一条未改 |
| 同上 | 947-1031 | 文件末尾追加 describe「S3b-3：面板按小地图上沿封顶」（952）：9 条用例 |
| src/hud/__tests__/needs-you-mount.test.ts | 353-404 | 文件末尾追加 describe「S3b-3：右栏槽位规则」（358）：2 条用例；既有部分零改动（无需新 import） |

## 新增用例清单（11 条）

`needs-you-inbox.test.ts`（describe @952）：

1. `needsYouMaxHeightBelow` 小地图 null ⇒ null
2. `needsYouMaxHeightBelow` 水平不重叠（小地图在槽位右侧之外）⇒ null
3. `needsYouMaxHeightBelow` 小地图上沿不高于槽位上沿 ⇒ null
4. `needsYouMaxHeightBelow` 正常重叠 ⇒ `floor(1018 − 727.1 − 8) = 282`
5. `needsYouMaxHeightBelow` 留不出 160px 可用高度 ⇒ null
6. `needsYouMaxHeightBelow` 自定义 gap 生效 ⇒ `floor(1018 − 727.1 − 20) = 270`
7. 打开 ⇒ 注入的 measure 量到重叠：宿主槽位内联 `maxHeight = '282px'`；收起后清空
8. 打开 ⇒ 注入的 measure 量到不重叠：内联 `maxHeight` 保持为空
9. resize 监听只在打开时存在：打开加 1 次、收起移除 1 次，卸载后没有残留

`needs-you-mount.test.ts`（describe @358）：

10. 主屏样式：收件箱打开时态势槽位让位（`:has()` 规则在样式文本里）；收件箱槽位 `max-height = min(420px, 45%)`
11. 主屏挂载后：收件箱槽位与态势槽位同时存在；态势槽位的 `hidden` 不被本组件动过（开合收件箱属性不变）

## 变异抽检（两处，均被杀）

1. 去掉 `needsYouMaxHeightBelow` 里的 `const minUsable` 行与 `if (cap < minUsable) return null;` 守卫 ⇒ 用例 5「留不出 160px 可用高度 ⇒ null」红（✕；`Tests: 1 failed, 48 passed`，退出码 1）。恢复后 `cmp` 逐字节一致。
2. 去掉 `applyMinimapCap` 里 `hosts.panel.style.maxHeight = cap === null ? '' : \`${cap}px\`;` 那行 ⇒ 用例 7「…内联 maxHeight = 282px…」红（✕；`Tests: 1 failed, 48 passed`，退出码 1）。恢复后 `cmp` 逐字节一致。

两处变异均先 `diff -q` 确认改上、跑完立即还原；`git diff --stat` 复核工作区只含写范围 4 文件。

## 验收（最后一次代码改动之后按派单顺序全跑）

| 命令 | 退出码 | 关键行 |
|---|---|---|
| `npm run typecheck` | 0 | — |
| `npm run typecheck:app` | 0 | — |
| `npm run typecheck:tests` | 0 | — |
| `npx jest <inbox/mount/main-screen/architecture> --runInBand` | 0 | Test Suites: 8 passed, 8 total；Tests: **173** passed, 173 total（基线 162，增量 +11 = 新增用例数 ✓） |
| `npx eslint <两源码文件> --max-warnings 0` | 0 | 输出 0 字节（基线亦 0） |
| `npx jest --maxWorkers=4` | 0 | Test Suites: 1 skipped, 545 passed, 545 of 546；Tests: 19 skipped, 8980 passed, **8999** total（基线 8988，增量 +11 ✓；skipped 数与基线一致） |
| `git diff --check` | 0 | 无输出 |
| `git diff --check origin/master..HEAD`（提交后） | 见提交核验节 | — |

全量 jest 前：`nproc` = 20，`uptime` load 1.02 / 0.58 / 0.55（机器空闲，未与其它重命令并行）。

## 提交核验

- 提交后 `git status --short` 为空、`git log -1` 为交付提交（message 含任务号）、`git diff --check origin/master..HEAD` 无输出退出码 0 —— 实际输出见交付回合正文。

## 偏差与已知限制

1. **jsdom 量不了布局**：三处几何（① 徽标撑高 1.7px、② 右栏分不到高度、③ 小地图盖住面板底部）在本单只钉到「规则与接线」层面（CSS 文本 + 纯函数 + 注入 measure 的内联样式）。**是否真修好由父会话在真浏览器里用同一套夹具复量**：披露条高应回到 26.8；收件箱打开时态势槽位让位、关掉回来；640×1200 下打开面板时槽位底至少在小地图上沿之上 8px（留不出 160px 可用高度时不封、走 CSS 上限）。
2. 合同说样式钉子「照该文件里取 `<style>` 文本的既有写法」—— `needs-you-mount.test.ts` 基线上**没有**现成的样式文本取法；采用的写法是：用该文件既有 harness 挂真主屏，取注入宿主的那块 `<style>` 的 `textContent`（与 `MAIN_SCREEN_STYLE` 同源，且更接近真实注入路径）。
3. 合同用例 3 写「收起后移除 1 次；卸载后没有残留」：实现里 `unmount` 也会再幂等退订一次（收起时已移除则为 DOM 层 no-op）；用例断言为「卸载后 add 不再增加、remove ≥ add」。
4. `main-screen-style.ts` 旧注释「（45% 封顶，规则未动）」与基线代码（60vh）不符；本单把代码改成 45% 的同时修正了注释（451-456 行）。
5. 「态势槽位 hidden 挂载前后相同」的钉法：布局模板（main-screen-layout.ts:100）对态势槽位硬编码 `hidden`，挂载后保持 true；开合收件箱不改该属性（让位纯靠 CSS `:has()` 规则，组件不写态势槽位任何属性）。
6. `needs-you-inbox.test.ts` 顶部 import 块扩了 2 行（新用例所需符号）；既有用例一条未改，新 describe 在文件末尾追加。
