# SAC 发版报告（smoke）
> 子命令：`smoke`｜tag：`v-wave-c`（`e321588695dd2530f2e2cd5c1b1a9eb4a9ef249d`）｜部署检出：`/home/hotjp/Work/stratix-autopilot`｜服务：`stratix-autopilot.service`
> 冒烟口：`http://127.0.0.1:9999/api/tasks`｜tag 目标 ref：`—`（`—`）
> 开始：2026-12-11 03:27:00｜结束：2026-12-11 03:27:58｜退出码：1
## 0. 结论
- 冒烟门禁红了：当前部署不可用（明细见 §2）。
## 1. 步骤时间线
| 步骤 | 命令 | 退出码 | 耗时 | 输出尾部 |
|---|---|---|---|---|
## 2. 冒烟门禁
- 轮询：30 次（间隔 2000 ms），耗时 58266 ms
- 判定：**FAIL**
| 检查项 | 结果 | 明细 |
|---|---|---|
| API success | ❌ | curl 失败 rc=7：curl: (7) Failed to connect to 127.0.0.1:9999 after 0 ms: Could not connect to server |
| 服务 active | ✅ | ActiveState=active SubState=running MainPID=61171 |
| NRestarts 未增 | ✅ | before=0 after=0 |
## 3. 留给人的提示
- `smoke` 只读不改：没动 tag、没动部署检出、没重启服务。
## 4. 口径与说明
- tag 打成 annotated（`git tag -a`），refs/tags 全仓库共享（部署检出是同仓库 worktree），立即可见、无需 fetch/push。
- 重启走 `systemctl --user restart`：服务是 systemd-run 创建的 transient 单元，systemd-run 本身没有 restart 子命令；单元的 PORT/DATA_DIR 等 Environment 在重启间保持。
- 冒烟三项全过才算绿：API success（且 data.tasks 是数组）、ActiveState=active、NRestarts 相对重启前未增长（增长 ⇒ 冒烟窗口内服务崩过）。
- 自动回滚触发：tag 已打上后，checkout / restart / 冒烟任一失败 —— 这些状态说明生产已经离开上一可用点，回滚比冒烟红更紧急。
- 回滚后的失败 tag 保留不删：留给人工定位；修复后发下一个版本号，废弃 tag 由人工处置。
- 本脚本不 push：master 合并与 push 属于列车流程（scripts/sac-merge-train.mjs），发版只消费已合并的 master。