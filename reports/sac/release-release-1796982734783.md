# SAC 发版报告（release）
> 子命令：`release`｜tag：`v-wave-d1`（`16cd8d5d3b37036b14ba2b8f23da5fc07b1f33ad`）｜部署检出：`/home/hotjp/Work/stratix-autopilot`｜服务：`stratix-autopilot.service`
> 冒烟口：`http://127.0.0.1:7724/api/tasks`｜tag 目标 ref：`master`（`16cd8d5d3b37036b14ba2b8f23da5fc07b1f33ad`）
> 开始：2026-12-11 09:52:10｜结束：2026-12-11 09:52:14｜退出码：0
## 0. 结论
- 发版成功：`v-wave-d1`（`16cd8d5d3b37036b14ba2b8f23da5fc07b1f33ad`）已部署，冒烟全绿。
## 1. 步骤时间线
| 步骤 | 命令 | 退出码 | 耗时 | 输出尾部 |
|---|---|---|---|---|
| 解析目标提交 master | `git rev-parse --verify master^{commit}` | 0 | — ms | 16cd8d5d3b37036b14ba2b8f23da5fc07b1f33ad |
| 打 tag v-wave-d1 | `git tag -a v-wave-d1 -m '…' 16cd8d5d3b37` | 0 | — ms | （无输出） |
| 部署检出 checkout v-wave-d1 | `git checkout --detach v-wave-d1` | 0 | — ms | 之前的 HEAD 位置是 9d93c62b feat(sac): D10 发版与回滚 —— sac-release.mjs 三子命令 + 真机实跑 release/rollback<br>HEAD 目前位于 16cd8d5d Merge branch 'sac/wave-a' —— wave-c 尾段收官：E13 薄 CLI（10 命令）+ D12 能力评测与 doctor 七项自检，全量 10566 测试 0 失败 |
| 重启 stratix-autopilot | `systemctl --user restart stratix-autopilot.service` | 0 | 55 ms | （无输出） |
## 2. 冒烟门禁
- 轮询：3 次（间隔 2000 ms），耗时 4137 ms
- 判定：**PASS**
| 检查项 | 结果 | 明细 |
|---|---|---|
| API success | ✅ | success=true，tasks 1 条 |
| 服务 active | ✅ | ActiveState=active SubState=running MainPID=189447 |
| NRestarts 未增 | ✅ | before=0 after=0 |
## 3. 留给人的提示
- 出问题时回滚：node scripts/sac-release.mjs rollback（会回到 `v-wave-d1` 的上一个 tag）。
## 4. 口径与说明
- tag 打成 annotated（`git tag -a`），refs/tags 全仓库共享（部署检出是同仓库 worktree），立即可见、无需 fetch/push。
- 重启走 `systemctl --user restart`：服务是 systemd-run 创建的 transient 单元，systemd-run 本身没有 restart 子命令；单元的 PORT/DATA_DIR 等 Environment 在重启间保持。
- 冒烟三项全过才算绿：API success（且 data.tasks 是数组）、ActiveState=active、NRestarts 相对重启前未增长（增长 ⇒ 冒烟窗口内服务崩过）。
- 自动回滚触发：tag 已打上后，checkout / restart / 冒烟任一失败 —— 这些状态说明生产已经离开上一可用点，回滚比冒烟红更紧急。
- 回滚后的失败 tag 保留不删：留给人工定位；修复后发下一个版本号，废弃 tag 由人工处置。
- 本脚本不 push：master 合并与 push 属于列车流程（scripts/sac-merge-train.mjs），发版只消费已合并的 master。