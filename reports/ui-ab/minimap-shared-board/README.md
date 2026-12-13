# 小地图共享 MapBoard · A/B 取证

- 基线 A：`origin/master` = `bef05d7655d3cf95808f1d560b868ca15070d444`
- 候选 B：`88f14b5f`（包含 WIP `4378e38c` 与返修提交）
- 数据：`ab-fixture.mjs` 固定快照；两侧各 4 单位、2 地块、4 建筑，建筑覆盖地基 / 施工 / 完工 / 失败四态。
- 浏览器：`/usr/bin/chromium`，Playwright，reduced-motion = reduce。
- 原始读数：`ab-capture.json`、`ab-resize.json`；两侧均无 page error。
- 像素比较：`pixel-compare.json`，由 `ab-compare.mjs` 解码 PNG 后逐 RGBA 通道比较。

## 分档结论

| 档位 | 左右拼图 | 地块描边 | 建筑四态 | 相位环 | 视口框 | 小地图差异像素 |
| --- | --- | --- | --- | --- | --- | --- |
| 1440×900 | `ab-wide-1440x900-minimap.png` | 无差异，2 块 | 无差异，4 栋 | 无差异 | 无差异，`880,750,1440,900` | 0 / 28684 |
| 640×1200 | `ab-narrow-640x1200-minimap.png` | 无差异，2 块 | 无差异，4 栋 | 无差异 | 无差异，`1280,600,640,1200` | 0 / 28684 |
| resize 后 1000×700 | `ab-after-resize-minimap.png` | 无差异，2 块 | 无差异，4 栋 | 无差异 | 无差异，`1100,850,1000,700` | 0 / 28684 |

resize 两侧都从 1440×900 切到 1000×700；视口框宽高比均从 1.6 变为 1.4286，与容器一致。

## 整屏差异单列

小地图四要素零差异。整屏 PNG 因两侧顺序截取时主画布角色待机动画帧不同而存在少量差异，未据此宣称整屏逐像素相同：

- `diff-wide-1440x900-full.png`：1225 / 1296000 像素不同；差异位于角色动画，不涉及小地图。
- `diff-narrow-640x1200-full.png`：409 / 768000 像素不同；差异位于角色动画，不涉及小地图。
- `diff-after-resize-full.png`：1653 / 700000 像素不同；差异位于角色动画，不涉及小地图。

对应整屏左右拼图为 `ab-*-full.png`，原始单侧截图也全部保留。

## 复现

```bash
node reports/ui-ab/minimap-shared-board/ab-fixture.mjs 7791
node reports/ui-ab/minimap-shared-board/ab-dev.mjs <baseline-root> 7792 ws://127.0.0.1:7791/ws/world-sync
node reports/ui-ab/minimap-shared-board/ab-dev.mjs <candidate-root> 7793 ws://127.0.0.1:7791/ws/world-sync
node reports/ui-ab/minimap-shared-board/ab-capture.mjs reports/ui-ab/minimap-shared-board a=http://127.0.0.1:7792 b=http://127.0.0.1:7793
node reports/ui-ab/minimap-shared-board/ab-resize.mjs reports/ui-ab/minimap-shared-board a=http://127.0.0.1:7792 b=http://127.0.0.1:7793
node reports/ui-ab/minimap-shared-board/ab-compare.mjs
```
