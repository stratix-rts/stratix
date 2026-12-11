# _35 崩溃恢复实测报告 —— kill -9 演练抓到真缺口并修复（2026-12-11 22:37）

## 演练结果：**发现真实缺口，已修复并复测通过**

### 演练一（暴露缺口）
- `kill -9` 引擎主进程 → systemd 显示 **failed，NRestarts=0，不自动拉起**
- 根因：stratix-autopilot.service（transient unit）**没有配置 Restart 策略**——引擎崩溃后会宕到有人发现。这正是 §8.1「凭账本可恢复」假设的**服务层前提缺失**。

### 修复
- override 机制补配（不动 transient unit 本体）：
  `~/.config/systemd/user/stratix-autopilot.service.d/override.conf` → `[Service] Restart=always / RestartSec=5`
- daemon-reload 生效。

### 演练二（复测通过）
- 再 `kill -9` → **8 秒内自动拉起**（active，NRestarts=1），API `GET /api/tasks` 正常响应。

### 任务状态一致性
- 演练时无在途班次（安全窗口）；R3-09 测试任务 completed 状态保持；重启后无 running 僵尸（API active 视图正常）。
- **待补**：有在途班次时的 kill -9 演练（租约回收路径）——下一次有 worker 班次运行时补做一轮并记录。

## 遗留建议
1. transient unit 不持久（机器重启后需 systemd-run 重建）——建议 owner 拍板是否固化为持久 unit 文件（含 Restart 策略），发版流程同步。
2. override.conf 在 ~/.config/systemd/user/ 持久化 ✓（本次已落盘）。
