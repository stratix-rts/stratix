# SAC 发版报告（rollback）
> 子命令：`rollback`｜tag：`v-wave-c`（`e321588695dd2530f2e2cd5c1b1a9eb4a9ef249d`）｜部署检出：`/home/hotjp/Work/stratix-autopilot`｜服务：`stratix-autopilot.service`
> 冒烟口：`http://127.0.0.1:7724/api/tasks`｜tag 目标 ref：`—`（`—`）
> 开始：2026-12-11 03:26:48｜结束：2026-12-11 03:26:52｜退出码：0
## 0. 结论
- 回滚成功：已回到 `v-wave-c`（`e321588695dd2530f2e2cd5c1b1a9eb4a9ef249d`），冒烟全绿。
## 1. 步骤时间线
| 步骤 | 命令 | 退出码 | 耗时 | 输出尾部 |
|---|---|---|---|---|
| 部署检出 checkout v-wave-c | `git checkout --detach v-wave-c` | 0 | — ms | 之前的 HEAD 位置是 741c0195 Merge branch 'sac/l3-conflict-contracts' —— L3 冲突合同表 v1：六共享文件合同 + 查表器 + 列车接线<br>HEAD 目前位于 e3215886 Merge branch 'sac/wave-a' —— wave-c 收官：E16 链模型（已单独合）后 L2 usage 事件 + L3 冲突合同表，全量 10431 测试 0 失败 |
| 重启 stratix-autopilot | `systemctl --user restart stratix-autopilot.service` | 0 | 72 ms | （无输出） |
## 2. 冒烟门禁
- 轮询：3 次（间隔 2000 ms），耗时 4152 ms
- 判定：**PASS**
| 检查项 | 结果 | 明细 |
|---|---|---|
| API success | ✅ | success=true，tasks 1 条 |
| 服务 active | ✅ | ActiveState=active SubState=running MainPID=61171 |
| NRestarts 未增 | ✅ | before=0 after=0 |
## 3. 留给人的提示
- 当前部署 tag：v-rollback-test；候选列表（新→旧）：v-rollback-test、v-wave-c
- 回滚选择：回退到上一个 tag v-wave-c（1 处于列表第 1 位）。
## 4. 口径与说明
- tag 打成 annotated（`git tag -a`），refs/tags 全仓库共享（部署检出是同仓库 worktree），立即可见、无需 fetch/push。
- 重启走 `systemctl --user restart`：服务是 systemd-run 创建的 transient 单元，systemd-run 本身没有 restart 子命令；单元的 PORT/DATA_DIR 等 Environment 在重启间保持。
- 冒烟三项全过才算绿：API success（且 data.tasks 是数组）、ActiveState=active、NRestarts 相对重启前未增长（增长 ⇒ 冒烟窗口内服务崩过）。
- 自动回滚触发：tag 已打上后，checkout / restart / 冒烟任一失败 —— 这些状态说明生产已经离开上一可用点，回滚比冒烟红更紧急。
- 回滚后的失败 tag 保留不删：留给人工定位；修复后发下一个版本号，废弃 tag 由人工处置。
- 本脚本不 push：master 合并与 push 属于列车流程（scripts/sac-merge-train.mjs），发版只消费已合并的 master。