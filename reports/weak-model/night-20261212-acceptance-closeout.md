# 2026-12-12 凌晨 · steer 发版验收双线收口（R2 返修 / R3 撞车）+ 双自动驾驶根因处置

steer 验收线凌晨收口：**两份独立验收报告都进 master**（f84c3086 发版两次真机复核通过），mission_1797021154899_3 关单。双自动驾驶撞车根因定位并处置。三条失败全是派单层/平台层问题，模型层面零越界。

## 发版验收收口（f84c3086 · steerTask 接线修复）

- **R2 返修线（mission_1797021154899_3，P0，本线重建）**：task_1797021178171_9（砌墨/qwen，openclaw）**合同修好后一次通过**——受理回执 ok+mode=restart（instructionChars=576）、steer.jsonl 审计行 who=external:xunji、探针 task_not_steerable 可达（details.code=not-running）；亮点：SPEC 指定的探针目标 task_1797017905759_22 已被归档移出活动存储，worker 识别出 task_not_found 同样是自解释码（非 internal_error），**自行换活动存储内的终态任务坐实核心断言**，并在报告里如实记录偏差。world 快照无 steer 字段，如实记「无」。指标：一次通过 1/1；返修轮数 0；越界 0（文档单单文件 ±0）。
- **R3 线（旧班次 4dd8cc5b）**：试锋/dsh 交付本体完好但任务 failed——dsh 沙箱 origin/master 引用不可见致交付验证 exit=128（P2 mission_1796644593353_1 同根），父会话复核后合并 0aa9a747。
- 合入记录：985fbccd（R2 报告，与 R3 同名 add/add 冲突按 _r2 后缀保留双证据）+ 80d115fc（修复合并解决时 R3 70 行被误删——**父会话自己的合并失误，如实记录**）。master 双报告并存。

## 派单层三连败（模型零责任，教训已钉进 skill）

- task_1797020363277_1（04:19）：派单漏带 `--idle-timeout-ms 3000000`，openclaw 通道默认 300s 空闲判死——worker 按 SPEC 把 jest 重定向成静默步，steer 受理后 5 分钟被误杀。零改动。
- task_1797020933635_4（04:28）：重派 SPEC 允许 worker「后台心跳等 steer」——openclaw 通道回合结束=任务结束，回合结束即无报告被判交付验证失败。零改动。
- 两条教训已 patch 进 skill stratix-mcp-dispatch：①assign 回执必须核对 idle_timeout_ms=3000000；②SPEC 禁止 worker 用后台等待（窗口步只能前台 sleep+echo 循环）。
- 两条 failed 连坐把 mission_1797017653025_12 打成 cancelled（终态），返修线按规矩另建新编组任务（R2 返修）。

## 双自动驾驶撞车根因与处置

- 网关重启「消失」的旧作业 4dd8cc5b **复活**（OpenClaw automations 持久化缺口升级：not found 之后又能回来），与复装作业 bc669ed7 每 10 分钟双线并行数小时——昨夜全部「并行会话」互撞（R4 抢派、验收报告双线、今晚 R2/R3 撞同名文件）皆源于此。
- 旧作业 04:42 轮定位根因并 disable 复装份（bc669ed7），宣布恢复单线，交接写入其 scratch。**本线接受处置：bc669ed7 保持 disabled，4dd8cc5b 为唯一自动驾驶线**；其 scratch 已含在途两条（R2 验收 / HUD 接线）收尾清单。
- 平台缺口事实更新：automations 作业 not found ≠ 删除，网关重启可能复活；owner 侧如需根治要在 Control UI/Automations 页面处理（cron 会话权限只及当前作业）。

## 基线自跑新证据（.stratix/ 污染第三复现点）

- 主检出（8bdc1724，含未跟踪 .stratix/）跑 `jest src/stratix-gateway/service` 红 1 条（atlas-agent-move 同一断言）；同 commit `git archive` 干净导出树 **264/264 全绿**。第三复现点已记入 mission_1797015926361_5 checkpoint（P2，pending）。架构套件在 archive 树的 4 条红系无 .git 的 gitignore 规则测试误报，真 worktree 不受影响。

## 在途接力（归唯一线收尾）

- HUD task.steer 接线（mission_1797017966689_24，P1）：task_1797021288691_11（负暄/qwen，openclaw，idle 3000000）在跑——service 组合根注入 taskSteer 端口 + 三条接线测试，六项门禁（typecheck×3 / eslint 仅源码 / jest service / jest architecture）。基线已在干净导出树预跑全绿。
- CC 通道 mode=resume 正式验收（mission_1797017875280_20）仍待 08:31 解熔断后派出。
- 幽灵行 P2 / 标签一致性 P3 / 容量守门 P2 / .stratix 污染 P2 四张缺口单 pending 待施工。
