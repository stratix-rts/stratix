# SAC 发版报告（release）
> 子命令：`release`｜tag：`v-wave-e`（`5c46915a96a77b96a1b645fa5dfada7621cfa9d2`）｜部署检出：`/home/hotjp/Work/stratix-autopilot`｜服务：`stratix-autopilot.service`
> 冒烟口：`http://127.0.0.1:7724/api/tasks`｜tag 目标 ref：`master`（`5c46915a96a77b96a1b645fa5dfada7621cfa9d2`）
> 开始：2026-12-11 14:36:03｜结束：2026-12-11 14:36:07｜退出码：0
## 0. 结论
- 发版成功：`v-wave-e`（`5c46915a96a77b96a1b645fa5dfada7621cfa9d2`）已部署，冒烟全绿。
## 1. 步骤时间线
| 步骤 | 命令 | 退出码 | 耗时 | 输出尾部 |
|---|---|---|---|---|
| 解析目标提交 master | `git rev-parse --verify master^{commit}` | 0 | — ms | 5c46915a96a77b96a1b645fa5dfada7621cfa9d2 |
| 打 tag v-wave-e | `git tag -a v-wave-e -m '…' 5c46915a96a7` | 0 | — ms | （无输出） |
| 部署检出 checkout v-wave-e | `git checkout --detach v-wave-e` | 0 | — ms | 之前的 HEAD 位置是 e9c1da30 Merge branch 'sac/wave-a' —— wave-d 收官：W1 扇出闸 + W2 工作区生命周期 + W3 多项目账本 + W4 program goal 编组 + W5 ledger 预检，全量 10707 测试 0 失败<br>HEAD 目前位于 5c46915a Merge branch 'sac/wave-a' —— wave-e 收官：W6 终评常态化进列车 + W7 status 一屏 + W8 真机门禁例行化，全量 10759 测试 0 失败 |
| 重启 stratix-autopilot | `systemctl --user restart stratix-autopilot.service` | 0 | 74 ms | （无输出） |
## 2. 冒烟门禁
- 轮询：3 次（间隔 2000 ms），耗时 4149 ms
- 判定：**PASS**
| 检查项 | 结果 | 明细 |
|---|---|---|
| API success | ✅ | success=true，tasks 1 条 |
| 服务 active | ✅ | ActiveState=active SubState=running MainPID=451247 |
| NRestarts 未增 | ✅ | before=0 after=0 |
## 3. 留给人的提示
- 出问题时回滚：node scripts/sac-release.mjs rollback（会回到 `v-wave-e` 的上一个 tag）。
## 4. 口径与说明
- tag 打成 annotated（`git tag -a`），refs/tags 全仓库共享（部署检出是同仓库 worktree），立即可见、无需 fetch/push。
- 重启走 `systemctl --user restart`：服务是 systemd-run 创建的 transient 单元，systemd-run 本身没有 restart 子命令；单元的 PORT/DATA_DIR 等 Environment 在重启间保持。
- 冒烟三项全过才算绿：API success（且 data.tasks 是数组）、ActiveState=active、NRestarts 相对重启前未增长（增长 ⇒ 冒烟窗口内服务崩过）。
- 自动回滚触发：tag 已打上后，checkout / restart / 冒烟任一失败 —— 这些状态说明生产已经离开上一可用点，回滚比冒烟红更紧急。
- 回滚后的失败 tag 保留不删：留给人工定位；修复后发下一个版本号，废弃 tag 由人工处置。
- 本脚本不 push：master 合并与 push 属于列车流程（scripts/sac-merge-train.mjs），发版只消费已合并的 master。