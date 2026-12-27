# 父验收割补记（2026-12-19 晚班）

## ① task_1797678972802_5（idle-vs-silent，衡宇，mission_1797670114688_1）——基线漂移误杀→父验收割
- 失败码 verification_failed：typecheck:tests 撞 `spike-scene.ts(22) TS2578`，属 master 旧基线红线，worker 改动（cli-transport 4 文件 + 232 行测试）与该文件零交集。
- 父验：双面 typecheck 0 错（合到 master 96474bae 之上）；cli-transport 32 套件 320 例全绿；全量 jest 14793 过 / 20 skip / 2 失败（minimax-sandbox-writable + sandbox-whitelist，master 存量环境红，与基线复跑一致）。
- 合并 bc78b53f 已推 origin；冗余返修单 mission_1797684994363_49 已撤。

## ② task_1797683196328_22（task-engine 抽离 S2，衡宇，mission_1797679092392_7）——write_scope 派生路径误杀→R2 派出
- 失败码 write_scope_violation：四个文件（contracts/core/types.ts、dispatch/delivery-contract.ts、pipeline/gate-table.ts、project/entity-scope.ts）全部为「值下沉→再导出 shim + 消费方改 import」的抽离必然伴随改动，语义正确，属合同缺口非乱改（与 task_1797684978433_28 同类）。
- 处置：新立 mission_1797688310955_62（R2 返修，衡宇），allowed-path 补齐四文件，cherry-pick 8fa50561 重跑双门禁（task_1797688368822_36）。一般化缺口已并入 mission_1797686912057_59 的整改范围。

## ③ task_1797684318602_25（npm 公开包 R2，试锋，mission_1797682428656_39）——已合并，发布被 OTP 挡
- 合并 ed47d1d6 已推 origin（双门禁 0 错；pack/dry-run/smoke 证据齐，41 文件含 evidence 日志）。
- 真发布按 owner 17:43 授权执行：build:backend → pack-server.mjs --public → npm-publish-verify 全过 → `npm publish dist/_pack/stratix-0.1.0.tgz` ⇒ **EOTP**（账号 2FA 要求一次性密码，现 token 非 Automation 型）。registry 双查 404 无半发布，tarball 就绪（dist/_pack/stratix-0.1.0.tgz）。
- 解锁二选一（owner）：a) 换 Automation 类型 token（绕 OTP）后由助手重发；b) owner 本地带 OTP 发布同 tarball。CI tag 路径同样依赖 secrets.NPM_TOKEN 是否 Automation 型，未动。

## ④ task_1797688368822_36（task-engine 抽离 S2 R2，衡宇，mission_1797688310955_62）——已合并
- R2 交付：cherry-pick 8fa50561（patch-id 与 R1 逐字相同）+ 返修补记；返修 0 轮、越界 0、既有断言改动 0、新增依赖 0；worker 自报模型 MiniMax-M3.1-Flash（上游响应体不可回读）。
- 父验：合并树 4773b12c 双面 typecheck 0 错（exit 0 / 0）；`@stratix-rts/task-engine` 26 套件 443 例全绿；对外导出符号集 9 文件（claim / run-policy / wake-ticket / pipeline / manager / entity-scope / delivery-contract / gate-table / contracts types）前后逐名一致；禁改面 0 命中、LRA 依赖 0 命中；全量 jest：分支 14789 过 / 2 红，合并树 **14793 过 / 2 红 / 20 skip（与 master 基线逐项一致）**。
- 合并 4773b12c 已推 origin；mission_62 显式关单（awaiting_review → done）。

## ⑤ task_1797686723330_32（探针 R2，试锋，mission_1797686679182_55）——已知红线误杀→父验收割
- 失败码 verification_failed：交付验证 jest 683 过 / 2 红，两条红 = master 存量环境红（minimax-sandbox-writable + sandbox-whitelist），worker 已做基线 A/B 实锤（不含本单改动的基线同红）；与 ① task_5 同形态。
- 交付形态：dsh 车道沙箱内 git 元数据只读 ⇒ 快照交付（Stratix 代落 WIP b8130f7d）；源码 patch-id 与约定的 cherry-pick de35552b 逐字相同，三份报告齐。
- 父验：合并树 2ce30868 双面 typecheck 0 错（exit 0 / 0）；cli-transport 32 套件 328 例全绿；全量 jest 合并树 **14802 过 / 2 红 / 20 skip**（较基线 +9，全为 native-preflight 新用例，红仍是同两套）。
- 合并 2ce30868 已推 origin；mission_55 为 cancelled 终态（reopen 只认 awaiting_review），与 mission_1 先例一致留墓碑。
- 后续：探针修复在服务进程里生效 ⇒ 自动驾驶服务重启到 ≥ 2ce30868 之后才解除试墨禁令并做 minimax 真单终验。

## ⑥ task_1797688935198_40（性能基线测量轮，试锋，mission_1797679092549_10）——write_scope 误杀→父验收割
- 失败码 write_scope_violation：33 个越界文件全部是 `reports/perf/raw/perf-baseline-*` 的原始测量证据（env.json / samples.csv / summary.json / 进程清单），属「证据目录未入合同」（今日第 4 起：task_28 reports/live、task_22 shim 面、task_38 实现落点、本单），归 mission_1797686912057_59 的 derived allowed-path 整改范围。
- 已提交的 4 文件（`scripts/perf/perf-baseline.mjs` + `vite-server.mjs` + `reports/ops/perf-baseline.md` + 指标）全在合同内；原始证据 33 文件 140K 凭据扫描 0 命中，父会话补为第二个提交 6d84c2cd 随分支并入。
- 抽查（零产品代码改动，按 owner 加速令降档）：两脚本 `node --check` 通过；eslint 对 `scripts/*.mjs` 为忽略配置（0 错）；端口 7523-7525 / CDP 9222 与在用实例（7724/7725）不冲突；`DATA_DIR` / `STRATIX_DATA_DIR` / `XDG_*` 全部指向 stateRoot 隔离目录；杀进程仅限自己拉起的树。
- 结论（详 `reports/ops/perf-baseline.md`）：生产桌面树 RSS 1375.8 MiB（electron 树 1231.9 + gateway 134.1）、生产 CLI 181.1 MiB、dev 三合一 1459.1 MiB、dev-watch 427.5 MiB（watch 包装税 ~246 MiB）；网关本体 130-134 MiB RSS / ~90 MiB PSS、闲置 CPU≈0；生产模式树内无 vite / tsx / nodemon 常驻（断言 PASS）。瘦身建议 7 条（生产桌面多余 renderer −240 MiB、dev-watch 压壳 −100~150 MiB、bin 壳 detach −51 MiB、无 GPU 环境渲染节流等，本轮未改任何源码）。
- 合并 2caf2f5c 已推 origin；mission_10 为 cancelled 终态留墓碑。

## ⑦ task_1797692693117_49（门禁基线漂移 R2，执矩，mission_1797692655483_74 → done）——通道死亡→父验收割
- R1（task_1797688376238_38，mission_1797685013617_52）实现完整但被 write_scope 误杀（实现落点 src/app/services/task-delivery*.ts 等 7 文件未入合同，立单时误写 stratix-gateway）⇒ R2 补齐 allowed-path、cherry-pick 1ae9ad24；源码 patch-id 与 R1 逐字相同（1f76621e0bfb6beb）。
- R2 worker 在收尾阶段被杀（exit 137 crash_exit：全量 jest 放后台 + 前台验证并发，超 worker cgroup 3GB 内存上限），R2 报告未落 ⇒ 任务 failed(nonzero_exit)。代码已完整提交（defe3343），父验接管最终验证。
- 父验：合并树 f2e9bd45 双面 typecheck 0 错（exit 0/0）+ task-delivery-base-stale 5/5 绿 + 全量 jest **14807 过 / 2 红 / 20 skip**（= 基线 14802 + 新增 5 例；2 红仍是待 mission_70 修复的沙箱两套）。
- 方案要点：交付门禁红且集成分支领先登记基点时，在并基线树上真跑复验（搬未提交现场 + git merge + 重跑验收命令集）：通过 ⇒ base_stale_resolved 不判 failed；仍红 ⇒ base_stale_excluded；判不了 ⇒ base_stale_unavailable；审计 delivery.json 带 baseStale 证据。这正是 task_5 / task_32 两起误杀的产品级整改。
- 合并 f2e9bd45 已推 origin；mission_74 关单（done）。**cgroup 内存教训**：worker 在沙箱里跑全量 jest 必须 --maxWorkers=1 或串行（既有 cpu-lock 口径），后台并行 + 前台并发会顶破 3GB 上限被 SIGKILL。

## ⑧ 三连收割（均因上游 rate_limited / 通道死亡中途截断，交付已成形 → 父验收割）
- **task_1797692444591_47（mission_70 沙箱测试解耦，拾薪 → mission 留 cancelled 墓碑）**：合并 facfe3ce。两套沙箱白名单测试经 deps.nativePreflightProbe 注入恒 ok 桩（本机 mcode ABI 失配现状下 21/21 全绿），d64310f4 回归误诊就此修复；附带把 jest-changed-since 断言收窄到参数行（worker 未及提交的自洽修正 69a47ee9，A/B 实证不带修复 1 例红）。**master 的确定性红从 2 降到 0**。
- **task_1797691693486_44（mission_21 spawn_failed 不连坐，衡宇 → 墓碑）**：合并 85e35179。SPAWN_FAILED_FAILURE_CODE 入 HOLD 名单 ⇒ 编组任务留原相位可对同单重派；三处消费面（mission-report / task-service / main-entry）收敛同一判据与同一留痕文案源；测试 + MISSION-GOVERNANCE + ops 报告齐。真机验证待发版重启后做（preflight 拦截 → 同 mission 重派不再 cancelled）。
- **task_1797692693117_49（mission_74 门禁基线漂移 R2，执矩 → done，见⑦）**。
- 最终树 aad1b030 全量 jest：**14814 过 / 20 skip / 1 flaky**（idle-silence-budget 时序红，单跑 3×3 全绿，属既有 timing-flake 家族；两套沙箱红已清零）。双面 typecheck 0 错。
- rate_limited 截断发生在 23:33（拾薪 / 衡宇两条 CC 车道同时）；额度恢复后如需返修再派。

## ⑨ task_1797695493050_1（发版验收 b6fa01d3，试锋·dsh，mission_1797695478103_5 → done）
- 第七轮发版换版后（服务实跑 commit b6fa01d3，/health 核实）的真机核验：双面 typecheck 退出码 0/0；沙箱双桩 jest 19 过 / 1 挂 / 1 skip。
- 唯一挂例（sandbox-whitelist 真 bwrap 探测段「HOME 非白名单只读；白名单缓存可写」）归因**沙箱套沙箱 EROFS**：dsh 车道本身在只读沙箱里，内层 bwrap 写洞落在外层就不可写的源上（touch ~/.npm 直接 EROFS）；纯构造断言 12/12 全绿，宿主机口径 21/21。非回归、非发版阻断，按纪律未改断言未 skip。
- 零代码改动，两份报告（reports/ops/release-b6fa01d3-verify.md + reports/weak-model/task_1797695493050_1.md）。父验降档抽查：diff 仅两报告、快照交付 patch 与报告互证。合并 bad015bb 已推 origin。
- **预检拦截留证（write_scope 合同缺口第 5 起）**：排队派 _78 时，WIP 预检拒收「工作区压着上一单未合并交付文件且与本单合同相交」——同车道串行排队场景被误判为碰撞（实际交付会先合并清场）。归 mission_1797686912057_59 整改范围：预检应只看**本单合同外交叉**且**不会在开工前清场**的 WIP，或提供「排队到车道空闲再派」的语义。

## 本轮在途（rev374 时点）
- task_1797695801906_4（_78 拆仓 G2+G3，试锋·dsh，跑中）；task_1797695811544_6（_93 npm 0.1.2 修复包，试锋·dsh，排队 _78 之后）。
- mission_1797695419516_1（试墨 minimax 探针）等 claude-code 熔断（约 04:32 解）后派靶子单验证 _44 的 hold 语义。
- pending：_84 minimax 两腿统一、_42 known-red 基线（设计先行）、_59 derived allowed-path（含本轮第 5 起）、_81/_87/_90 P1。

## ⑩ task_1797695801906_4（拆仓 G2+G3 归属清零，试锋·dsh，mission_1797692713165_78 → done）——空闲超时误杀→父验收割（2026-12-20 00:05–01:05）
- R1 worker 按 SPEC 完成全部代码（gen-manifest 规则修正 + manifest/md 重生成 + contracts 下沉两文件 + 双 shim + contracts 测试补强，9+1 文件全在合同内）并自验（contracts 三面类型门禁绿、根 typecheck 0、build:backend 绿、闭包复算 world=0），随后**前台跑全量 jest 时被派单泵 180000ms 空闲超时终止**（长套件静默超阈，session.log seq21→22）——纯基建误杀；mission 未连坐取消（hold 语义生效，停 awaiting_review）⇒ ⑧ 口径父验收割：快照 97d16337 + 父补录 1a9c8628（reports/design/split-m2/ownership-clearance-g2g3.md + weak-model 指标）。
- 父验（独立重跑）：gen-manifest 双跑逐字节一致 + 生成后树干净；verify-move-manifest 1944 三源互证（server 1313 / world 618 / contracts 13），**124 漂移清零**；双面 typecheck 0/0；build:backend 0；**闭包复算 572 = server 528 + contracts 4 + task-engine 包外 40，world=0，§3.4 七文件表清零**（方法：index.js 静态 require 闭包按 dist/ 根映射 src/；全 dist grep 广撒网会误报 .d.ts 与非闭包文件）。
- 全量 jest 14820 过 / 20 skip / **1 红 = 跨进程互踩瞬时红**：同一时间窗 _93 worker 的全量 jest 与父验全量并发，同一自愈用例（task-workspace-stratix-link-family「多供给并发自愈」）争用同一 task-workspace 实机状态；A/B 定责——该用例在 _78 分支与 master 基线各自单独复跑均 14/14 绿，改动面与该机制零交集（mission_70 同家族第三例：实机状态耦合）。合并 4ec0f4a3 已推 origin。
- **新立 mission_1797697567109_16（P2）**：空闲超时误杀长前台命令——idle 判定不感知存活子进程；建议把并发全量 jest 的自愈互踩一并纳入测试隔离硬化权衡。

## 本轮在途（rev375 时点，2026-12-20 01:05）
- task_1797695811544_6（_93 npm 0.1.2 修复包，试锋·dsh）跑中：00:23 接棒车道，pack 验证阶段（#223 随包试装）。
- mission_1797695419516_1（试墨 minimax 探针）仍等 claude-code 熔断（~04:32 解）派靶子单（spawn_failed 拦截 + hold 不连坐真机验证），验完撤单。
- _93 合并后 P1 串行：_81（engines 窗）→ _87（体积 files）→ _90（LRA 链下线）；§5.1 待车道清空重启实例到 4ec0f4a3 并真机验证。

## ⑪ npm 0.1.2 修复包两棒接力 + engines 设计稿（2026-12-20 00:23–03:40）
- **task_1797695811544_6 + task_1797701905391_10 + task_1797703245218_13（mission_1797701814743_19 → done，合并 5368cef5）**：
  - R1（_93 原单）：三面 typecheck 绿 + 定向 13/13、447/447 绿后死于 **1h 执行超时**（全量 jest 起跑段），mission 连坐 cancelled（执行超时不在 hold 名单——_44 只救 spawn_failed，又一产品语义缺口实证）；快照 73c2d642。
  - R2 第一棒（mission_19 重派，base=R1 快照分支）：**180s idle 误杀**于 #224 拆边完成后（上游慢转 LLM 单轮超阈）；快照 0e612e5b（纯常量模块 dsh-probe.ts 拆边教科书级）。
  - R2 第二棒（idle 放宽 600s）：#226 确诊为陈旧 dist 起夹具（定位器注入未编译进 gateway → require.resolve 沿祖先 node_modules 摸到仓内真包 → 假 fresh）；重建后 6/6 真实成立，零断言放宽；验收序列全绿（全量 jest 分 3 shard 串行，片间心跳绕预算）；两份报告齐。
  - 父验合并树 ALL_GREEN：三面 typecheck 0/0/0；定向+两门禁 0；build 0；tarball 含 dist/frontend/index.html + task-engine cjs；干净目录装 tarball 后装包态定位 ✅（source-missing 语义可达）；全量 jest **14829 过 / 20 skip / 0 失败**。
  - 修复内容：#223 files 显式化 + 发布前全量 build 口径（UI 随包）；#224 npx --no-install require 探针（缺包如实报未装）+ 纯常量叶子模块拆客户端图静态边（client-import-graph/browser-node-build-gate 两门禁由红转绿）；#226 定位器注入（index.ts 注入 moduleDir 定位器，helper 默认定位器不动，task_242 契约保持）+ 装包态 source-missing；version 0.1.2。
- **task_1797707323748_16（mission_1797692845733_81 第一棒 → done，合并 1376af3d）**：engines 策略与门0 语义拆分设计稿 239 行（两案对比、门0 拆分带 start-gateway-verified 行号、boolean 弃用警告消除三方案、node22/24 兼容预判、owner 裁决单）；零代码降档抽查；**实施待 owner 裁决后另立单**。
- **0.1.2 发布阻塞（0.1.0 同款）**：pack-server --public ✅ + npm-publish-verify ✅ + dry-run ✅（+stratix@0.1.2），真发 ENEEDAUTH——本会话无 npm token；owner 二选一（Automation 型 token 交助手发 / 本地带 OTP 发 dist/_pack/stratix-0.1.2.tgz）。五 issue 回复草稿在 reports/ops/npm-0.1.2-fixes-20261220.md。
- **合同缺口第 6 起**：_93 派单合同漏 cli-transport 实证落点 → 运行中 stratix_task_steer（allowedPaths）补授权解围（审计留痕）；已并 mission_1797686912057_59 整改证据（第 5/6 起）。
- **idle 误杀家族（mission_1797697567109_16 P2 在板）**：180s 判死在上游慢转时连杀健康 worker（本轮两实证）；600s + worker shard 心跳为现行缓解。

## 补记⑫（2026-12-20 03:45，父会话直记：实例重启 + dsh 探测缺口 + 排期纠偏）
- **实例重启（§5.1 前半）**：自动驾驶服务 b6fa01d3 → master b79bad9a（WIP=0 安全窗口；`npm run build` 全绿 17s，/health `commit=b79bad9a`、76 工具、task-engine dist 指纹与源码一致）。§5.1 真机首跑验证延后：dsh 车道当前不可用（见下），随 mission_90 派单补做。
- **产品缺口 mission_1797708716575_2（P1）**：#224 探针只认 npm 包形态——`npx --no-install @deepseek-ai/dsh --version` 本机实报 could not determine executable，而本机 dsh 是 mise 独立二进制 0.2.2-rc.5（shims 在服务 PATH 内）⇒ assign 试锋被拒 agent_not_installed，**dsh 车道全瘫**。旧实例 b6fa01d3 无 #224 探针故未暴露；探测（agent-detector.ts:98 按「无本地安装」优化）与运行（dsh.ts:141 为 PATH dsh 留快路径）两张皮。修法方向：双通道探测（npx 包探针 ∪ which dsh 直探）。
- **排期纠偏**：mission_87（npm 包体积优化）被自身 brief 硬门——「须在 G1（electron 出树）合并后开工，否则基线不成立」+00:10 checkpoint 顺序 G2+G3→0.1.2→G1→本单；上轮 scratch「dsh 空闲即派 _87」漏看此门。已挂 checkpoint 纠正，并新立 **mission_1797708721373_5（拆仓M2-G1：build:backend 面隔离，electron/hud/world 出构建树，P1）**（G2/G3 已于 4ec0f4a3 清零，G1 是 _87 的真前置）。
- **mission_90（LRA 链下线，P1）已 confirm**（running 相位、0 任务），SPEC 与合同就绪（tmp/specs/mission-90-lra-removal.md；allowed-path 含 agent 面+index.ts+package.json 仅限失主依赖），派单因 dsh 缺口暂挂；dsh-fix 合并+实例重启后派试锋。
- **重复单清理**：mission_1797697564850_13 与 mission_1797697567109_16 同 brief 同 pin、创建时间差 2.26s（双击误建），前者已 cancel 移除并释放单位。
- **04:32 后队列**（kinds=[claude-code,minimax] 熔断解）：①dsh-fix（mission_1797708716575_2，CC 拾薪/执矩）②试墨探针 mission_1797695419516_1 直派（预期 spawn_failed ⇒ 验编组不连坐 ⇒ checkpoint 留痕 ⇒ withdraw）③_84（观澜，先真机复核 mcode ABI 现状）；dsh-fix 合并+重启后 _90 派试锋；_16（idle 误杀）排 dsh-fix 之后；G1（衡宇）与 dsh-fix 文件域不交叉可并行。

## 补记⑬（2026-12-20 05:45，父会话直记：R2 闭环 + 实例 22cc465d + dsh 车道真机复活 + 熔断探针纪律定版）
- **R2 闭环（dsh 探测双通道）**：R1 task_1797712743974_1 交付本体合格但合同漏列 src/app/services/cli-transport/adapters/dsh.ts 被 write_scope_violation 连坐（**父方冤案，非 worker 越界**——「常量迁叶子+adapter 转发导出」模式必需双端文件，教训已入册：写合同前先预判 worker 真实改动面）。R2 mission_1797713884137_13（负暄，cherry-pick 1c4ef292 零冲突复验）一次通过 completed；父门禁 tsc 0 错+四门禁 55 过+全量 jest 14832 过 0 失败；**merge 22cc465d 已进 origin/master**；千问一次通过率口径：R1 不计 worker 失败。
- **实例重启（§5.1）**：stratix-autopilot.service → 22cc465d（dist 为 05:23 新构建；start:verified 自检全绿：task-engine 指纹一致、python 自测绿；7724 恢复，工具齐全）。
- **dsh 车道真机复活（§5.1 真机验证）**：新立 mission_1797716470146_1（P3 发版验收）→ 试锋 task_1797716476135_1 **一次通过 completed**：assign 预检认装 mise shim（旧探针在此直接拒派 agent_not_installed）、spawn 成功、验证 exit 0、报告 92 行证据（DSH_LOCAL_PROBE_BINARY='dsh' 双通道保序「先本地后包」，npm 通道 --no-install 不谎报版本）；mission 已关单 done。mission_1797708716575_2 全瘫缺口至此产品级闭环。
- **熔断探针纪律定版（mission_10 实证补充）**：05:07:56 与 05:37:47 两次试派均发生在 cooldownUntil 过期后（+2min/+1.9min），结果都是整窗重开 1800s——**过期后首派=真实上游探针，失败则整窗重开**；「窗口内重试必踩空」与「过期后可试但失败重开」两条并存。现行纪律：每窗口只发一针（批次4 脚本 06:07:24 单发探针：G1 试水→连派 LRA/执矩、P3/试墨、mission_10 confirm+派拾薪），失败即停等下窗；mission_1797712759344_10（拒绝不改变窗口/稳定查询）SPEC 就绪随批次4 出场。
- **批次3 死亡记录**：05:07:56 G1 试水失败即停（B3#1 后未刷新窗口——脚本纪律生效）。
