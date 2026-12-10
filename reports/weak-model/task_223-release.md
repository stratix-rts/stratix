# 发版验证（task_223 · M4 设计线 wave 2b · master c3924126）
- 专用实例 /health 的 commit 已由父会话核对为 c3924126（task-engine fresh）；S4b（项目标记 2.0）、S4c（排版边界改用相机视野）、S5 R3（待办徽标「9+」胶囊 + 底衬 α0.85）、S8a（顶栏胶囊只留会话）都在线上（PR #134）。
- 真机证据（父会话在 7723 上用全新浏览器上下文实测，14 项全过、0 页面错误）：开屏战场态顶栏胶囊只有「0 会话」一项（不再有任务 / 单位数）；点品牌位进总览，项目标记 2.0 卡片 320×120、最小字号 12、文案「默认沙盒 / 在办 0 / 待办 0 / +7 / 目录 正常 · 点击进入」、不压任何 HUD 面板；再点回战场态，项目标记层收起（stratix-autopilot-data/release-verification/post-release-c3924126-live/live-probe-223.json）。徽标：真机探针时没有排队任务、徽标记账表为 0（如实）；徽标的像素证据来自真实浏览器夹具 6 倍裁片。
- 强模型看图（MiniMax-M4 四批）：S4b 可改、S4c 通过、S5 R3 通过、S8a 可改、品牌位通过、wave 2a 欠的三张回归整屏补审完成；裁决 B 胜出允许合并，扣分项已立后续编组任务。
- 实现与评审：reports/weak-model/task_223_s4b.md、task_223_s5.md、task_223_s8a.md；reports/ui-ab/2026-12-08/task-223-224-wave2b/verdict.md
