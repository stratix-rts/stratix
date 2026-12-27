# 2026-12-13 晚三批（22:12–22:5x）：服务换版 bf9e6650、R4 盲评三连 0/8 证伪贴纸路线、三车道新开

背景：接晚二批（origin/master=bf9e6650）。本轮开始时 27 号（衡镜）已 failed、R4（垒青）在跑。

## 67 演示 M1③：R4 盲评 0/8——贴纸图形语言三连证伪，不合并，等 owner 方向

- task_1797170411823_24（垒青，kimi，22.5min 交付）：贴纸 26×26→**44×44**、敬礼改 5px 横前臂贴眉最强一笔、挠头改三指接触头皮；只动 unit-layer.ts 呈现层，判定层零改动；`ab-capture.json.failures=[]`、busy 环数恒 1；typecheck 绿、**全量 jest 11805/0**（父会话在 worktree 亲跑，207s）。
- 父会话同协议盲评（匿名乱序全幅 8 格、3×kimi 独立、开放命名、同义词计分）**0/8**：
  - 敬礼 4 格：三评审全读「打转/踱步/伸手干活/张开双臂欢呼」，无一读出手-眉关系；
  - 挠头 4 格：读「蹲坐告警/抱头蜷缩」；**settled 帧三评审齐读「仰面翻倒/四脚朝天」——新引入语义错向**；
  - 评审反而稳定读出：气泡文字（「这一步走不通」）、红色感叹号、黄色工作环——文字/状态图标通道有效，像素手势贴纸通道三连失效。
- 处置：按门禁**不合并**；checkpoint 已记 mission_1797170388465_32（附 8 格读数全文与映射表 /tmp/blind-gesture-map.txt）。R2/R3/R4 三连 0/8 ⇒ 「像素剪影贴纸放大+重画」路线证伪。**下一步需要 owner 拍板**：候选 A——手势语义改走气泡文字主通道（评审稳定可读）+ 贴纸降级为装饰；候选 B——改门禁口径（全幅静态开放命名改细节 crop 或 hover 态）；候选 C——再来一轮像素迭代（不推荐，同一杠杆已三次证伪）。

## 27 号收尾转返修 + 两张新单（全部 kimi 池，三车道并行）

- task_1797170167159_22（衡镜，mission 27）**failed（verification_failed）**：`npx eslint src` 在**该任务未触碰的文件**上报 8 error+1 warning；父会话在 master bf9e6650 复跑得同样 9 问题 ⇒ 纯仓库 eslint 基线债，非交付质量。worker 真实交付良好：boot.ts 待分配不再注入宿主项目契约块 + 守卫测试（裁决=产品缺陷，证据链 file:line 齐），worktree 内 typecheck+jest 全绿。附带发现：WIP 收尾提交 b6a4351a 裹挟未跟踪符号链接 `src/node_modules/@stratix-rts/task-engine` 入库（master 未跟踪该路径；R4 的 WIP 提交同样中招）——根因是 .gitignore 不覆盖 src/node_modules，修在基线单。
- 新开三单（mission_create 均 ~7.8s，units 参数注意用 `unit_character_*`，本轮第一次误传 character id 被静默剔除后撤销重建）：
  1. **R2 返修** mission_1797172306592_5 / task_1797172335292_1（衡镜）：基于原分支剔 WIP 裹挟提交、复核 95e30410 修复与守卫测试；验收命令含改动文件 eslint（派单前预检守卫拦下一次必红命令：`__tests__/**` 在 eslint ignorePatterns 里——守卫工作正常，好评）。
  2. **eslint 基线修复** mission_1797172321799_10 / task_1797172338641_3（绘岚）：master 8 error+1 warning 清零 + .gitignore 覆盖 src/node_modules；验收=全仓 eslint exit 0。
  3. **P1 投影性能缺口** mission_1797172373304_14 / task_1797172387377_5（垒青）：见下节。

## 警觉：taskResults 投影 O(N) 缺口（P1 已立单在修）

- 实测（新进程冷启动 bf9e6650）：`task-workspaces/registry.json` **31MB / 666 条目**（终态条目不随工作区回收删除）；`task-result-node.ts` 的 `project()` 每条任务全量读+解析一次，`list()` 逐条调 project ⇒ `stratix_copilot_status`（读最近 200 条终态信封）**>40s 不回**、`mission_create`（查重读 20 条）7.8s。旧实例上曾表现为 mission_create/世界快照分钟级「挂起」。
- 修法三件套已写进 SPEC：进程内缓存（mtime/size 失效）、回收时同步剪条目、批量投影不重复解析；验收=冷启动 copilot_status 30s 内回、mission_create ≤3s、合同测试钉行为不变。

## 发版即换版（5.1）

- 22:29 自动驾驶专用服务（systemd stratix-autopilot.service，端口 7724）**重启到 bf9e6650**（health commit 确认；检出 detached fast-forward，`/tmp/master-ops` 的 master 分支占用不受影响）。换版后工具面齐全；**用新版本实跑三条任务**（即上节三单，派单/预检/执行全走新版）。
- 上一节 P1 缺口正是换版后实测发现的——「代码已合并但运行实例没有」的反向价值：换版立刻暴露了只在真实负载下可见的性能债。

## 指标（WEAK-MODEL-EVAL）

- kimi 一次通过率：R4 交付质量 1/1（22.5min，机器门禁全绿）但产品盲评 0/1（三连 0/8，记返修不记合并）；27 号 0/1（验收门踩仓库基线债，交付本身合格，R2 返修中）。
- 父会话 SPEC 教训两条：① units 传 `unit_character_*` 不是 character id；② 验收命令写文件路径前先对 .eslintrc ignorePatterns 自检（守卫已兜底，但 SPEC 应一次写对）。

## 通道与后续排队

- claude-code/minimax 熔断至 **23:54**；97/55/61/103 等 23:54 后排（文件域与在途三单不冲突）。82（speech-bubble 域）等 67 线方向拍板。
- 大扫除 mission_1797079735956_40、驾驶面失联 mission_1796761063949_2：待 owner，跳过。
- 下一轮：收三单（预计 23:24 / 23:38 / 23:46 陆续到点）→ 复核（typecheck+受影响+全量 jest；eslint 基线单合并后全仓 lint 门变绿，后续派单可恢复全仓 eslint 验收）→ 合并 push → 再次换版实跑。
