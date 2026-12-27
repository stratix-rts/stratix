# 窄屏左栏高度约束 · 证据目录说明（mission_1796754020384_1 / R2 返修）

## 目录里有什么

| 路径 | 内容 | 入 git |
|---|---|---|
| `ab-capture.json` | A/B 汇总读数 + 机器判定（`failures: []`） | ✅ |
| `ab-narrow-rail.png` | A/B 拼图：640 × {单任务表单, 自定义流水线} × {修前, 修后} | ✅ |
| `ab-narrow-rail-bottom.png` | 同上两张的底部 320px 裁切（看栏底落点） | ✅ |
| `nr-capture.mjs` | 真浏览器探测脚本（chromium + playwright） | ✅ |
| `nr-dev.mjs` | vite dev 启动器（根目录由脚本自身位置反推） | ✅ |
| `nr-run.sh` | 基线/候选双 dev 一键取证 | ✅ |
| `nr-fixture-run.sh` | 夹具通道总控（备用） | ✅ |
| `nr-merge.mjs` | A/B 合并 + 拼图生成 + 机器判定 | ✅ |
| `capture/nr-capture-before.json` | A 侧逐态读数（几何 + 命中） | ✅ |
| `capture/nr-capture-after.json` | B 侧逐态读数（几何 + 命中） | ✅ |
| `capture/*.png` | 26 张逐探针截图（before/after × {wide,narrow} × 6 态） | ❌ 出 git |

逐探针 PNG **不入 git**（沿用本仓 `board-gap` 的证据瘦身先例，`reports/ui-ab/2026-12-14/board-gap`）：
截图可由脚本重跑复现，逐像素读数（几何 / 命中 / 可滚余量）全部保留在两份 `capture/nr-capture-*.json` 与
`ab-capture.json` 里。

重跑（拿到 PNG 与新读数）：

```bash
# 1. 抽基线（修前）：从修前提交解包一棵
git archive <修前提交> | tar -x -C /tmp/nr-base
ln -sfn /home/hotjp/Work/stratix-autopilot/node_modules /tmp/nr-base/node_modules

# 2. 起两侧 dev（都代理同一台 service 7724）
node nr-dev.mjs /tmp/nr-base 7746 ws://127.0.0.1:7724/ws/world-sync &
node nr-dev.mjs <本 worktree>   7745 ws://127.0.0.1:7724/ws/world-sync &

# 3. 两侧各跑一轮探测 → 出 PNG + nr-capture-*.json
node nr-capture.mjs capture before http://127.0.0.1:7746
node nr-capture.mjs capture after  http://127.0.0.1:7745

# 4. 合并 + 出拼图 + 机器判定
node nr-merge.mjs capture .
```

> 注：探测脚本必须从**提交解包出来的树**起 vite dev —— worktree 根下的 `packages/task-engine` 没有
> 预构建产物，vite 解析 `@stratix-rts/task-engine` 会失败（`Failed to resolve entry`）。本轮两侧都从
> 提交树起 dev，规避该环境坑。

## 读数口径（别看错）

- `.hud-rail-left` 的 `clientHeight` / `scrollHeight` / `maxScroll`（= scrollHeight − clientHeight）/ `overflowY` / `position`；
- 命中判定：`document.elementFromPoint` → 逐层 `shadowRoot.elementFromPoint` 下钻，取**最深层**元素，
  它是目标按钮（或目标的子孙）才记 `hit: true`；
- 命中点取**可见交集**的中心（可见交集 = 元素矩形 ∩ 所有裁剪祖先矩形，裁剪链**跨 shadow 边界**求）；
  `clipped: true` 表示该元素被祖先裁切；
- 看板首行：本实例看板 **0 张任务卡**（面板显示「0 条真实任务结果」），唯一有数据的行是待办（编组任务）
  折叠区标题 `details.backlog > summary`；宽屏下它被栏/槽裁出视口（`boardRow: null`），窄屏修后在栏内可见。
