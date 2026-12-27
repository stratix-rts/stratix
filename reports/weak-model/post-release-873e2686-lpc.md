# 发布后真实验证 —— `873e2686` LPC 素材链 + 顶栏投影

- 角色：拾薪（弱模型工程托底验证）
- 任务：`task_1796498076835_1`
- 目标 commit：**`873e268640e57ced8975c3a4bc526de5faa7297e`**（`Merge pull request #73 from stratix-rts/autopilot/task-213-lpc-assets-r3`，2026-12-06 03:13:29 +0800）
- worktree：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796498076835_1/worktree`（`git rev-parse HEAD` = 目标 commit，与 master 一致）
- **未 push / 未开 PR / 未 merge**；未改主检出；未改任何源码。
- 机器可读同源报告：`reports/weak-model/post-release-873e2686-lpc.json`
- 验证时间：2026-12-06T03:16:20+08:00

## 0. 结论速览

| 项 | 值 | 来源 |
|---|---|---|
| 目标 commit | `873e268640e57ced8975c3a4bc526de5faa7297e` | `git rev-parse HEAD` |
| `metadataEntries` | **670** | 探针 stdout |
| `composedParts` | **10** | 探针 stdout（10 层全部「文件在位」） |
| `failedParts` | **0**（真缺件 0 / 合法缺失 0） | 探针 stdout |
| `walkFramesDistinct` | **9 / 9** | 逐帧 sha256（9 个互不相同）+ 逐帧非透明像素数（9 个互不相同） |
| `httpStatus` | health **200** / item-metadata **200** / ATTRIBUTION **200** / 样本 PNG **200** | curl 真实响应 |
| `health.commit` | `873e268640e57ced8975c3a4bc526de5faa7297e` | 与目标**一致** |
| 合成耗时 | **99ms**（单次合成）；探针整体 wall 0.76s | 探针 stdout |
| 总判定 | **通过**（无一步失败、无一项 skip） | 见 §1–§4 |

## 1. 读合同与源码（合成路径确认）

先读了 `docs/LPC-ASSETS.md` 与 `scripts/probe-lpc-composition.ts`，确认真实合成路径是：

```
assets/spritesheets/item-metadata.json      （运行时元数据，670 条）
  → PartRegistry.loadMetadata()             （真注册表，元数据来自磁盘 fetch）
  → getBrandPreset('claude-code')           （品牌预设，体型 male）
  → registry.resolveSelections(appearance)  （解析出 10 个部位）
  → CharacterComposer.composeCharacter()    （真合成器，按 z 序叠层）
  → scripts/lib/lpc-node-canvas.ts          （node 侧 canvas 替身：真 PNG 解码 + 真 alpha 合成）
  → vendor/pixelfx encodePNG                （落 PNG 证据）
```

运行时拼图口径 `{layer}/{animation}/{variant}.png`（见 `src/world/appearance/part-registry.ts` 的 `buildSpritePath`）与
上游钉住的 `old-version` 快照（`3c8bd05c…`）布局一致 —— 本次实测 10 层全部命中真实文件。

## 2. 真实执行探针（**未 skip**）

```bash
$ npx tsx scripts/probe-lpc-composition.ts --out reports/weak-model/post-release-873e2686
[probe] 元数据条目：670
[probe] 品牌预设 claude-code（体型 male）解析出 10 个部位
[probe] 合成层（z 序）：
  z=  0  shadow                             /spritesheets/shadow/adult/walk/shadow.png  ✔ 文件在位
  z= 10  body                               /spritesheets/body/bodies/male/walk/amber.png  ✔ 文件在位
  z= 15  feet_shoes_revised                 /spritesheets/feet/shoes/revised/male/walk/brown.png  ✔ 文件在位
  z= 20  legs_pants                         /spritesheets/legs/pants/male/walk/tan.png  ✔ 文件在位
  z= 35  torso_clothes_longsleeve2_cardigan /spritesheets/torso/clothes/longsleeve/longsleeve2_cardigan/male/walk/orange.png  ✔ 文件在位
  z=100  heads_human_male                   /spritesheets/head/heads/human/male/walk/amber.png  ✔ 文件在位
  z=105  eye_color                          /spritesheets/eyes/human/adult/default/walk/brown.png  ✔ 文件在位
  z=105  head_nose_straight                 /spritesheets/head/nose/straight/adult/walk/amber.png  ✔ 文件在位
  z=120  hair_parted                        /spritesheets/hair/parted/adult/walk/chestnut.png  ✔ 文件在位
  z=126  head_ears_medium                   /spritesheets/head/ears/medium/adult/walk/amber.png  ✔ 文件在位
[probe] 真缺件：0；合法缺失：0
[probe] 取图成功 10 张 / 失败 0 张
[probe] 署名（作者 / 许可）：   ← 18 条真实作者/许可，含 CC0 / OGA-BY 3.0 / GPL 3.0 / CC-BY-SA 3.0 等多档
[probe] walk 各帧非透明像素数：4357 / 4284 / 4301 / 4356 / 4470 / 4495 / 4485 / 4326 / 4338
[probe] 合成耗时 99ms
[probe] 证据图：…/post-release-873e2686/task-213-composed-walk-claude-code.png
[probe] 证据图：…/post-release-873e2686/task-213-composed-frame-claude-code.png

real 0m0.760s
```

退出码 **0**，**没有**走 skip 分支（脚本里没有 skip 开关；素材不在时是直接 `exit 1`）。

### 2.1 walk 帧差异：逐帧哈希（比「非透明像素数」更硬）

把落盘的 832×256 证据条重新解码（`scripts/lib/png-decode.ts` 的 `decodePngRgba`），
对 walk 行 9 帧各取 64×64 区域算 sha256：

```
per-frame sha256[0:16]: bbeeeed7054fa491 4e434164737977bc 5b4408c6c82cc3b7 09c39333796ec9e9
                         227148267611a374 f0230cc7168a6a9f cf5c4e2b281f3433 3755e3b241f52990 1af755e4494b2fbd
distinct frame hashes: 9 / 9
per-frame opaque px (walk 行): 1210 / 1206 / 1208 / 1181 / 1208 / 1206 / 1208 / 1181 / 1208
```

⇒ **9 帧两两不同**，动画**真的在动**（不是同一张图复制 9 遍）。

### 2.2 证据图

| 文件 | 尺寸 | 字节 | md5 |
|---|---|---|---|
| `reports/weak-model/post-release-873e2686/task-213-composed-walk-claude-code.png` | 832×256 RGBA | 19865 | `e371c9158109798649c714e364d5d3f2` |
| `reports/weak-model/post-release-873e2686/task-213-composed-frame-claude-code.png` | 64×64 RGBA | 1785 | `0dc8e3cfb66aeb09430acf6594a74936` |

## 3. 真实 HTTP 验证（7724 / 7723）

```bash
$ curl -s -w "\nHTTP_STATUS=%{http_code}\n" --max-time 10 http://127.0.0.1:7724/health
{"status":"ok","timestamp":1796498153275,"mode":"standalone",
 "services":{"http":"running","websocket":"running","dataStore":"initialized","sqlite":"initialized"},
 "commit":"873e268640e57ced8975c3a4bc526de5faa7297e","startedAt":1796498048853,
 "build":{"taskEngine":{"packageName":"@stratix-rts/task-engine","status":"fresh","fresh":true,
   "sourceFingerprint":"968c7dd2af9676a6e702796d2a6936f3da0a2a22cdd9b5c605cc5ffd8d83ab16",
   "distFingerprint":"968c7dd2af9676a6e702796d2a6936f3da0a2a22cdd9b5c605cc5ffd8d83ab16",
   "packageDir":"/home/hotjp/Work/stratix-autopilot/packages/task-engine",
   "detail":"dist 指纹与源码指纹一致"}}}
HTTP_STATUS=200
```

| 请求 | HTTP | 字节 | 说明 |
|---|---|---|---|
| `GET http://127.0.0.1:7724/health` | **200** | — | `commit` = **目标 commit（一致）**；`build.taskEngine.fresh=true`，dist 与源码指纹相同 |
| `GET http://127.0.0.1:7723/spritesheets/item-metadata.json` | **200** | 1,423,094 | md5 `172a0aa5…` **与磁盘安装文件逐字节一致** |
| `GET http://127.0.0.1:7723/spritesheets/ATTRIBUTION.md` | **200** | 294,420 | md5 `501db0a6…` **与磁盘安装文件逐字节一致** |
| `GET http://127.0.0.1:7723/spritesheets/body/bodies/male/walk/amber.png` | **200** | 14,582 | 运行时拼图口径的一个样本图可取 |

> md5 对照命令：`md5sum /tmp/lpcverify/meta-served.json assets/spritesheets/item-metadata.json …` —— 四行两两相同。

## 4. 补充的真实回归（与本次发布相关的两条链）

```bash
$ npx jest --runInBand src/hud/__tests__/current-task-projection.test.ts
Test Suites: 1 passed, 1 total
Tests:       22 passed, 22 total        # 顶栏当前任务投影（task_236），含初始渲染 + world-sync 订阅

$ npx jest --runInBand src/world/appearance/__tests__/lpc-real-assets.test.ts
Test Suites: 1 passed, 1 total
Tests:       6 passed, 6 total          # 真素材 × 真合成器；因素材在位而**真跑，未 skip**
```

## 5. 限制与如实说明（不粉饰）

1. **node 侧不是浏览器**：探针跑的是真注册表 + 真 PNG 解码 + 真 alpha 合成，验证的是**素材供给链与合成逻辑**，
   不是浏览器渲染管线（无 GPU / 无色彩管理）。浏览器侧 A/B 证据属于 task_213 的既有记录
   （`reports/ui-ab/2026-12-06/task-213/`），本轮未重复做。
2. **本 worktree 未重跑 `scripts/setup-lpc-assets.sh`**：worktree 初始**没有** `assets/spritesheets/`（干净 clone 的正常状态，
   该目录被 gitignore）。为了不重复下载 1.4G 上游快照，素材是从**主检出已安装目录硬链接复制**而来
   （`cp -al`，3.5s，304,155 张 PNG / 670 个 sheet 定义），上游 commit 与 `installedAt` 与主检出**完全一致**
   （`3c8bd05cebcb92fc30a41a8baea7f659c79829b9` / `2026-12-05T19:14:05Z`，见 `assets/spritesheets/lpc-assets.json`），
   元数据与署名的 md5 亦与主检出逐字节一致。**未重新下载、未重新生成**——这一点如实记在报告里。
3. **7723 / 7724 是主检出上已在跑的进程**（`/home/hotjp/Work/stratix-autopilot`，HEAD 正是 `873e2686`），
   不是本 worktree 内启动的；本轮只做只读 HTTP 请求，未重启、未改动这些服务。
4. **「帧在动」的证据是合成结果层面的**（逐帧像素哈希 / 非透明像素数），不是浏览器里的动画回放录屏。
5. 未跑全量 Jest（只跑了与本次发布直接相关的 2 个 suite），未跑全量 lint —— 按硬件保护纪律控制 CPU。

## 6. 改动清单（仅报告与证据图）

| 文件 | 性质 |
|---|---|
| `reports/weak-model/post-release-873e2686-lpc.json` | 新增（机器可读） |
| `reports/weak-model/post-release-873e2686-lpc.md` | 新增（本文件） |
| `reports/weak-model/post-release-873e2686/task-213-composed-walk-claude-code.png` | 新增（探针生成，832×256） |
| `reports/weak-model/post-release-873e2686/task-213-composed-frame-claude-code.png` | 新增（探针生成，64×64） |

源码零改动。
