#!/usr/bin/env python3
"""通过 Stratix MCP 派单、等待终态并读取结构化结果。

用法：
  stratix-dispatch.py status
  stratix-dispatch.py assign --instance wsp_xxx --character character_<id> --prompt-file spec.md \
      [--base-ref origin/master] [--branch BRANCH] [--no-retain] [--title TITLE] \
      [--mission-id ID] [--allow-empty-delivery] \
      [--allow-reroute] [--reroute-policy allow_reroute|queue|reject] \
      [--continue-from-task-id TASK_ID] \
      --allowed-path PATH [--allowed-path PATH ...] \
      [--forbidden-path PATH ...] --verification-command CMD [--verification-command CMD ...] \
      [--extra-verify-glob GLOB ...] \
      [--extra-rw-path PATH ...] \
      [--whitespace-exempt-path PATH ...] \
      [--preset-path PATH ...] \
      [--baseline-preflight fast|all|off] \
      [--target-repo server|world|docs] \
      [--skip-host-cli-precheck] \
      [--timeout-ms MS] [--wait] [--idle-timeout-ms MS] [--provision-timeout-ms MS] [--max-output-events N]
  stratix-dispatch.py result --task-id task_xxx
  stratix-dispatch.py result --task-id task_xxx --wait [--wait-timeout SEC]
  stratix-dispatch.py merge --task-id task_xxx [--driver DRIVER] [--instance ID] [--rescue] [--merge-failed] [--supersede] \
      [--review-override --review-evidence JSON]

收割（仅 merge 生效；@since task_1798427409286_5）：
  merge 子命令以**父会话身份**（--driver，缺省 external:xunji —— 与 assign 的 driver_claim
  同一身份）调 stratix_delivery_merge 并回指定交付。why：公共端点缺省身份 external:mcp
  不是项目活跃 driver，父会话直调会被 driver_not_active 拒（2026-12-28 上午 docs 冒烟
  实证：收割缺父会话身份通道）。
  回执 stdout 纯 JSON（与 result 同形）；摘要行（merge_status / merge_commit / detail /
  scene）走 stderr —— stdout 不混摘要，调用方按行解析不破。
  退出码：merged / already_merged ⇒ 0；其余终态（dirty_tree 等）⇒ 1；MCP 报错（门禁
  不足 / driver_not_active / 合并失败）⇒ 1 + stderr 一行死因。合并失败现场原样保留
  （MCP 侧不清洗），人工接手后重试。
  --rescue / --merge-failed 是 failed 交付的两条窄门（语义与 MCP 侧同名入参逐字一致，
  互斥）：补录已发生的并回走 --rescue；要本产品直接并回走 --merge-failed；同给
  退出码 2（零副作用，对齐 MCP 侧 invalid_arguments）。
  --supersede 是 supersede 快速放行道（@since task_1798560169407_3；语义与 MCP 侧
  同名入参逐字一致，三窄门互斥）：交付内容已随其它交付落库（adoption 判定
  partially_adopted）或调用方显式裁决时，不做真合并 —— 直接把该交付记成 superseded
  终态（排除事实落废弃账本，未并回清单不再列它），回执 merge_status=superseded
  ⇒ 退出码 0。
  --review-override + --review-evidence JSON 是**假红裁决通道**（@since
  task_1798569526236_40 · R2，语义与 MCP 侧 review_override / review_evidence 逐字一致）：
  资格门因 verification_failed 拒收（典型：验收命令 `test -n "$(git status --porcelain …)"`
  在 worker 提交后恒空的假红）、父会话复核 diff 确认交付完好时强行并回并留痕。
  只对 verification_failed 形态开放；证据是 JSON 对象 {"reviewer": 复核人,
  "sampled_scope": 抽查范围, "reason": 理由}（三字段 trim 后非空、各 ≤500 码点、
  不许表外键）。两个旗标必须同给；与 --rescue / --merge-failed / --supersede 互斥
  （照 MCP 侧 supersede 先例）；不合形状退出码 2（零副作用）。不给 ⇒ 请求体不出现
  这两个键（既有请求形状逐字不变）。

验收命令词形提示（warn-and-continue；@since task_1798569526236_40 · R2）：
  --verification-command 或 --mission-id 的 brief 四段里含 `git status --porcelain` / `-s` /
  --short 词形 ⇒ stderr 一行提示、不拦派单（exit 0）。它只看**未提交**改动，而交付要求
  worker 先 commit、G2 在提交之后跑 ⇒ 输出恒空：非空断言恒红（假红，实证
  task_1798565207495_26）、空断言恒真（验收失效）。零命中不打印（既有派单输出零回归）。

角色参数（仅 assign 生效）：
  --character      须传 stratix_registry characters 里的角色 **id**（形如 character_<id>）；
                   角色名不接受 —— 直接传名字会被 MCP 以 unknown_character 拒绝
                   （2026-12-13 事故：按旧用法示例传 kimi 被拒，浪费派单轮次）。
                   给了名字脚本会先调 stratix_registry（只读）做确定性解析：
                   名字唯一命中 ⇒ 自动换成 id 再派单；不存在或同名多个 ⇒ 拒绝派单
                   （exit 非 0，列出候选 id），不做静默猜测 —— 解析失败发生在
                   driver_claim 之前，不占 driver、不建单不派活。
character_ 前缀的值一律视为 id 直传，原样透传，不做二次查询。
World 副本角色 id 同样直传（@since task_1798636931591_6）：mcp_role_<tail> 前缀、
或带 _wsp_ 副本后缀的完整角色 id（如 照野_wsp_world）—— 这两类是完整 id 不是角色名，
默认沙盒名册里查不到，按名字解析必然失败。形状不认的值仍走名字解析（未知 id 由 MCP 拒绝）。

超时（仅 assign 生效）：
  --timeout-ms      任务每轮 CLI 执行的超时（毫秒），透传 MCP 的 timeout_ms。
                    缺省发送 1800000（task_1797616350988_28）：不再「缺省不发送」——
                    MCP 侧缺省 600000，真实任务大概率超时误杀（今日两单实证：
                    跑满 600s 被 SIGTERM / 排队时父会话取消避险）。
                    显式给了就原样透传（用户值赢）；≤0 仍在派单前拒收。

预算参数（仅 assign 生效；缺省不发送，保持公开默认）：
  --idle-timeout-ms   连续无输出判死阈值（毫秒），透传 MCP 的 idle_timeout_ms。
                      缺省不发送 → 公开默认 idle_timeout_ms=null（不启用判死）。
                      传 0 由 MCP 展开为推荐默认 900000ms（15 分钟；弱模型首 token
                      静默思考期误杀防护，task_1798219418614_44 R2 上调）；正整数原样透传。
                      上限 3600000（1 小时）。
  --provision-timeout-ms openclaw 型执行体的受理段（provision）快速失败窗口（毫秒），
                      透传 MCP 的 provision_timeout_ms。受理段＝首个非 accepted
                      事件之前的窗口：到点且三信号皆零才判死。缺省不发送 → 运行时
                      缺省 120000ms（冷启动慢的执行体如本地大模型可显式放宽，
                      例如 300000）；正整数原样透传，下限 1（0 无意义，不收）。
                      上限 3600000（1 小时）。
  --max-output-events 非终态输出事件数预算，透传 MCP 的 max_output_events。
                      缺省不发送 → 公开默认 max_output_events=null（不限）。
                      传 0 由 MCP 展开为默认 10000；正整数原样透传。
                      上限 1000000。
                      按池下限（task_1797595459003_1）：claude-code 池显式传入低于 2000
                      的值由 MCP 受理时抬升为 2000（合法长任务实证下限）；脚本不自行
                      展开，权威门禁留在 MCP —— assign 回执的 max_output_events 是
                      生效值，以回执为准。
  负数、非整数、超上限的值在派单前直接拒绝（零副作用：不 discover、不 driver_claim、
  不建单不派活）；脚本不自行把 0 展开成默认值 —— 权威门禁留在 MCP。

目标标题（仅 assign 生效；缺省不发送，保持公开默认）：
  --title          目标标题：trim 后 1..80 码点（Unicode code point，不是 UTF-16 单元）、
                   单行（不含 \r / \n）。
                   给了就把 trim 后的标题原样透传给 MCP 的 title（脚本只做读取、
                   本地校验与原样透传，不替 MCP 做业务裁决，也不自行拼接需求全文）。
                   缺省不发送 → 请求体里**不出现** title 键，标题由需求全文首句推导。
                   空标题、含换行、超 80 码点在派单前直接拒绝（零副作用：不 discover、
                   不 driver_claim、不建单不派活）。

工作区保留（仅 assign 生效；缺省不发送，保持公开默认）：
  --no-retain      终态后**不**保留工作区目录（自动 WIP commit、保存 commit/diff/log/
                   交付审计后回收目录；分支与登记记录保留）。
                   给了这个旗标 ⇒ 请求里显式带 retain=false；
                   不给 ⇒ 请求里**不出现** retain 键 —— 缺省保留目录，且**不算「显式保留」**
                   （回收判据仍可正常考察这条工作区；人明确说了「别删」才永不被回收）。
                   why 缺省不物化：过去脚本一律发 retain=true ⇒ 登记处把「缺省保留」记成
                   「人明确说了别删」⇒ 整批工作区在回收判据第一道就被挡下
                   （reports/ops/workspace-reclaim-stall.md §3）。

编组任务（仅 assign 生效；缺省不发送，保持公开默认）：
  --mission-id    把任务挂在这条编组任务上：trim 后 1..128 码点（Unicode code point，
                   不是 UTF-16 单元）、单行（不含回车 / 换行）。
                   给了就把 trim 后的 id 原样透传给 MCP 的 mission_id。
                   assign 前先经 stratix_mission_status 读取 brief.deliverables，
                   本地检查可识别交付路径均被 allowedPaths 覆盖；漏列则非 0 拒派，
                   不 driver_claim、不发 assign。缺省不发送 → 请求体里不出现 mission_id 键。
                   空 id、含换行、超 128 码点在派单前直接拒绝（零副作用：不 discover、
                   不 driver_claim、不建单不派活）。

空交付合同（仅 assign 生效；缺省不发送，保持公开默认）：
  --allow-empty-delivery   允许「零提交」交付：透传 MCP 的 allowEmptyDelivery
                           （布尔 store_true，给了即 true，无法撤回成 false）。
                           缺省不发送 → MCP 侧缺省 false：相对基线没有非空合并 diff
                           时任务 failed(zero_change)；且工作区压着未提交改动、
                           没有新增 commit 时交付门禁**拒收**（illegal_transition，
                           提示先 git commit）—— 实证 task_1797552253533_23：
                           改动全留在未提交工作区，门禁照样跑完、血统随后失真。
                           适用：只读调研 / 验收类任务 —— 这类任务本来就预期零改动，
                           显式给旗标后零改动才可 completed；也适用于「本单允许
                           改动不落提交」的场合（同一枚旗标豁免两种形态）。
                           有写产出的实现类任务**不要**给：留着 zero_change 门禁
                           兜底「派了活却什么都没写」。

改道授权（仅 assign 生效；缺省不发送，保持公开默认）：
  --allow-reroute      显式授权按池均衡改道（透传 MCP 的 allow_reroute，布尔）：
                       true = 点名角色在办达上限时允许改道落到别的空闲角色
                       （回执首行 reroute_notice 明示「点名 X 已改道到 Y」）。
                       缺省不发送 → 公开默认 **reject**（缺省拒收）：点名角色忙时
                       零副作用拒派，错误里点名「谁占着」。
  --reroute-policy     点名角色忙时的改道力度（透传 MCP 的 reroute_policy，三值）：
                       allow_reroute（显式授权改道，落到别的空闲角色）/
                       queue（忙则排队不落别的角色）/
                       reject（忙则显式报错拒绝）。
                       缺省不发送 → 公开默认 **reject**（缺省拒收）。
  两旗标语义同一件事（allow_reroute=true ⇔ reroute_policy=allow_reroute）：
                       同给且互相矛盾（--allow-reroute 与 --reroute-policy
                       reject / queue）⇒ 本地零副作用拒派（退出码 2，不 discover、
                       不 driver_claim、不发 assign），对齐 MCP 侧的
                       reroute_authorization_conflict；
                       --allow-reroute 与 --reroute-policy allow_reroute 同给
                       不矛盾（两边说的都是「许改道」）。

合同一致性豁免（仅 assign 生效；缺省不发送，保持公开默认）：
  --allow-contract-mismatch 豁免「派单合同一致性预检」：验收命令里 jest（含
                           npx jest）的位置参数 = 被验证命令显式引用的仓内路径；
                           引用路径不在 allowedPaths 内也照派（stderr 留痕一行）。
                           缺省 false：越界即**本地拒派**（退出码 2，不 driver_claim、
                           不发 assign、不建单不派活）。
                           适用：明知合同自相矛盾、但确实要跑那条命令的场合 ——
                           显式给旗标后至少留下一行「谁豁免了哪条越界路径」的痕迹。
                           只豁免本预检 —— 交付门禁 G2 仍按同一份合同判越界
                           （越界文件照样 write_scope_violation）。
                           实证缺口（task_1797527722434_1，2026-12-18）：验收命令要跑
                           src/stratix-gateway/api/routes/__tests__/team-previews.test.ts，
                           合同 allowedPaths 不含 src/stratix-gateway/** ⇒ worker
                           无权改那份测试文件 ⇒ 任务注定 failed、白烧 10 分钟，
                           还连坐取消编组 mission_1797527718292_1。

只读验收声明（@since task_1798217753500_37 · mission_1798192103818_6 案卷①显式出口；
仅 assign 生效；缺省不发送，保持公开默认）：
  --verification-readonly 声明验收命令本质只读（透传 MCP 的 verificationReadonly）：
                           显式给出 ⇒ 派单合同一致性预检**整段跳过**（写形状判定不再跑，
                           也不打逐条越界文案），stderr 留痕一行「声明只读验收 —— 合同
                           一致性预检跳过（审计留痕）」。适用：关单验收单本质只读
                           （跑测试 / 跑检查）、却被只读引用误伤的场合 —— 显式声明比
                           事后扩写域更诚实。纪律：命令真往仓里写文件时**禁用**
                           （写越界由 G2 交付门禁按同一份合同判，不因本旗标放宽）。

基线预检档位（仅 assign 生效；缺省不发送，保持公开默认）：
  --baseline-preflight  基线预检档位（透传 MCP 的 baselinePreflight，三值，逐字
                        对齐 src/stratix-gateway/mcp/tools/task.ts 的
                        BASELINE_PREFLIGHT_MODES）：
                        fast（MCP 公开缺省）只在临时基线 worktree 实跑快速档命令
                        （typecheck / eslint 类）；all 全部实跑（长套件场景显式选
                        它，修「已知稳定红」类任务的验收命令在基线上必然红时用）；
                        off 完全不跑（旧 false 语义）。
                        缺省不发送 → MCP 侧公开缺省 **fast** 生效。
                        三值之外本地零副作用拒派（argparse choices，退出码 2：
                        不 discover、不 driver_claim、不发 assign）。

定向门禁补强（仅 assign 生效；缺省不追加，保持公开默认）：
  --extra-verify-glob GLOB   可重复：每出现一次，就把 GLOB 原样追加进发给 MCP 的
                             verification_commands 尾部（顺序保持、不去重不改写）。
                             不传时不追加任何命令 —— 发给 MCP 的请求体与既有公开
                             默认行为逐字一致。
                             纪律一句话：**定向门禁必含改动域同层 __tests__ 契约文件**。
                             实证缺口（task_1797422322017_17，2026-12-16）：SPEC 定向
                             jest 只写了 src/app/services/cli-transport，漏掉同域既有
                             契约 src/app/__tests__/cli-transport-adapters.test.ts
                             （--attach 旧契约守卫），父会话全量 jest 才抓到 ——
                              显式把「改动域同层 __tests__ 契约」并进定向验收即可堵住。

附加可写仓（仅 assign 生效；缺省不发送，保持公开默认）：
  --extra-rw-path PATH   可重复：每出现一次，就把 PATH 按序追加进发给 MCP 的
                         workspace.extra_rw_paths（字符串数组，线上键名 snake_case 零映射）。
                         适用：任务要写任务工作区**之外**的那些仓 —— world 仓 / LPC
                         素材仓（例：--extra-rw-path /home/user/Work/stratix-world）。
                         沙箱给每条路径各开一个**可写**洞，worker 才能在里面
                         git switch -c / git commit（否则写 .git/refs 撞只读根 EROFS）；
                         术语与合同字段链路见 docs/UBIQUITOUS-LANGUAGE.md「附加可写仓」。
                         只放**仓根**：必须绝对路径（/ 开头）、禁 ".." 段、禁 ".git" 段、
                         禁 "/" 本身、禁落在 /proc·/dev 之下 —— 与派单面同一把尺
                         （sandbox-whitelist.ts 的 checkExtraWritablePath），
                         非法路径由 MCP 派单面零副作用拒收（不建单不派活）；
                         脚本不自行复制这套门禁 —— 权威裁决留在 MCP。
                         不传 ⇒ 请求体**不出现** extra_rw_paths 键（既有请求形状逐字不变）。

续 WIP 派单（仅 assign 生效；缺省不发送，保持公开默认）：
  --continue-from-task-id TASK_ID   给出**上一轮任务的任务号**：新任务从该任务**登记处**的
                         WIP 快照提交起（基点 = 那笔提交，分支名照常 stratix/<新任务号>）。
                         用途：续 WIP / 返修链免去「手抄上轮 WIP sha → 走 --base-ref」
                         那条**绕开登记处防伪造校验**的路（2026-12-21 晚 m21-R2 续跑收尾
                         只能手抄 sha：功能等价，但基点是调用方自报的，登记处的防伪造
                         校验形同虚设）。给了就把 trim 后的任务号原样透传给 MCP 的
                         continueFromTaskId；基点由**登记处**解析（只认登记处的 WIP 快照
                         提交）—— 登记处没有可续的 WIP（零改动 / 还没落终态 / 收尾提交是
                         worker 自己的提交 / 该提交在当前派单根不可达）⇒ MCP 侧零副作用
                         拒收并指路改用 --base-ref。
                         与 --base-ref **互斥**（基点只有一个说法）：同给 ⇒ 入口预检即拒
                         （退出码 2，零 MCP 调用）。二选一：要续接上一轮的 WIP 就只给
                         --continue-from-task-id（基点由登记处定）；要自己指定基点就只给
                         --base-ref。
                         给了 ⇒ 请求体里**不出现** workspace.base_ref 键（基点归登记处）；
                         不给 ⇒ 请求体里**不出现** continueFromTaskId 键（既有请求形状
                         逐字不变，零回归）。

G2 空白豁免（仅 assign 生效；缺省不发送，保持公开默认）：
  --whitespace-exempt-path PATH   可重复：每出现一次，就把 PATH 按序追加进发给
                          MCP 的 whitespaceExemptPaths（字符串数组，顶层键
                          camelCase 零映射）。
                          口径：**仅豁免交付门禁 G2 的内置空白检查
                          （git diff --check）** —— 真机捕获样例的合法尾随空白
                          撞上判罚时，命中条目的判罚行从判罚集合摘出并在 G2
                          审计留痕（audit.whitespaceCheck.exempted），其余路径
                          照旧判罚，红线零放宽。
                          条目是确定性路径前缀：文件路径逐字相等，或 `目录/`
                          前缀匹配该目录内全部判罚行；**条目禁冒号**（判罚行
                          定位是 `文件:行` 形状，含 ":" 的条目 MCP 零副作用
                          拒收）。
                          透传模式与 --extra-rw-path 同形：trim 后透传，
                          append 顺序即 argv 顺序，不本地判业务（前缀形态的
                          权威裁决留在 MCP）。
                          不传 ⇒ 请求体**不出现** whitespaceExemptPaths 键
                          （既有请求形状逐字不变）。
  空白豁免证据目录提示（@since task_1798315719212_72；判据扩宽 @since
                          task_1798317765372_3；仅 assign 生效；警告级）：判据 a：
                          验收命令含 `git diff --check` 词形，**或** MCP 内置空白检查
                          恒在（恒在按恒真处理）；判据 b：写范围条目（allowedPaths /
                          extra_rw_paths）或编组 brief 四段里出现证据型落点形态任一
                          （`reports/**/data` 目录、`reports/<任一层级>/` 目录、
                          `*.tsv` / `*.csv` 转储、`proc-tree` 捕获）∧ 判据 c：已给豁免
                          条目未前缀覆盖 ⇒ stderr 打一行提示 + 逐条「落点 → 建议
                          --whitespace-exempt-path <目录>/」（词形命中引用命令，否则
                          注明「含内置检查」触发原因）。**warn-and-continue**：exit 0、
                          不拦派单、不改写合同、不进差集；证据型落点零命中不打印（既有
                          派单输出零回归）；形态判不出 ⇒ 放行不猜（fail-open）。误报取舍
                          已裁决：warn-only 容忍噪声，不为降误报收窄判据。实证：
                          task_1798308370278_60 的 85 份 proc-tree / ps 转储撞 G2 空白
                          检查（其合同只写 reports/perf、验收链无 --check 词形 —— 旧判据
                          不触发，扩宽后才覆盖）。
  tsc dist 构建前置提示（@since task_1798319735414_9；仅 assign 生效；警告级）：
                          编译配置面提示（typecheck / jest / tsc 词形）触发时，其中
                          验收命令含 tsc / typecheck 词形的，在其输出后追加一条
                          stderr 提示：验收链用 npm run typecheck（自带
                          build:task-engine 前置与专用 tsconfig.typecheck.json）；
                          勿裸跑 npx tsc --noEmit —— 缺 dist 时包解析落到
                          packages/task-engine/src，越 app 侧 tsconfig rootDir
                          （TS6059，task_1798317732446_1），且本仓 tsconfig.json 的
                          rootDir+paths 组合裸跑必报 TS6059
                          （task_1798319598398_7）。jest-only 命中不追加；
                          **warn-and-continue**：exit 0、不拦派单、不改写合同；
                          无 tsc / typecheck 词形 ⇒ 不打印（既有派单输出零回归）。
  jest 削峰（@since task_1798589255167_17；仅 assign 生效；改写**发给 MCP 的验收
                          命令文本**这一层）：验收链里 jest 词形命令（npx jest /
                          直接 jest / npm test / npm run test）未带 --max-workers /
                          --maxWorkers 的，在发给 MCP 前注入 --max-workers=2（直接
                          jest 形态插在 jest 可执行名之后；npm test 形态经 `--` 透传
                          追加段尾）；已有的原样尊重、非 jest 词形零改动；注入发生
                          stderr 每条命令打一行（注入事实 + 值 + 注入后原文），不静默。
                          已带 --runInBand（jest 串行旗标，与 --maxWorkers 互斥，
                          task_1798621833094_88）的 ⇒ 不注入任何 workers 旗标。
                          本地预检段读的仍是原始命令（预检门禁 / 退出码零改动）。

预置目录登记（仅 assign 生效；缺省不发送，保持公开默认）：
  --preset-path PATH             可重复：每出现一次，就把 PATH 按序追加进发给
                          MCP 的 presetPaths（字符串数组，顶层键 camelCase
                          零映射）。
                          口径：预置目录是父会话在派出任务前预复制进任务
                          worktree 的运行时依赖（如 `.kling-home` 凭据目录）。
                          任务期间必然写动 ⇒ 登记后 MCP 自动把条目并入
                          allowedPaths（写动不算越界）；但「排除」语义永远赢
                          —— 交付枚举点把命中条目从交付 changes 剔除（G2 审计
                          留痕 presetPathExclusions），集成合并面把 merge 带入
                          的命中条目在落合并提交前从集成分支剔除（合并记录
                          留痕）：预置目录永不进交付物、永不进 master。
                          条目是 repo-relative 目录前缀；透传模式与
                          --whitespace-exempt-path 同形：trim 后透传，
                          append 顺序即 argv 顺序，不本地判业务（形态裁决
                          留在 MCP；非法条目随合同归一零副作用拒收）。
                          不传 ⇒ 请求体**不出现** presetPaths 键
                          （既有请求形状逐字不变）。

目标仓（仅 assign 生效；缺省不发送，保持公开默认）：
  --target-repo server|world|docs   这条单的 worktree 物化在哪**一份**仓（透传 MCP 的
                          workspace.target_repo，线上键名 snake_case 零映射）。
                          world = Stratix World 仓（拆仓规划的 UI / HUD / Electron /
                          画布份），前提是该实例（--instance）已在 projectRegistry
                          按 projectId 直登 world 检出（projectId = 实例 id 字面量）；
                          docs = 文档线（stratix **同仓**的长期分支 docs/product-atlas，
                          @since task_1798415991026_31）：worktree 从该分支 tip 拉起
                          stratix/task_<id>（物化位置与 world 同机制，在仓 .git/worktrees/
                          注册），没给 --base-ref 时脚本缺省发 origin/docs/product-atlas
                          （与 origin/master 同宽：推上远端才算并回；本地分支领先时照旧
                          打基线漂移警告），交付并回 docs/product-atlas 而不是 master；
                          受理面按拆仓归属清单（scripts/repo-split/manifest.json）
                          交叉校验写范围，归属冲突即零副作用拒收（报错含仓归属与
                          改派建议）；docs 单的判据是否定式 —— 清单列到的路径全是代码面，
                          一条不受理，清单外的文档面（docs/** 等）放行；清单判不了
                          （缺文件 / 坏 JSON）⇒ 放行留痕。
                          显式给出（server / world / docs 都算）⇒ --instance 会随 assign
                          透传（MCP schema 顶层 instance：守门要求承接角色归属该副本，
                          world 派单根按 projectId 直登命中登记检出；docs 派单根 = 主仓
                          —— linked worktree 共用 .git，docs/product-atlas 引用直接可达）；
                          不传 ⇒ 请求体不出现 target_repo 键、instance 键也不发
                          （缺省 server 语义，既有请求形状逐字不变，零回归）。

基线与合并指引（m12 · task_179788224957_17）：
  派单合同不再要求 worker 执行 git merge / fetch —— 沙箱内任务工作区的 .git 对共享
  检出只读，merge 物理不可达（实证 task_1797881328461_13：fetch / ORIG_HEAD.lock
  全拒，worker 白烧两轮）。worker 侧只做如实记录：merge-base、behind/ahead、
  重叠面论证（零重叠或论证充分即交付）；基线落后由父会话 union 合并兜底 ——
  预期路径，不是 worker 的失败。标准文案见 WORKER_MERGE_STEP_GUIDANCE；
  基线漂移警告族文案同步指路（只提醒派单方钉基点，不要求 worker merge）。

真源版本自查（仅 assign 生效；本单 task_1797622832672_7 · mission_1797619143755_5 R2）：
  assign 起手（driver_claim 之后、发 assign 请求之前）对照 origin/master 自查
  入口真源检出的版本：dispatch 的执行真相在**部署检出**（薄包装
  scripts/stratix-dispatch-wrapper.py 缺省真源 = 自动驾驶检出里的
  scripts/stratix-dispatch.py，detached HEAD，发版时才切提交）—— 发版滞后于
  master 时入口**静默**用旧行为。实证事故（2026-12-19）：R2=task_1797618561065_7
  派单时部署检出停在 5b4a1b40，当天刚合并的「缺省发送 timeout_ms=1800000」
  不在入口 ⇒ timeout_ms 未发 ⇒ MCP 侧 600000 缺省生效 ⇒ wall 600s 把一条
  真实任务杀掉（靠 stratix_task_cancel 止损）。
    - git -C <真源目录> rev-parse 取 HEAD；git fetch origin master（超时 10s）
      后取 origin/master；fetch 失败（无网络 / 无 remote / 超时）⇒ 降级用本地
      已有的 origin/master ref 只读比对，不抛错；
    - 两者都能取到且不一致 ⇒ stdout 显式多行警示（真源路径、两 commit 短 sha、
      「发版滞后：入口行为可能旧于 master，受影响缺省（如 timeout_ms=1800000）
      可能未生效」）；警示为**非阻断**，派单照常继续；
    - 任一步取不到（非 git 目录、裸文件部署等）⇒ 静默跳过自查，零输出；
    - HEAD == origin/master（含同一 commit）⇒ 零新增输出行。
  只对 assign 子命令生效：status / result 的行为与输出逐字不变。
  测试覆盖旗标：STRATIX_DISPATCH_SOURCE_VERSION_REPO（测试钉子用，生产不设）。
  语义收紧（R2 · task_1797622832672_7）：旗标值先 os.path.abspath() 归一，再要求
  `git rev-parse --show-toplevel` 的结果 == 归一后的旗标目录本身（即旗标目录必须是
  检出根）。指向检出内的子目录 / 非 git 目录 / 命令失败 / 目录缺失 ⇒ 一律返回
  None（静默跳过），**不回退缺省探测** —— 否则临时目录落在宿主仓内时 git 向上走查
  会摸到外层仓 HEAD，自查假阳性（R1 父验 traceback 实证：fixture 落在 workspace 仓
  子目录 ⇒ 应返 None 却返回外层仓路径）。没设旗标 ⇒ 缺省查本文件（__file__）所在
  目录：真源脚本本就住在检出内（<检出>/scripts → toplevel=检出根），walk-up 语义
  保持。全程只读（rev-parse / fetch），不改真源检出状态。

写范围缺省（仅 assign 生效）：
  --allowed-path 每给一条，脚本额外派生一条「同目录树 __tests__」缺省白名单并入合同
  （显式条目保持原样、顺序不变；派生条目在回显里标注 derived）：
    - 目录条目 D：取 D 最后一段替换为 __tests__（src/app/services → src/app/__tests__）；
    - 文件条目 F：先取 parent 目录，再同规则
      （src/app/services/cli-transport.ts → src/app/__tests__）；
    - 任一段已是 __tests__ 的条目不派生；派生结果与既有条目、彼此之间去重。
  动机：实证回放（task_1797038240485_19）里交付把测试放在 src/app/__tests__/，
  而 allowed_paths 只列了 src/stratix-gateway/service/__tests__ ——
  门禁判 write_scope_violation，好交付被冤杀。
  **只补白名单**：forbidden 判定与门禁的拒绝语义一律不动。

写范围自洽预检（仅 assign 生效）：
  显式与派生条目合并后先做自洽检查：任一 allowed 条目**等于**某条 forbidden 条目，
  或**落在**其路径段前缀之下（src/a/b 压住 src/a/b/c，但不压住 src/a/bc）⇒
  本地直接拒派（退出码 2，零副作用：不 discover、不 driver_claim、不发 MCP 请求），
  报错文案点名「哪一条 allowed 被哪一条 forbidden 压住」。
  动机：2026-12-09 事故（task_1796762516479_22）里合同同时把
  src/stratix-gateway/service/__tests__/character-survives-entity-replace.test.ts
  列进 allowed、把前缀 src/stratix-gateway/service 列进 forbidden ——
  门禁 forbidden 优先 ⇒ worker 怎么写都越界。
  本地先拦一层是与 MCP 层（src/stratix-gateway/mcp/tools/task.ts）同一口径的兜底：
  两处的判定规则与点名文案负有**同步义务**（改一处必须同步另一处）。
  门禁的 forbidden 优先语义不改 —— 本单只拦「注定越界」的合同。

派单前写范围预检 A / B（仅 assign 生效；本单 task_1797205777337_35）：
  预检 A（引用覆盖）：合同文本（prompt / SPEC / 编组任务 brief 的 requirements 与
  constraints）里被「删除 / 移除 / 重命名 / 改名 …」点名的**标识符**，在 base_ref 的
  **只读导出树**（git grep <sha>，不建工作区、不 checkout）上的全部**代码引用文件**，
  必须落在 allowedPaths（显式 + 派生 __tests__）之内；否则派单前拒派（退出码 2），
  逐条点名「哪个标识符、哪几个引用文件没被覆盖」。
  动机：2026-12-08 事故（task_1796730398081_15）里合同点名删 toggle-demo-session
  宿主动作且「不留死代码」，写范围漏了登记处 src/hud/screens/main-screen.ts ——
  worker 读源码后发现「不越界」做不到。
  预检 B（constraints 覆盖）：编组任务 brief.constraints 与合同文本的 **allowed 段**
  里可解析的仓库路径条目（含「X/**」「<目录> 下 X 相关测试」「两者 __tests__」等写法
  里能落到具体路径的部分），凡不在合同 allowedPaths（含派生集合）之内 ⇒ 派单前拒派
  （退出码 2），逐条点名漏了哪条。
  动机：2026-12-14 两起事故 —— task_1797202187842_18（SPEC 文字允许「src/hud 下
  onboarding 相关测试」，合同只有派生的 src/hud/components/__tests__）与
  task_1797202141806_16（R2 重派漏列 src/app/services/__tests__）—— 两次都让好交付
  被 G2 判 write_scope_violation 而作废。
  预检 B 的 token 提取先做**三类分型**（本单 mission_1797464289135_53）：
  ① 显式写域指令（照做会写盘：写进 / 落盘到 / 保存为 / 输出到 …）⇒ 仍作授权性
  提及参与拦截；② 禁止段（禁改 / 不得写 / 不许动 …）⇒ 本就不该要求入 allowedPaths，
  不作授权性提及；③ 说明示例（语义示例 / 对比向量 / 行号与代码位置引用 …）⇒
  说明文字不是授权，不作授权性提及。真实误报：mission_1797461042900_42 的 SPEC
  说明段用了「某目录加双星折叠为该目录」的折叠语义示例，出现的字面形被预检 B
  当成 allowed 段授权整单拒派。分型判不准时 fail-open（放行 + 警告），
  保持「识别不了 ⇒ 不拦」口径不变。
  两个预检的共同口径：**识别不出 ⇒ 放行 + 打警告**（fail-open 于解析）；
  **识别得出且确实越界 ⇒ 拒派**（fail-closed 于可识别违规）；绝不静默。
  预检 A 挂在本地校验入口（discover 之前，零 MCP 调用）；预检 B 挂在 --mission-id
  预检段（只读 mission_status + 纯函数判定，在 driver_claim 之前）—— 两处都不建单不派活。

等待语义（assign 与 result 复用同一个 wait_until_terminal 实现）：
  --wait           先用 stratix_task_wait 循环等待任务进入终态，拿到终态后
                   再调用 stratix_task_result 打印真实结果。
  --wait-timeout   总等待秒数上限；单次 MCP wait 始终不超过 60000ms。
  不带 --wait 的 result 保持旧行为：立即读取一次并打印结果。

  退出码：
  0   成功（result --wait 走到 completed 终态）
  1   等待总超时（stdout 输出 {"timed_out": true, ...}）、终态 failed/cancelled
      （仍打印真实结果）、任务不存在或 MCP 调用报错（错误如实输出，不吞错）

验收命令 cwd 合同（仅 assign 生效；本单 task_1797443908028_9）：
  verification_commands 一律从任务 worktree 的**仓根**执行（交付门禁 G2 的真实执行点）。
  SPEC 里的验收命令若写成缺 `scripts/` 前缀的相对路径（如 `python3 tests/test_x.py`，
  而真身在 `scripts/tests/test_x.py`），worker 在 worktree 仓根按该命令自验必然失败 ——
  2026-12-16 事故（task_1797439388320_5）里好交付因此被判 failed、编组单被 cancelled。
  派单前做一次**启发式探测**：只认 `.py` 相对路径 token，且仅当「仓根下不存在、
  而已知测试目录之一（scripts/tests/ / scripts/__tests__/ / tests/）加文件名后存在」
  才点名修正建议。这是启发式：判不出/判不准都不拦派单 —— **警告放行**
  （warn-and-continue，与预检 A/B 的「识别不出 ⇒ 放行」口径一致），exit 0 照常派单；
  不做 fail-closed，因为识别规则误伤合法的仓根自足路径与新仓布局的代价高于漏报。
  探测结果只进 stderr 警告，不进合同、不改写验收命令。

验收命令输出副作用预检（仅 assign 生效；本单 task_1797515427097_81）：
  验收命令**自己**往仓里写文件，同样撞写范围审计 —— 实证 task_1797504576321_19：
  worker 跑 `scripts/check-python-selftests.mjs`，脚本自身往仓内
  `reports/release-acceptance/` 落了 10 份取证文件；合同 allowed_paths 未含该根 ⇒
  write_scope_violation ⇒ 任务 failed、编组 mission_1797503725679_13 连坐 cancelled。
  既有预检 A / B 只看 brief 的交付路径，看不见验收命令自己的落点（fail-open 盲区）。
  派单前按**分型**判（与 MCP 侧 verification-output-scope.ts 逐字同源）：
    B 显式输出路径：命令用 --out / --json 把仓内路径写死成输出、且不在 allowed_paths 内
      ⇒ **零副作用拒派**（落点写在命令文本里 ⇒ 判得了，不建单不派活）；
    A 缺省报告根：命令触发的已知检查脚本，其仓内报告输出根不在 allowed_paths 内
      ⇒ **警告放行**（脚本落点随环境变量与参数变，判不准它会不会真写进仓）；
      识别不出已知脚本 ⇒ 零命中（放行，不误伤既有合同）。
  判定是纯函数（不 IO、不建单、不占 driver），位置在本地校验入口
  （discover / driver_claim 之前）⇒ 拒派路径零副作用。

宿主 CLI 预检（预检 C；仅 assign 生效；本单 task_1798556009947_15）：
  assign 且将创建任务工作区时判宿主 stratix 可解析性：shutil.which('stratix')
  解析不出 ⇒ 业务拒绝（退出码 2，零副作用：不 discover、不 driver_claim、
  不建单不派活）。why：d77bab40（restore S4 CLI publish packaging）起 gateway
  对带工作区的 spawn 注入 <stratix-worker-bootstrap> 版本门
  （src/stratix-gateway/service/task-execution.ts 的 workerPromptWithVersionGate
  —— 有 workspacePath 才注入），worker 开工第一步必须跑
  `stratix version --json`，退出码非 0 即停止后续动作；宿主解析不出 stratix
  ⇒ worker 领单第一步就死（实证 2026-12-29 晚：task_1798554761904_3 /
  task_1798554803542_6 各 ~78 秒零交付失败 —— ~/.npm-global/bin 空、主检出
  node_modules/.bin 无 stratix）。环境缺口要在派单侧 fail-fast，别等 worker
  领任务跑起来才发现。与预检 A / B 的「识别不出 ⇒ 放行」相反，这道闸
  fail-closed：which 找不到就是找不到，派出去必死无疑。
  报错文案给可操作修复提示二选一：
    ① 补 shim（~/.local/bin/stratix → `exec node <仓>/bin/stratix.js "$@"`）；
    ② 或在 stratix 主检出里 npm link。
  判据只看 PATH 解析（shutil.which），不探 shim 内容、不试运行、不触网。
  --skip-host-cli-precheck 显式跳过（供未来非 CLI worker 形态；缺省不跳过，
  跳过时 stderr 留痕一行，不静默）。纯本地预检开关，不透传 MCP。
  注：src/ 注入面的根治（例如注入仓内绝对路径调用）另立单，不在本单范围。

仓落点预检（仅 assign 生效；本单 task_1798586015494_5）：
  --target-repo world 的单：合同的生效写范围（显式 allowed-path + 派生 __tests__ +
  自评缺省）逐条对照实例登记的检出根探测（stratix_project_list 只读按 project_id
  直查 --instance 原值；未命中走**显式**迁移映射回落，不做前缀通配）：
  **全部**不存在 ⇒ 派单前拒绝（退出码 2，一行死因点名「这些路径在该实例的仓里
  不存在，是否派错实例/仓」；零写副作用 —— 挂点在 discover 之后、driver_claim 之前，
  拒派不占 driver、不建单不派活）；部分存在 ⇒ 放行 + stderr 一行 warning
  （fail-open 不拦）；检出根解析不出（读口失败 / 未登记 / 非活跃 / 缺
  checkout_path / 路径在盘上不存在）⇒ 整段跳过（fail-open，不新增派单失败面）。
  前缀条目（尾缀 /** / 裸目录）探其根段；条目非法（绝对路径 / . .. 段 / .git）
  不计入探测（裁决权在 MCP 路径合法性校验）。docs / server 单与本预检无关
  （docs 派单根 = 主仓；缺省 server 语义不变）。--skip-checkout-scope-precheck
  显式跳过（stderr 留痕，纯本地开关，不透传 MCP）。

STRATIX_MCP_URL 优先参与探测；具备 result/driver/wait 新工具的服务优先于旧服务。
"""
import argparse
import functools
import json
import os
import re
import shutil
import subprocess
import sys
import time
import unicodedata
import urllib.request

MCP_PORTS = (7724, 7524, 7624, 7525, 7625)
NEW_TOOLS = {"stratix_task_result", "stratix_driver_status", "stratix_task_wait"}
TERMINAL_STATUSES = {"completed", "failed", "cancelled"}
MAX_WAIT_TIMEOUT_MS = 60000
# 预算参数上限（与 MCP 侧 task.ts 的 MAX_TASK_IDLE_TIMEOUT_MS / MAX_TASK_OUTPUT_EVENTS 对齐）。
MAX_IDLE_TIMEOUT_MS = 3_600_000
MAX_PROVISION_TIMEOUT_MS = 3_600_000
MAX_OUTPUT_EVENTS = 1_000_000
# assign 缺省超时（task_1797616350988_28）：脚本缺省发送 timeout_ms=1800000，不再
# 「缺省不发送」—— MCP 侧缺省 600000，真实任务大概率撞线被 SIGTERM 误杀（今日两单
# 实证：task_1797614876281_11 跑满 600s 被杀 / task_1797615687484_18 排队时取消避险）。
# 显式 --timeout-ms 仍原样透传（用户值赢）；1800000 与 MCP 侧 schema 建议值同一口径。
DEFAULT_ASSIGN_TIMEOUT_MS = 1_800_000
# 目标标题的码点上限（与 MCP 侧 task.ts 的 MAX_TASK_TITLE_LEN 对齐）。
MAX_TITLE_CODE_POINTS = 80
# 编组任务 id 的码点上限（脚本侧本地门禁；MCP 侧另有 mission_not_found 存在性校验）。
MAX_MISSION_ID_CODE_POINTS = 128
# 改道策略词表（与 MCP 侧 task.ts 的 REROUTE_POLICIES 逐字对齐）：
#   allow_reroute = 显式授权改道（落到别的空闲角色）
#   queue         = 忙则排队不落别的角色
#   reject        = 忙则显式报错拒绝（MCP 侧**缺省** —— 缺省拒收）
REROUTE_POLICIES = ("allow_reroute", "queue", "reject")
# 基线预检档位词表（mission_1798151338933_9；与 MCP 侧 task.ts 的
# BASELINE_PREFLIGHT_MODES 逐字对齐）：
#   fast = 只在临时基线 worktree 实跑快速档命令（typecheck / eslint 类，
#          jest / npm test 等长套件跳过）—— MCP 侧**缺省**档位；
#   all  = 全部实跑（旧 true 语义，长套件场景显式选它）；
#   off  = 完全不跑（旧 false 语义）。
# 旗标 choices 直接吃这份词表：三值之外 argparse 本地拒派（退出码 2，零副作用），
# 权威枚举校验仍在 MCP 侧 optionalEnum。
BASELINE_PREFLIGHT_MODES = ("fast", "all", "off")
# jest 削峰注入值（task_1798589255167_17 · mission_1798589236956_27）：派单验收链里 jest 词形
# 命令（npx jest / 直接 jest / npm test / npm run test）**未带** --max-workers / --maxWorkers
# 时，发给 MCP 前注入 `--max-workers=<本值>`（一处可调）。背景 reports/perf/baseline-report.md
# 候选 #3：验收链跑 jest 时两个 jest-worker 各占 1325 / 1502MB、合计 CPU 306%，autopilot
# 单元 cgroup peak 3.9G（上限 high=5G）；自动驾驶并行 3-4 车道同时跑全量 jest 会撞顶被
# OOM 杀。已有 --max-workers / --maxWorkers 的原样尊重；注入发生 stderr 留痕（不静默）。
# 已带 --runInBand（jest 串行旗标）的**不注入**任何 workers 旗标：jest 29.7 实测两者
# 互斥（jest-cli build/args.js check()：同时给出 ⇒ "Both --runInBand and --maxWorkers
# were specified, only one is allowed."，jest 未启动即退出）—— task_1798621833094_88。
JEST_MAX_WORKERS_INJECT = "2"
_id = [100]


def find_reroute_authorization_conflict(
        allow_reroute: bool | None,
        reroute_policy: str | None) -> str | None:
    """改道授权矛盾检查（与 MCP 侧 resolveReroutePolicy 同一口径）—— 返回冲突说明或 None。

    why 入口就拒：矛盾的两个键只有一种组合（allow_reroute=true 与 reroute_policy ∈
    {reject, queue}）—— MCP 侧会抛 reroute_authorization_conflict 零副作用拒收；入口
    提前拒（退出码 2，不 discover、不 driver_claim、不发 assign）省掉一整轮网络往返，
    且错误文本与 MCP 侧同源可对账。

    判据与 MCP 侧同一条式子：`(explicit === 'allow_reroute') !== allow` ——
      · --allow-reroute（true）与 --reroute-policy allow_reroute 同给 ⇒ 不矛盾
        （两边说的都是「许改道」）；
      · --allow-reroute（true）与 --reroute-policy reject / queue 同给 ⇒ 矛盾
        （一边许改道、一边不许）；
      · 只给一个 ⇒ 不矛盾（没给的那一半按缺省口径，不参与冲突判定）。

    脚本侧给不出 allow_reroute=false（store_true，只在 true 时发送），故本函数只需覆盖
    allow_reroute ∈ {None, True} —— false 那一档 MCP 侧仍然独立处理。
    """
    if allow_reroute is not True or reroute_policy is None:
        return None
    if (reroute_policy == "allow_reroute") != allow_reroute:
        return (f"参数 allow_reroute={str(allow_reroute).lower()} 与 "
                f"reroute_policy={reroute_policy} 互相矛盾 —— 本次不派单")
    return None


def candidates() -> list[str]:
    urls = [os.environ.get("STRATIX_MCP_URL")] + [
        f"http://127.0.0.1:{port}/mcp" for port in MCP_PORTS
    ]
    return list(dict.fromkeys(url for url in urls if url))


def budget_int(value: str) -> int:
    """把命令行预算参数解析成整数：非整数在这里就拒收（零副作用，退出码 2）。

    用严格十进制字面量判定（不借用 int() 的宽松解析：int() 还会接受 "1_0"、
    "١٢" 这类下划线/unicode 数字，那不是调用方写下的十进制整数）。
    """
    text = str(value).strip()
    if not re.fullmatch(r"[+-]?[0-9]+", text):
        raise argparse.ArgumentTypeError(f"必须是整数（收到 {value!r}）")
    return int(text)


def title_text(value: str) -> str:
    """把 --title 校验成一句可透传的标题：trim 后非空、单行、不超 80 码点。

    与 budget_int 同一口径 —— **派单前直接拒收**（argparse 退出码 2，零副作用：
    不 discover、不 driver_claim、不建单不派活）。

    口径与 MCP 侧 task.ts 的 optionalTitle 一致：
      - 空值判 **trim 后**（空标题与没给标题是两回事，后者合法）；
      - 换行判 **原值**（尾随换行 trim 后看不见，但仍说明调用方没把标题当一行写）；
      - 长度判 **trim 后**的 Unicode 码点数（Python 的 str.len 就是码点数，
        不是 UTF-16 单元 —— 80 个 emoji 是 80 个码点）。
    返回 trim 后的标题，调用方原样透传，脚本不替 MCP 做业务裁决。
    """
    raw = str(value)
    trimmed = raw.strip()
    if not trimmed:
        raise argparse.ArgumentTypeError(
            "不能为空（--title 要么不给，要么给一句非空标题）")
    if "\r" in raw or "\n" in raw:
        raise argparse.ArgumentTypeError(
            "不能含换行（--title 是一行短标题；展开的内容请写进 prompt 正文）")
    if len(trimmed) > MAX_TITLE_CODE_POINTS:
        raise argparse.ArgumentTypeError(
            f"不能超过 {MAX_TITLE_CODE_POINTS} 码点（收到 {len(trimmed)} 码点）")
    return trimmed


def mission_id_text(value: str) -> str:
    """把 --mission-id 校验成一条可透传的编组任务 id：trim 后非空、单行、不超 128 码点。

    与 title_text 同一口径 —— **派单前直接拒收**（argparse 退出码 2，零副作用：
    不 discover、不 driver_claim、不建单不派活）。

    口径逐条对应 title_text：
      - 空值判 **trim 后**（空 id 与没给 id 是两回事，后者合法）；
      - 换行判 **原值**（尾随换行 trim 后看不见，但仍说明调用方没把 id 当一行写）；
      - 长度判 **trim 后**的 Unicode 码点数（Python 的 str.len 就是码点数，
        不是 UTF-16 单元 —— 128 个 emoji 是 128 个码点）。
    返回 trim 后的 id，调用方原样透传，脚本不替 MCP 判断这个 id 存不存在
    （存在性由 MCP 侧的 mission_not_found 门禁裁决）。
    """
    raw = str(value)
    trimmed = raw.strip()
    if not trimmed:
        raise argparse.ArgumentTypeError(
            "不能为空（--mission-id 要么不给，要么给一条非空编组任务 id）")
    if "\r" in raw or "\n" in raw:
        raise argparse.ArgumentTypeError(
            "不能含换行（--mission-id 是一行 id；展开的内容请写进 prompt 正文）")
    if len(trimmed) > MAX_MISSION_ID_CODE_POINTS:
        raise argparse.ArgumentTypeError(
            f"不能超过 {MAX_MISSION_ID_CODE_POINTS} 码点（收到 {len(trimmed)} 码点）")
    return trimmed


def continue_task_id_text(value: str) -> str:
    """把 --continue-from-task-id 校验成一条可透传的续 WIP 源任务号：trim 后非空。

    与 title_text / mission_id_text 同一口径 —— **派单前直接拒收**（argparse 退出码 2，
    零副作用：不 discover、不 driver_claim、不建单不派活）。

    口径逐条对应 MCP 侧 task.ts 的 readContinueFromTaskId：
      - 空值判 **trim 后**（空串与没给是两回事：没给 = 普通派单；空串 = 一次失手，
        按缺省处理会让这条单悄悄按普通派发派出去，落点与调用方以为的不一样）；
      - 长度 / 字符集不在入口设限（源任务号存不存在、是不是任务号，登记处裁决，
        脚本不猜、不代答）。

    返回 trim 后的任务号，调用方原样透传，脚本不替 MCP 做业务裁决。
    """
    raw = str(value)
    trimmed = raw.strip()
    if not trimmed:
        raise argparse.ArgumentTypeError(
            "不能为空（--continue-from-task-id 要么不给，要么给一条非空任务号）")
    return trimmed


def preset_path_text(value: str) -> str:
    """把 --preset-path 校验成一条可透传的预置目录登记条目。

    透传模式与 --whitespace-exempt-path 同形：trim 后透传，不本地判业务
    （repo-relative 目录前缀的形态裁决留在 MCP —— 合同归一禁绝对路径、..、
    反斜杠和 .git，非法条目零副作用拒收）。入口只设一条门禁（argparse
    退出码 2，零副作用）：trim 后非空（与 MCP 侧 optionalStringArray
    同口径：空串条目当场拒收）。
    """
    trimmed = str(value).strip()
    if not trimmed:
        raise argparse.ArgumentTypeError(
            "不能为空（--preset-path 要么不给，要么给一条非空目录前缀）")
    return trimmed


def side_effect_exempt_path_text(value: str) -> str:
    """把 --side-effect-exempt-path 校验成一条可透传的副产物豁免登记条目。

    与 --preset-path 同形（透传模式）：trim 后透传，不本地判业务
    （确定性路径前缀的形态裁决留在 MCP —— 合同归一禁绝对路径、..、
    反斜杠和 .git，非法条目零副作用拒收）。入口只设一条门禁（argparse
    退出码 2，零副作用）：trim 后非空（与 MCP 侧 optionalStringArray
    同口径：空串条目当场拒收）。
    """
    trimmed = value.strip()
    if not trimmed:
        raise argparse.ArgumentTypeError(
            "不能为空（--side-effect-exempt-path 要么不给，要么给一条非空路径）")
    return trimmed


def workspace_exclude_path_text(value: str) -> str:
    """把 --workspace-exclude-path 校验成一条可透传的环境产物排除追加条目。

    透传模式与 --preset-path 同形：trim 后透传，不本地判业务
    （worktree 内相对路径的形态裁决留在 MCP —— 合同解析禁绝对路径、..、
    反斜杠和 .git 段，非法条目零副作用拒收）。入口只设一条门禁（argparse
    退出码 2，零副作用）：trim 后非空（与 MCP 侧 optionalStringArray
    同口径：空串条目当场拒收）。
    """
    trimmed = str(value).strip()
    if not trimmed:
        raise argparse.ArgumentTypeError(
            "不能为空（--workspace-exclude-path 要么不给，要么给一条非空相对路径）")
    return trimmed


def whitespace_exempt_path_text(value: str) -> str:
    """把 --whitespace-exempt-path 校验成一条可透传的 G2 空白豁免路径前缀。

    透传模式与 --extra-rw-path 同形：trim 后透传，不本地判业务（文件路径
    逐字相等 / `目录/` 前缀匹配的形态裁决留在 MCP）。入口只设两条门禁
    （argparse 退出码 2，零副作用：不 discover、不 driver_claim、不建单不派活）：
      - trim 后非空（与 MCP 侧 optionalStringArray 同口径：空串条目当场拒收）；
      - 条目禁冒号（与 MCP 侧 task.ts 同一把尺：判罚行定位是 `文件:行` 形状，
        含 ":" 的条目在交付面无法判定 —— 与其进合同静默失效不如当场拒收）。
    """
    trimmed = str(value).strip()
    if not trimmed:
        raise argparse.ArgumentTypeError(
            "不能为空（--whitespace-exempt-path 要么不给，要么给一条非空路径前缀）")
    if ":" in trimmed:
        raise argparse.ArgumentTypeError(
            "不能包含 \":\"（G2 空白豁免条目是确定性路径前缀 —— 文件路径逐字相等，"
            "或 `目录/` 前缀匹配；判罚行定位是 `文件:行` 形状，含冒号的条目会被 "
            "MCP 零副作用拒收）")
    return trimmed


# review_override 复核证据（task_1798569526236_40 · R2）：--review-evidence 的 JSON 对象形状。
# 与 MCP 侧 readReviewOverride（orchestration.ts）同一把尺：三字段 trim 后非空、各 ≤500 码点、
# 不许表外键 —— 形状不对在 argparse 退出码 2（零副作用：不 discover、不发 MCP 请求）。
MAX_REVIEW_EVIDENCE_CODE_POINTS = 500
REVIEW_EVIDENCE_FIELDS = ("reviewer", "sampled_scope", "reason")


def review_evidence_text(value: str) -> dict:
    """把 --review-evidence 校验成可透传的复核证据对象（与 MCP 侧同尺）。

    口径与 MCP 侧 orchestration.ts 的 readReviewOverride 一致：
      - 必须是 JSON 对象（不是数组 / 标量）；
      - 只认 reviewer / sampled_scope / reason 三个键（表外键拒收 —— 不静默丢数据）；
      - 三字段都必须是字符串且 trim 后非空；
      - 长度判 trim 后的 Unicode 码点数（Python 的 str.len 就是码点数）。
    返回 trim 后的字典，调用方原样透传（脚本不替 MCP 做业务裁决）。
    """
    try:
        parsed = json.loads(value)
    except ValueError as error:
        raise argparse.ArgumentTypeError(
            f"必须是 JSON 对象（解析失败：{error}）") from error
    if not isinstance(parsed, dict):
        raise argparse.ArgumentTypeError(
            "必须是 JSON 对象（{...}），收到 " + type(parsed).__name__)
    unknown_keys = [key for key in parsed if key not in REVIEW_EVIDENCE_FIELDS]
    if unknown_keys:
        raise argparse.ArgumentTypeError(
            "带表外键：" + "、".join(unknown_keys)
            + "（只认 reviewer / sampled_scope / reason）")
    evidence: dict = {}
    for field in REVIEW_EVIDENCE_FIELDS:
        raw = parsed.get(field)
        if not isinstance(raw, str) or not raw.strip():
            raise argparse.ArgumentTypeError(
                f".{field} 缺失或为空（trim 后必须非空）")
        text = raw.strip()
        if len(text) > MAX_REVIEW_EVIDENCE_CODE_POINTS:
            raise argparse.ArgumentTypeError(
                f".{field} 超过 {MAX_REVIEW_EVIDENCE_CODE_POINTS} 码点"
                f"（收到 {len(text)} 码点）")
        evidence[field] = text
    return evidence


# 写范围缺省：派单合同里为每个 allowed-path 自动补「被测源码同目录树的 __tests__」。
# 实证回放（task_1797038240485_19，dsh 通道）：交付完整、自验全绿，测试放在
# src/app/__tests__/cli-transport-output-events-p0.test.ts（被测源码在
# src/app/services/ 下），但 SPEC 的 allowed_paths 只列了
# src/stratix-gateway/service/__tests__ —— 门禁判 write_scope_violation，
# 好交付差点被冤杀。这里只补**缺省白名单**；forbidden 判定与门禁拒绝语义一律不动。
TEST_SCOPE_DIR_NAME = "__tests__"

# 自评目录缺省放行（@since task_1797477898078_3）：worker 的自评按仓内惯例落
# docs/rubric/agent_*.md，而那份自评是**交付证据链**的一环（父会话复核时读它，
# 见 docs/MISSION-GOVERNANCE.md「父会话复核」段）。合同没显式列 docs/rubric 时，
# 缺省补一条 docs/rubric/** —— 让「守惯例写自评」不再被写范围判越界。
# 边界：只补**缺省白名单**。forbidden 压住自评目录时不补（forbidden 压制优先）；
# 显式列过（含更宽的父目录）时不重复补（幂等）。forbidden / 门禁拒绝语义一律不动。
RUBRIC_SELF_EVAL_DIR = "docs/rubric"
RUBRIC_SELF_EVAL_SCOPE = "docs/rubric/**"


def _normalize_scope_entry(entry) -> str:
    """把一条 allowed-path 条目折成可比对的形态（去首尾空白、去尾部斜杠）。"""
    return str(entry).strip().rstrip("/")


def _strip_trailing_glob(entry: str) -> str | None:
    """认写范围条目的**尾缀 glob**（@since task_1797464265460_23）。

    口径与 MCP 侧 deliverable-intent.ts 的 stripTrailingGlob **逐字对齐**：
      - 裸 `**` 折成空串 = 仓根全仓；
      - 以 `/**` 结尾折成去尾缀的裸目录前缀（`reports/**` → `reports`）；
      - 紧跟双星（无斜杠）同样折叠（`reports**` → `reports`，两种尾缀形态同效）；
      - 其余（不带尾缀双星）返回 None = 按字面比对。
    why 只折尾缀：glob 是写范围合同（授权面）的写法；不做完整 glob 引擎，
    其余通配（单星、中间双星、星号点扩展名）保持字面 —— 宁少支持、不静默错配。
    """
    if entry == "**":
        return ""
    if entry.endswith("/**"):
        return entry[:-3]
    if entry.endswith("**"):
        base = entry[:-2]
        return base[:-1] if base.endswith("/") else base
    return None


def _path_covers(prefix: str, candidate: str) -> bool:
    """路径段前缀覆盖判定（含尾缀 glob 折叠），与 MCP 侧 isPathPrefix 同口径。

    prefix 以尾缀双星结尾 ⇒ 折叠后的裸目录前缀递归覆盖（裸 `**` = 仓根，覆盖
    一切非空 candidate）；其余通配保持字面（含 `*` 的字面前缀覆盖不到真实路径）。
    why 按**路径段**比：`src/a/b` 压住 `src/a/b/c` 但不压住 `src/a/bc`。
    只折 prefix 不折 candidate：合同条目才允许 glob，交付路径是具体文件。
    """
    base = _strip_trailing_glob(prefix)
    if base is None:
        return candidate == prefix or candidate.startswith(prefix + "/")
    if base == "":
        return candidate != ""
    return candidate == base or candidate.startswith(base + "/")


def _looks_like_file_entry(segment: str) -> bool:
    """末段看起来是文件名（有扩展名）还是目录名。

    判定口径：末段含 '.' 且点前后都非空 ⇒ 文件（cli-transport.ts）；
    '.storybook' / '.gitignore' 这类点开头或点结尾的段一律当目录名 ——
    目录名带点在本仓是常态，误判成文件只会少派生一条白名单，不会越权。
    """
    name, dot, extension = segment.rpartition(".")
    return bool(dot) and bool(name) and bool(extension)


def _derive_test_scope_path(entry) -> str | None:
    """把一条 allowed-path 条目折成它的缺省 __tests__ 目录（折不出返回 None）。

    规则（SPEC 钉死，示例逐字对齐）：
      - 目录条目 D：取 D 最后一段替换为 __tests__
        （src/app/services → src/app/__tests__）；
      - 文件条目 F：先取 parent 目录，再同规则
        （src/app/services/cli-transport.ts → src/app/__tests__）；
      - 任一段已是 __tests__ 的条目不派生（避免 __tests__/__tests__）；
      - 非法路径（空、绝对路径、含 . / .. 段）不派生 ——
        这类条目本来就该被 MCP 侧合同校验拒收，脚本不替它编造白名单。
    """
    normalized = _normalize_scope_entry(entry)
    if not normalized or normalized.startswith("/") or normalized.startswith("~"):
        return None
    segments = [segment for segment in normalized.split("/") if segment]
    if not segments or any(segment in (".", "..") for segment in segments):
        return None
    if TEST_SCOPE_DIR_NAME in segments:
        return None
    base = segments[:-1] if _looks_like_file_entry(segments[-1]) else segments
    if not base:
        return None
    # 「取 base 最后一段替换为 __tests__」= base 的父目录 + __tests__。
    parent = base[:-1]
    return "/".join([*parent, TEST_SCOPE_DIR_NAME])


def deriveDefaultTestScopePaths(entries: list[str]) -> list[str]:
    """把 allowed-path 条目折成缺省的 __tests__ 写范围（纯函数、去重、保序）。

    返回的是**派生**条目（不含显式条目本身）：调用方把它并到合同的
    allowed_paths 里，显式条目保持原样、顺序不变。

    去重口径：派生结果与既有条目（归一化后比较）、派生结果彼此都去重；
    显式条目本身不在这里去重 —— 那是既有行为，本函数不改它。
    """
    explicit = {_normalize_scope_entry(entry) for entry in (entries or [])}
    derived: list[str] = []
    seen: set[str] = set()
    for entry in (entries or []):
        candidate = _derive_test_scope_path(entry)
        if candidate is None or candidate in explicit or candidate in seen:
            continue
        seen.add(candidate)
        derived.append(candidate)
    return derived


def deriveDefaultRubricSelfEvalPaths(explicit: list[str],
                                     forbidden: list[str]) -> list[str]:
    """缺省放行自评目录 docs/rubric/**（纯函数、幂等、forbidden 压制优先）。

    返回的是**缺省条目**（不含显式条目本身）：调用方把它并进合同的
    allowed_paths —— 与派生 __tests__ 白名单同一形态（补白名单，不改裁决）。

    口径（判定走 _path_covers —— 与 MCP 侧 isPathPrefix 同一把尺）：

      - 显式清单里已有条目**盖住** docs/rubric（docs/rubric / docs/rubric/** /
        docs / docs/** / 裸 ** …）⇒ **不重复追加**（幂等）：那份合同已经授权
        自评目录，再补一条只是噪音；
      - forbidden 侧压住自评目录（forbidden 盖住 docs/rubric，或 forbidden 落在
        docs/rubric 之内 —— 后者会让补进去的 docs/rubric/** 与 forbidden 撞车、
        合同自相矛盾）⇒ **不追加**（forbidden 压制优先）。

    why 追加的是尾缀 glob 而不是裸目录：与 MCP 侧合同归一（dir/** ⇒ dir）同形，
    归一后落库的就是 docs/rubric 这条裸前缀 —— G2 写范围审计对它的判定与
    「显式列 docs/rubric」逐字相同（同一把尺，不另造第二套判定）。
    """
    for entry in explicit or []:
        if not _is_valid_scope_entry(entry):
            continue
        if _path_covers(_normalize_scope_entry(entry), RUBRIC_SELF_EVAL_DIR):
            return []
    for entry in forbidden or []:
        if not _is_valid_scope_entry(entry):
            continue
        normalized = _normalize_scope_entry(entry)
        if (_path_covers(normalized, RUBRIC_SELF_EVAL_DIR)
                or _path_covers(RUBRIC_SELF_EVAL_DIR, normalized)):
            return []
    return [RUBRIC_SELF_EVAL_SCOPE]


def _is_valid_scope_entry(entry: str) -> bool:
    """一条写范围条目是否是合法的 repo-relative POSIX 路径前缀。

    口径与 MCP 侧 normalizeRepoRelativePath **逐条对齐**（绝对路径、Windows 盘符、
    反斜杠、空段、. / .. 段、.git 一律非法；尾斜杠先剥掉）。
    why 脚本要先认一遍：非法路径的裁决权在 MCP 侧（那边报「路径非法」）——
    脚本本地预检不该把非法路径抢先报成「自相矛盾」，那会让同一个坏合同
    在两层得到两种说法。非法条目在这里被跳过，交给 MCP 按路径合法性拒。
    """
    normalized = _normalize_scope_entry(entry)
    if not normalized or "\0" in normalized or "\\" in normalized or normalized.startswith("/"):
        return False
    if re.match(r"^[A-Za-z]:", normalized):
        return False
    segments = normalized.split("/")
    if any(segment in ("", ".", "..") for segment in segments):
        return False
    return ".git" not in segments


def find_scope_consistency_conflict(allowed_paths: list[str],
                                    forbidden_paths: list[str]) -> tuple[str, str] | None:
    """返回第一对「allowed 被 forbidden 压住」的条目；没有矛盾返回 None。

    口径与 MCP 侧 task.ts 的 findScopeConsistencyConflict 一致：
      - allowed 条目**等于** forbidden 条目 ⇒ 矛盾；
      - allowed 条目**落在** forbidden 条目的**路径段前缀**（含尾缀 glob 折叠）之下 ⇒ 矛盾
        （src/a/b 压住 src/a/b/c，但**不**压住 src/a/bc —— 按路径段比，不按裸字符串前缀；
        forbidden `src/a/**` 同样压住 src/a 之下的条目 —— 判定走 _path_covers，同 MCP 侧
        isPathPrefix 同一把尺）。
      - 反方向（forbidden 落在 allowed 之内）是收窄写范围，**不算**矛盾。

    归一口径：去首尾空白、去尾斜杠（与 MCP 侧 normalizeRepoRelativePath 的
    归一结果对齐 —— 门禁比对的是归一后的路径）。
    非法条目（绝对路径、.. 等）跳过：它们的裁决权在 MCP 侧（那边报路径非法）。
    """
    normalized_forbidden = [
        _normalize_scope_entry(entry) for entry in forbidden_paths
        if _is_valid_scope_entry(entry)
    ]
    for raw_allowed in allowed_paths:
        if not _is_valid_scope_entry(raw_allowed):
            continue
        allowed = _normalize_scope_entry(raw_allowed)
        for forbidden in normalized_forbidden:
            if _path_covers(forbidden, allowed):
                return allowed, forbidden
    return None


def scope_consistency_conflict_message(allowed: str, forbidden: str) -> str:
    """自洽预检的拒收文案 —— **与 MCP 侧 task.ts 同源**（两边必须同步）。

    why 同一份点名：脚本层本地先拦（不发 MCP 请求、零副作用），MCP 层是权威兜底；
    两处给同一句文案，同一份合同在两层看到同一种说法。
    """
    return (f"写范围合同自相矛盾：allowedPaths「{allowed}」被 "
            f"forbiddenPaths「{forbidden}」压住 —— 本次不派单")


# ============================================================================
# 派单前写范围预检 A / B（本单 task_1797205777337_35 · mission_1796731777738_12）
# ============================================================================
#
# 三起真实冤杀（SPEC 背景，逐条对应下面两个预检）：
#   ① 2026-12-08 task_1796730398081_15：合同点名删 toggle-demo-session 宿主动作
#      且「不留死代码」，写范围漏了登记处 src/hud/screens/main-screen.ts ——
#      worker 读源码后发现「不越界」做不到（要么留死代码，要么越界）。
#   ② 2026-12-14 task_1797202187842_18：SPEC 文字允许「src/hud 下 onboarding 相关测试」，
#      worker 写进 src/hud/__tests__/onboarding-tour-narrow-geometry.test.ts，
#      合同只有派生的 src/hud/components/__tests__ ⇒ 整单 write_scope_violation 作废。
#   ③ 2026-12-14 task_1797202141806_16：R1 合同显式列 src/app/services/__tests__，
#      R2 重派漏列；worker 按仓库惯例把测试放 src/app/services/__tests__/
#      delivery-lineage-node.test.ts ⇒ 453 行交付作废。
#
# 两个预检的共同口径：
#   - 识别不出 ⇒ **放行 + 打警告**（fail-open 于解析）；
#   - 识别得出且确实越界 ⇒ **派单前拒收**（fail-closed 于可识别违规），逐条点名；
#   - 绝不静默：跳过 / 失败 / 放行的每一条都要在 stderr 上留痕。

# --- 预检 A 的规则表 -------------------------------------------------------
#
# 规则表 A1：合同文本里「点名要删除或改名的标识符」的识别规则。
#   每条 = (规则 id, 类别, 触发词正则)。remove / rename 两类对后果没有区别：
#   都要求「该标识符在基线上的全部引用处都落在写范围内」。
IDENTIFIER_TARGET_RULES = (
    ("remove-verb", "remove",
     r"(?:删除|删掉|删去|删|移除|去掉|清除|清掉|摘掉|摘除|砍掉|干掉|消掉|撤掉|下线|废止|废弃|remove|delete|drop|retire)"),
    ("rename-verb", "rename",
     r"(?:重命名|改名|更名为|改叫|rename)"),
)

# 规则表 A2：否定前缀 —— 「不要删除 X」「不得移除 X」不是删除意图，不当目标。
IDENTIFIER_NEGATION_TAILS = (
    "不", "不要", "不该", "不能", "不须", "禁止", "不得", "严禁", "切勿", "勿",
    "无需", "不必", "不用", "不再", "别", "非",
)

# 规则表 A3：标识符词形 —— 只认「像代码符号」的词。
#   分隔符（_ - .）/ 内部数字 / 驼峰（首字母之后有大写）三类算代码符号。
#   why 不全认：合同里「删除死代码」「移除旧实现」会带出普通英文词，拿它们去
#   grep 基线会命中成千上万个文件 ⇒ 把大量合法合同判死（新的冤杀）。
#   宁可漏检（放行 + 警告），不可误杀。
IDENTIFIER_TOKEN_PATTERN = r"[A-Za-z0-9_][A-Za-z0-9_.\-]*"

# 规则表 A4：引用扫描排除项 —— 散文里的提及不算「代码引用」。
#   why：仓内文档（docs/**、reports/**）几乎会提到任何被删的标识符；把散文当引用
#   会把大量合法合同判死。排除项一律打警告，不静默。
REFERENCE_SCAN_EXCLUDES = (
    ("markdown", re.compile(r"\.mdx?$", re.IGNORECASE)),
    ("plain-text", re.compile(r"\.txt$", re.IGNORECASE)),
    ("lockfile", re.compile(
        r"(?:^|/)(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml|poetry\.lock|Cargo\.lock)$")),
)

# 规则表 A5：git 调用上限（超时 / 退出码语义）。
GIT_COMMAND_TIMEOUT_SECONDS = 60

# 规则表 A6：触发词的「独立动词」判据 —— 触发词嵌在名字 / 路径里时，它不是删除动作。
#
# 实证（2026-12-24 · task_1798082123044_35 · mission_1798082037670_42）：父会话派
# mission_1798069513340_12（给 src/core/character/delete-guard.ts 补单测）被预检 A
# 硬拦拒派 —— 触发词 "delete" 嵌在文件名里，旧口径把文件名整体 token 化后拆成
# 「动词段 + 对象段」，对象段 "guard.ts" 被当成删除动作点名的标识符 ⇒ 基线上 30+ 个
# 无关文件（heapsnapshot / perf 探针 json / repo-split manifest）被点名 ⇒ 合法写
# 单测的单被判成删代码单。连「修复本缺陷的派单 SPEC」本身也因为要写出该文件名
# 被同一规则硬拦 —— 缺陷已实质妨碍正常派单。
#
# 判据（命中任一即**不是独立动词** ⇒ 不按「动词 + 对象」解析）：
#   ① 左边界：紧邻左侧是标识符字符或路径分隔符 ⇒ 触发词在名字 / 路径内部；
#   ② 右粘连：紧邻右侧是 - _ . ⇒ 与后段构成连字符复合名（如 delete-guard.ts）。
#   why 两条都要：①治「路径里的触发词」，②治「裸复合名」（合同里不写目录时）。
IDENTIFIER_NAME_CHARACTERS = frozenset(
    "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_.-/")
IDENTIFIER_COMPOUND_JOINERS = ("-", "_", ".")

# 规则表 A6③：触发词嵌在**驼峰 / 字母数字名**内部 ⇒ 不是独立动词。
#
# 实证（2026-12-26 · task_1798222853145_56 · mission_1798208590920_17）：SPEC 散文
# 里引用既有函数名 `dropSteerDeliveryOutcome`（steer 交付出队既有函数，词头 drop-）
# ⇒ 旧口径只查「左右粘连」（A6 ① 左边界 / ② 右粘连 - _ .）⇒ 驼峰名**词头**的
# "drop" 两侧都不粘连（左是空格 / 反引号，右是字母 "S"）⇒ 被当成独立删除动词
# ⇒ 把驼峰名的**后半截**（SteerDeliveryOutcome）当成被点名的删除对象 ⇒ 去基线
# grep 该词的引用处（src/app/services/task-service.ts）⇒ 该文件不在写范围 ⇒
# **正常引用即被拒派**（本单派单文本自身就是复现材料）。
#
# 判据：**ASCII 触发词**（remove / delete / drop / retire / rename）紧邻右侧是 ASCII
# 字母 / 数字 ⇒ 触发词是名字的一部分（dropSteerDeliveryOutcome / removeHandler）
# ⇒ 不是独立动词 ⇒ 不按「动词 + 对象」解析。
#
# why 只对 ASCII 触发词生效：代码标识符只可能是 ASCII ⇒ CJK 触发词（删除 / 移除 …）
# 不可能是名字的一部分 ⇒ 「删除src/foo.ts」这种无空格真删除指令**不受影响**
# （判定收紧不放宽：真删除意图仍照旧拒派）。
IDENTIFIER_WORD_CHARACTERS = frozenset(
    "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789")


def _trigger_is_ascii_word(trigger: str) -> bool:
    """触发词自身是不是 ASCII 字母数字串（remove / delete / drop / retire / rename）。

    why 单独判：CJK 触发词（删除 / 移除 / 删掉 …）不可能是代码标识符的一部分 ⇒
    驼峰内嵌规则只该管 ASCII 触发词（见规则表 A6③）。
    """
    return bool(trigger) and all(
        character in IDENTIFIER_WORD_CHARACTERS for character in trigger)

# 规则表 R3：括注界定符 —— 动词与裸 token 之间隔着这些字符 ⇒ 那是「括注提及」
#   （「角色删除守卫单测补全（mission_1798069513340_12 …）」「目录被删（existsSync=
#   false）」），不是直连宾语 ⇒ 裸 token 只 warn 不拦（零副作用拒派是病灶）。
IDENTIFIER_ALLUSION_BRACKETS = "([{（【〈«“\"'"

# 规则表 R3：直连宾语的紧邻缝隙 —— 动词与对象之间只允许这些字符（空白 / 开括号
#   类标点）；隔散文 / 换行 ⇒ 远距，不配对（收敛 ④）。
IDENTIFIER_PAIR_GAP_PATTERN = r"[ \t\(\[\{（【〈«“\"']{0,8}"

# 规则表 A7：基线路径豁免 —— 目标 token 在基线（base_ref）上命中**已存在的**
#   文件 / 目录路径时，它是「对既有代码的路径提及」，不是「删除动作点名的标识符」
#   ⇒ 不按删除对象点名（豁免）。
#   口径：精确路径命中 / 目录前缀命中 / 纯文件名（basename）命中 —— 三种都算命中。
#   why：文件名被拆出来的碎片（"guard.ts"）去 grep 基线会命中成千上万个无关文件
#   （仓内文件名普遍带同类后缀）⇒ 合法合同被冤杀。命中即豁免（fail-open 方向）。
#
# 规则表 A8：真删除指令（路径形态）—— 独立触发词 + **紧邻**的路径对象 ⇒ 那个路径
#   就是删除目标 ⇒ 它必须在写范围内（不然 worker 改不动它）⇒ 不在写范围 ⇒ 拒派。
#   A7 与 A8 怎么共存（两条口径的关系）：
#     · A7 管的是**标识符通道**：路径形态的 token 不拿去 grep 引用处（那是路径提及）；
#     · A8 管的是**删除目标本身**：独立动词 + 紧邻路径 = 真删除指令 ⇒ 目标必须在
#       合同授权面内（写范围没覆盖它 ⇒ worker 根本改不动它 ⇒ 拒派）。
#   同形文本「删除 src/foo.ts」的两种落法因此不冲突：目标在写范围 ⇒ 放行；不在 ⇒ 拒派。
#   A8 不扫引用处：按字面 grep 仓内路径会命中 repo-split manifest / perf 探针 json
#   等非代码引用处 —— 那正是本单要治的噪声族（放水方向不可取，故只判授权面）。
PATH_LIKE_TOKEN_PATTERN = re.compile(r"[A-Za-z0-9_.\-]+(?:/[A-Za-z0-9_.\-]+)+")

# 规则表 A9：已知文件后缀词表 —— 「路径形态对象」的第二判据（R3 配对收敛 · 本单）。
#
# why：真删除 / 真改名有时只点名纯文件名（「删除 delete-guard.ts」「改名 hud-bar.ts」）
# 不带目录分隔符 ⇒ 只认「含 /」会漏检（不漏真删除的方向要求）。命中已知
# 源码 / 文档 / 配置后缀 ⇒ 也算路径形态对象 ⇒ 按删除目标口径判授权面（A8）。
# 源码里没有现成后缀常量可复用 ⇒ 内置小词表，不引新依赖；未列后缀的裸 token
# 不受本表影响 —— 走裸 token 只 warn 的通道（见 find_identifier_targets）。
KNOWN_FILE_SUFFIXES = (
    ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".md", ".mdx",
    ".json", ".yaml", ".yml", ".sh", ".bash", ".css", ".scss", ".html",
    ".sql", ".toml", ".vue", ".rs", ".go", ".txt",
)


def _looks_like_code_identifier(token: str) -> bool:
    """一个词像不像代码标识符（规则表 A3）。

    口径：长度 ≥ 4，且含分隔符（_ - .）/ 内部数字 / 首字母之后有大写。
    「toggle-demo-session」「onboardingTour」「src2」算；「dead」「test」「code」不算。
    """
    if len(token) < 4 or token.isdigit():
        return False
    if any(character in token for character in "_-."):
        return True
    if any(character.isdigit() for character in token):
        return True
    return any(character.isupper() for character in token[1:])


def _trigger_is_standalone(text: str, start: int, end: int) -> bool:
    """触发词是不是「独立动词」（规则表 A6）。

    ① 左边界：紧邻左侧是标识符字符 / 路径分隔符 ⇒ 触发词在名字或路径内部
       （src/core/character/delete-guard.ts 里的 "delete"）；
    ② 右粘连：紧邻右侧是 - _ . ⇒ 与后段构成连字符复合名（delete-guard.ts）。
    ③ 驼峰内嵌（规则表 A6③）：**ASCII 触发词**紧邻右侧是 ASCII 字母 / 数字 ⇒
       触发词是名字的一部分（dropSteerDeliveryOutcome / removeHandler）⇒ 不是
       独立动词（CJK 触发词不适用 —— 见 A6③ 的 why）。
    命中任一即不是独立动词 —— 不按「动词 + 对象」解析。
    """
    left = text[start - 1] if start > 0 else ""
    if left and left in IDENTIFIER_NAME_CHARACTERS:
        return False
    right = text[end] if end < len(text) else ""
    if right and right in IDENTIFIER_COMPOUND_JOINERS:
        return False
    if right and right in IDENTIFIER_WORD_CHARACTERS \
            and _trigger_is_ascii_word(text[start:end]):
        return False
    return True


def _name_run_around(text: str, start: int, end: int) -> str:
    """触发词所在的名字 / 路径片段（用于留痕，不是判定依据）。"""
    left = start
    while left > 0 and text[left - 1] in IDENTIFIER_NAME_CHARACTERS:
        left -= 1
    right = end
    while right < len(text) and text[right] in IDENTIFIER_NAME_CHARACTERS:
        right += 1
    return text[left:right]


def _looks_like_path_token(token: str) -> bool:
    """这个 token 长得像仓内路径吗（带目录分隔符或文件扩展名）。"""
    if "/" in token:
        return True
    stem, dot, extension = token.rpartition(".")
    return bool(dot and stem and extension and len(extension) <= 5)


def _token_has_path_shape(token: str) -> bool:
    """对象 token 呈「路径形态」吗（规则表 A9 · 配对收敛的核心判据）。

    两种形态都算：① 含路径分隔符 `/`；② 命中已知文件后缀词表。
    其余裸 token（裸 mission id / 裸标识符 / 散文名词）一律不算 ⇒ 只 warn 不拦。
    """
    if "/" in token:
        return True
    return token.lower().endswith(KNOWN_FILE_SUFFIXES)


class BaselinePaths:
    """基线（base_ref）提交上已存在的文件 / 目录路径索引（规则表 A7 复用）。

    路径清单只读一次（git ls-tree -r），后续判定全在内存里做 —— 零额外 git 调用。
    """

    def __init__(self, repo_root: str, commit: str) -> None:
        code, out, _err = _run_git(repo_root, ["ls-tree", "-r", "--name-only", commit])
        self.paths: frozenset[str] = (
            frozenset(line.strip() for line in out.splitlines() if line.strip())
            if code == 0 else frozenset())

    @functools.lru_cache(maxsize=1024)
    def exact_or_prefix_or_basename_hit(self, token: str) -> bool:
        """token 命中基线已存在路径吗（口径与 baseline_path_hit 一致：精确 /

        目录前缀 / 纯文件名 basename —— 三种都算命中）。
        """
        if token in self.paths:
            return True
        prefix = token.rstrip("/") + "/"
        if any(path.startswith(prefix) for path in self.paths):
            return True
        if "/" not in token:
            basename = token.rsplit("/", 1)[-1]
            return basename in {path.rsplit("/", 1)[-1] for path in self.paths}
        return False


def _is_path_separator_character(character: str) -> bool:
    """路径对象与触发词之间的分隔符：空白与标点。

    表意文字（CJK ideograph）**不算**分隔符 —— 「删除动作误伤 src/foo.ts」是散文，
    不是删除指令；只隔空白 / 标点才算「触发词紧邻路径」（规则表 A8）。
    """
    if not character:
        return False
    category = unicodedata.category(character)
    return category.startswith("Z") or category.startswith("P")


def find_identifier_targets(
        text: str,
        baseline: "BaselinePaths | None" = None,
) -> tuple[list[tuple[str, str, str]], list[str]]:
    """动词-对象配对收敛（规则表 A1/A2/A3/A6/A9 · mission_1798151293645_4 R3）。

    返回 (targets, warnings)：targets 是「确有把握的真删除 / 真改名目标」——
    [(规则 id, 类别, token)] 保序去重；warnings 是只警示不拦截的裸 token 提及。
    识别不出就返回空表（下游 fail-open）。

    收敛口径（本单 brief 四条全落实；case-1 既有钉不弱化）：
      ① 对象呈路径形态（含路径分隔符 /，或命中已知文件后缀词表 —— 规则表 A9）
         ⇒ 按「真删除 / 真改名目标」判（下游判授权面：目标必须落在写范围内）；
      ② 对象命中基线（base_ref）上已存在的文件 / 目录路径 ⇒ 同样按真目标判
         （基线上它真实存在，动词点名它就是冲它去的）；
      ③ 裸 token（无任何路径形态特征）分两档：
         · 括注提及（动词与 token 之间隔着括号 / 引号）⇒ 只 warn 不拦 ——
           两案实证的冤杀形态（「删除（mission_… …）」「被删（existsSync=false）」）；
         · 直连宾语（紧随触发词，中间只隔空白 / 开括号类标点）且像代码符号
           （规则表 A3）⇒
           仍按目标判（既有钉：「删除 toggle-demo-session 宿主动作」须拦）；
           不像代码符号的散文词（「删除 context」）⇒ 只 warn 不拦 —— 零副作用
           拒派是病灶；
      ④ 配对窗口限定「动词紧邻」：对象必须紧随触发词（同括号 / 同行内紧随），
         跨行或远距不配对（远处的裸 token 不算这个动词的对象）；token 后随 `/`
         是路径前缀提及（「删除 src/foo.ts」里的 src）⇒ 交 A8 通道判整条路径。
    """
    targets: list[tuple[str, str, str]] = []
    warnings: list[str] = []
    targeted: set[str] = set()
    warned: set[str] = set()
    if not isinstance(text, str) or not text:
        return targets, warnings
    for rule_id, kind, verb_pattern in IDENTIFIER_TARGET_RULES:
        for match in re.finditer(verb_pattern, text):
            start, end = match.span()
            prefix = re.sub(r"\s+", "", text[max(0, start - 8):start])
            if any(prefix.endswith(tail) for tail in IDENTIFIER_NEGATION_TAILS):
                continue  # 「不要删除 X」不是删除意图。
            if not _trigger_is_standalone(text, start, end):
                continue  # 触发词嵌在名字 / 路径里 —— 不是删除动作（规则表 A6）。
            # 配对窗口（收敛 ④）：对象必须与触发词同行紧邻 ——
            #   · 直连宾语：紧随触发词，中间只允许空白 / 括注类标点（与 A8 同尺）；
            #   · 括注提及：同一行内首个「开括号 + token」（「删除守卫单测补全
            #     （mission_…）」「被删（existsSync=false）」）—— 两案实证形态，
            #     只作警示线索，不当动词宾语；
            #   · 隔着散文 / 换行才出现的裸 token —— 远距，不配对也不留痕。
            line_end = text.find("\n", end)
            if line_end == -1:
                line_end = len(text)
            window = text[end:min(line_end, end + 120)]
            capture = re.match(
                IDENTIFIER_PAIR_GAP_PATTERN + "(" + IDENTIFIER_TOKEN_PATTERN + r")",
                window)
            if capture is not None:
                gap = capture.group(0)[:capture.start(1)]
                token = capture.group(1)
            else:
                bracketed = re.search(
                    r"[" + IDENTIFIER_ALLUSION_BRACKETS + "]("
                    + IDENTIFIER_TOKEN_PATTERN + r")", window)
                if bracketed is None:
                    continue  # 同行内没有括注对象 —— 远距裸提不配对（收敛 ④）。
                gap = window[:bracketed.start(1)]
                token = bracketed.group(1)
                in_allusion = True
            token_end = capture.end(1) if capture else bracketed.end(1)
            # 越界设防（R4）：token 末尾恰好顶到窗口末尾（行尾 / 120 帽截断）时
            # 无「token 后一字符」可读 ⇒ 按「token 后无 `/`」处理，直连宾语照走
            # ①路径形态 ②基线命中 ③裸 token 分档的既有判据（判读行为不变），
            # 不再 IndexError 炸穿 assign 预检。
            followed_by_slash = (token_end < len(window)
                                 and window[token_end] == "/")
            if followed_by_slash:
                continue  # 路径前缀提及（src/…）—— 交规则表 A8 通道判整条路径。
            has_path_shape = _token_has_path_shape(token)
            hits_baseline = (baseline is not None
                             and baseline.exact_or_prefix_or_basename_hit(token))
            if has_path_shape or hits_baseline:
                # 收敛 ①②：路径形态 / 基线已存在路径 ⇒ 真删除 / 真改名目标
                # （判授权面）。括注里出现的路径形态对象同样是硬信号。
                if token not in targeted:
                    targeted.add(token)
                    targets.append((rule_id, kind, token))
                continue
            in_bracket_allusion = any(character in IDENTIFIER_ALLUSION_BRACKETS
                                      for character in gap)
            if in_bracket_allusion or not _looks_like_code_identifier(token):
                # 收敛 ③：裸 token 只 warn 不拦 —— 零副作用拒派是病灶；绝不静默，
                # 审的人要看得见「为什么没拦」。括注提及（两案实证形态）与散文词
                # 都落这档。
                if token not in warned:
                    warned.add(token)
                    warnings.append(
                        f"预检 A：触发词「{match.group(0)}」后随裸 token「{token}」"
                        f"无路径形态特征（不在已知文件后缀词表、不含路径分隔符、"
                        f"未命中基线已存在路径）—— 只警示不拦截，不按删除/改名对象处理")
                continue
            # 直连宾语 + 代码符号形态 ⇒ 既有口径的目标（case-1 钉：不弱化）。
            if token not in targeted:
                targeted.add(token)
                targets.append((rule_id, kind, token))
    return targets, warnings


def find_name_only_triggers(
        text: str,
        baseline: "BaselinePaths | None" = None) -> list[str]:
    """触发词嵌在名字 / 路径里的那些片段（规则表 A6）—— 只作留痕，不是判定依据。

    返回长得像仓内路径的片段（纯文件名也算）。这些片段不是「删除动作」，预检 A
    不拿它们当删除对象 —— 但要留痕（绝不静默）：审的人得看见「为什么没拦」。
    """
    runs: list[str] = []
    seen: set[str] = set()
    if not isinstance(text, str) or not text:
        return runs
    for _rule_id, _kind, verb_pattern in IDENTIFIER_TARGET_RULES:
        for match in re.finditer(verb_pattern, text):
            start, end = match.span()
            if _trigger_is_standalone(text, start, end):
                continue
            run = _name_run_around(text, start, end)
            if not run or not _looks_like_path_token(run):
                continue
            if baseline is not None and not baseline.exact_or_prefix_or_basename_hit(run):
                continue  # 基线上不存在的路径片段不留痕（防噪声；绝不静默交给 A9 警告）。
            if run in seen:
                continue
            seen.add(run)
            runs.append(run)
    return runs


def find_path_removal_targets(
        text: str,
        baseline: "BaselinePaths | None" = None) -> list[str]:
    """独立触发词 + 紧邻路径 ⇒ 路径形态的删除目标（规则表 A8）。

    返回仓内相对路径清单（保序去重）。只认带目录分隔符的路径形态 —— 纯文件名
    走标识符通道（并由规则表 A7 豁免）：文件名不带目录时无法定位它在基线上的
    位置，判不准就放行（fail-open）。
    R3 起带基线索引：不命中基线的合成串（manifest 误拼 / 括注后半段）不收 ——
    零副作用拒派是病灶，判不准不拦（further 拦截交由标识符通道按形态判）。
    """
    targets: list[str] = []
    seen: set[str] = set()
    if not isinstance(text, str) or not text:
        return targets
    for _rule_id, _kind, verb_pattern in IDENTIFIER_TARGET_RULES:
        for match in re.finditer(verb_pattern, text):
            start, end = match.span()
            prefix = re.sub(r"\s+", "", text[max(0, start - 8):start])
            if any(prefix.endswith(tail) for tail in IDENTIFIER_NEGATION_TAILS):
                continue  # 「不要删除 X」不是删除意图。
            if not _trigger_is_standalone(text, start, end):
                continue  # 触发词嵌在名字 / 路径里 —— 不是删除动作（规则表 A6）。
            cursor = end
            while cursor < len(text) and _is_path_separator_character(text[cursor]):
                cursor += 1
            path_match = PATH_LIKE_TOKEN_PATTERN.match(text, cursor)
            if path_match is None:
                continue
            path = path_match.group(0).rstrip(".")
            if path.startswith("./"):
                path = path[2:]
            if not path or path in seen:
                continue
            if baseline is not None and not baseline.exact_or_prefix_or_basename_hit(path):
                continue  # 基线上不存在 ⇒ 不是既存路径的删除指令（fail-open 不拦）。
            seen.add(path)
            targets.append(path)
    return targets



def _run_git(repo_root: str, argv: list[str]) -> tuple[int, str, str]:
    """在给定仓根跑一条 git 命令，回报 (退出码, stdout, stderr)。"""
    try:
        completed = subprocess.run(
            ["git", "-C", repo_root, *argv],
            capture_output=True, text=True, check=False,
            timeout=GIT_COMMAND_TIMEOUT_SECONDS)
    except (OSError, subprocess.SubprocessError) as error:
        return 1, "", f"git 调用失败：{error}"
    return completed.returncode, completed.stdout, completed.stderr


def resolve_repo_root(explicit: str | None = None) -> tuple[str | None, str]:
    """定位派单基线所在的 git 仓根；定位不到 ⇒ (None, 原因) ⇒ 预检 fail-open。"""
    candidates: list[str] = []
    if explicit:
        candidates.append(explicit)
    env_root = os.environ.get("STRATIX_DISPATCH_REPO_ROOT")
    if env_root:
        candidates.append(env_root)
    candidates.append(os.getcwd())
    for candidate in candidates:
        code, out, _ = _run_git(candidate, ["rev-parse", "--show-toplevel"])
        if code == 0 and out.strip():
            return out.strip(), ""
    return None, "定位不到 git 仓根（cwd 与 STRATIX_DISPATCH_REPO_ROOT 都不在仓内）"


def resolve_base_commit(repo_root: str, base_ref: str) -> tuple[str | None, str]:
    """把 base_ref 解析成提交 sha（只读解析，不 checkout）。"""
    code, out, err = _run_git(repo_root, ["rev-parse", "--verify", f"{base_ref}^{{commit}}"])
    if code != 0 or not out.strip():
        detail = err.strip() or out.strip() or f"git rev-parse exit {code}"
        return None, f"基线 {base_ref} 解析不出提交（{detail}）"
    return out.strip().splitlines()[0].strip(), ""


# ── worker 合并步骤指引（m12 · task_179788224957_17）──────────────────────────
#
# 背景（实证 task_1797881328461_13，2026-12-22）：SPEC 要求「git merge origin/master」
# 在当前沙箱形态**物理不可达** —— 任务工作区的 .git 指向共享检出的内核级只读挂载，
# fetch / ORIG_HEAD.lock / refs 写全拒，worker 两次尝试后只能给等效性论证、由父会话
# union 合并兜底。要求 worker 执行 merge 的合同步骤 = 浪费 worker 轮次。
#
# 口径（产品化）：派单合同不再要求 worker 执行 git merge / fetch；worker 侧只做
# **如实记录**：merge-base（开工基点 sha）、与基线的 behind/ahead、重叠面论证
# （改了哪些文件、与基线上未 push 的本地提交是否重叠 —— 零重叠或论证充分即交付）。
# 基线落后基点的合并由**父会话 union 合并**兜底 —— 那是预期路径，不是 worker 的失败。
# 该指引文案是派单 SPEC 模板的标准段（随派单面一起产品化），worker 可直接引用。
WORKER_MERGE_STEP_GUIDANCE = (
    "基线与合并（沙箱只读 .git 语义）：任务工作区的 .git 对共享检出只读，"
    "merge 与 fetch 类操作在沙箱内物理不可达 —— 不要尝试合并基线，也不要把 merge 失败"
    "记成任务失败；改用只读 git 命令（merge-base / rev-list / diff）如实记录："
    "① 开工基点（merge-base HEAD 与基线）；② 与基线的 behind/ahead 提交数；"
    "③ 重叠面论证：你改动的文件与基线上未并回的本地提交是否重叠 —— 零重叠或论证充分"
    "（改不到同一批行 / 语义无交叠）即达成交付；基线落后由父会话 union 合并兜底，"
    "那是预期路径，不是你的失败。"
)


# ── 基线漂移警告（基线漂移警告 · task_1797804696360_7 · mission_1797769994841_9）────
#
# 背景（实证 task_1797768477783_30，2026-12-20）：父会话本地合并未 push 即派补丁单，
# worktree 被切到 origin/master（= 旧 master）⇒ worker 改动引用新引擎类型 ⇒
# 网关验证 TS 全红，交付被误判失败（内容其实正确）。
#
# 口径：**缺省基线语义不变** —— origin/master 仍是对外安全缺省（未 push 的本地提交
# 对外不可见，切过去才安全）；本警告只提醒派单方：本地 master 领先且未 push 时，
# 必须显式 --base-ref 钉本地头，否则 worktree 切在旧基线上。warn-and-continue，
# 不阻断派单；显式 --base-ref ⇒ 调用方已自行选择 ⇒ 不出警告。
# 派单方没钉本地头时（worktree 切在旧基线上）worker 侧的预期路径见
# WORKER_MERGE_STEP_GUIDANCE：不做 merge，记录重叠面论证，父会话 union 兜底。
BASE_REF_DEFAULT = "origin/master"
LOCAL_MASTER_REF = "master"

# 目标仓词表（@since task_1798354347777_3 · world-源任务交付形态；docs 线 @since task_1798415991026_31）——
# 与 MCP 侧 src/core/dispatch/target-repo.ts 的 TARGET_REPO_VALUES 逐字同源（repo-ownership.ts 再导出）：
# choices=sorted(...)（帮助文本按字母序展示，词表本身保持与 TS 侧同序）。
TARGET_REPO_CHOICES = ("server", "world", "docs")

# docs 线（@since task_1798415991026_31）：stratix 同仓的长期分支 —— 与 TS 侧 DOCS_LINE_BRANCH 同名。
# 脚本缺省基点按 target_repo 选：server / world ⇒ origin/master（既有语义不变）；
# docs ⇒ origin/docs/product-atlas（与 origin/master 同宽：推上远端才算并回）。
# 显式 --base-ref 赢（调用方自己的选择，不出漂移警告）。
DOCS_LINE_BRANCH = "docs/product-atlas"
BASE_REF_DEFAULT_BY_TARGET_REPO = {"docs": f"origin/{DOCS_LINE_BRANCH}"}
# 基线漂移警告的本地对照分支（server / world ⇒ 本地 master；docs ⇒ 本地 docs/product-atlas）。
LOCAL_REF_BY_TARGET_REPO = {"docs": DOCS_LINE_BRANCH}

# 仓落点预检（@since task_1798586015494_5 · mission_1798582251273_31）的进闸词表：
# 只在 --target-repo world 进闸 —— world 单的派单根 = projectRegistry 按 projectId
# 直登的 world 检出，合同写范围全部落空 = 派错实例/仓；docs 派单根 = 主仓（路径必在），
# 缺省 server 语义不变，两者进闸只会徒增误拦面。
CHECKOUT_SCOPE_PROBE_TARGET_REPOS = ("world",)
# 实例 id → 注册表项目 id 的**显式**迁移映射（仓落点预检的读口回落用）——
# 口径同 src/app/services/project-data-paths.ts 的 canonicalRegisteredProjectId：
# 只认显式映射（wsp_sandbox / wsp_demo → stratix），**不做** wsp_ 前缀通配 ——
# wsp_world 这类显式登记过的项目 id 按本名命中，绝不被通配吸走（读口/写口两把尺，
# 写口口径见 project-data-paths.ts 的「读口 / 写口两把尺」段）。
LEGACY_REGISTERED_PROJECT_ID_MAP = {"wsp_sandbox": "stratix", "wsp_demo": "stratix"}

def find_base_ref_drift_warning(repo_root: str, base_ref: str,
                                base_ref_explicit: bool,
                                local_ref: str = LOCAL_MASTER_REF) -> str | None:
    """基线漂移警告判定（纯读：只 rev-parse，零副作用）。

    返回一行警告文案；下列情形返回 None（不出警告）：
      - 显式 --base-ref（调用方已自行选择基线）；
      - base_ref 解析值 == 本地 local_ref HEAD（无漂移；缺省对照本地 master，
        docs 线（@since task_1798415991026_31）对照本地 docs/product-atlas）；
      - 任一侧解析不出（判不了不猜：origin/<主链> 解析失败已由预检 A 留警告；
        无本地主链分支的仓没有可比对象，静默避免噪音）。
    """
    if base_ref_explicit:
        return None
    base_commit, _ = resolve_base_commit(repo_root, base_ref)
    if base_commit is None:
        return None
    local_commit, _ = resolve_base_commit(repo_root, local_ref)
    if local_commit is None:
        return None
    if base_commit == local_commit:
        return None
    return (f"# 基线漂移警告：{base_ref} 解析值 = {base_commit[:8]} ≠ "
            f"本地 {local_ref} HEAD = {local_commit[:8]} —— "
            f"本地合并未 push 时必须 --base-ref 钉本地头（如 --base-ref {local_ref}）；"
            f"派单 worktree 缺省从 {base_ref} 切出，落后于本地头时 worker 改动"
            f"引用新代码会让验收全红（实证 task_1797768477783_30）；"
            f"没钉本地头也不必让 worker 尝试 merge —— 沙箱 .git 只读、merge 不可达，"
            f"worker 记录 merge-base 与重叠面论证即可，父会话 union 合并兜底是预期路径"
            f"（task_1797881328461_13 实证后产品化）")


# ── 真源版本自查（@since R1 task_1797619157775_3 · R2 收紧 task_1797622832672_7 ──
#    mission_1797619143755_5）───────────────────────────────────────────────────
#
# 背景：dispatch 的执行真相在**部署检出**（薄包装 scripts/stratix-dispatch-wrapper.py
# 缺省真源 = /home/hotjp/Work/stratix-autopilot/scripts/stratix-dispatch.py，
# detached HEAD，发版时才切提交）。发版滞后于 master 时入口**静默**用旧行为 ——
# 实证 task_1797618561065_7：部署检出停在 5b4a1b40，当天刚合并的
# 「缺省发送 timeout_ms=1800000」不在入口 ⇒ timeout_ms 未发 ⇒ MCP 侧 600000
# 缺省生效 ⇒ wall 600s 杀掉真实任务（stratix_task_cancel 止损）。
# assign 起手把「入口真源 vs origin/master」的差异显式打到 stdout（非阻断）。

SOURCE_VERSION_GIT_TIMEOUT_SECONDS = 10


def locate_source_checkout() -> str | None:
    """定位 dispatch 真源文件所在的 git 检出；定位不到 ⇒ None（静默跳过自查）。

    显式旗标 STRATIX_DISPATCH_SOURCE_VERSION_REPO（测试钉子用）优先：指向了就只查
    它 —— 旗标值先 os.path.abspath() 归一，再要求 `git rev-parse --show-toplevel`
    的结果 == 归一后的旗标目录本身（旗标目录必须**是检出根**）。不是检出根
    （含：检出内子目录、非 git 目录、命令失败、目录缺失）⇒ None，**不回退**缺省
    探测（保证钉子对宿主检出状态零依赖）。R1 收紧前用 --git-dir 放行子目录 ⇒
    临时目录落在宿主仓内时 git 向上走查摸到外层仓 HEAD ⇒ 假阳性（R1 父验
    traceback：test_locate_source_checkout_flag_non_git_returns_none）。
    没设旗标 ⇒ 缺省查本文件（__file__）所在目录：真源脚本本就住在检出内
    （<检出>/scripts → toplevel=检出根），walk-up 语义保持。
    """
    env_dir = os.environ.get("STRATIX_DISPATCH_SOURCE_VERSION_REPO")
    if env_dir:
        flag_dir = os.path.abspath(env_dir)
        code, out, _ = _run_git(flag_dir, ["rev-parse", "--show-toplevel"])
        if code == 0 and out.strip() == flag_dir:
            return flag_dir
        return None
    default_dir = os.path.dirname(os.path.abspath(__file__))
    code, out, _ = _run_git(default_dir, ["rev-parse", "--show-toplevel"])
    if code == 0 and out.strip():
        return out.strip()
    return None


def resolve_git_head(source_dir: str) -> str | None:
    """取真源检出 HEAD 的完整 sha；取不到（非 git 目录 / 裸文件部署）⇒ None。"""
    code, out, _ = _run_git(source_dir, ["rev-parse", "HEAD"])
    if code == 0 and out.strip():
        return out.strip().splitlines()[0].strip()
    return None


def fetch_remote_master(source_dir: str) -> str | None:
    """fetch origin master 后取 origin/master 的完整 sha；失败链路全部降级不抛错。

    fetch（超时 10s）失败（无网络 / 无 remote / 超时）⇒ 降级用本地已有的
    origin/master ref 只读比对（上次 fetch 留下的最新已知值，仍能暴露落后）；
    本地也取不到 ⇒ None ⇒ 调用方静默跳过自查。
    """
    try:
        subprocess.run(
            ["git", "-C", source_dir, "fetch", "origin", "master"],
            capture_output=True, text=True, check=False,
            timeout=SOURCE_VERSION_GIT_TIMEOUT_SECONDS)
    except (OSError, subprocess.SubprocessError):
        pass  # 降级：fetch 失败不抛错，用本地已有的 origin/master ref 比对
    code, out, _ = _run_git(source_dir, ["rev-parse", "origin/master"])
    if code == 0 and out.strip():
        return out.strip().splitlines()[0].strip()
    return None


def source_version_warning_lines(source_dir: str, head: str,
                                 upstream: str) -> list[str]:
    """真源落后于 origin/master 的 stdout 警示行（多行、非阻断、派单照常继续）。"""
    return [
        "# 真源版本自查：入口真源落后于 origin/master（警示，非阻断，派单照常继续）",
        f"#   真源路径: {source_dir}",
        f"#   HEAD: {head[:7]}",
        f"#   origin/master: {upstream[:7]}",
        "#   发版滞后：入口行为可能旧于 master，受影响缺省（如 timeout_ms=1800000）可能未生效",
    ]


def maybe_warn_stale_source_version() -> None:
    """assign 发请求前的真源版本自查：HEAD ≠ origin/master ⇒ stdout 显式警示。

    非阻断：警示只进 stdout，派单照常继续；任一步取不到（非 git 目录、裸文件
    部署、无 remote 且本地无 origin/master ref）⇒ 静默跳过，零输出；
    HEAD == origin/master（含同一 commit）⇒ 零新增输出行。
    """
    try:
        source_dir = locate_source_checkout()
        if source_dir is None:
            return
        head = resolve_git_head(source_dir)
        if head is None:
            return
        upstream = fetch_remote_master(source_dir)
        if upstream is None:
            return
        if head == upstream:
            return
        for line in source_version_warning_lines(source_dir, head, upstream):
            print(line)
    except Exception:
        return  # 自查绝不阻断派单：任何意外都按「跳过自查」处理，零输出


_BASELINE_PATH_INDEX_CACHE: dict[tuple[str, str], tuple[frozenset[str], frozenset[str]] | None] = {}


def baseline_path_index(repo_root: str, commit: str
                        ) -> tuple[frozenset[str], frozenset[str]] | None:
    """基线提交上的路径索引（(全路径集, 纯文件名集)）；取不到 ⇒ None（fail-open）。

    只读导出树（`git ls-tree -r`）：不建工作区、不 checkout、不改仓库状态。
    同一 (仓根, 提交) 只查一次（缓存）—— 预检每次派单要判几十个候选 token。
    """
    key = (repo_root, commit)
    if key in _BASELINE_PATH_INDEX_CACHE:
        return _BASELINE_PATH_INDEX_CACHE[key]
    code, out, _err = _run_git(repo_root, ["ls-tree", "-r", "--name-only", commit, "--"])
    if code != 0:
        _BASELINE_PATH_INDEX_CACHE[key] = None
        return None
    paths = frozenset(line.strip() for line in out.splitlines() if line.strip())
    names = frozenset(path.rsplit("/", 1)[-1] for path in paths)
    index = (paths, names)
    _BASELINE_PATH_INDEX_CACHE[key] = index
    return index


def baseline_path_hit(repo_root: str, commit: str, token: str) -> bool:
    """token 在基线上命中已存在的文件 / 目录路径吗（规则表 A7）。

    三种命中都算：精确路径 / 目录前缀 / 纯文件名（basename）。
    """
    index = baseline_path_index(repo_root, commit)
    if index is None:
        return False
    paths, names = index
    if token in paths:
        return True
    prefix = token.rstrip("/") + "/"
    if any(path.startswith(prefix) for path in paths):
        return True
    if "/" not in token and token in names:
        return True
    return False


def scan_identifier_references(repo_root: str, commit: str,
                              identifier: str) -> tuple[list[str] | None, str]:
    """在基线的**只读导出树**上 grep 标识符，回报引用它的文件清单。

    只读导出树 = `git grep <sha>`：不建工作区、不 checkout、不改仓库状态。
    失败 ⇒ (None, 原因) ⇒ 预检 fail-open（放行 + 警告）。
    """
    code, out, err = _run_git(
        repo_root, ["grep", "-l", "-I", "-F", "-e", identifier, commit, "--"])
    if code not in (0, 1):
        return None, f"git grep exit {code}（{err.strip() or out.strip()}）"
    files: list[str] = []
    for line in out.splitlines():
        path = line.strip()
        if not path:
            continue
        # `git grep <tree>` 的输出前缀是 `<tree-ish>:` —— 只取路径部分。
        if ":" in path:
            path = path.split(":", 1)[1]
        if path:
            files.append(path)
    return files, ""


def _reference_scan_exclusion(path: str) -> str | None:
    """这条引用是否被规则表 A4 排除；排除时返回排除项名字（否则 None）。"""
    for name, pattern in REFERENCE_SCAN_EXCLUDES:
        if pattern.search(path):
            return name
    return None


def _path_covered_by(path: str, normalized_allowed: list[str]) -> bool:
    """文件是否落在写范围内（口径与门禁 G2 一致：相等或路径段前缀之下）。"""
    for allowed in normalized_allowed:
        if path == allowed or path.startswith(allowed + "/"):
            return True
    return False


def find_uncovered_reference_files(reference_files: list[str],
                                    allowed_paths: list[str]) -> list[str]:
    """引用文件里没被写范围覆盖的那些（口径与门禁 G2 一致）。"""
    normalized_allowed = [
        normalized for entry in allowed_paths
        if (normalized := _normalize_scope_entry(entry))
    ]
    return sorted(path for path in reference_files
                  if not _path_covered_by(path, normalized_allowed))


def precheck_reference_coverage(texts: list[str], allowed_paths: list[str],
                                base_ref: str,
                                repo_root: str | None = None) -> tuple[list[str], list[str]]:
    """预检 A：合同点名的删除/改名标识符 ⇒ 基线引用处必须都在写范围内。

    texts 是合同文本（prompt / SPEC / 编组任务 brief 的 requirements 与 constraints）。
    返回 (violations, warnings)：
      - violations 非空 ⇒ 派单前拒收（逐条点名：哪个标识符、哪几个引用文件没被覆盖）；
      - 只有 warnings ⇒ 放行（识别不了的部分），但绝不静默（警告进 stderr）。
    """
    violations: list[str] = []
    warnings: list[str] = []
    targets: list[tuple[str, str, str]] = []
    seen_targets: set[str] = set()
    root, reason = resolve_repo_root(repo_root)
    if root is None:
        return [], [f"预检 A 跳过：{reason}（fail-open 放行）"]
    commit, reason = resolve_base_commit(root, base_ref)
    if commit is None:
        return [], [f"预检 A 跳过：{reason}（fail-open 放行）"]
    # 基线路径索引只读一次（R3 配对收敛 ②）：三条判定通道共用，零额外 git 调用。
    baseline = BaselinePaths(root, commit)
    # 规则表 A6 留痕：触发词嵌在名字 / 路径里 ⇒ 那是名字不是删除动作（不拦，但留痕）。
    name_only_runs: list[str] = []
    seen_name_only_runs: set[str] = set()
    for text in texts:
        for run in find_name_only_triggers(text, baseline):
            if run in seen_name_only_runs:
                continue
            seen_name_only_runs.add(run)
            name_only_runs.append(run)
    for run in name_only_runs:
        hit = "，在基线上命中已存在的文件 / 目录路径" \
            if baseline.exact_or_prefix_or_basename_hit(run) else ""
        warnings.append(
            f"预检 A：删除 / 改名触发词出现在名字 / 路径「{run}」内{hit}"
            f" —— 那是名字不是删除动作，不按删除动作点名的对象")
    # R3 配对收敛：动词-对象配对先于引用扫描 —— 收集真目标与裸 token 警告。
    path_targets: list[str] = []
    seen_path_targets: set[str] = set()
    for text in texts:
        for path in find_path_removal_targets(text, baseline):
            if path in seen_path_targets:
                continue
            seen_path_targets.add(path)
            path_targets.append(path)
    for text in texts:
        text_targets, text_warnings = find_identifier_targets(text, baseline)
        for target in text_targets:
            if target[2] in seen_targets:
                continue
            seen_targets.add(target[2])
            targets.append(target)
        for entry in text_warnings:
            if entry not in warnings:
                warnings.append(entry)
    normalized_allowed = [
        normalized for entry in allowed_paths
        if (normalized := _normalize_scope_entry(entry))
    ]
    for rule_id, kind, identifier in targets:
        # 规则表 A7（R3 重述）：目标 token 命中基线上已存在的文件 / 目录路径 ⇒
        # 那是既有代码的路径提及，不是「删除动作点名的引用扫描对象」⇒ 豁免
        # （不拿它去 grep 引用处）。R3 起路径形态 / 基线命中目标在下方 A8 桥接段
        # 判授权面 —— 豁免的是「grep 引用处」，不是「删除目标越界判定」。
        if _looks_like_path_token(identifier) and \
                baseline.exact_or_prefix_or_basename_hit(identifier):
            warnings.append(
                f"预检 A：目标「{identifier}」在基线 {base_ref} 上命中已存在的文件 / 目录路径"
                f" —— 那是既有代码的路径提及，不按删除动作点名的对象（豁免）")
            continue
        files, reason = scan_identifier_references(root, commit, identifier)
        if files is None:
            warnings.append(
                f"预检 A：标识符「{identifier}」的引用扫描失败（{reason}）—— 放行（fail-open）")
            continue
        excluded: list[str] = []
        candidates: list[str] = []
        for path in files:
            skipped = _reference_scan_exclusion(path)
            if skipped is not None:
                excluded.append(f"{path}（{skipped}）")
                continue
            candidates.append(path)
        if excluded:
            warnings.append(
                f"预检 A：标识符「{identifier}」在散文类文件里的提及未计入代码引用："
                f"{'、'.join(excluded)}")
        uncovered = find_uncovered_reference_files(candidates, allowed_paths)
        if uncovered:
            violations.append(
                f"标识符「{identifier}」（{kind} · 规则 {rule_id}）在基线 {base_ref} 上的引用处"
                f"不在写范围内：{'、'.join(uncovered)}")
    # 规则表 A8：真删除指令（路径形态）—— 删除目标本身必须在写范围内。
    # R3 桥接段：标识符通道收进来的路径形态 / 基线命中目标并入同一清单 ——
    # 「删除 delete-guard.ts」（纯文件名，A9 词表）与「删除 src/foo.ts」（带目录）
    # 同尺判授权面，路径形态的真目标不再漏判（不漏真删除）。
    # 桥接条件 = 配对判定放行的同一条（路径形态或基线命中）：裸 token 已在
    # find_identifier_targets 里降级成警告，根本进不了 targets。
    for identifier in (candidate for _, _, candidate in targets
                       if candidate not in path_targets):
        if _token_has_path_shape(identifier) or \
                baseline.exact_or_prefix_or_basename_hit(identifier):
            path_targets.append(identifier)
    for path in path_targets:
        if not baseline.exact_or_prefix_or_basename_hit(path):
            warnings.append(
                f"预检 A：删除目标「{path}」在基线 {base_ref} 上不存在 —— 无可删对象，"
                f"放行（fail-open）")
            continue
        if not _path_covered_by(path, normalized_allowed):
            violations.append(
                f"删除目标「{path}」（remove · 规则 remove-verb）不在写范围内"
                f" —— 真要删除它就得改它")
    return violations, warnings


# 预检 A 的「删除目标越界」条目前缀（文案分流用；标识符引用处越界条目不带此前缀）。
PATH_REMOVAL_VIOLATION_PREFIX = "删除目标「"


def reference_scope_violation_message(violations: list[str]) -> str:
    """预检 A 的拒收文案（逐条点名）。

    两类条目各自成句：标识符引用处越界 / 删除目标本身越界。只有前者时逐字不变。
    """
    identifier_entries = [entry for entry in violations
                          if not entry.startswith(PATH_REMOVAL_VIOLATION_PREFIX)]
    path_entries = [entry for entry in violations
                    if entry.startswith(PATH_REMOVAL_VIOLATION_PREFIX)]
    parts: list[str] = []
    if identifier_entries:
        parts.append("合同点名的删除/改名标识符在基线上的引用处不在写范围内："
                     + "；".join(identifier_entries)
                     + " —— 把这些文件补进 allowedPaths 后再派单")
    if path_entries:
        parts.append("合同点名的删除目标不在写范围内："
                     + "；".join(path_entries)
                     + " —— 把这些目标补进 allowedPaths 后再派单")
    return "；".join(parts) + "；本次不派单"


# --- 预检 B 的规则表 -------------------------------------------------------
#
# 规则表 B1：constraints / prompt 文本里「allowed 段」的段首键。
#   只认字面 allowed / allowedPath(s)（大小写不敏感）—— 中文「允许」在合同散文里
#   到处都有（「SPEC 文字允许…」），拿它当段首会把背景叙述误当写范围清单。
CONSTRAINT_ALLOWED_KEY_PATTERN = re.compile(
    r"(?i)(?<![A-Za-z0-9_])(allowed|allowedPaths?)(?![A-Za-z0-9_])\s*[：:=＝]")
CONSTRAINT_FORBIDDEN_KEY_PATTERN = re.compile(
    r"(?i)(?<![A-Za-z0-9_])(forbidden|forbiddenPaths?)(?![A-Za-z0-9_])\s*[：:=＝]")

# 规则表 B2：从 allowed 段里解析「可落到具体路径」的条目。
#   每条 = (规则 id, 正则)。解析不出来的写法一律跳过并打警告（fail-open 于解析）。
CONSTRAINT_PATH_RULES = (
    # B2-1 字面仓库路径（含 X/** 通配 —— 落成目录前缀）。
    ("literal-path", re.compile(
        r"(?<![A-Za-z0-9_.\-/])(?P<path>[A-Za-z0-9_.\-]+(?:/[A-Za-z0-9_.\-*]+)+)")),
    # B2-2 「<目录> 下 <主题> 相关测试」⇒ <目录>/__tests__。
    #    末尾的 (?![A-Za-z0-9_]) 是必需的：否则「__tests__」里的 "test" 会被当成
    #    「测试」二字匹配上，把已有的 __tests__ 目录又派生一层。
    ("dir-scoped-tests", re.compile(
        r"(?<![A-Za-z0-9_.\-/])(?P<dir>[A-Za-z0-9_.\-]+(?:/[A-Za-z0-9_.\-]+)+)"
        r"\s*(?:下|底下|下面的|下的|里面|内|中|里)?\s*"
        r"(?:[A-Za-z0-9_.\-]+\s*)?(?:相关|对应|相应的)?\s*"
        r"(?:测试|用例|测试文件|test|tests|spec)(?![A-Za-z0-9_])")),
    # B2-3 「两者 __tests__」⇒ 前文提到的每个目录各派生一条 <目录>/__tests__。
    ("both-scoped-tests", re.compile(
        r"(?:两者|二者|两个|两者都|both)\s+(?P<suffix>[A-Za-z0-9_.\-/]+)")),
)


def _constraint_allowed_segments(text: str) -> list[str]:
    """切出文本里每个 allowed 键后面的段落。

    段尾取最早者：下一个 forbidden 键、空行、Markdown 标题、同级列表项、文本末尾。
    why 这么收窄：allowed 键后面的散文往往还包含别的路径（术语表、背景叙述），
    把它们当成写范围授权 ⇒ 又一次冤杀。只取「清单本身」这一段。
    """
    segments: list[str] = []
    if not isinstance(text, str) or not text:
        return segments
    lines = text.split("\n")
    for index, line in enumerate(lines):
        match = CONSTRAINT_ALLOWED_KEY_PATTERN.search(line)
        if match is None:
            continue
        indent = len(line) - len(line.lstrip())
        first = line[match.end():]
        forbidden = CONSTRAINT_FORBIDDEN_KEY_PATTERN.search(first)
        if forbidden is not None:
            first = first[:forbidden.start()]
        collected = [first]
        for follow in lines[index + 1:]:
            stripped = follow.strip()
            if not stripped or stripped.startswith("#"):
                break
            follow_indent = len(follow) - len(follow.lstrip())
            if re.match(r"^\s*(?:[-*+]|\d+[.)])\s", follow) and follow_indent <= indent:
                break
            forbidden = CONSTRAINT_FORBIDDEN_KEY_PATTERN.search(follow)
            if forbidden is not None:
                collected.append(follow[:forbidden.start()])
                break
            collected.append(follow)
        segments.append("\n".join(collected))
    return segments


# --- 预检 B 的规则表 B4：路径 token 的三类分型（mission_1797464289135_53）----
#
# 背景（真实误报）：2026-12-17 07:44 派 mission_1797461042900_42 时，SPEC 说明段里
# 「某目录加双星折叠为该目录」的折叠语义示例带了路径形 token（`dir**` /
# `reports/**` 字面形），被预检 B 当成 allowed 段授权 ⇒ 整单拒派。拦截行为本身
# 正确（零副作用拒绝），定性错了：预检把**说明性示例 token** 当成了授权性提及。
# 预检 B 只把「授权性提及」当授权；分型规则按优先级从上往下判：
#
#   ① 显式写域指令：照做会写盘的句子（把 X 写进 Y / 落盘到 Z / 写到 / 保存为 /
#      输出到 …）—— 路径 token 仍是授权性提及，照旧要求入 allowedPaths；
#   ② 禁止段：禁改 / 不得写 / 不许动 / 不得新增 …—— 本就不该要求入 allowedPaths，
#      其中的路径 token 不作授权性提及；
#   ③ 说明示例：语义示例（例如 / 示例：/ 比如 / 假设 / 如「…」）、对比向量
#      （⇒ / → / 折叠为 / 覆盖 / 压不住 …）、行号引用（x.ts:123）、代码位置引用
#      （`` `x.ts` ``、`foo(x.ts)`、.md / .json 文档路径）—— 说明文字不是授权。
#
# 兜底口径不变：分型判不准 ⇒ 不当授权性提及（放行 + 警告），绝不静默冤杀。

# B4-①：显式写域指令触发词 —— 照做会写盘的动词短语。
WRITE_INSTRUCTION_RULES = (
    r"(?:把|将)[^。；\n]{0,24}?(?:写入|写进|写到|落盘|落盘到|落进|存入|保存为|存成|输出到|拷贝到|复制到|写入到)",
    r"(?:写入|写进|写到|落盘|落盘到|落进|存入|保存为|存成|输出到|拷贝到|复制到|写入到)[^。；\n]{0,24}?(?:之内|里面|内|中|下)",
    r"(?:落盘到|写到|保存为|存为|输出到|拷贝到|复制到)",
)

# B4-②：禁止段触发词 —— 禁止性动词短语。
PROHIBITION_RULES = (
    r"(?:不得?|不许|不准|禁止|严禁|切勿|勿|不要|不能)[^。；\n]{0,16}?(?:写入|写进|写到|改动|修改|增删|新增|动|碰|改|触及|越过|越出)",
    r"(?:禁改|禁写|禁动|不许动|不许改|不许写)",
    r"(?:forbidden|forbiddenPaths?)(?![A-Za-z0-9_])",
)

# B4-③：说明示例触发词 —— 语义示例 / 对比向量。
EXEMPLAR_RULES = (
    # 语义示例：例如 / 示例：/ 比如 / 假设 / 举例 / 演示 / 示意 / 比方说。
    r"(?:例如|比如|譬如|举例|比方说|假设|假定|示意|演示|示例[:：]?|样例[:：]?)",
    # 对比向量：⇒ → 折叠为 等价于 覆盖 压住 压不住 覆盖不到 覆盖不了 折成 折叠成。
    r"(?:折叠为|折叠成|折成|等价于|⇒|→|↦|覆盖|压住|压不住|覆盖不到|覆盖不了)",
)

# 每类分型的编译正则（模块加载时编译一次）。
_WRITE_INSTRUCTION_RES = tuple(re.compile(rule) for rule in WRITE_INSTRUCTION_RULES)
_PROHIBITION_RES = tuple(re.compile(rule) for rule in PROHIBITION_RULES)
_EXEMPLAR_RES = tuple(re.compile(rule) for rule in EXEMPLAR_RULES)

# 行号引用（`x.ts:123`）的 token 级判定；代码位置引用按「整段被反引号包裹」判。
_LINE_REF_TOKEN_RE = re.compile(
    r"[A-Za-z0-9_./\-]+\.(?:ts|tsx|js|mjs|cjs|py|md|json)?:[0-9]+$")
_BACKTICK_RE = re.compile(r"`[^`]*`")

# B2-1 字面路径规则的正则引用（classify 与 extract 必须用同一把提取尺）。
_CONSTRAINT_LITERAL_PATH_RE = CONSTRAINT_PATH_RULES[0][1]

# 清单纯形态位置：token 之前（自本行 allowed 值起点起）只有路径条目 + 清单分隔
# （、,，;；空白 / 列表符 / 与和或 / allowed 键）⇒ 这个 token 就是授权清单本身，
# 无需触发词即判授权性提及。按 token 前置文本判而不是按整行判：混排行
# （「allowed：src/app；禁改 src/app/legacy；」）里两个 token 各判各的。
_PATHISH_SEGMENT = r"[A-Za-z0-9_.\-]+(?:/[A-Za-z0-9_.\-*]+)+"
_PATHISH_TOKEN_RE = re.compile(_PATHISH_SEGMENT)
_SCOPE_LIST_NOISE_RE = re.compile(
    r"(?:allowed|allowedpaths?|allowed_paths?|写范围|[\s、,，;；。：:=＝]|"
    r"[-*+]|\d+[.)]|[与和或])*",
    re.IGNORECASE)

_CLASSIFICATION_LABELS = {
    "write": "显式写域指令",
    "prohibition": "禁止段",
    "exemplar": "说明示例",
    "unclassified": "分型判不准",
}


def _is_pure_scope_list_position(before: str) -> bool:
    """token 前置文本是「清单纯形态」⇒ token 本身就是授权清单条目。"""
    stripped = _PATHISH_TOKEN_RE.sub(" ", before)
    return _SCOPE_LIST_NOISE_RE.fullmatch(stripped) is not None


def _is_line_or_code_position_reference(token: str, line: str) -> bool:
    """token 本身是行号引用，或所在行里被反引号整段包裹 ⇒ 说明性，不作授权。"""
    if _LINE_REF_TOKEN_RE.match(token):
        return True
    return any(match.group(0)[1:-1].strip() == token
               for match in _BACKTICK_RE.finditer(line))


def _classify_path_token(raw_token: str, candidate: str,
                         line: str, before: str) -> str:
    """给一个字面路径 token 定性（规则表 B4，按优先级从上往下）。

    raw_token 是段里的原始匹配文本，candidate 是归一后的条目，line 是 token
    所在行。返回值四类：
      "write"        ⇒ 授权性提及（显式写域指令 / 清单纯形态行），照旧要求入
                       allowedPaths；
      "prohibition"  ⇒ 禁止段里的提及，本就不该要求入 allowedPaths；
      "exemplar"     ⇒ 说明性示例（语义示例 / 对比向量 / 行号与代码位置引用），
                       说明文字不是授权；
      "unclassified" ⇒ 分型判不准 ⇒ fail-open（放行 + 警告），不当授权性提及。
    """
    if _is_pure_scope_list_position(before):
        return "write"  # 清单纯形态：token 就是授权清单本身。
    if any(pattern.search(line) for pattern in _WRITE_INSTRUCTION_RES):
        return "write"
    if any(pattern.search(line) for pattern in _PROHIBITION_RES):
        return "prohibition"
    if any(pattern.search(line) for pattern in _EXEMPLAR_RES):
        return "exemplar"
    # 行号引用 `x.ts:123`：字面规则只会切出 `:123` 之前的路径部分，所以按
    # 「行内存在以该 token 开头的行号引用」判，而不是只看 token 本身。
    for line_match in _LINE_REF_TOKEN_RE.finditer(line):
        referenced = line_match.group(0)
        if referenced.startswith(raw_token) or referenced.startswith(candidate):
            return "exemplar"
    if _is_line_or_code_position_reference(raw_token, line) or \
            _is_line_or_code_position_reference(candidate, line):
        return "exemplar"
    return "unclassified"


def classify_path_tokens(segment: str) -> tuple[list[tuple[str, str, str]], list[str]]:
    """对一个 allowed 段做字面路径 token 提取与三类分型（规则表 B4）。

    返回 [(归一后 token, 分型, 原始匹配文本), …]（保序、按候选去重）与警告清单：
      - write        ⇒ 授权性提及，照旧参与覆盖拦截；
      - prohibition  ⇒ 禁止段提及，跳过（警告留痕）；
      - exemplar     ⇒ 说明示例，跳过（警告留痕）；
      - unclassified ⇒ 判不准，fail-open 跳过（警告留痕，绝不静默冤杀）。
    """
    tokens: list[tuple[str, str, str]] = []
    warnings: list[str] = []
    seen: set[str] = set()
    value_start = 0
    key_match = CONSTRAINT_ALLOWED_KEY_PATTERN.search(segment)
    if key_match is not None:
        value_start = key_match.end()
    for match in _CONSTRAINT_LITERAL_PATH_RE.finditer(segment):
        raw_token = match.group(0)
        candidate = _normalize_constraint_path(match.group("path"))
        if candidate is None or candidate in seen:
            continue
        seen.add(candidate)
        line_start = segment.rfind("\n", 0, match.start()) + 1
        line_end = segment.find("\n", match.end())
        if line_end == -1:
            line_end = len(segment)
        line = segment[line_start:line_end]
        before = segment[max(line_start, value_start):match.start()]
        kind = _classify_path_token(raw_token, candidate, line, before)
        if kind != "write":
            warnings.append(
                f"预检 B：allowed 段里的「{candidate}」分型为"
                f"{_CLASSIFICATION_LABELS[kind]}（非授权性提及）—— "
                f"不判入 allowedPaths（fail-open 放行）")
        tokens.append((candidate, kind, raw_token))
    return tokens, warnings


def classify_dir_scoped_directory(match_text: str, directory: str,
                                  segment: str) -> str:
    """给 dir-scoped-tests 规则切出的 <目录> 定性（规则表 B4 同一把尺）。

    B2-2「<目录> 下 X 相关测试」本身是显式写域指令句式（授权形态），所以
    缺省（判不准）按 write 处理，保持既有拦截语义零回退 —— 只有 token 附近
    明确出现禁止段 / 说明示例触发词时才改判跳过。
    返回 "write" / "prohibition" / "exemplar"（unclassified 不会出现）。
    """
    position = segment.find(match_text)
    if position == -1:
        return "write"
    line_start = segment.rfind("\n", 0, position) + 1
    line_end = segment.find("\n", position + len(match_text))
    if line_end == -1:
        line_end = len(segment)
    line = segment[line_start:line_end]
    # 触发词只看匹配短语之前的紧邻窗口（16 字符）：混排行里「例如 X 下 Y 相关
    # 测试」与「…；另外 X 下 Y 相关测试」要各判各的，整行判会把真实授权误杀。
    window = line[max(0, position - line_start - 16):position - line_start] + match_text
    if any(pattern.search(window) for pattern in _PROHIBITION_RES):
        return "prohibition"
    if any(pattern.search(window) for pattern in _EXEMPLAR_RES):
        return "exemplar"
    return "write"


def _normalize_constraint_path(raw: str) -> str | None:
    """把一条解析出来的路径归一成 repo-relative 前缀；认不出返回 None。"""
    text = str(raw).strip().rstrip("；;，,、。 \t")
    if text.endswith("/**"):
        text = text[:-3]
    normalized = _normalize_scope_entry(text)
    if not normalized or not _is_valid_scope_entry(normalized):
        return None
    return normalized


def _join_scope(directory: str, suffix: str) -> str | None:
    """把 <目录> 与 <后缀> 拼成一条 repo-relative 前缀。"""
    cleaned = str(suffix).strip().strip("/")
    if not cleaned:
        return None
    candidate = f"{directory}/{cleaned}"
    return _normalize_constraint_path(candidate)


def extract_constraint_paths(text: str) -> tuple[list[str], list[str]]:
    """从 allowed 段里解析出可落到具体路径的条目（规则表 B1/B2/B4）。

    返回 (路径清单, 警告清单)：
      - 路径清单里每条都是**归一后**的 repo-relative 前缀，且只含**授权性提及**
        （分型 write，规则表 B4）：说明示例 / 禁止段 / 判不准的 token 一律不入清单
        （说明文字不是授权；判不准 fail-open，放行 + 警告）；
      - 解析不出来的写法（认不出目录、认不出指代对象）进警告清单，不静默。
    """
    paths: list[str] = []
    warnings: list[str] = []
    seen: set[str] = set()
    for segment in _constraint_allowed_segments(text):
        literal_dirs: list[str] = []
        # 规则表 B4：先对本段的字面路径 token 做三类分型 —— 只有显式写域指令
        # （write）才算授权性提及；其余分型（禁止段 / 说明示例 / 判不准）跳过
        # 并留警告，绝不静默。
        classified: dict[str, str] = {}
        classified_tokens, classified_warnings = classify_path_tokens(segment)
        warnings.extend(classified_warnings)
        for candidate, kind, _raw in classified_tokens:
            classified[candidate] = kind
        for rule_id, pattern in CONSTRAINT_PATH_RULES:
            for match in pattern.finditer(segment):
                if rule_id == "literal-path":
                    candidate = _normalize_constraint_path(match.group("path"))
                    if candidate is None:
                        continue
                    if classified.get(candidate, "unclassified") != "write":
                        continue  # 分型非授权性提及：警告已在 classify_path_tokens 留痕。
                    literal_dirs.append(candidate)
                elif rule_id == "dir-scoped-tests":
                    directory = _normalize_constraint_path(match.group("dir"))
                    if directory is None:
                        continue
                    if classify_dir_scoped_directory(
                            match.group(0), directory, segment) != "write":
                        warnings.append(
                            f"预检 B：allowed 段里的「{match.group(0).strip()}」"
                            f"分型为非授权性提及（禁止段 / 说明示例）—— "
                            f"不判入 allowedPaths（fail-open 放行）")
                        continue
                    if _looks_like_file_entry(directory.rsplit("/", 1)[-1]):
                        # 「<文件> 相关测试」不是目录级授权 —— 只当字面路径处理。
                        continue
                    candidate = _join_scope(directory, TEST_SCOPE_DIR_NAME)
                else:  # both-scoped-tests
                    directories = [
                        directory for directory in literal_dirs
                        if not _looks_like_file_entry(directory.rsplit("/", 1)[-1])
                    ]
                    if not directories:
                        warnings.append(
                            f"预检 B：allowed 段里的「{match.group(0).strip()}」指代不明 —— "
                            f"跳过（fail-open 放行）")
                        continue
                    for directory in directories:
                        candidate = _join_scope(directory, match.group("suffix"))
                        if candidate and candidate not in seen:
                            seen.add(candidate)
                            paths.append(candidate)
                    continue
                if candidate and candidate not in seen:
                    seen.add(candidate)
                    paths.append(candidate)
    return paths, warnings


def _paths_comparable(left: str, right: str) -> bool:
    """两条路径是否落在同一目录树上（相等 / 一方是另一方的祖先）。"""
    return (left == right
            or left.startswith(right + "/")
            or right.startswith(left + "/"))


def find_uncovered_constraint_paths(constraint_paths: list[str],
                                    allowed_paths: list[str]) -> list[str]:
    """allowed 段授权的路径里，与合同写范围**不可比**的那些（即漏列）。

    口径：不可比 = 两条路径不在同一目录树上 —— worker 照 allowed 段去写，
    G2 一定判 write_scope_violation。可比（含「合同只列了其中某个具体文件」这种
    收窄）一律放行：宁可漏检也不冤杀。
    """
    normalized_allowed = [
        normalized for entry in allowed_paths
        if _is_valid_scope_entry(normalized := _normalize_scope_entry(entry))
    ]
    uncovered: list[str] = []
    for path in constraint_paths:
        if not any(_paths_comparable(path, allowed) for allowed in normalized_allowed):
            uncovered.append(path)
    return uncovered


def precheck_constraint_coverage(texts: list[str],
                                 allowed_paths: list[str]) -> tuple[list[str], list[str]]:
    """预检 B：allowed 段授权的路径必须都在合同的写范围（含派生集合）之内。

    返回 (violations, warnings)：
      - violations 非空 ⇒ 派单前拒收，逐条点名漏了哪条；
      - 只有 warnings ⇒ 放行（识别不了的部分），但绝不静默。
    """
    violations: list[str] = []
    warnings: list[str] = []
    paths: list[str] = []
    seen: set[str] = set()
    for text in texts:
        extracted, extracted_warnings = extract_constraint_paths(text)
        warnings.extend(extracted_warnings)
        for path in extracted:
            if path not in seen:
                seen.add(path)
                paths.append(path)
    uncovered = find_uncovered_constraint_paths(paths, allowed_paths)
    if uncovered:
        violations.append(
            f"allowed 段授权了 {'、'.join(f'「{entry}」' for entry in uncovered)}，"
            f"但它不在合同的 allowedPaths（含派生 __tests__ 集合）之内")
    return violations, warnings


def constraint_scope_violation_message(violations: list[str]) -> str:
    """预检 B 的拒收文案（逐条点名漏了哪条）。"""
    entries = "；".join(violations)
    return (f"编组任务 constraints / 合同文本的 allowed 段授权了合同写范围之外的路径："
            f"{entries} —— worker 照做必被 G2 判 write_scope_violation；本次不派单")


def constraint_scope_exemption_message(violations: list[str]) -> str:
    """出口 C（@since task_1798217753500_37 · mission_1798192103818_6 案卷③）：
    预检 B 从拒派**降级为警告放行**（fail-open 留痕，不静默）。

    why：allowed 段是**历史授权**（上一轮合同原样继承，实证 task_1798192047722_6
    第三拒：constraints allowed 段点名 task-service.ts 与 src/app/__tests__），
    与本单写范围不同源是常态而非异常 —— 把它当拒派理由会让任何历史授权文本
    都派不出单。降级后：violations 照常计算、逐条点名，但语义从「本次不派单」
    改为「警告放行（审计留痕）」；G2 交付门禁仍按同一份合同判越界。"""
    entries = "；".join(violations)
    return (f"派单合同一致性预检：编组任务 constraints / 合同文本的 allowed 段授权了"
            f"合同写范围之外的路径：{entries}；警告放行（审计留痕）—— "
            f"allowed 段是历史授权，不强制继承进本单写范围；"
            f"G2 交付门禁仍按同一份合同判越界。")


_DELIVERABLE_PATH_TOKEN = re.compile(
    r"(?<![A-Za-z0-9_.@/-])([A-Za-z0-9_.@][A-Za-z0-9_.@/-]*/[A-Za-z0-9_.@/-]+)")

# --- 占位形态路径（@since task_1797514271846_72 · mission_1797513983405_90）------
#
# 事故形态（task_1797504099445_16）：编组 brief.deliverables 写的是**占位形态**路径
#   （reports/weak-model/task_<id>.md），合同 allowedPaths 未含 reports/weak-model；
#   预检对占位文件名**识别不出** ⇒ fail-open 放行 ⇒ worker 照 brief 写出真实报告
#   路径 ⇒ G2 write_scope_violation ⇒ 任务 failed、编组 cancelled，整轮白跑约 18 分钟。
#
# 判定口径（**占位形态按前缀目录归口校验**）：
#   占位路径     = 含 <…> 占位段的路径 token（reports/weak-model/task_<id>.md）；
#   已知目录前缀 = **第一个占位段之前**的目录段 ——
#                  reports/weak-model/task_<id>.md ⇒ reports/weak-model；
#                  reports/<dir>/x.md             ⇒ reports；
#                  task_<id>.md                   ⇒ 无（占位段在首段）；
#   覆盖判定     = allowedPaths 是否覆盖该前缀目录（_path_covers，与 MCP 侧
#                  isPathPrefix 同一把尺）⇒ 覆盖则放行；未覆盖 ⇒ 拒派前预检失败，
#                  报错点名「占位形态按前缀目录归口校验」并给出缺失目录；
#   完全解析不了 = 解析不出已知目录前缀 ⇒ **fail-open 放行 + 警告**（不静默，
#                  也不借机收紧成一律拒派）。
#
# 口径与 MCP 侧 deliverable-intent.ts **逐字对齐**（跨语言同一把尺；跨层守卫见
# src/stratix-gateway/mcp/tools/__tests__/task-deliverable-scope-preflight.test.ts
# 的「两侧逐字同源」用例）。
_DELIVERABLE_PLACEHOLDER_TOKEN = re.compile(
    r"(?<![A-Za-z0-9_.@/-])((?:[A-Za-z0-9_.@<>/-]*<[^<>\n]*>[A-Za-z0-9_.@<>/-]*))")
_PLACEHOLDER_SEGMENT_RE = re.compile(r"<[^<>\n/]*>")


def _is_placeholder_path(path: str) -> bool:
    """这个 token 是不是占位形态路径（含 <…> 占位段）。"""
    return bool(_PLACEHOLDER_SEGMENT_RE.search(path))


def _placeholder_directory_prefix(path: str) -> str | None:
    """占位路径的**已知目录前缀**（第一个占位段之前的目录段）；没有则 None。

    reports/weak-model/task_<id>.md ⇒ reports/weak-model
    reports/<dir>/x.md             ⇒ reports
    task_<id>.md                   ⇒ None（占位段在首段 ⇒ 没有已知目录前缀）
    """
    segments = _normalize_scope_entry(path).split("/")
    for index, segment in enumerate(segments):
        if "<" in segment:
            prefix = "/".join(segments[:index])
            return prefix or None
    return None


def _placeholder_looks_like_path(candidate: str) -> bool:
    """占位 token 像不像一条路径（含斜杠，或带扩展名的文件名）。

    why 要这道闸：散文里的「<your-id>」这类纯占位记号没有路径形态 ⇒ 不提取
    （提取了也判不出目录前缀，只会变成噪声警告）。
    """
    if "/" in candidate:
        return True
    basename = _normalize_scope_entry(candidate).rsplit("/", 1)[-1]
    return _looks_like_file_entry(basename)


def _placeholder_scope_warning(path: str) -> str:
    """占位路径判不了时的 fail-open 警告文案（与 MCP 侧逐字同源）。"""
    return (f"交付物预检：占位路径「{path}」解析不出已知目录前缀"
            f"（占位形态按前缀目录归口校验判不了）—— 放行（fail-open）")


def _follows_wildcard_metacharacter(text: str, index: int) -> bool:
    """通配残段守卫（@since task_1798577569358_3 · mission_1798575544564_13）：

    候选起锚处的前一个字符是 glob 元字符（* 或 ?）**且**再往前紧贴 ASCII 字母/数字/
    下划线 ⇒ 该候选是**通配词元内部断出的残段**（`package*.json/vendor/` 里从 `.json`
    起锚的 `.json/vendor/`），不是真路径 —— 提取了就是幻影 token（实证
    mission_1798572022726_45 三连：①合同归一拒「package*.json」②预检拒
    「未被 allowedPaths 覆盖：「.json/vendor/」」③交付点验假缺项「缺 1/4」）。

    why 再往前那一位要是 ASCII 字母/数字：强调记号（`*reports/x.md*`）的前字符虽是 *，
    但再往前是空白/标点/行首 —— 那是真路径，照常提取；只有「字词直接粘着星号」的
    `package*.json` 形态才是通配断点（宁少提取、不误杀真落点）。

    why 不把 * 请进字符类：字符类收 * 会把真 glob（`vendor/**`）整段提出来，而本分词面
    **不支持 glob 形态**（docs/MCP-SPEC.md §2.2：仅尾缀 /** 折叠，那是 allowedPaths
    授权面的写法，不属于 deliverables 散文分词）—— 通配词元残段一律不提。

    why 不是放宽校验：真非法通配符（`package*.json` 进写范围合同）由合同归一层
    （@stratix-rts/task-engine 的 normalizeTaskDeliveryContract）照旧拒收，判据一字不动；
    这道守卫只管「散文分词不产幻影」—— 残段不是路径，不提取 ≠ 放行。
    与 MCP 侧 deliverable-intent.ts 的 followsWildcardMetacharacter 同源。
    """
    if index <= 0:
        return False
    if text[index - 1] not in ("*", "?"):
        return False
    if index - 2 < 0:
        return False
    return bool(re.match(r"[A-Za-z0-9_]", text[index - 2]))


def _extract_deliverable_path_candidates(text: str) -> list[tuple[int, str]]:
    """抽出文本里的全部路径字面量（保序，带位置）。"""
    found: list[tuple[int, str]] = []
    placeholder_spans: list[tuple[int, int]] = []
    for match in _DELIVERABLE_PLACEHOLDER_TOKEN.finditer(text):
        candidate = match.group(1)
        if "http" in candidate.lower():
            continue
        # 通配残段守卫：前字符是 * / ? ⇒ glob 残段
        # （package*.json/task_<id>.md ⇒ .json/task_<id>.md），不是真路径 —— 不提取。
        if _follows_wildcard_metacharacter(text, match.start(1)):
            continue
        if not _placeholder_looks_like_path(candidate):
            continue
        if not _is_valid_scope_entry(_normalize_scope_entry(candidate)):
            continue
        start = match.start(1)
        placeholder_spans.append((start, start + len(candidate)))
        found.append((start, candidate))
    for match in _DELIVERABLE_PATH_TOKEN.finditer(text):
        candidate = match.group(1)
        if "http" in candidate.lower():
            continue
        start = match.start(1)
        # 通配残段守卫：前字符是 * / ? ⇒ glob 残段，不提取（幻影 token 的直接成因，
        # mission_1798572022726_45 逐字复现：package*.json/vendor/ 曾产出 .json/vendor/）。
        if _follows_wildcard_metacharacter(text, start):
            continue
        # 占位路径的**部分匹配**（reports/weak-model/task_）不重复计入 ——
        # 同一段文本只按占位形态判一次（否则同一个 token 被记两条）。
        if any(begin <= start and start + len(candidate) <= end
               for begin, end in placeholder_spans):
            continue
        directory = candidate.endswith("/")
        normalized = _normalize_scope_entry(candidate)
        if not _is_valid_scope_entry(normalized):
            continue
        if not directory and not _looks_like_file_entry(normalized.rsplit("/", 1)[-1]):
            continue
        found.append((start, candidate))
    return sorted(found, key=lambda item: item[0])


# 读 / 写意图词表与 MCP 侧 deliverable-intent.ts 同源；认不出时默认判写。
_READ_INTENT_MARKERS = (
    "先读", "只读", "仅读", "通读", "阅读", "查阅", "参考", "参照",
    "术语按", "术语以", "遵循", "依照", "比照",
)
_WRITE_INTENT_MARKERS = (
    "交付", "产出", "输出", "生成", "新建", "创建", "修改", "改动", "改写",
    "删除", "追加", "提交", "发布", "合入", "落地", "写入", "写",
)

# 否定禁令词表（@since task_1798201245503_33 · mission_1798178011642_17）——
# 与 MCP 侧 src/stratix-gateway/mcp/tools/contract-consistency.ts 的
# NEGATIVE_PROHIBITION_STEMS × NEGATIVE_PROHIBITION_VERBS **同源**。
#
# 事故形态（实证 task_1798177835749_12 派单）：SPEC 正文一句
#   「**不要改 `src/stratix-gateway/mcp/types.ts`**（并行在途单占用）」
# 被分型判成**写语义**（必动触点）⇒ 反判「合同自相矛盾（要求动却禁改）」⇒
# 危险方向：诱导派单方错误扩大 forbidden 红线。
#
# why 词干 × 动词笛卡尔积（程序化生成）：禁令句式形态极多（不要改 / 不许动 /
#   不得动 / 严禁改 / 不可碰 / 勿写 …）—— 逐条手写必然漏，漏一条就等于
#   「禁令句被当成授权句」。动词只收动宾型落点动词 ⇒ 不会把「不依赖 / 不涉及」
#   这类普通否定误判成禁令（那些走读引用档）。
#
# why 再补六个词干（@since task_1798202406040_41 · mission_1798178011642_17）：
#   实测**「不准改 X」「不能改 X」**在两侧仍被判成**授权句**（本侧落 writePaths）
#   ⇒ 与本单要消灭的事故形态完全同类。补进来的六个词干语义都是「不是授权」：
#   ① 硬禁令 '不准' / '不能'；② 无需授权 '无需' / '不必' / '不用' / '不需要'
#   （「无需改 X」不是落点，落进 writePaths 同样是误报）。
#   与本文件既有 PROHIBITION_RULES 的整词口径（不得? / 不许 / 不准 / 禁止 /
#   严禁 / 切勿 / 勿 / 不要 / 不能）同源 ⇒ 两侧不再有「一簇判禁令、另一簇判
#   授权」的裂缝。与 MCP 侧 NEGATIVE_PROHIBITION_STEMS **逐字同源**。
_NEGATIVE_PROHIBITION_STEMS = (
    "不要", "不许", "不得", "严禁", "不可", "勿", "别", "不",
    "不准", "不能", "无需", "不必", "不用", "不需要",
)
_NEGATIVE_PROHIBITION_VERBS = (
    "改", "修改", "改动", "动", "碰", "写", "写入", "删除", "新增", "创建", "伪造",
)
_NEGATIVE_PROHIBITION_MARKERS = tuple(sorted(
    {stem + verb
     for stem in _NEGATIVE_PROHIBITION_STEMS
     for verb in _NEGATIVE_PROHIBITION_VERBS},
    key=len, reverse=True))

# 禁令标记全表（生成表 + 旧口径的整词）。
# why 保留「禁改 / 禁写 / 禁动 / 禁止 / 零改动 / 禁伪造 / 不连坐 / 不引」等整词：
#   它们或不成 stem×verb 形态（禁 / 零改动 / 不连坐 / 不引），或是既有口径。
_PROHIBITION_INTENT_MARKERS = _NEGATIVE_PROHIBITION_MARKERS + (
    "禁改", "禁写", "禁动", "禁止", "零改动", "禁伪造", "不连坐", "不引",
)

# 禁令标记**吸收**紧随其后的写动词（'禁止' + '修改' ⇒ 一条禁令标记）——
# 与 MCP 侧 PROHIBITION_ABSORB_VERBS 同源。
# why 需要：禁令句式常写成「禁止**修改** X」「不要**改动** X」—— 若禁令只覆盖到
#   「禁止 / 不要」，紧跟的写动词会被当成独立的**写标记** ⇒ 禁令句又被当成授权句。
_PROHIBITION_ABSORB_VERBS = (
    "修改", "改动", "触碰", "重写", "更改", "新增", "创建", "新建", "删除", "写入",
    "动", "碰", "写", "删",
)

_READ_PATHS_KEY_RE = re.compile(
    r"^\s*(?:[-*+]\s+)?(?:readPaths|read_paths|只读路径|读路径)\s*[:：=＝]",
    re.IGNORECASE)
_READ_PATHS_FENCE_RE = re.compile(r"^\s*```\s*([A-Za-z_][A-Za-z0-9_]*)?\s*$")


def _find_prohibition_spans(line: str) -> list[tuple[int, int]]:
    """扫出一行里的否定禁令标记跨度（左到右最长匹配 + 吸收紧邻写动词）。

    返回 (起, 止) 区间列表。跨度内**不得**再有读 / 写标记 —— 禁令里的动词
    不是授权（'禁止修改 X' 里的 '修改' 是禁令的一部分，不是「要改 X」）。
    """
    spans: list[tuple[int, int]] = []
    index = 0
    while index < len(line):
        best = ""
        for word in _PROHIBITION_INTENT_MARKERS:
            if len(word) <= len(best):
                continue
            if not line.startswith(word, index):
                continue
            best = word
        if not best:
            index += 1
            continue
        end = index + len(best)
        for verb in _PROHIBITION_ABSORB_VERBS:
            if not line.startswith(verb, end):
                continue
            end += len(verb)
            break
        spans.append((index, end))
        index = end
    return spans


def _find_intent_markers(line: str) -> list[tuple[int, str]]:
    """扫一行里的全部意图标记；同一位置命中多个词时取更长的那个。

    三档：read（只读引用）/ write（写语义落点）/ prohibition（否定禁令）。
    禁令标记会**吞掉**自己跨度内的读 / 写标记（禁令里的动词不是授权）。
    """
    by_index: dict[int, tuple[str, int]] = {}
    for kind, words in (("read", _READ_INTENT_MARKERS),
                        ("write", _WRITE_INTENT_MARKERS)):
        for word in words:
            start = 0
            while True:
                index = line.find(word, start)
                if index < 0:
                    break
                existing = by_index.get(index)
                if existing is None or len(word) > existing[1]:
                    by_index[index] = (kind, len(word))
                start = index + len(word)
    for start, end in _find_prohibition_spans(line):
        for index in [index for index in by_index if start <= index < end]:
            del by_index[index]
        by_index[start] = ("prohibition", end - start)
    return [(index, kind) for index, (kind, _length) in sorted(by_index.items())]


def split_deliverable_paths(deliverables) -> dict[str, list[str]]:
    """把 deliverables 拆成写语义与读语义两摞，口径同 MCP 侧预检。"""
    empty = {"writePaths": [], "readPaths": []}
    if not isinstance(deliverables, str):
        return empty
    write: list[str] = []
    read: list[str] = []
    seen_write: set[str] = set()
    seen_read: set[str] = set()

    def push(bucket: list[str], seen: set[str], path: str) -> None:
        if path not in seen:
            seen.add(path)
            bucket.append(path)

    in_read_paths_fence = False
    read_paths_continuation = False
    for raw_line in deliverables.split("\n"):
        line = raw_line.removesuffix("\r")
        fence = _READ_PATHS_FENCE_RE.match(line)
        if fence:
            if in_read_paths_fence:
                in_read_paths_fence = False
                continue
            if fence.group(1) and re.fullmatch(
                    r"read_?paths", fence.group(1), re.IGNORECASE):
                in_read_paths_fence = True
                continue
            continue
        if in_read_paths_fence:
            for _index, candidate in _extract_deliverable_path_candidates(line):
                push(read, seen_read, candidate)
            continue

        key = _READ_PATHS_KEY_RE.match(line)
        if key:
            for _index, candidate in _extract_deliverable_path_candidates(line[key.end():]):
                push(read, seen_read, candidate)
            read_paths_continuation = True
            continue
        if read_paths_continuation:
            if not line.strip():
                read_paths_continuation = False
                continue
            if re.match(r"\s", line):
                for _index, candidate in _extract_deliverable_path_candidates(line):
                    push(read, seen_read, candidate)
                continue
            read_paths_continuation = False

        markers = _find_intent_markers(line)
        has_write = any(kind == "write" for _index, kind in markers)
        has_read = any(kind == "read" for _index, kind in markers)
        has_prohibition = any(kind == "prohibition" for _index, kind in markers)
        for index, candidate in _extract_deliverable_path_candidates(line):
            # 最近的前驱标记定档（口径同 MCP 侧 classifyDeclaredIntent）。
            before = None
            for marker_index, kind in markers:
                if marker_index >= index:
                    break
                before = kind
            # 否定禁令句里的路径是**禁令**，不是授权 ⇒ 不判写语义
            # （@since task_1798201245503_33 · mission_1798178011642_17：
            #   「不要改 X」曾被判成写语义 ⇒ 反判「合同自相矛盾（要求动却禁改）」）。
            if before == "prohibition":
                push(read, seen_read, candidate)
                continue
            if has_write:
                if before == "read":
                    push(read, seen_read, candidate)
                else:
                    push(write, seen_write, candidate)
                continue
            if has_read:
                push(read, seen_read, candidate)
                continue
            if has_prohibition:
                # 句里有禁令、路径本身没被写标记支配 ⇒ 判禁令（宁可多降一次，
                # 也不把禁令句的路径当成授权落点 ⇒ 不诱导派单方扩 forbidden 红线）。
                push(read, seen_read, candidate)
                continue
            push(write, seen_write, candidate)
    return {"writePaths": write, "readPaths": read}


def extract_deliverable_paths(deliverables) -> list[str]:
    """保守提取全部路径字面量；预检的读 / 写分档见 split_deliverable_paths。"""
    if not isinstance(deliverables, str):
        return []
    paths: list[str] = []
    seen: set[str] = set()
    for _start, candidate in _extract_deliverable_path_candidates(deliverables):
        if candidate not in seen:
            seen.add(candidate)
            paths.append(candidate)
    return paths


def find_uncovered_deliverable_entries(deliverables,
                                       allowed_paths: list[str]) -> tuple[list[str], list[str]]:
    """写语义交付物未覆盖判定 —— 返回 (未覆盖路径清单, 警告清单)。

    读语义路径只分档记账，不判写授权；覆盖判定走 _path_covers（认写范围条目的
    尾缀 glob，与 MCP 侧 isPathPrefix
    同一把尺，@since task_1797464265460_23）—— `dir/**` / `dir**` / 裸 `**`
    折叠为等价裸目录前缀参与覆盖；报错点名仍用 deliverables 原文。

    占位形态路径按**前缀目录归口校验**：取占位路径的已知目录前缀，校验
    allowedPaths 是否覆盖该前缀目录；未覆盖 ⇒ 进未覆盖清单（拒收文案点名
    「占位形态按前缀目录归口校验」并给出缺失目录）；解析不出已知目录前缀 ⇒
    完全解析不了 ⇒ fail-open 放行 + 警告（不静默，也不收紧成一律拒派）。
    """
    normalized_allowed = [
        normalized for entry in allowed_paths
        if (normalized := _normalize_scope_entry(entry))
    ]
    uncovered: list[str] = []
    warnings: list[str] = []
    for candidate in split_deliverable_paths(deliverables)["writePaths"]:
        if _is_placeholder_path(candidate):
            prefix = _placeholder_directory_prefix(candidate)
            if prefix is None:
                warnings.append(_placeholder_scope_warning(candidate))
                continue
            target = prefix
        else:
            target = _normalize_scope_entry(candidate)
        if not any(_path_covers(allowed, target)
                   for allowed in normalized_allowed):
            uncovered.append(candidate)
    return uncovered, warnings


def find_uncovered_deliverables(deliverables,
                                allowed_paths: list[str]) -> list[str]:
    """未覆盖的交付路径清单（既有入口；判定见 find_uncovered_deliverable_entries）。"""
    uncovered, _warnings = find_uncovered_deliverable_entries(deliverables, allowed_paths)
    return uncovered


def find_placeholder_scope_warnings(deliverables) -> list[str]:
    """写语义占位路径解析不出已知目录前缀时的 fail-open 警告（与 MCP 侧同源）。"""
    warnings: list[str] = []
    for candidate in split_deliverable_paths(deliverables)["writePaths"]:
        if not _is_placeholder_path(candidate):
            continue
        if _placeholder_directory_prefix(candidate) is not None:
            continue
        warnings.append(_placeholder_scope_warning(candidate))
    return warnings


def deliverable_scope_entry_label(path: str) -> str:
    """一条未覆盖交付路径的标签。

    占位形态追加「占位形态按前缀目录归口校验」与缺失目录 —— 与 MCP 侧
    deliverable-intent.ts 的 deliverableScopeEntryLabel **逐字同源**。
    """
    if _is_placeholder_path(path):
        prefix = _placeholder_directory_prefix(path)
        if prefix:
            return (f"「{path}」（占位形态按前缀目录归口校验："
                    f"缺失目录「{prefix}」）")
    return f"「{path}」"


def deliverable_scope_violation_message(uncovered: list[str]) -> str:
    entries = "、".join(deliverable_scope_entry_label(entry) for entry in uncovered)
    return f"brief.deliverables 交付路径未被 allowedPaths 覆盖：{entries} —— 本次不派单"


def deliverable_scope_exemption_message(uncovered: list[str]) -> str:
    """出口 B（@since task_1798217753500_37 · mission_1798192103818_6 案卷②）：
    --allow-contract-mismatch 显式豁免时，deliverables 覆盖预检从拒派**降级为
    警告放行**（审计留痕，不静默）。历史交付路径（上一轮交付清单里的 docs/ 等）
    常不在本单合同 allowedPaths 内 —— 实证 task_1798192047722_6 第二拒：关单
    验收单的 brief.deliverables 点名历史交付路径 docs/MISSION-GOVERNANCE.md。
    G2 交付门禁仍按同一份合同判越界 —— 本豁免只影响派单入口预检。"""
    entries = "、".join(deliverable_scope_entry_label(entry) for entry in uncovered)
    return (f"派单合同一致性预检：--allow-contract-mismatch 显式豁免 —— "
            f"brief.deliverables 交付路径未被 allowedPaths 覆盖：{entries}；"
            f"警告放行（审计留痕）。G2 交付门禁仍按同一份合同判越界。")


def cwd_contract_warning_message(findings: list[tuple[str, str, str]]) -> str:
    """把探测命中拼成 stderr 警告（不拦截派单 —— warn-and-continue）。"""
    lines = ["# 警告（验收命令 cwd 合同）：以下验收命令引用的路径从 worktree 仓根出发不可达 —— "
             "verification_commands 一律从任务 worktree 的仓根执行。"]
    for command, token, suggestion in findings:
        lines.append(f"#   命令「{command}」里的 {token} 在仓根不存在；"
                     f"疑似缺前缀，建议改成 {suggestion}。本次警告放行，不拦派单。")
    return "\n".join(lines)


# --- 验收命令 cwd 合同（warn-and-continue）---------------------------------

# 已知测试目录（repo-relative，带尾部斜杠）：仓根下按命令原文找不到的 .py 相对路径，
# 文件名能在其中之一命中 ⇒ 判「仓根不可达 + 缺前缀」，建议写成 <前缀>/<文件名>。
# 词表开放但保守 —— 只认仓里真实存在的同名文件，不猜。
CWD_CONTRACT_TEST_DIRS = ("scripts/tests/", "scripts/__tests__/", "tests/")

# 形如 `tests/test_x.py` / `scripts/tests/test_x.py` 的 .py 相对路径 token：
# 不以 `/`、`~`、`$`、`{` 开头（排除绝对路径与环境变量展开），不含通配符。
CWD_CONTRACT_PY_PATH_RE = re.compile(
    r"(?<![\w./~${])(?P<path>\w[\w./-]*\.py)(?![\w.-])")


def find_repo_root_unreachable_relative_paths(
        commands: list[str], repo_root: str) -> list[tuple[str, str, str]]:
    """探测验收命令里「仓根不可达 + 缺前缀」的 .py 相对路径（纯判定，无副作用）。

    commands 是 verification_commands 的命令文本；repo_root 由调用方传入
    （复用 resolve_repo_root 的定位结果，本函数不做任何 cwd / 环境变量判断）。
    覆盖两种拼写：`.py` 文件路径（`tests/test_x.py`）与 `python3 -m unittest`
    的模块路径（`tests.test_x`，圆点换斜杠补 `.py` 后同样探测）。
    返回 (命令文本, 引用路径, 建议路径) 列表；识别不出任何问题 ⇒ []（放行）。
    """
    findings: list[tuple[str, str, str]] = []
    seen: set[tuple[str, str]] = set()
    for command in commands:
        tokens = [match.group("path")
                  for match in CWD_CONTRACT_PY_PATH_RE.finditer(command)]
        # `-m unittest <模块>`：只取 unittest 之后的第一个 token（模块拼写另算一份）。
        unittest_tail = re.search(r"(?:^|\s)-m\s+unittest\s+([^\s]+)", command)
        if unittest_tail:
            tokens.append(unittest_tail.group(1))
        for token in tokens:
            dotted_token = token
            if not token.endswith(".py"):
                # 模块拼写 → 文件路径：圆点换斜杠 + `.py`；非路径词（如 discover）
                # 换算后在仓里找不到同名文件，走下方「建议缺失 ⇒ 不报」的放行口。
                token = token.split(":")[0].replace(".", "/") + ".py"
            candidate = os.path.join(repo_root, token)
            if os.path.exists(candidate):
                continue
            # 前缀缺失检测：basename 能在已知测试目录之一找到 ⇒ 判「仓根不可达」。
            suggestion = next(
                (prefix + os.path.basename(token)
                 for prefix in CWD_CONTRACT_TEST_DIRS
                 if os.path.exists(os.path.join(repo_root, prefix,
                                                os.path.basename(token)))),
                None)
            if suggestion is None or (command, dotted_token) in seen:
                continue
            seen.add((command, dotted_token))
            findings.append((command, dotted_token, suggestion))
    return findings


# --- 验收命令输出副作用预检（@since task_1797515427097_81 · mission_1797506992990_50）---
#
# 事故形态（task_1797504576321_19）：worker 按合同跑验收命令
#   scripts/check-python-selftests.mjs，该脚本自身往仓内 reports/release-acceptance/ 落了
#   10 份取证文件（md + json）；合同 allowedPaths 未含该根 ⇒ 写范围审计判
#   write_scope_violation ⇒ 任务 failed、编组 mission_1797503725679_13 连坐 cancelled
#   （整轮白跑约 18 分钟）。预检 A / B 全绿放行 = fail-open 盲区：既有预检只管 brief 的
#   交付路径，不管**验收命令自己**往哪儿写 —— 合同看着自洽，跑完却注定越界。
#
# 分型（与 MCP 侧 src/stratix-gateway/mcp/tools/verification-output-scope.ts 逐字同源）：
#   A 缺省报告根   = 命令触发已知检查脚本、而该脚本的仓内报告输出根不在 allowedPaths 内
#                    ⇒ 警告放行（脚本落点随环境与参数变，预检判不准它会不会真写进仓）；
#   B 显式输出路径 = 命令显式把仓内路径写成输出（--out / --json）、而该路径不在
#                    allowedPaths 内 ⇒ 零副作用拒派（落点写在命令文本里 ⇒ 判得了）。
#
# 覆盖判定走 _path_covers（与 MCP 侧 isPathPrefix 同一把尺，尾缀 glob 折叠口径一致）。
VERIFICATION_OUTPUT_SCRIPTS = (
    {
        "script": "scripts/check-python-selftests.mjs",
        "aliases": ("verify:python-selftests",),
        "roots": ("reports/release-acceptance",),
    },
)

# 命令里显式指定的输出路径参数（--out / --json；空格分隔与 = 连写两种拼写）。
_EXPLICIT_OUTPUT_FLAG_RE = re.compile(r"(?:^|\s)(--out|--json)(?:=|\s+)(\S+)")


def _script_basename(script: str) -> str:
    """脚本路径的末段（scripts/x.mjs → x.mjs）—— 命令里常写成 ./scripts/x.mjs。"""
    return script.rsplit("/", 1)[-1]


def find_known_check_scripts(command: str) -> list[dict]:
    """这条命令触发了哪些已知检查脚本（按表序）。

    why 认 basename 而非全路径：验收命令里的写法五花八门
    （node scripts/x.mjs / node ./scripts/x.mjs / npm run -s verify:python-selftests）；
    认 basename + 别名即可覆盖这些形态，又不会把别的脚本误认。
    """
    hits: list[dict] = []
    for entry in VERIFICATION_OUTPUT_SCRIPTS:
        if _script_basename(entry["script"]) in command:
            hits.append(entry)
            continue
        if any(alias in command for alias in entry["aliases"]):
            hits.append(entry)
    return hits


def _looks_like_file_name(segment: str) -> bool:
    """末段像不像文件名（有扩展名）—— 与仓内既有判定同尺。"""
    dot = segment.rfind(".")
    return 0 < dot < len(segment) - 1


def _is_repo_relative_output_path(value: str) -> bool:
    """这个 token 是不是一条**仓内相对路径**（可判的输出落点）。

    排除：绝对路径、家目录、环境变量、含通配符 / 引号的（判不准 ⇒ 不提取），
    以及含 . / .. / .git 段的（不是干净的仓内相对路径）。
    """
    if not value:
        return False
    if value.startswith(("/", "~", "$")):
        return False
    if any(mark in value for mark in ('*', '?', '"', "'", "`")):
        return False
    segments = value.split("/")
    if any(segment in ("", ".", "..", ".git") for segment in segments):
        return False
    # 至少一层目录，或末段像文件名 —— 否则 `--out json` 这类格式词会被当成路径。
    return len(segments) >= 2 or _looks_like_file_name(segments[-1])


def extract_explicit_output_paths(command: str) -> list[str]:
    """命令里显式指定的仓内输出路径（保序去重；判不出 ⇒ 空）。"""
    paths: list[str] = []
    for match in _EXPLICIT_OUTPUT_FLAG_RE.finditer(command):
        value = match.group(2)
        if not _is_repo_relative_output_path(value):
            continue
        if value not in paths:
            paths.append(value)
    return paths


def find_verification_output_scope_findings(commands, allowed_paths) -> list[dict]:
    """验收命令输出副作用判定（纯函数，无副作用）—— 与 MCP 侧逐字同源。

    返回 [{kind, command, script, root, path}]：
      kind = "explicit_output"（分型 B，阻断）/ "default_root"（分型 A，警告）。
    """
    normalized_allowed = [
        normalized for entry in allowed_paths
        if (normalized := _normalize_scope_entry(entry))
    ]
    findings: list[dict] = []
    for command in commands:
        scripts = find_known_check_scripts(command)
        if not scripts:
            continue
        explicit_paths = extract_explicit_output_paths(command)
        for path in explicit_paths:
            if any(_path_covers(allowed, path) for allowed in normalized_allowed):
                continue
            findings.append({
                "kind": "explicit_output",
                "command": command,
                "script": scripts[0]["script"],
                "root": None,
                "path": path,
            })
        for entry in scripts:
            for root in entry["roots"]:
                if any(_path_covers(allowed, root) for allowed in normalized_allowed):
                    continue
                # 同一条落点已被分型 B 点名 ⇒ 不重复报（一条落点只给一句话）。
                if any(path == root or path.startswith(root + "/")
                       for path in explicit_paths):
                    continue
                findings.append({
                    "kind": "default_root",
                    "command": command,
                    "script": entry["script"],
                    "root": root,
                    "path": None,
                })
    return findings


def verification_output_scope_warning_message(findings: list[dict]) -> str:
    """分型 A 的警告文案（警告放行，不拦派单）—— 与 MCP 侧逐字同源。"""
    lines = [
        "验收命令输出副作用预检（警告放行，不拦派单）：以下验收命令触发的已知检查脚本，"
        "其仓内报告输出根不在合同的 allowedPaths 内 —— worker 跑完会在仓内落下取证文件，"
        "写范围审计会判 write_scope_violation（实证 task_1797504576321_19：10 份取证文件越界 "
        "⇒ 任务 failed、编组 cancelled）。"
    ]
    for finding in findings:
        lines.append(f"  · 命令「{finding['command']}」→ 脚本 {finding['script']} 的报告输出根 "
                     f"{finding['root']} 未被 allowedPaths 覆盖")
    lines.append("请把上面的输出根（或其目录前缀）补进 allowedPaths，或改用落在仓外的输出落点。")
    return "\n".join(lines)


def verification_output_scope_violation_message(findings: list[dict]) -> str:
    """分型 B 的拒收文案（可证的仓外写入 ⇒ 零副作用拒派）—— 与 MCP 侧逐字同源。"""
    lines = [
        "验收命令输出副作用预检：以下验收命令显式把仓内路径写成输出，而该路径不在合同的 "
        "allowedPaths 内 —— worker 照跑必写仓外，写范围审计会判 write_scope_violation；本次不派单。"
    ]
    for finding in findings:
        lines.append(f"  · 命令「{finding['command']}」→ 输出路径 {finding['path']} "
                     "未被 allowedPaths 覆盖")
    lines.append("请把该输出路径（或其目录前缀）补进 allowedPaths 后重派。")
    return "\n".join(lines)


# --- 派单合同一致性预检（@since task_1797528857056_6 · mission_1797528823832_9）---
#
# 事故形态（task_1797527722434_1 · mission_1797527718292_1，2026-12-18 01:18）：
#   派单把验收命令钉成
#     `npx jest src/app/__tests__/… src/stratix-gateway/api/routes/__tests__/team-previews.test.ts --silent`，
#   同一份合同的 allowedPaths 只有 src/app/services、src/app/__tests__、src/hud/lib、
#   src/hud/__tests__、src/hud/panels、reports/weak-model —— **不含 src/stratix-gateway/**。
#   那条套件要编译通过就得改 team-previews.test.ts，worker 无权写 ⇒ 任务注定 failed
#   （白烧 10 分钟），还把编组 mission_1797527718292_1 连坐打成 cancelled。
#   **合同自相矛盾（要求验一个无权修的文件）应当在派单入口被拦下**，
#   而不是让 worker 烧完超时才知道。
#
# 判据（与 MCP 侧 src/stratix-gateway/mcp/tools/contract-consistency.ts **逐字同源**）：
#   1. 引用提取：验收命令里 jest（含 `npx jest`）的**位置参数**（不以 `-` 开头的参数）
#      = 被验证命令显式引用的仓内相对路径；`typecheck` / `npm run` 这类不带路径的命令
#      **不算引用**；
#   2. 归一化：路径做 posix 归一（去 `./` 前缀、折叠重复斜杠、去尾斜杠），
#      允许是文件或目录；
#   3. 覆盖判定：每条引用路径必须落在至少一个 allowedPath 之内（路径段前缀包含或
#      精确相等 —— 走 _path_covers，与 MCP 侧 isPathPrefix 同一把尺）；
#   4. 越界 ⇒ 零副作用拒派（脚本层：不发 MCP 请求、不 driver_claim、不建单不派活）。
#
# 逃生门（MCP 侧对应入参 allowContractMismatch，缺省 false）：
#   --allow-contract-mismatch 显式豁免时放行，但**必须留痕**（stderr 一行）——
#   要么拒，要么留痕放行，不做「警告但放行」的半吊子。它只豁免**本预检**：
#   交付门禁 G2 仍按同一份合同判越界。
# 只读验收声明（--verification-readonly；@since task_1798217753500_37 ·
#   mission_1798192103818_6 案卷①显式出口，MCP 侧对应入参 verificationReadonly）：
#   声明验收命令本质只读 ⇒ 本预检整段跳过（写形状判定不再跑），stderr 留痕一行；
#   写越界仍由 G2 交付门禁按同一份合同判（不因本旗标放宽）。

# jest 里**取值型**旗标（旗标值不是位置参数）—— 与 MCP 侧同名表逐条对齐。
# why 需要这张表：`npx jest --config jest.config.js src/a` 里的 jest.config.js 是
#   **配置路径**，不是被验证的文件引用 —— 不跳过它就会把配置路径当成引用，
#   合同里没列 jest.config.js 就被拒（冤杀）。
JEST_VALUE_FLAGS = frozenset({
    "--cacheDirectory", "--changedSince", "--collectCoverageFrom", "--config",
    "--coverageDirectory", "--coverageReporters", "--errorOnDeprecated",
    "--filter", "--globalSetup", "--globalTeardown", "--init", "--maxWorkers",
    "--moduleDirectories", "--moduleFileExtensions", "--moduleNameMapper",
    "--modulePathIgnorePatterns", "--notifyMode", "--outDir", "--outputFile",
    "--prettierPath", "--preset", "--projects", "--reporters", "--resolver",
    "--roots", "--runner", "--selectProjects", "--setupFiles", "--setupFilesAfterEnv",
    "--snapshotFormat", "--snapshotResolver", "--testEnvironment",
    "--testEnvironmentOptions", "--testMatch", "--testPathIgnorePatterns",
    "--testPathPattern", "--testRegex", "--testResultsProcessor", "--transform",
    "--watchPathIgnorePatterns", "--workerIdleMemoryLimit",
    "-c", "-r", "-t",
})


def _tokenize_command(command: str) -> list[tuple[str, str]]:
    """命令分词（引号感知 + 操作符切段 + 重定向目标标记）—— 与 MCP 侧 tokenize 同口径。

    why 切段：`npx jest src/a && npm run build` 里 `npm run build` 段没有 jest ——
      不切段就会把整条命令后面的 token 都算成 jest 的参数。
    why 认重定向与 `!`（task_1797569090089_52）：`2>/dev/null` 是**重定向目标**、
      `!` 是 shell 逻辑非 —— 两者都不是被验证的仓内路径，不该被要求进 allowedPaths
      （同日实测：重定向目标被当仓内路径 ⇒ 派单方被要求把它补进合同 ⇒ 冤杀）。
    返回 [(文本, 形态)]；形态 ∈ word / operator / redirect_target。
    内核是 _scan_command_spans（同一把尺 + 字符跨度，task_1798589255167_17 给 jest 削峰
    按跨度往原串插字用）；这里只投影掉跨度 —— 既有调用点（合同一致性预检 / 编译配置面 /
    写形状 / 输出副作用 …）的返回形状与分词结果逐字不变。
    """
    return [(text, kind) for text, kind, _start, _end in _scan_command_spans(command)]


def _scan_command_spans(command: str) -> list[tuple[str, str, int, int]]:
    """_tokenize_command 的内核：同口径分词，每个 token 附字符跨度 (文本, 形态, 起, 止)。

    止 = 词尾之后的位置（原串里的插字点）。jest 削峰要在 `npx jest` 的 jest 可执行名
    **之后**原样插字 —— 不重排空白、不丢引号，只认跨度、不重拼 token。
    """
    tokens: list[tuple[str, str, int, int]] = []
    current = ""
    started = False
    start = 0
    quote: str | None = None
    pending_redirect_target = False
    index = 0
    length = len(command)

    def flush(kind: str) -> None:
        nonlocal current, started
        if not started:
            return
        tokens.append((current, kind, start, index))
        current = ""
        started = False

    def flush_word() -> None:
        """冲掉当前词（带形态判定）。

        why 形态判定在这里做（而不是在调用点）：重定向目标**紧跟**操作符、中间可以
          隔空格 —— `> out.txt` 的目标词是在操作符**之后**的空白处才成词；若在空白处
          就把 pending 清掉，目标词会被当成普通词（⇒ 又被当仓内路径引用）。
        """
        nonlocal pending_redirect_target
        if not started:
            return
        flush("redirect_target" if pending_redirect_target else "word")
        pending_redirect_target = False

    while index < length:
        char = command[index]
        next_char = command[index + 1] if index + 1 < length else None
        if quote is not None:
            if char == quote:
                quote = None
                index += 1
                continue
            current += char
            index += 1
            continue
        if char in ('"', "'"):
            quote = char
            if not started:
                start = index
                started = True
            index += 1
            continue
        if char in " \t\n\r":
            flush_word()
            index += 1
            continue
        if char in ('>', '<'):
            # 重定向操作符（`>` `>>` `<` `<<`，可带 fd 前缀 `2>` `1>`）。
            fd = ""
            operator_start = index
            if started:
                if current.isdigit():
                    fd = current
                    operator_start = start
                    current = ""
                    started = False
                else:
                    flush("word")
            operator = fd + char
            if next_char == char:
                operator += char
                index += 1
            tokens.append((operator, "operator", operator_start, index + 1))
            pending_redirect_target = True
            index += 1
            continue
        if char == '&' and pending_redirect_target:
            # `2>&1` —— 目标是 fd 复制（&1），不是路径。
            if not started:
                start = index
                started = True
            current += char
            index += 1
            while index < length and command[index].isdigit():
                current += command[index]
                index += 1
            continue
        if char == '&' and next_char == '>':
            # `&>` / `&>>` —— 重定向（stdout+stderr），不是后台操作符。
            flush_word()
            pending_redirect_target = False
            doubled = index + 2 < length and command[index + 2] == '>'
            operator_text = "&>>" if doubled else "&>"
            tokens.append((operator_text, "operator", index, index + len(operator_text)))
            index += len(operator_text)
            pending_redirect_target = True
            continue
        if char == '&' and next_char == '&':
            flush_word()
            pending_redirect_target = False
            tokens.append(("&&", "operator", index, index + 2))
            index += 2
            continue
        if char == '|' and next_char == '|':
            flush_word()
            pending_redirect_target = False
            tokens.append(("||", "operator", index, index + 2))
            index += 2
            continue
        if char in ('|', ';'):
            flush_word()
            pending_redirect_target = False
            tokens.append((char, "operator", index, index + 1))
            index += 1
            continue
        if char == '!' and not started and (next_char is None or next_char.isspace()):
            # 独立的 `!`（shell 逻辑非）：前缀操作符，不是引用路径。
            tokens.append(("!", "operator", index, index + 1))
            index += 1
            continue
        if not started:
            start = index
            started = True
        current += char
        index += 1
    flush("redirect_target" if pending_redirect_target else "word")
    return tokens


_REDIRECT_OPERATOR_PATTERN = re.compile(r"^(?:\d+|&)?(?:>>?|<<?)$")


def _is_redirect_operator(text: str) -> bool:
    """这个操作符是不是「重定向」（`>` `2>` `>>` `&>` …）—— 与 MCP 侧同口径。

    why 单列：重定向**不切段**（`npx jest src/a > out.txt` 仍是一条 jest 命令），
      但它的**目标**不是被验证的文件引用（`2>/dev/null` 不是仓内路径）。
    """
    return bool(_REDIRECT_OPERATOR_PATTERN.match(text))


def _is_jest_executable(token: str) -> bool:
    """这个 token 是不是 jest 的可执行名（`jest` / `npx jest` / `node_modules/.bin/jest`）。

    why 不认「路径末段叫 jest」（`src/jest` 那种目录引用）：那是**被验证的文件**，
      不是可执行名 —— 认成可执行名会把后面的 token 误当成它的位置参数。
    """
    return token == "jest" or token.endswith("/.bin/jest")


def _looks_like_file_reference(segment: str) -> bool:
    """末段像不像一个文件名（有扩展名、不以点开头、不以点结尾）。"""
    dot = segment.rfind(".")
    return 0 < dot < len(segment) - 1


def normalize_repo_relative_path(value: str) -> str | None:
    """posix 归一 + 「像不像仓内相对路径」的判定；不是 ⇒ None（不提取）。

    归一：`./src/a` → `src/a`；`src//a/` → `src/a`。
    排除：绝对路径、家目录、环境变量、含通配符 / 引号 / 反斜杠 / 空白的
      （判不准 ⇒ 不提取）、含 `..` 或 `.git` 段的（不是干净的仓内相对路径）。
    「像路径」：至少两段（`src/app/__tests__`），或单段但末段像文件名（`a.test.ts`）。
    """
    trimmed = value.strip()
    if not trimmed:
        return None
    if trimmed.startswith(("/", "~", "$")):
        return None
    if any(mark in trimmed for mark in ('*', '?', '"', "'", "`")):
        return None
    if "\\" in trimmed or any(char.isspace() for char in trimmed):
        return None
    segments: list[str] = []
    for segment in trimmed.split("/"):
        if segment == "":
            continue
        if segment == ".":
            continue
        if segment in ("..", ".git"):
            return None
        segments.append(segment)
    if not segments:
        return None
    if len(segments) == 1 and not _looks_like_file_reference(segments[0]):
        return None
    return "/".join(segments)


# 写形状命令表 —— 与 MCP 侧 WRITE_FORM_COMMANDS 逐字对齐（镜像同源纪律）。
# 语义：这些命令把参数指向的路径**落盘**（写）—— worker 无权写 ⇒ 命令注定失败。
WRITE_FORM_COMMANDS = frozenset({"tee", "mkdir", "touch", "cp", "mv"})

# cp / mv 只有**最后一个**路径参数是目标（前面的是源，只读）。
WRITE_FORM_TAIL_ONLY_COMMANDS = frozenset({"cp", "mv"})

# 落盘形态命令里取值型旗标（旗标值不是路径参数）。
WRITE_FORM_VALUE_FLAGS = frozenset({"-o", "--output", "-m", "--mode", "-d", "--directory"})


def _is_repo_tree_write_target(path: str) -> bool:
    """这个写落点像不像**仓内**路径（带目录段的仓内相对路径）。

    why 要求带目录段：仓根下的裸文件名（`out.txt`）落点**判不准** ——
      命令可能在子目录里跑、也可能落在临时目录 ⇒ 判不准就不提取（既有纪律）；
      带目录段的（`reports/x.json`、`src/a.ts`）才是可证的仓内落点。
    """
    return "/" in path


def _extract_write_shape_references(command: str) -> list[str]:
    """抽出这条验收命令里的**写落点**（落盘形态命令的目标 + 重定向目标；保序去重）。

    why 重定向目标也在这条通道里：`npx jest x > reports/out.json` 里的
      `reports/out.json` 是命令**往仓里写**的落点 ⇒ 它必须在写域内
      （worker 无权写 ⇒ 命令注定失败）—— 与读形状的引用（被验证的测试文件）
      分开记账。
    """
    references: list[str] = []

    def push(value: str) -> None:
        normalized = normalize_repo_relative_path(value)
        if normalized is None:
            return
        if not _is_repo_tree_write_target(normalized):
            return
        if normalized not in references:
            references.append(normalized)

    tokens = _tokenize_command(command)
    # 上一枚操作符（重定向的**方向**靠它判：`>` 写、`<` 读）。
    previous_operator = ""
    index = 0
    while index < len(tokens):
        text, kind = tokens[index]
        # 切段操作符之后是另一条命令 ⇒ 落点归属重新开始（重定向操作符不切段）。
        if kind == "operator":
            previous_operator = text
            index += 1
            continue
        # 重定向目标（`> reports/out.json`）= 写落点（`2>/dev/null` 判不成仓内路径 ⇒
        #   跳过）；**输入**重定向（`< src/a.ts`）是**读** ⇒ 不是落点（源文件不需要
        #   写权限）。
        if kind == "redirect_target":
            if ">" in previous_operator:
                push(text)
            index += 1
            continue
        name = text.split("/")[-1]
        if name not in WRITE_FORM_COMMANDS:
            index += 1
            continue
        # 收集该落盘命令的路径参数（跳过旗标与操作符）。
        args: list[str] = []
        cursor = index + 1
        while cursor < len(tokens):
            arg_text, arg_kind = tokens[cursor]
            if arg_kind != "word":
                break
            if arg_text.startswith("-"):
                # 取值型旗标跳过它的值。
                if arg_text in WRITE_FORM_VALUE_FLAGS:
                    cursor += 1
                cursor += 1
                continue
            args.append(arg_text)
            cursor += 1
        if args:
            if name in WRITE_FORM_TAIL_ONLY_COMMANDS:
                push(args[-1])
            else:
                for arg in args:
                    push(arg)
        # cursor 处的 token（常是切段/重定向操作符）下一轮照常处理
        #   （`cp a b > out.txt` 的 `>` 要进 previous_operator）—— 对齐 TS 侧
        #   for 循环 `index = cursor - 1` + 头部自增的推进语义。
        index = cursor
    return references


def extract_verification_references(command: str) -> list[dict]:
    """这条验收命令引用了哪些仓内路径，及其**读写形状**（保序去重）。

    与 MCP 侧 extractVerificationReferences 逐字同源（镜像纪律，两层判定一层语义）。

    why 分形状（@since task_1797926196239_11 · m17 SPEC，m18 案卷①镜像同步
    task_1798217753500_37）：预检的拦截理由是「worker 无权写这些路径，验收命令
    注定失败」—— 而**跑测试 / 跑检查只需要读**（`npx jest <测试路径>` 读那份
    测试文件，跑完不改它）⇒ 只读引用不要求进写域；写形状（重定向 / tee /
    mkdir / touch / cp|mv 的目标）才是真落盘 ⇒ 仍要求进写域。
    """
    references: list[dict] = []
    index_by_path: dict[str, int] = {}

    def push(path: str, shape: str) -> None:
        existing = index_by_path.get(path)
        if existing is not None:
            # 同一路径**既读又写**（`npx jest x > x`）⇒ 按**写**算 ——
            #   写落点必须进写域（读形状放行只对「只读」的路径成立）。
            if shape == "write" and references[existing]["shape"] == "read":
                references[existing] = {"path": path, "shape": "write"}
            return
        index_by_path[path] = len(references)
        references.append({"path": path, "shape": shape})

    # ── 读形状：jest 的位置参数（被验证对象；只读）──
    tokens = _tokenize_command(command)
    jest_index = -1
    for position, (text, kind) in enumerate(tokens):
        if kind == "word" and _is_jest_executable(text):
            jest_index = position
            break
    if jest_index >= 0:
        index = jest_index + 1
        while index < len(tokens):
            text, kind = tokens[index]
            # 切段操作符（`&&` `||` `;` `|`）之后是另一条命令 ⇒ 引用提取到此为止；
            #   重定向操作符不切段（`npx jest src/a 2>/dev/null` 仍是一条 jest 命令）。
            if kind == "operator" and not _is_redirect_operator(text):
                break
            # 重定向目标（`2>/dev/null` 里的 /dev/null）与操作符都不是被验证的文件引用。
            if kind != "word":
                index += 1
                continue
            if text.startswith("-"):
                if text in JEST_VALUE_FLAGS:
                    index += 1  # 跳过旗标值（值不是位置参数；旗标值按整体处理）
                index += 1
                continue
            normalized = normalize_repo_relative_path(text)
            if normalized is not None:
                push(normalized, "read")
            index += 1

    # ── 写形状：落盘形态命令的目标 + 重定向目标 ──
    for path in _extract_write_shape_references(command):
        push(path, "write")

    return references


def extract_verification_path_references(command: str) -> list[str]:
    """这条验收命令显式引用了哪些仓内路径（读写形状全量；保序去重）。

    既有入口保留（语义 = 读写形状全量的路径清单）；合同一致性判定改走
    extract_verification_references 的**形状**口径（只拦写形状）。
    """
    return [reference["path"] for reference in extract_verification_references(command)]


def find_contract_mismatch_findings(commands, allowed_paths) -> list[dict]:
    """合同一致性判定（纯函数，无副作用）—— 与 MCP 侧逐字同源。

    why 只判**写形状**引用（@since task_1797926196239_11 · m17 SPEC，脚本侧镜像
    同步 task_1798217753500_37 · mission_1798192103818_6 案卷①）：本预检的拦截
    理由是「worker 无权写这些路径，验收命令注定失败」—— 而**跑测试 / 跑检查只需要
    读**（`npx jest <测试路径>` 读那份测试文件、跑完不改它）⇒ 把只读回归目录扩进
    写域是**污染最小写域**（实证 task_1798192047722_6 派单四连拒第一拒：只读验收
    命令引用合同外测试目录被判「无权写 ⇒ 注定失败」）。写形状（重定向落点 /
    tee / mkdir / touch / cp|mv 目标）才是真落盘 ⇒ 仍要求进写域，既有拦截零回归。

    返回 [{command, path, allowedPaths}]：越界**写落点**清单（保序去重）；
    识别不出写落点 ⇒ 空清单（放行，不说话）。
    """
    normalized_allowed = [
        normalized for entry in allowed_paths
        if (normalized := _normalize_scope_entry(entry))
    ]
    findings: list[dict] = []
    seen: set[str] = set()
    for command in commands:
        for reference in extract_verification_references(command):
            # 读形状引用（被验证对象）**不要求**进写域 ⇒ 不进差集（放行；
            #   留痕在合同↔验收一致性预检的 readReferences 档，MCP 侧同口径）。
            if reference["shape"] != "write":
                continue
            path = reference["path"]
            if path in seen:
                continue
            seen.add(path)
            if any(_path_covers(allowed, path) for allowed in normalized_allowed):
                continue
            findings.append({
                "command": command,
                "path": path,
                "allowedPaths": normalized_allowed,
            })
    return findings


def contract_mismatch_violation_message(findings: list[dict]) -> str:
    """越界引用的拒收文案 —— 与 MCP 侧 formatContractMismatchViolation 逐字同源。"""
    lines = [
        "派单合同一致性预检：以下验收命令显式引用的仓内路径不在合同的 allowedPaths 内 —— "
        "worker 无权写这些路径，验收命令注定失败（实证 task_1797527722434_1：验收命令要跑 "
        "src/stratix-gateway/api/routes/__tests__/team-previews.test.ts，合同 allowedPaths 不含 "
        "src/stratix-gateway/** ⇒ 任务注定 failed 并连坐取消编组）；本次不派单。"
    ]
    for finding in findings:
        lines.append(f"  · 命令「{finding['command']}」→ 引用路径 {finding['path']} "
                     "未被 allowedPaths 覆盖")
    lines.append("请把该引用路径（或其目录前缀）补进 allowedPaths 后重派；"
                 "或改用落在合同写范围内的验收命令。")
    return "\n".join(lines)


def contract_mismatch_exemption_message(findings: list[dict]) -> str:
    """显式豁免放行时的留痕文案 —— 与 MCP 侧 formatContractMismatchExemption 逐字同源。"""
    lines = [
        "派单合同一致性预检（显式豁免放行）：以下验收命令显式引用的仓内路径不在合同的 "
        "allowedPaths 内 —— worker 无权写这些路径，验收命令注定失败；"
        "本次按 allowContractMismatch 放行（审计留痕）。"
    ]
    for finding in findings:
        lines.append(f"  · 命令「{finding['command']}」→ 引用路径 {finding['path']} "
                     "未被 allowedPaths 覆盖")
    lines.append("请把该引用路径（或其目录前缀）补进 allowedPaths 后重派；"
                 "或改用落在合同写范围内的验收命令。")
    return "\n".join(lines)


def find_compile_config_hints(commands) -> list[dict]:
    """编译配置面闭包判定（纯函数，无副作用）—— 与 MCP 侧逐字同源。

    @since task_1798039631194_26 · mission_1798039631194_26：验收命令含
    typecheck / jest / tsc 类命令 ⇒ tsconfig*.json / jest.config.js 是这些命令的
    **强制读入配置**，漏列 ⇒ worker 无权补写 ⇒ 验收注定失败 —— 警告级提示
    （不进差集 / 不判红线 / 不建议补合同条目，warn-and-continue）。

    判据（与 MCP 侧 detectCompileConfigClosureHints 同口径）：
      1. 复用 _tokenize_command（引号感知 + 操作符切段 + 重定向目标标记）分词；
      2. **切段后**逐段看 word token：含 typecheck / tsc / jest 词形（词边界）
         ⇒ 该**整条命令**命中 tsconfig*.json 与 jest.config.js 两个固定词形；
         `npm run build:task-engine` 这类只含子串的命令**不**命中（词边界判掉）；
      3. 零命中 ⇒ 返回 [] ⇒ 警告不打印（零回归：无 typecheck / jest 命令的
         既有派单输出一字不变）。
    """
    hints: list[dict] = []
    for command in commands:
        config_paths: list[str] = []
        for text, kind in _tokenize_command(command):
            if kind != "word":
                continue
            if not re.search(r"\b(?:typecheck|tsc|jest)\b", text):
                continue
            for config_path in ("tsconfig*.json", "jest.config.js"):
                if config_path not in config_paths:
                    config_paths.append(config_path)
            break
        if not config_paths:
            continue
        hints.append({"command": command, "configPaths": config_paths})
    return hints


_COMPILE_CONFIG_CLOSURE_NOTE = (
    "tsconfig*.json 与 jest.config.js 是这些命令的强制读入配置，"
    "漏列进合同写范围 ⇒ worker 无权补写 ⇒ 验收命令注定失败"
)


def compile_config_warning_message(hints: list[dict]) -> str:
    """编译配置面的警告文案 —— 与 MCP 侧 formatContractAcceptanceWarning 的
    编译配置面提示段**逐字同源**（文案同源，格式差异只有行首缩进：本侧为
    独立警告，MCP 侧嵌在预检警告的行清单里）。"""
    lines = [
        f"编译配置面提示（**不进差集**，共 {len(hints)} 条）："
        "验收命令含 typecheck / jest / tsc 类命令 —— "
        + _COMPILE_CONFIG_CLOSURE_NOTE
        + "；派单前请把这两类编译配置文件补进合同写范围（或确认已在其中），"
        "漏列同样走下面的合同修订回路兜底。",
    ]
    for hint in hints:
        lines.append(f"  · 编译配置面：命令「{hint['command']}」"
                     f"→ 强制读入配置 {'、'.join(hint['configPaths'])}")
    return "\n".join(lines)


# ---------------------------------------------------------------------------
# tsc dist 构建前置提示（task_1798319735414_9）
# ---------------------------------------------------------------------------
# 事故形态（双实证，2026-12-27）：
#   task_1798317732446_1 —— 验收命令 `env PATH=… npx tsc --noEmit` exit 2：任务
#   工作区缺 packages/task-engine/dist 时，@stratix-rts/task-engine 的包解析落到源码
#   packages/task-engine/src/index.ts，越 app 侧 tsconfig rootDir
#   （TS6059: File ... is not under 'rootDir'）。父会话在同一工作区补跑
#   `npm run build:task-engine` 后同一条 tsc 命令 0 错 —— 缺的只是验收链前置构建。
#   task_1798319598398_7 —— R2 血统单又死于裸 `npx tsc --noEmit`：本仓
#   tsconfig.json rootDir=src 且 paths 把 @stratix-rts/task-engine 钉进
#   packages/task-engine/src，裸跑必报 TS6059；权威门禁是 npm run typecheck
#   （pretypecheck → sync:dev-fallback → build:task-engine →
#   tsc -p tsconfig.typecheck.json，master exit 0 实证）。
#
# 判据（**复用 find_compile_config_hints 的命中，不新造**）：编译配置面提示因
# typecheck / jest / tsc 词形触发时，才考察本提示；其中只有验收命令含 tsc /
# typecheck 词形的整条命令追加本提示。tsc/typecheck 与 jest 都命中时**追加**
# （逐条命令独立复判：含 tsc / typecheck 词形即追加，jest 词形不排除 ——
# 与 G2 提示「词形命中引用那条命令」的文案两态同构）；jest-only 命中不追加。
# **警告级确定性提示**（warn-and-continue：stderr 打印、exit 0、不拦派单、
# 不改写合同、不进差集、零命中不打印 —— 既有派单输出零回归）；挂点与编译
# 配置面提示同位置（本地校验入口、discover 之前，零 MCP 调用）。

_TSC_DIST_BUILD_WORD_RE = re.compile(r"\b(?:tsc|typecheck)\b")


def find_tsc_dist_build_commands(commands) -> list[str]:
    """验收链里含 tsc / typecheck 词形的整条命令（按序，纯函数，无副作用）。

    先过 find_compile_config_hints（命中面不扩：jest-only 命中的单本提示
    零行为），再按 _TSC_DIST_BUILD_WORD_RE 逐条复判 —— 词边界与既有判据
    同口径：`npm run build:task-engine` 只含子串 ⇒ 不命中。
    """
    compile_config_hints = find_compile_config_hints(commands)
    hit_commands = {hint["command"] for hint in compile_config_hints}
    return [command for command in commands
            if command in hit_commands
            and any(kind == "word" and _TSC_DIST_BUILD_WORD_RE.search(text)
                    for text, kind in _tokenize_command(command))]


def tsc_dist_build_warning_message(commands: list[str]) -> str:
    """tsc dist 构建前置提示的警告文案 —— 格式对齐 compile_config_warning_message。

    文案要点（追加指令 + 原始任务，写死进提示）：
      ① 主建议：验收链用 npm run typecheck（自带 build:task-engine 前置与专用
         tsconfig.typecheck.json）—— task_1798319598398_7 实锤的权威门禁；
      ② 勿裸跑 npx tsc --noEmit：本仓 tsconfig.json 的 rootDir+paths 组合必报
         TS6059（task_1798319598398_7 实证）；
      ③ 根因一行：缺 dist 时包解析落到 packages/task-engine/src，越 app
         tsconfig rootDir（TS6059，task_1798317732446_1）。
    """
    lines = [
        f"tsc dist 构建前置提示（**不进差集**，共 {len(commands)} 条）："
        "验收链用 npm run typecheck（自带 build:task-engine 前置与专用 "
        "tsconfig.typecheck.json）；勿裸跑 npx tsc --noEmit：本仓 tsconfig.json 的 "
        "rootDir+paths 组合必报 TS6059（task_1798319598398_7 实证）—— "
        "缺 dist 时包解析落到 packages/task-engine/src，越 app tsconfig rootDir"
        "（TS6059，task_1798317732446_1）。"
        "warn-and-continue：本提示只提醒、不拦派单、不改写合同。",
    ]
    for command in commands:
        lines.append(f"  · tsc dist 前置：命令「{command}」"
                     "→ 先构建 @stratix-rts/task-engine 的 dist 再跑 tsc")
    return "\n".join(lines)


# ---------------------------------------------------------------------------
# jest 削峰：验收链 jest 自动限 worker 数（task_1798589255167_17 · mission_1798589236956_27）
# ---------------------------------------------------------------------------
# 证据（reports/perf/baseline-report.md 瘦身候选 #3，2026-12-30 06:15 采样）：派单验收链
# 跑 jest 时两个 jest-worker 各占 1325 / 1502MB、合计 CPU 306%，autopilot systemd 单元
# cgroup peak 3.9G（上限 high=5G）；自动驾驶并行 3-4 车道，多条任务的验收链同时跑全量
# jest 会撞顶被 OOM 杀 —— 资源上限要在撞上之前治（/tmp inode 危机同款教训）。
#
# 判据（**纯函数，零副作用**；只动「发给 MCP 的验收命令文本」这一层）：
#   1. 分词复用 _scan_command_spans（与合同一致性预检 / 编译配置面提示同一把尺：
#      引号感知 + 操作符切段 + 重定向目标标记），按 `&&` / `||` / `|` / `;` 切段，
#      **逐段**判词形（`npx jest a && npm run build` 的第二段没有 jest，不动）；
#   2. 段内词形：跳过环境变量前缀（`TMPDIR=/tmp`）与 `env` 前缀（`env PATH=… npx jest`）、
#      包管理器 runner（npx / yarn / pnpm，含其旗标与 exec / run 子词）之后，第一个
#      实词是 jest 可执行名（_is_jest_executable：`jest` / `node_modules/.bin/jest`）
#      ⇒ 直接 jest 形态；第一个实词是 npm 且脚本名是 test（`npm test` / `npm run test`
#      / `npm run -s test`）⇒ npm test 形态（本仓 package.json 的 test 脚本 = jest；
#      其它脚本名不认 —— `npm run test:arch` 这类不在合同词形面内，零改动）。
#      其它实词（typecheck / tsc / python3 / bash …）⇒ 不是 jest，零改动；
#      `echo jest` / `cat jest.config.js` 这类「jest 不是命令词」的不命中；
#      `sudo -u x npx jest` 这类带独立值旗标的包裹词不认（值表猜不准 ⇒ 宁可不注入）；
#   3. 段内已有 `--max-workers` / `--maxWorkers`（单独一词或 `=值` 形态）⇒ 原样尊重，
#      不覆盖（显式值赢）。jest 可执行名之后的 `-w`（jest 的 --maxWorkers 短形：
#      `-w 4` / `-w4` / `-w=4` / `-w50%` 都认）同样尊重：jest 29.7 实测 yargs 同键
#      **先出现者赢**（`--max-workers=2 -w 4` ⇒ 2），注入在
#      `-w 4` 之前会把用户值压掉；npm 段的 `-w` 是 workspace 旗标，
#      不当 workers 旗标认；
#   3b. 段内已带 jest 的**串行旗标** `--runInBand` / `--run-in-band`（单独一词或 `=值`
#      形态）⇒ **不注入任何** workers 旗标（--max-workers / --maxWorkers / -w 都不注入），
#      原命令与参数顺序逐字保持。理由：jest 29.7 实测（jest-cli build/args.js 的
#      check()）`--runInBand` 与 `--maxWorkers` **互斥** —— 两者同时给出 ⇒ jest 未启动
#      即抛 "Both --runInBand and --maxWorkers were specified, only one is allowed."
#      并退出。事故形态（task_1798616313701_50）：`npx jest --runInBand …` 被削峰再注入
#      `--max-workers=2` ⇒ 削峰把命令改死了。`-i` 是 jest 的 --runInBand 短形
#      （jest-cli 29.7 args.js：runInBand.alias='i'）：直接 jest 形态认 jest 可执行名
#      之后的 `-i`；npm 形态只认 `--` 之后透传给 jest 的 `-i`（`--` 之前是 npm 自己的
#      旗标，不认）。
#   3c. 串行旗标的判据**按形态分**（task_1798633356911_100 修）：
#      · 直接 jest 形态（npx / jest / yarn / pnpm / node_modules/.bin/jest）⇒ 段内任一
#        串行旗标词形即不注入（保守：宁可少削峰，也不制造互斥命令把 jest 改死）；
#      · npm test 形态 ⇒ **只认 `--` 之后**的串行旗标（长形两种 + `-i`）：`--` 之前的是
#        npm 自己的旗标（npm 实测：`npm test --runInBand` 脚本收到空参数 —— npm 自己
#        吃掉、不透传给 jest）。why 要分形态：认了 `--` 之前的旗标会让 npm 形态的削峰
#        被绕过 ⇒ jest 照默认 worker 数跑，削峰名存实亡（资源上限正是本削峰的目的）。
#   4. 注入位置按**字符跨度**往原串插字（不重排空白、不丢引号）：直接 jest 形态插在
#      jest 可执行名**之后**（`npx jest --max-workers=2 src/a`，在任何位置参数 / 重定向
#      之前 —— jest 旗标的合法位置）；npm test 形态追加段尾、经 npm 的 `--` 透传
#      （`npm test -- --max-workers=2`）；段内已有 `--` ⇒ 紧跟其后插
#      （`npm run test -- --max-workers=2 --coverage`）—— 不加第二个 `--`，否则 jest 侧
#      yargs 把它当位置参数（测试路径模式）⇒ 限档失效甚至 No tests found。
# 行为：注入发生 ⇒ stderr 每条命令一行（注入事实 + 值 + 注入后原文），不静默；零命中
# ⇒ 返回与输入逐字相等的新 list、不打印（既有派单输出零回归）。不改合同语义 / 预检门禁 /
# 退出码 —— 本地预检段读的仍是原始命令，MCP 侧 G2 收到的是削峰后的文本。

_ENV_ASSIGNMENT_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")
_COMMAND_PREFIX_WORDS = frozenset({"env"})
_JS_PACKAGE_RUNNERS = frozenset({"npx", "yarn", "pnpm"})
_RUNNER_SUBWORDS = frozenset({"exec", "run"})
_SEGMENTING_OPERATORS = frozenset({"&&", "||", "|", ";"})
_NPM_RUN_WORDS = frozenset({"run", "run-script"})
_NPM_SCRIPT_JEST = "test"
_JEST_WORKERS_FLAGS = ("--max-workers", "--maxWorkers")
_JEST_SHORT_WORKERS_FLAG_RE = re.compile(r"-w(?:=.*|[\d.]+%?)?")
# jest 的串行旗标（task_1798621833094_88）：jest-cli 29.7 args.js 里 runInBand 的
# alias 是 `i`，长形只有驼峰 `--runInBand`（yargs 默认 camel-case-expansion ⇒
# `--run-in-band` 也被展开成同一个键）。两者与 --maxWorkers **互斥**。
_JEST_RUN_IN_BAND_FLAGS = ("--runInBand", "--run-in-band")
_JEST_SHORT_RUN_IN_BAND_FLAG = "-i"


def _segment_has_jest_workers_flag(texts) -> bool:
    """段内是否已带 `--max-workers` / `--maxWorkers`（单独一词或 `=值` 形态）。"""
    for text in texts:
        for flag in _JEST_WORKERS_FLAGS:
            if text == flag or text.startswith(flag + "="):
                return True
    return False


def _segment_has_run_in_band(texts) -> bool:
    """段内是否已带 jest 的串行旗标 `--runInBand` / `--run-in-band`（单独一词或 `=值`）。

    jest 29.7 实测（node_modules/jest-cli/build/args.js 的 check()）：`--runInBand` 与
    `--maxWorkers` **互斥** —— 两者同时给出 ⇒ jest 未启动即抛
    "Both --runInBand and --maxWorkers were specified, only one is allowed." 并退出。
    事故形态（task_1798616313701_50）：验收命令 `npx jest --runInBand …` 被削峰再注入
    `--max-workers=2` ⇒ jest 起不来（削峰把命令改死了）。
    """
    for text in texts:
        for flag in _JEST_RUN_IN_BAND_FLAGS:
            if text == flag or text.startswith(flag + "="):
                return True
    return False


def _find_segment_jest_injection(spans: list[tuple[str, str, int, int]]) -> tuple[bool, int] | None:
    """一个命令段（两个切段操作符之间）的 jest 词形判定 ⇒ (是否经 npm 的 `--` 透传, 插入偏移) 或 None。

    偏移 = 原串里的插字点（紧贴目标词之后）：直接 jest 形态贴 jest 可执行名之后；
    npm test 形态贴段尾（或段内已有的 `--` 之后）。
    """
    words = [(text, end) for text, kind, _start, end in spans if kind == "word"]
    if not words:
        return None
    if _segment_has_jest_workers_flag(text for text, _end in words):
        return None

    def _jest_form(position: int, end: int) -> tuple[bool, int] | None:
        # jest 可执行名之后的 `-w` 是 --maxWorkers 短形（jest 29.7 实测 yargs 同键先出现者
        # 赢：注入在 `-w 4` 之前会压掉用户值）⇒ 显式给了同样原样尊重。三种短形都认
        # （`-w 4` / `-w4` / `-w=4` / `-w50%`）；只看 jest 之后的：npx 自己的旗标在
        # jest 之前，与 jest 无关。
        if any(_JEST_SHORT_WORKERS_FLAG_RE.fullmatch(later_text)
               for later_text, _later_end in words[position + 1:]):
            return None
        # `-i` 是 jest 的 --runInBand 短形（jest-cli 29.7 args.js：runInBand.alias='i'）
        # ⇒ 与 --maxWorkers 互斥，同样不注入。只看 jest 可执行名之后的。
        if any(later_text == _JEST_SHORT_RUN_IN_BAND_FLAG
               for later_text, _later_end in words[position + 1:]):
            return None
        # 串行旗标（长形两种）与 workers 旗标互斥（jest 29.7 args.js check()：两者同时给出
        # ⇒ jest 未启动即退出）⇒ 直接 jest 形态按**段内**判：段内已带 --runInBand 时
        # **不注入任何** workers 旗标，原命令与参数顺序逐字保持。
        # why 段内而不止 jest 之后：宁可少削峰，也不制造互斥命令把 jest 改死
        # （事故形态 task_1798616313701_50：`npx jest --runInBand …` 被注入 --max-workers=2
        #  ⇒ jest 起不来）。
        if _segment_has_run_in_band(text for text, _end in words):
            return None
        return False, end

    state = "command"
    for position, (text, end) in enumerate(words):
        if state == "command":
            if _ENV_ASSIGNMENT_RE.match(text) or text in _COMMAND_PREFIX_WORDS:
                continue
            if text in _JS_PACKAGE_RUNNERS:
                state = "runner"
                continue
            if _is_jest_executable(text):
                return _jest_form(position, end)
            if text == "npm":
                state = "npm"
                continue
            return None
        if state == "runner":
            if text.startswith("-") or text in _RUNNER_SUBWORDS:
                continue
            if _is_jest_executable(text):
                return _jest_form(position, end)
            return None
        # state ∈ {npm, npm_run}：等脚本名；npm 自己的旗标（-s / --silent …）跳过。
        if text.startswith("-"):
            continue
        if state == "npm" and text in _NPM_RUN_WORDS:
            state = "npm_run"
            continue
        if text != _NPM_SCRIPT_JEST:
            return None
        # `npm test` / `npm run test`：段内已有 `--` ⇒ 紧跟其后；否则追加段尾。
        # `--` 之后的参数是透传给 jest 的 ⇒ 其中的串行旗标（长形两种 + `-i` 短形）
        # 与 --maxWorkers 互斥 ⇒ 不注入；`--` 之前的是 npm 自己的旗标，**不认**
        # （npm 实测：`npm test --runInBand` 脚本收到空参数 —— npm 自己吃掉，不透传给
        #  jest；认了会让 npm 形态的削峰被绕过 ⇒ jest 照默认 worker 数跑，削峰名存实亡）。
        double_dash_end = None
        seen_double_dash = False
        jest_args = []
        for later_text, later_end in words[position + 1:]:
            if later_text == "--":
                if double_dash_end is None:
                    double_dash_end = later_end
                seen_double_dash = True
                continue
            if seen_double_dash:
                jest_args.append(later_text)
        if _segment_has_run_in_band(jest_args) or _JEST_SHORT_RUN_IN_BAND_FLAG in jest_args:
            return None
        if double_dash_end is not None:
            return False, double_dash_end
        return True, words[-1][1]
    return None


def throttle_jest_max_workers(commands, max_workers: str = JEST_MAX_WORKERS_INJECT
                              ) -> tuple[list[str], list[dict]]:
    """验收命令链的 jest 削峰（纯函数，无副作用）—— 返回 (削峰后命令链, 注入记录)。

    注入记录按命令链原序：{"index", "command"（原文）, "injected"（削峰后）,
    "count"（该条注入处数）}；零注入 ⇒ 第二项为 []、第一项与输入逐字相等（调用点据此
    不打印）。输入 list 不被原地修改。
    """
    flag = f"--max-workers={max_workers}"
    throttled: list[str] = []
    injections: list[dict] = []
    for index, command in enumerate(commands):
        segments: list[list[tuple[str, str, int, int]]] = [[]]
        for span in _scan_command_spans(command):
            if span[1] == "operator" and span[0] in _SEGMENTING_OPERATORS:
                segments.append([])
            else:
                segments[-1].append(span)
        insertions = [found for found in
                      (_find_segment_jest_injection(segment) for segment in segments)
                      if found is not None]
        if not insertions:
            throttled.append(command)
            continue
        text = command
        # 从右往左插，先插的不挤占后面目标的偏移。
        for via_double_dash, offset in reversed(insertions):
            piece = (" -- " if via_double_dash else " ") + flag
            text = text[:offset] + piece + text[offset:]
        throttled.append(text)
        injections.append({"index": index, "command": command,
                           "injected": text, "count": len(insertions)})
    return throttled, injections


def jest_max_workers_injection_notice(injections: list[dict],
                                      max_workers: str = JEST_MAX_WORKERS_INJECT) -> str:
    """注入提示文案 —— 每条被注入的命令一行（注入事实 + 值 + 注入后原文），不静默。"""
    lines: list[str] = []
    for item in injections:
        count = f"（共 {item['count']} 处）" if item["count"] > 1 else ""
        lines.append(
            f"jest 削峰：验收命令「{item['command']}」未带 --max-workers / --maxWorkers ⇒ "
            f"已注入 --max-workers={max_workers}{count}（JEST_MAX_WORKERS_INJECT，一处可调）"
            f"→「{item['injected']}」"
        )
    return "\n".join(lines)


# ---------------------------------------------------------------------------
# 已知副产物改写提示（task_1798322048567_1）
# ---------------------------------------------------------------------------
# 事故形态（task_1798310733147_64 实证）：验收链 pretypecheck → sync:dev-fallback
# 会自动改写 scripts/repo-split/dev-fallback-manifest.json（worldRoot 相对形态 +
# sourceBlob 漂移），该文件不在合同写范围 ⇒ worker 只能发 blocking 提问停机等
# 父会话裁决「快照排除还是收录」，收尾多一轮往返。
#
# 判据（**纯函数，零副作用**）：按词形认「已知会改写仓内 tracked 文件」的命令形状，
# 先覆盖已知两类（ 词边界 / 全 token 逐字）：
#   ① `pretypecheck` —— 独立词形（\b 词边界）；
#   ② `sync:dev-fallback` 及近亲（sync:dev_fallback / sync:devfallback）——
#      npm 脚本名整体一个 word token（冒号不是词字符），按**全 token** 判，
#      `echo sync:dev-fallback-x` 这类带尾巴/前缀的不命中（不猜）。
# **警告级确定性提示**（warn-and-continue：stderr 打印、exit 0、不拦派单、
# 不改写合同、不进差集、零命中不打印 —— 既有派单输出零回归）；挂点与 tsc dist
# 前置提示同位置（本地校验入口、discover 之前，零 MCP 调用）。

_PRETYPECHECK_WORD = "pretypecheck"
_SYNC_DEV_FALLBACK_WORDS = frozenset((
    "sync:dev-fallback",
    "sync:dev_fallback",
    "sync:devfallback",
))


def _is_side_effect_rewrite_word(text: str) -> bool:
    """单个 word token 是否命中已知副产物改写词形（纯函数）。

    逐字判（不猜）：`pretypecheck` 独立词形；sync 家族三个已知脚本名
    （sync:dev-fallback / sync:dev_fallback / sync:devfallback）整体逐字相等
    —— `echo sync:dev-fallback-x` 这类带尾巴/前缀的 token 不命中
    （词形判据的确定性优先于覆盖面，拿不准就不提醒）。
    """
    lowered = text.lower()
    return lowered == _PRETYPECHECK_WORD or lowered in _SYNC_DEV_FALLBACK_WORDS


def find_side_effect_rewrite_commands(commands) -> list[str]:
    """验收链里命中已知副产物改写词形的整条命令（按序去重，纯函数，无副作用）。

    分词复用 _tokenize_command（引号感知 + 操作符切段 + 词形态）：只在
    kind == "word" 的 token 上判词形 —— `echo 'sync:dev-fallback'` 引号内整体
    成词照判（npm run 的目标词本来就是引号内一个词），重定向目标不算词形命中。
    """
    hits: list[str] = []
    for command in commands:
        if command in hits:
            continue
        if any(kind == "word" and _is_side_effect_rewrite_word(text)
               for text, kind in _tokenize_command(command)):
            hits.append(command)
    return hits


def side_effect_rewrite_warning_message(commands: list[str]) -> str:
    """已知副产物改写提示的警告文案 —— 格式对齐 compile_config_warning_message。

    文案要点（task_1798310733147_64 实证写死进提示）：
      ① 风险：已知词形命令会改写仓内 tracked 文件（如 sync:dev-fallback 改写
         scripts/repo-split/dev-fallback-manifest.json），路径不在合同写范围时
         worker 只能发 blocking 提问停机等裁决；
      ② 主建议：把命中路径登记 --side-effect-exempt-path（收尾快照/交付 diff 之前
         恢复基点形态，不进交付 diff），或把该路径补进合同写范围；
      ③ warn-and-continue 口径与逐条命令引用。
    """
    lines = [
        f"已知副产物改写提示（**不进差集**，共 {len(commands)} 条）："
        "验收命令含已知会改写仓内 tracked 文件的命令词形"
        "（实证 task_1798310733147_64：pretypecheck→sync:dev-fallback 自动改写"
        " scripts/repo-split/dev-fallback-manifest.json）—— 改写路径不在合同写范围时"
        " worker 只能发 blocking 提问停机等裁决；派单前请把命中路径登记"
        " --side-effect-exempt-path（收尾快照/交付 diff 之前恢复基点形态，"
        "不进交付 diff 与快照），或把该路径补进合同写范围。"
        "warn-and-continue：本提示只提醒、不拦派单、不改写合同。",
    ]
    for command in commands:
        lines.append(f"  · 副产物改写：命令「{command}」"
                     "→ 可能改写仓内 tracked 文件，核对写范围或登记豁免")
    return "\n".join(lines)


# ---------------------------------------------------------------------------
# 验收命令词形提示：git status --porcelain / -s / --short（task_1798569526236_40 · R2）
# ---------------------------------------------------------------------------
# 事故形态（task_1798565207495_26 · 2026-12-30 实证）：验收命令
#     test -n "$(git status --porcelain docs/ reports/)"
# 只看**未提交**改动；而交付要求 worker 先 commit（未提交工作区交付被拒付，
# service/delivery-commit-gate.ts），G2 在提交之后跑 ⇒ 输出恒空 ⇒ 该命令恒 exit 1 ⇒
# verification_failed 假红；交付内容完整却被 merge 窄门拒，被迫整轮 R2 零内容重交付。
# 对称形态：`test -z "$(…)"` 恒真 —— 验收失效（永远过）。
#
# 判据（**纯函数、零副作用**，与 MCP 侧 contract-consistency.ts 的
# detectVerificationCommandLints **同源**）：
#   1. 复用 _tokenize_command（引号感知 + 操作符切段 + 重定向目标标记）分词；非重定向操作符
#      切段后逐段看 word token（词形只在同一命令段内认）；
#   2. 段内找 `git` 紧接（可隔取值型全局选项 -C <path> / -c k=v / --git-dir … 等）`status`，
#      其后任一 token 是 porcelain 家族旗标：`--porcelain` / `--porcelain=<when>` / `--short` /
#      含 s 的短旗标簇（-s / -sb / -bs …）⇒ 命中整条命令；
#   3. 命令替换与反引号：token 含 `$(` ⇒ 剥出 first `$(` 到 last `)` 的内层文本递归判；
#      token 首尾的替换残片 / 反引号剥掉再判（`$(git` → `git`，`--porcelain)` → `--porcelain`）；
#   4. `echo "git status --porcelain"`（纯引号字面量、无 `$(`）⇒ 不命中（与 git diff --check
#      判据的引号感知口径一致：那是字面量，不是探针）；
#   5. 识别不出 ⇒ 不命中（fail-open，与预检 A / B「识别不出 ⇒ 放行」同口径）。
# **警告级确定性提示**（warn-and-continue：stderr 打印、exit 0、不拦派单、不改写合同、不进差集、
# 零命中不打印 —— 既有派单输出零回归）；挂点两段（与预检 A 扫 brief 的两段式同形）：
#   ① 本地预检段（discover 之前，与编译配置面提示同位置）扫 --verification-command；
#   ② --mission-id 的 brief 四段读到之后补扫（同一次只读 status 调用，零新增 MCP 调用）——
#      brief 是散文 + 反引号命令混排，按**行**跑同一判据、报命中的行（噪声容忍：禁令句
#      提到词形也会提醒一次，warn-only 不为降误报收窄判据）。
# 边界（如实）：`git diff`（不带提交面区间的未暂存改动探针）同样提交后恒空，但 `git diff --check`
# 是 G2 内置检查的词形，纳入会每单必报 ⇒ 本提示不扩到它。

_GIT_STATUS_GLOBAL_VALUE_FLAGS = frozenset((
    "-C", "-c", "--git-dir", "--work-tree", "--namespace", "--super-prefix",
))
_PORCELAIN_LONG_FLAGS = frozenset(("--porcelain", "--short"))
_PORCELAIN_LONG_PREFIX = "--porcelain="
_PORCELAIN_SHORT_CLUSTER_RE = re.compile(r"-[A-Za-z]*s[A-Za-z]*")
_GIT_STATUS_PORCELAIN_NOTE = (
    "git status --porcelain / -s / --short 只看未提交改动，而交付要求 worker 先 commit、"
    "G2 在提交之后跑 ⇒ 输出恒空：非空断言恒红（假红）、空断言恒真（验收失效）"
)


def _is_porcelain_family_flag(token: str) -> bool:
    """一个 word token 是否是 git status 的 porcelain 家族输出旗标（纯函数）。"""
    if token in _PORCELAIN_LONG_FLAGS or token.startswith(_PORCELAIN_LONG_PREFIX):
        return True
    return _PORCELAIN_SHORT_CLUSTER_RE.fullmatch(token) is not None


def _strip_substitution_fragments(token: str) -> str:
    """剥掉 token 首尾的命令替换 / 反引号残片（`$(git` → `git`，`--porcelain)` → `--porcelain`）。"""
    stripped = token.strip("`")
    if stripped.startswith("$("):
        stripped = stripped[2:]
    while stripped.endswith(")"):
        stripped = stripped[:-1]
    return stripped.strip("`")


def _words_hit_git_status_porcelain(words: list[str]) -> bool:
    """同一命令段内：`git [全局选项…] status <porcelain 旗标…>` ⇒ True（纯函数）。"""
    for index, word in enumerate(words):
        if word != "git":
            continue
        cursor = index + 1
        while cursor < len(words) and words[cursor].startswith("-"):
            if words[cursor] in _GIT_STATUS_GLOBAL_VALUE_FLAGS and cursor + 1 < len(words):
                cursor += 2
            else:
                cursor += 1
        if cursor < len(words) and words[cursor] == "status":
            return any(_is_porcelain_family_flag(token) for token in words[cursor + 1:])
    return False


def _command_has_git_status_porcelain(command: str) -> bool:
    """一条命令文本里是否含 `git status` porcelain 家族词形（引号感知 + 操作符切段 + 递归命令替换）。"""
    words: list[str] = []

    def flush() -> bool:
        nonlocal words
        hit = _words_hit_git_status_porcelain(words)
        words = []
        return hit

    for text, kind in _tokenize_command(command):
        if kind == "operator" and not _is_redirect_operator(text):
            # 非重定向操作符切段：词形只在同一命令段内认（与 git diff --check 判据同口径）。
            if flush():
                return True
        elif kind == "word":
            if "$(" in text:
                inner = text[text.index("$(") + 2:]
                if ")" in inner:
                    inner = inner[:inner.rindex(")")]
                if inner and _command_has_git_status_porcelain(inner):
                    return True
            if len(text) > 1 and text.startswith("`") and text.endswith("`"):
                if _command_has_git_status_porcelain(text[1:-1]):
                    return True
            normalized = _strip_substitution_fragments(text)
            if normalized:
                words.append(normalized)
    return flush()


def find_git_status_porcelain_commands(commands) -> list[str]:
    """验收命令链里命中 porcelain 家族词形的整条命令（按序去重，纯函数，无副作用）；无 ⇒ []。"""
    hits: list[str] = []
    for command in commands:
        if command in hits:
            continue
        if _command_has_git_status_porcelain(command):
            hits.append(command)
    return hits


def find_git_status_porcelain_lines(texts) -> list[str]:
    """散文类文本（brief 四段）里命中词形的**行**（trim 后按序去重，纯函数，无副作用）；无 ⇒ []。"""
    hits: list[str] = []
    for text in texts:
        if not isinstance(text, str):
            continue
        for raw_line in text.splitlines():
            line = raw_line.strip()
            if not line or line in hits:
                continue
            if _command_has_git_status_porcelain(line):
                hits.append(line)
    return hits


def verification_command_lint_warning_message(commands: list[str], brief_lines: list[str] = ()) -> str:
    """验收命令词形提示的警告文案 —— 格式对齐 compile_config_warning_message。

    文案要点（task_1798565207495_26 实证写死进提示）：
      ① 词形 + 为什么恒空（只看未提交改动 / 交付先 commit / G2 在提交之后跑）；
      ② 两种坏形态（非空断言恒红 = 假红；空断言恒真 = 验收失效）与事故出处；
      ③ 主建议：改用基于提交面的探针；warn-and-continue 口径与逐条引用。
    """
    entries = [f"  · 验收词形：命令「{command}」→ 只看未提交改动的探针，提交后恒空 / 恒真"
               for command in commands]
    entries += [f"  · 验收词形（brief）：`{line}` → brief 里的验收命令同样只看未提交改动"
                for line in brief_lines]
    lines = [
        f"验收命令词形提示（**不进差集**，共 {len(entries)} 条）："
        "验收命令含 `git status --porcelain` / `-s` / `--short` 词形 —— "
        + _GIT_STATUS_PORCELAIN_NOTE
        + "（实证 task_1798565207495_26：验收命令提交后恒空 ⇒ verification_failed 假红，"
        "好交付被 merge 窄门拒、被迫整轮 R2 零内容重交付）；"
        "改用基于提交面的探针（如 git diff --name-only <base>..HEAD、git log <base>..HEAD --oneline）。"
        "warn-and-continue：本提示只提醒、不拦派单、不改写合同。",
    ]
    return "\n".join(lines + entries)


# ---------------------------------------------------------------------------
# G2 空白豁免证据目录提示（task_1798315719212_72）
# ---------------------------------------------------------------------------
# 事故形态（task_1798308370278_60，2026-12-26）：测量单交付 85 份证据转储进
# reports/perf/data（proc-tree / ps 输出天然带行尾空白），派单时漏配
# --whitespace-exempt-path ⇒ G2 内置空白检查（git diff --check）exit 2 ⇒
# verification_failed，只能死后返修 R2 补豁免。本段是**警告级确定性提示**
# （warn-and-continue：stderr 打印、exit 0、零命中不打印、不改写合同、不进差集）。
#
# 判据（a ∧ b ∧ c 才打印；2026-12-27 判据扩宽 task_1798317765372_3，
# warn-and-continue 口径不变）：
#   a. 验收命令链里任一条含 `git diff --check` 词形（同一命令段内连续三个 word
#      token 逐字相等，`--checksum` / 中间夹旗标这类同前缀写法不命中）—— **或**
#      MCP 内置空白检查恒在：脚本侧窥不见 gateway 侧的内置检查登记，按**恒真**
#      处理（依据文件与行号见 _BUILTIN_WHITESPACE_ALWAYS_PRESENT 注释）。判据 a
#      实际恒成立；词形命中时提示引用那条命令，否则注明「含内置检查」触发原因；
#   b. 写范围条目（allowedPaths / extra_rw_paths）或编组 brief 四段文本里出现
#      证据型落点形态任一：`reports/**/data` 目录、`reports/<任一层级>/` 目录
#      （新扩 —— task_60 真实合同只写 reports/perf，worker 自选把证据落进其下
#      reports/perf/data，合同层面看不到 data 子目录）、`*.tsv` / `*.csv` 转储、
#      `proc-tree` 捕获；形态判不出 ⇒ 放行不猜（fail-open，与预检 A / B
#      「识别不出 ⇒ 放行」同口径）；
#   c. 已给的 --whitespace-exempt-path 条目**未前缀覆盖**全部证据型落点目录
#      （完全没给旗标也算未覆盖）；全部已覆盖 ⇒ 不打印。
# 误报取舍（父会话已裁决）：扩宽后合同写了 reports/ 但实际不落证据的单也会被
# 提醒一次 —— warn-only 容忍噪声，不为降误报收窄判据。
# 判据全部是纯函数、零副作用。挂点两段（与预检 A 扫 brief 的两段式同形）：
#   ① 本地预检段（discover 之前，与编译配置面提示同位置）扫 allowedPaths /
#      extra_rw_paths；
#   ② --mission-id 的 brief 读到之后补扫 brief 四段 —— 那次只读 status 调用
#      本就发生，本提示**零新增 MCP 调用**；只报 ① 没报过的目录。

_GIT_DIFF_CHECK_WORDS = ("git", "diff", "--check")
_EVIDENCE_DUMP_SUFFIXES = (".tsv", ".csv")
_EVIDENCE_CAPTURE_MARKER = "proc-tree"
# 从写范围条目 / brief 自由文本里抠「路径形」token：至少两段，段内只认路径字符
# 与通配符；首段可带前导 `/`（extra_rw_paths 是仓根绝对路径）。其余字符（空白、
# 引号、冒号、`$`、反斜杠、全角标点）天然截断 token —— 判据函数再按形态筛。
# R4（task_1798317765372_3 新扩）：`reports/<任一层级>/` 目录形态 —— task_60 真实
# 合同只写 `reports/perf`（无 data 子目录、无转储文件名），证据落在 worker 自选的
# 其下子目录；判据 b 因此把 reports/ 树整棵当证据型落点候选。
_PATH_LIKE_TOKEN_RE = re.compile(r"/?[A-Za-z0-9_.\-]+(?:/[A-Za-z0-9_.\-*?]+)+")
MISSION_BRIEF_FIELDS = ("requirements", "acceptance", "deliverables", "constraints")
_EVIDENCE_REPORTS_MARKER = "reports"


def _words_contain_git_diff_check(words: list[str]) -> bool:
    """连续三个 word token 是否恰为 `git` `diff` `--check`（逐字相等 = 词边界）。"""
    return any(tuple(words[index:index + 3]) == _GIT_DIFF_CHECK_WORDS
               for index in range(len(words) - 2))


def _command_has_git_diff_check(command: str) -> bool:
    """一条命令里是否含 `git diff --check` 词形（引号感知 + 操作符切段）。"""
    words: list[str] = []
    for text, kind in _tokenize_command(command):
        if kind == "operator" and not _is_redirect_operator(text):
            # 非重定向操作符切段：词形只在同一命令段内认（重定向不切段，与既有口径同）。
            if _words_contain_git_diff_check(words):
                return True
            words = []
        elif kind == "word":
            words.append(text)
    return _words_contain_git_diff_check(words)


def find_git_diff_check_command(commands) -> str | None:
    """验收命令链里第一条含 `git diff --check` 词形的命令；无 ⇒ None（纯函数）。

    `echo "git diff --check"` 的引号串是**一个** token（不等于 `git`）⇒ 不命中；
    `npx jest a && git diff --check` 的第二段命中。
    """
    for command in commands:
        if _command_has_git_diff_check(command):
            return command
    return None


def _strip_trailing_glob_segments(segments: list[str]) -> tuple[list[str], bool] | None:
    """从末尾剥掉通配段；中间还留通配 ⇒ None（形态判不出）。

    返回 (剩余段, 末尾是否为转储文件形态)：`reports/perf/**` ⇒ (['reports', 'perf'], False)；
    `reports/perf/**/*.tsv` ⇒ (['reports', 'perf'], True)；`reports/*/data` ⇒ None。
    """
    dump_file_hit = False
    while segments and any(char in segments[-1] for char in "*?"):
        last = segments.pop().lower()
        if last.endswith(_EVIDENCE_DUMP_SUFFIXES):
            dump_file_hit = True
    if any(any(char in segment for char in "*?") for segment in segments):
        return None
    return segments, dump_file_hit


def evidence_dump_directory(path_like: str) -> str | None:
    """一条写范围 / 交付路径若是证据型落点 ⇒ 返回其目录前缀；判不出 ⇒ None（fail-open）。

    证据型落点形态（四条任一，按序判）：
      R1 `reports/**/data`：`reports` 段之后出现 `data` 段 ⇒ 目录取到第一个 `data` 段；
      R2 转储文件：末段是 `*.tsv` / `*.csv`（含通配剥掉后的后缀）⇒ 目录取其父目录；
      R3 捕获文件：任一段含 `proc-tree` ⇒ 文件取父目录、目录取自身；
      R4 `reports/<任一层级>/`（task_1798317765372_3 新扩）：含 `reports` 段 ⇒
         目录取**条目自身**（剥通配后的整段路径）—— 合同只写 reports/ 子目录
         （如 reports/perf）也是候选，`--whitespace-exempt-path reports/perf`
         恰好压住它；误报取舍已裁决：warn-only 容忍噪声。
    判不出的形态（`..` / `.git` 段、冒号、`$`、反斜杠、空白、引号、中间通配、空段）
    一律 None —— 放行不猜。
    """
    text = path_like.strip()
    if not text or any(char.isspace() for char in text) or "\\" in text:
        return None
    if any(char in text for char in "\"'`:$"):
        return None
    absolute = text.startswith("/")
    segments = [segment for segment in text.split("/") if segment not in ("", ".")]
    if not segments or any(segment in ("..", ".git") for segment in segments):
        return None
    stripped = _strip_trailing_glob_segments(list(segments))
    if stripped is None:
        return None
    segments, dump_file_hit = stripped
    if not segments:
        return None
    if (not dump_file_hit and _looks_like_file_entry(segments[-1])
            and segments[-1].lower().endswith(_EVIDENCE_DUMP_SUFFIXES)):
        segments = segments[:-1]
        dump_file_hit = True
    directory: list[str] | None = None
    # R1：`reports` 段之后的第一个 `data` 段。
    if "reports" in segments:
        reports_index = segments.index("reports")
        for offset, segment in enumerate(segments[reports_index + 1:]):
            if segment == "data":
                directory = segments[:reports_index + 2 + offset]
                break
    # R2：末段是 tsv / csv 转储 ⇒ 父目录。
    if directory is None and dump_file_hit:
        directory = segments
    # R3：proc-tree 捕获 ⇒ 文件取父目录、目录取自身。
    if directory is None:
        for index, segment in enumerate(segments):
            if _EVIDENCE_CAPTURE_MARKER not in segment.lower():
                continue
            is_file = index == len(segments) - 1 and _looks_like_file_entry(segment)
            directory = segments[:index] if is_file else segments[:index + 1]
            break
    # R4：`reports/<任一层级>/` 目录形态 —— 含 reports 段即命中，目录即条目自身
    # （剥通配后的整段路径；task_1798317765372_3 新扩；task_60 形状：合同只写
    # reports/perf ⇒ 提醒 reports/perf/，豁免 reports/perf 恰好压住）。
    if directory is None and _EVIDENCE_REPORTS_MARKER in segments:
        directory = list(segments)
    if not directory:
        return None
    return ("/" if absolute else "") + "/".join(directory)


def _exempt_entry_covers_directory(entry: str, directory: str) -> bool:
    """豁免条目是否前缀覆盖该目录（路径段口径：`a/b` 压住 `a/b/c`，不压住 `a/bc`）。

    条目按 trim + 去尾斜杠比对：`reports/x/data` 与 `reports/x/data/` 都算覆盖
    目录 `reports/x/data`（MCP 侧目录前缀要带尾斜杠才生效 —— 提示文案里给的建议
    一律带尾斜杠）。
    """
    base = str(entry).strip().rstrip("/")
    if not base:
        return False
    return directory == base or directory.startswith(base + "/")


def find_uncovered_evidence_directories(scope_entries, exempt_paths) -> list[dict]:
    """写范围条目 / brief 文本里的证据型落点目录，剔除已被豁免条目前缀覆盖的。

    纯函数：返回 [{"directory": 目录前缀}]，按首次出现顺序去重；一条都识别不出 ⇒ []。
    """
    hints: list[dict] = []
    seen: set[str] = set()
    for entry in scope_entries:
        if not isinstance(entry, str):
            continue
        for candidate in _PATH_LIKE_TOKEN_RE.findall(entry):
            directory = evidence_dump_directory(candidate)
            if directory is None or directory in seen:
                continue
            seen.add(directory)
            if any(_exempt_entry_covers_directory(exempt, directory)
                   for exempt in exempt_paths):
                continue
            hints.append({"directory": directory})
    return hints


def mission_brief_texts(brief) -> list[str]:
    """编组 brief 四段的字符串正文（非字符串段跳过）—— 供纯函数判定复用。"""
    if not isinstance(brief, dict):
        return []
    return [brief[field] for field in MISSION_BRIEF_FIELDS
            if isinstance(brief.get(field), str)]


# 判据 a 的「MCP 内置空白检查恒在」按恒真处理的依据（task_1798317765372_3 扩宽；
# 2026-12-27 对本仓源码逐行核实；gateway / app 侧本单只读取证，不改）：
#   - src/app/services/task-delivery-node.ts:1714 —— 交付审计主流程**无条件**调用
#     runCommittedWhitespaceCheck(...)（不在任何 if / 合同开关之下），:1715 把产出
#     record push 进 verification；
#   - src/app/services/task-delivery-node.ts:1455/1468/1546 —— 该函数构造的命令就是
#     `git diff --check <range>`，并以 kind: BUILTIN_WHITESPACE_KIND 落审计记录；
#   - src/app/services/task-delivery-whitespace.ts:37 —— BUILTIN_WHITESPACE_KIND =
#     'builtin-whitespace'（task_1798308370278_60 死因案卷 verification[2].kind 同值：
#     该单 --verification-command 只两条、都不含 --check，判罚它的是这条内置检查）。
# ⇒ 每条派单的交付审计恒跑一次内置空白检查，与验收命令写没写 `git diff --check`
#   无关；脚本侧窥不见 gateway 登记 ⇒ 判据 a 按恒真处理。
_BUILTIN_WHITESPACE_ALWAYS_PRESENT = True


def find_whitespace_evidence_hints(commands, scope_entries, exempt_paths) -> list[dict]:
    """G2 空白豁免证据目录提示的判据（纯函数，无副作用）：a ∧ b ∧ c。

    a（task_1798317765372_3 扩宽）：验收命令链含 `git diff --check` 词形，**或**
    MCP 内置空白检查恒在（恒在按恒真处理，依据见
    _BUILTIN_WHITESPACE_ALWAYS_PRESENT 注释）⇒ 判据 a 实际恒成立。
    b：写范围条目 / brief 文本出现证据型落点形态任一（evidence_dump_directory 四形态）。
    c：已给豁免条目未前缀覆盖全部落点（完全没给也算未覆盖）。
    词形命中 ⇒ [{"command": 命中词形的验收命令, "directory": …}]；
    仅内置检查触发 ⇒ [{"builtin": True, "directory": …}]（文案注明「含内置检查」）；
    b 或 c 不成立 ⇒ []（⇒ 调用点不打印，既有派单输出零回归）。
    """
    hints = find_uncovered_evidence_directories(scope_entries, exempt_paths)
    if not hints:
        return []
    command = find_git_diff_check_command(commands)
    if command is not None:
        return [{"command": command, **hint} for hint in hints]
    # 恒真臂：内置空白检查对每条派单恒在（见上方常量注释）⇒ 无词形也提示。
    assert _BUILTIN_WHITESPACE_ALWAYS_PRESENT
    return [dict(hint, builtin=True) for hint in hints]


def whitespace_evidence_warning_message(hints: list[dict]) -> str:
    """空白豁免证据目录提示的警告文案 —— 格式对齐 compile_config_warning_message。

    触发原因两态（task_1798317765372_3 扩宽，文案沿用既有格式）：词形命中引用那条
    验收命令；仅内置检查触发注明「含内置检查」。
    """
    first = hints[0]
    if first.get("builtin"):
        trigger = ("MCP 内置空白检查恒在（验收命令链未写 git diff --check 词形，"
                   "含内置检查）")
    else:
        trigger = f"验收命令「{first['command']}」含 git diff --check 词形"
    lines = [
        f"空白豁免提示（**不进差集**，共 {len(hints)} 条）："
        f"{trigger} —— "
        "证据型落点（真机捕获 / proc-tree / tsv·csv 转储）天然带行尾空白，"
        "未配 --whitespace-exempt-path ⇒ G2 内置空白检查照判 ⇒ 交付 verification_failed；"
        "派单前请按落点补 --whitespace-exempt-path <目录>/（目录前缀条目带尾斜杠；"
        "只豁免 G2 空白检查，其余路径照旧判罚，红线零放宽）。"
        "warn-and-continue：本提示只提醒、不拦派单、不改写合同。",
    ]
    for hint in hints:
        lines.append(f"  · 空白豁免：落点「{hint['directory']}」"
                     f"→ 建议 --whitespace-exempt-path {hint['directory']}/")
    return "\n".join(lines)


# ---------------------------------------------------------------------------
# 宿主 CLI 预检（预检 C · task_1798556009947_15）
# ---------------------------------------------------------------------------
# 事故形态（2026-12-29 晚，d77bab40 restore S4 CLI publish packaging 上 master 后）：
#   gateway 对带工作区的 spawn 注入 <stratix-worker-bootstrap> 版本门
#   （src/stratix-gateway/service/task-execution.ts 的 workerPromptWithVersionGate
#   —— 有 workspacePath 才注入），worker 开工第一步必须跑 `stratix version --json`，
#   退出码非 0 即停止后续动作。当晚宿主上没有任何全局 stratix 命令
#   （~/.npm-global/bin 空、主检出 node_modules/.bin 无 stratix）⇒ 两单领单即死：
#   task_1798554761904_3（发版验收）/ task_1798554803542_6（m5 首派）各 ~78 秒
#   零交付失败（zero_change），白烧一个车道。受理侧不预检宿主 CLI 可解析性 =
#   环境缺口要等 worker 领任务跑起来才发现 —— 本段把它提到派单侧 fail-fast。
#
# 口径：assign 且将创建任务工作区（assign 恒带 workspace）⇒ shutil.which('stratix')
#   判宿主可解析；解析不出 ⇒ 业务拒绝（退出码 2，零副作用：本预检挂在本地校验
#   入口的警告族之后、discover 之前 ⇒ 不触网、不 driver_claim、不建单不派活）。
#   与预检 A / B 的「识别不出 ⇒ 放行」相反，这道闸 **fail-closed**：环境缺口是
#   可确定性判定的 —— which 找不到就是找不到，派出去必死无疑。
#   判据只看 PATH 解析：不探 shim 内容、不试运行、不触网。
#   --skip-host-cli-precheck 显式跳过（供未来非 CLI worker 形态；缺省不跳过，
#   跳过时 stderr 留痕一行，不静默）。纯本地预检开关，不透传 MCP。
#   注：src/ 注入面的根治（例如注入仓内绝对路径调用）另立单，不在本单范围。


def host_cli_precheck_violation_message() -> str:
    """预检 C 的拒收文案 —— 给可操作的修复提示：补 shim 或 npm link。"""
    return (
        "宿主 CLI 预检（预检 C）：宿主 PATH 上解析不出 stratix 可执行 —— 带工作区的任务"
        "在 gateway 侧会被注入 worker 版本门（开工第一步必须跑 `stratix version --json`"
        "自检，退出码非 0 即停止后续动作），派出去必然 worker 领单即死、零交付"
        "（实证 task_1798554761904_3 / task_1798554803542_6 各 ~78 秒失败）；"
        "本次不派单（零副作用：不 discover、不 driver_claim、不建单不派活）。"
        "修复二选一："
        "① 补 shim：创建 ~/.local/bin/stratix，内容"
        " `exec node <仓>/bin/stratix.js \"$@\"`（<仓> 换成 stratix 主检出的绝对路径，"
        "并 chmod +x）；"
        "② 或在 stratix 主检出里 npm link（把 stratix 挂上全局 PATH）。"
        "若未来 worker 形态不再依赖宿主 CLI，用 --skip-host-cli-precheck 显式跳过本预检"
        "（审计留痕）。"
    )


# ---------------------------------------------------------------------------
# 仓落点预检（@since task_1798586015494_5 · mission_1798582251273_31）
# ---------------------------------------------------------------------------
# 事故形态（mission_1798580310948_3）：合同的 allowedPaths 在目标实例检出里
# 一条都不存在 —— 派单链全绿放行，worker 领单后对着空仓无处下笔，阻塞 ~3.5 分钟
# 即终态（零交付），白烧一轮派发。既有预检 A / B 判「授权面 vs 合同面」的覆盖，
# 判不了「授权面在目标仓里是否存在」；MCP 受理面按拆仓归属清单判「路径归属哪份仓」，
# 也判不了登记检出里有没有这些路径。本预检补这道盲区。
#
# 口径：
#   · 只在 --target-repo world 进闸（CHECKOUT_SCOPE_PROBE_TARGET_REPOS）；
#   · 检出根：stratix_project_list（只读）按 project_id 直查 --instance 原值，
#     未命中走显式迁移映射回落；工具失败 / 无登记 / 非活跃 / 缺 checkout_path /
#     路径在盘上不存在 ⇒ 解析不出 ⇒ 整段跳过（fail-open，不新增派单失败面）；
#   · 探测集合 = 生效写范围（显式 allowed-path + 派生 __tests__ + 自评缺省）；
#     条目非法（绝对路径 / . .. 段 / .git）不计入（裁决权在 MCP 路径合法性校验）；
#     前缀条目（尾缀 /** / 裸目录）探其根段；
#   · 全部不存在 ⇒ 拒派（exit 2，零写副作用：挂点在 driver_claim 之前）；
#   · 部分存在 ⇒ 放行 + stderr 一行 warning（fail-open 不拦）。
#   判据只看盘上存在性（os.path.isdir / isfile）与只读读口：不建单、不占 driver。


def project_checkout_path_for_instance(base: str, instance_id: str) -> str | None:
    """实例 id → 登记检出的绝对路径（只读；解析不出返回 None ⇒ 预检跳过）。

    取值顺序（与 service 侧 boot.ts 的 registeredProjectForInstance 同序）：
      ① stratix_project_list 按 project_id **直查**实例 id 原值（新登记项目 id
         就是实例 id ⇒ 直接命中）；
      ② 未命中按**显式**迁移映射回落（LEGACY_REGISTERED_PROJECT_ID_MAP ——
         只认显式映射，不做前缀通配；wsp_world 这类显式登记的项目按本名命中）。
    工具失败 / 无登记 / 非活跃 / 缺 checkout_path / 路径在盘上不存在 ⇒ None
    （调用方按「解析不出」整段跳过本预检 —— fail-open，不新增派单失败面）。
    """
    try:
        listing = call(base, "stratix_project_list", {})
    except Exception:
        return None
    projects = listing.get("projects") if isinstance(listing, dict) else None
    if not isinstance(projects, list):
        return None
    wanted = [instance_id]
    if instance_id in LEGACY_REGISTERED_PROJECT_ID_MAP:
        wanted.append(LEGACY_REGISTERED_PROJECT_ID_MAP[instance_id])
    for project in projects:
        if not isinstance(project, dict):
            continue
        if project.get("project_id") not in wanted:
            continue
        status = project.get("status")
        if status is not None and status != "active":
            # 非活跃条目（archived 等）的检出不算数 —— 与 service 侧
            # resolveDispatchRoot 的 status === 'active' 同判；继续找显式映射回落，
            # 找不到 ⇒ None ⇒ 预检整段跳过（fail-open）。
            continue
        checkout = project.get("checkout_path")
        if not isinstance(checkout, str) or not checkout.strip():
            return None
        if not (os.path.isdir(checkout) or os.path.isfile(checkout)):
            return None
        return checkout
    return None


def probe_allowed_paths_against_checkout(allowed_paths, checkout_path) -> tuple[list[str], list[str]]:
    """把生效写范围逐条对照检出根探测（纯函数；只读盘上存在性）。

    返回 (存在的条目, 不存在的条目) —— 按原始条目保序逐条回报：
    前缀条目探其根段（尾缀 /** / 裸目录 ⇒ 探折叠后的目录；裸 `**` ⇒ 仓根本身）；
    文件条目探字面路径。条目非法（绝对路径 / . .. 段 / .git）不计入探测
    （裁决权在 MCP 路径合法性校验 —— 非法合同在受理面按路径非法拒收）。
    """
    present: list[str] = []
    missing: list[str] = []
    seen: set[str] = set()
    for entry in allowed_paths or []:
        normalized = _normalize_scope_entry(entry)
        if normalized in seen:
            continue
        seen.add(normalized)
        if not _is_valid_scope_entry(normalized):
            continue
        probe = _strip_trailing_glob(normalized)
        if probe is None:
            probe = normalized
        target = os.path.join(checkout_path, *probe.split("/")) if probe else checkout_path
        if os.path.isdir(target) or os.path.isfile(target):
            present.append(entry)
        else:
            missing.append(entry)
    return present, missing


def checkout_missing_scope_violation_message(instance_id: str, checkout_path: str,
                                             missing_paths: list[str]) -> str:
    """仓落点预检的一行死因：合同写范围落点在该实例的仓里**全部**不存在。"""
    listed = "、".join(missing_paths)
    return (
        f"仓落点预检：实例「{instance_id}」的登记检出 {checkout_path} 里，"
        f"合同的写范围落点**全部**不存在（{listed}）—— "
        "这些路径在该实例的仓里不存在，是否派错实例/仓？"
        "核对 --instance（world 单的派单根 = projectRegistry 按 projectId 直登的检出）"
        "与 --target-repo 后重派；本次不派单（零写副作用：不 driver_claim、不建单不派活）。"
    )


def checkout_partial_scope_warning_message(instance_id: str, checkout_path: str,
                                           missing_paths: list[str]) -> str:
    """仓落点预检的部分存在警告：放行不拦（fail-open），只提醒派单方核对。"""
    listed = "、".join(missing_paths)
    return (
        f"# 仓落点预检警告：实例「{instance_id}」的登记检出 {checkout_path} 里，"
        f"写范围落点「{listed}」不存在（部分存在 ⇒ 放行，不拦派单）—— "
        "若这些落点应在交付期新建则忽略本警告；否则核对是否派错实例/仓。"
    )


def request(base: str, method: str, params: dict, timeout: float = 90) -> dict:
    _id[0] += 1
    body = json.dumps({"jsonrpc": "2.0", "method": method, "id": _id[0],
                       "params": params}).encode()
    req = urllib.request.Request(base, data=body, headers={
        "content-type": "application/json", "accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as response:
        payload = json.loads(response.read())
    if "error" in payload:
        raise RuntimeError(json.dumps(payload["error"], ensure_ascii=False))
    return payload.get("result", {})


def call(base: str, tool: str, args: dict, timeout: float = 90):
    result = request(base, "tools/call", {"name": tool, "arguments": args}, timeout)
    structured = result.get("structuredContent", {})
    if result.get("isError") or (isinstance(structured, dict) and structured.get("ok") is False):
        detail = structured or result.get("content") or result
        raise RuntimeError(f"{tool} 失败: {json.dumps(detail, ensure_ascii=False)}")
    if isinstance(structured, dict) and "data" in structured and (
            "ok" in structured or len(structured) == 1):
        return structured["data"]
    return structured


def tools(base: str, timeout: float = 5) -> list[str]:
    result = request(base, "tools/list", {}, timeout)
    return [tool["name"] for tool in result.get("tools", [])]


def discover(candidate_urls: list[str] | None = None) -> str:
    fallback = None
    for base in candidate_urls if candidate_urls is not None else candidates():
        try:
            names = set(tools(base))
        except Exception:
            continue
        if NEW_TOOLS.issubset(names):
            return base
        if fallback is None and any(name.startswith("stratix_") for name in names):
            fallback = base
    if fallback is not None:
        return fallback
    raise SystemExit("未发现运行中的 Stratix MCP（7724/7524/7624/7525/7625）")


# --character 的角色 id 前缀：character_ 开头的值视为 id 直传（不做名字解析、不查 registry）。
# 与 MCP 侧 character id 生成器（character_<时间戳>_<序号>）同一前缀形状。
CHARACTER_ID_PREFIX = "character_"

# World 副本角色 id 的两种可判定形状（@since task_1798636931591_6 · mission_1798591732491_12）：
#   ① `mcp_role_<tail>` —— MCP 侧在 World 副本里登记的角色 role id 前缀
#      （实证：mcp_role_360f0017_wsp_world = 验帆 / claude-code，已由 Stratix MCP 正常完成 World 任务）；
#   ② `<roleId>_wsp_<instanceId>` —— 副本派生的**完整角色 id**（deriveCharacterId 的形状，
#      见 src/app/services/persistence/character-id-rewrite.ts；实证：照野_wsp_world）。
# 这两类值是完整角色 id 而非角色名 ⇒ 原样透传，不再走名字解析（默认沙盒名册里没有它们）。
WORLD_ROLE_ID_PREFIX = "mcp_role_"
# 副本派生 id 里的副本标记段（`<roleId>` 与 `<instanceId>` 之间那道 `_wsp_`）。
WORLD_COPY_ID_MARKER = "_wsp_"

# 角色 id 必须是**单个 token**：不含空白 / 换行 / 控制字符。
# why：不把任意垃圾串当 id 直传（那是权限旁路）—— 形状判定必须可判定。
_ID_TOKEN_CLASS = r"[^\s\x00-\x1f\x7f]"
_ID_TOKEN_PATTERN = re.compile(rf"^{_ID_TOKEN_CLASS}+$")
# `<roleId>_wsp_<instanceId>`：roleId 段与副本段都不能空。
_WORLD_COPY_ID_PATTERN = re.compile(
    rf"^{_ID_TOKEN_CLASS}+{re.escape(WORLD_COPY_ID_MARKER)}{_ID_TOKEN_CLASS}+$")


class CharacterResolutionError(Exception):
    """--character 传了角色名且解析失败（不存在 / 重名）——拒绝派单，列出候选。"""

    def __init__(self, message: str, candidates: list[tuple[str, str]]):
        super().__init__(message)
        # [(角色 id, 角色名)]：重名时给调用方点名全部同名候选，便于换 id 直传。
        self.candidates = candidates


def world_character_id_of(value: str) -> str | None:
    """值是 World 副本角色 id 形态就原样返回（直传口径），否则 None。

    认两种形状（@since task_1798636931591_6）：
      1. `mcp_role_<tail>` —— MCP 侧登记的 World 角色 role id 前缀；
      2. `<roleId>_wsp_<instanceId>` —— 副本派生的完整角色 id（两段都不能空）。

    刻意**不**做「不是名字就当 id」的兜底：只认上面两种可判定形状，其余值照旧走
    名字解析（未知 id 最终由 MCP 归属与角色门拒绝，脚本不另造权限旁路）。
    空白 / 换行 / 控制字符一律不算 id（token 校验）—— 垃圾串不当 id 直传。
    """
    text = str(value).strip()
    if not text or not _ID_TOKEN_PATTERN.match(text):
        return None
    if text.startswith(WORLD_ROLE_ID_PREFIX) and len(text) > len(WORLD_ROLE_ID_PREFIX):
        return text
    if _WORLD_COPY_ID_PATTERN.match(text):
        return text
    return None


def character_id_of(value: str) -> str | None:
    """值是角色 id 形态就原样返回（直传口径），否则 None。

    两类直传口径（@since task_1798636931591_6 扩 World 副本 id）：
      1. `character_` 前缀 —— **既有路径，逐字不变**（下面的判定分支一字未改）；
      2. World 副本角色 id 形态（`mcp_role_` 前缀 / `<roleId>_wsp_<instanceId>`）。
    """
    text = str(value).strip()
    if text.startswith(CHARACTER_ID_PREFIX) and len(text) > len(CHARACTER_ID_PREFIX):
        return text
    return world_character_id_of(text)


def fetch_registry_characters(base: str) -> list[dict]:
    """读 stratix_registry 的 characters 名册（只读）。

    registry 失败时不做静默猜测 —— 把错误如实抛给调用方（拒绝派单）。
    """
    try:
        registry = call(base, "stratix_registry", {})
    except (RuntimeError, OSError, ValueError) as error:
        # registry 读不出（工具报错 / HTTP 故障 / JSON 异常）⇒ 不猜，如实拒绝派单。
        raise CharacterResolutionError(
            f"stratix_registry 调用失败，无法解析角色名：{error}", []) from error
    characters = registry.get("characters") if isinstance(registry, dict) else None
    if not isinstance(characters, list):
        raise CharacterResolutionError(
            f"stratix_registry 返回里没有 characters 名册，无法解析角色名"
            f"（原始返回：{registry!r}）", [])
    return characters


def resolve_character(base: str, value: str) -> str:
    """把 --character 的值解析成可派单的角色 id（确定性，不猜）。

    两段口径（帮助文本与实际行为一致）：
      1. **id 直传优先**：character_ 前缀的值视为 id，逐字透传，不做二次查询 ——
         `--character character_xxx` 的既有行为零改动；
         World 副本角色 id 同样直传（`mcp_role_<tail>` / `<roleId>_wsp_<instanceId>`，
         @since task_1798636931591_6）—— 它们不在默认沙盒名册里，按名字查必然查不到；
      2. 其余值按**角色名**在 stratix_registry characters 里精确匹配（strip 后全等）：
         唯一命中 ⇒ 返回该角色的 id；没有命中或同名多个 ⇒ 抛 CharacterResolutionError
         （调用方拒绝派单、exit 非 0、列出同名候选），不静默猜测。
    """
    direct = character_id_of(value)
    if direct is not None:
        return direct
    wanted = str(value).strip()
    characters = fetch_registry_characters(base)
    matches = [
        (str(character.get("id", "")), str(character.get("name", "")))
        for character in characters
        if isinstance(character, dict) and str(character.get("name", "")).strip() == wanted
    ]
    if len(matches) == 1:
        return matches[0][0]
    if not matches:
        roster = ", ".join(
            f"{character.get('id')}（{character.get('name')}）"
            for character in characters if isinstance(character, dict))
        raise CharacterResolutionError(
            f"角色名「{wanted}」不在 stratix_registry 名册里（角色名不接受，"
            f"须用 id 直传）；当前名册：{roster or '（空）'}", [])
    candidates = ", ".join(f"{cid}（{name}）" for cid, name in matches)
    raise CharacterResolutionError(
        f"角色名「{wanted}」在 stratix_registry 名册里有 {len(matches)} 个同名角色，"
        f"请改用 id 直传。候选：{candidates}", matches)


def task_id_of(value) -> str | None:
    if not isinstance(value, dict):
        return None
    task_id = value.get("task_id") or value.get("taskId")
    if task_id:
        return task_id
    task = value.get("task")
    if isinstance(task, dict):
        return task.get("task_id") or task.get("taskId") or task.get("id")
    return None


def worktree_path_of(value):
    if isinstance(value, dict):
        for key in ("worktreePath", "worktree_path"):
            path = value.get(key)
            if isinstance(path, str) and path:
                return path
        for key in ("worktree", "workspace"):
            child = value.get(key)
            if isinstance(child, dict) and isinstance(child.get("path"), str) and child["path"]:
                return child["path"]
        for child in value.values():
            path = worktree_path_of(child)
            if path:
                return path
    elif isinstance(value, list):
        for child in value:
            path = worktree_path_of(child)
            if path:
                return path
    return None


def is_terminal(value) -> bool:
    return isinstance(value, dict) and value.get("status") in TERMINAL_STATUSES


def wait_until_terminal(base: str, task_id: str, overall_timeout: float | None = None,
                        on_wait=None):
    """等待任务进入终态。

    overall_timeout 是总等待秒数上限；单次 MCP wait 始终不超过 MAX_WAIT_TIMEOUT_MS。
    on_wait 是可选回调，每轮拿到 wait 结果后调用一次（用于如实回显最后观测到的状态）。
    """
    deadline = time.monotonic() + overall_timeout if overall_timeout is not None else None
    while True:
        timeout_ms = MAX_WAIT_TIMEOUT_MS
        if deadline is not None:
            remaining_ms = int((deadline - time.monotonic()) * 1000)
            if remaining_ms <= 0:
                raise TimeoutError(f"等待任务 {task_id} 超过 {overall_timeout} 秒")
            timeout_ms = min(timeout_ms, remaining_ms)
        waited = call(base, "stratix_task_wait", {
            "task_id": task_id,
            "timeout": timeout_ms,
        }, timeout=timeout_ms / 1000 + 5)
        if on_wait is not None:
            on_wait(waited)
        if is_terminal(waited):
            return waited


def print_json(value) -> None:
    print(json.dumps(value, ensure_ascii=False, indent=2))


# 「没拿到回执 ≠ 没发生」附注（task_1798516859291_87）：请求可能已在网关侧受理，调用方不许把它
#   当成「没发生」—— 真机事故 mission_1798509009035_108：回执空 ⇒ 误判失败 ⇒ 重试 ⇒ 编组被撤单；
#   父会话 2026-12-29 12:25 实证：7724 短暂无响应期，stratix-mcp.py 打裸 null + 退出码 0。
INDETERMINATE_NOTE = ("注意：没拿到回执 ≠ 未生效 —— 请求可能已在网关侧受理；"
                      "重试前先用只读工具（stratix_mission_status / stratix_world_snapshot / "
                      "stratix_task_result）核对实际状态，别盲重试")


class EmptyReceiptError(RuntimeError):
    """网关受理（isError 未置位）却没有回业务数据 —— 调用是否生效未知，不许当成功。"""


def warn_if_indeterminate(error: BaseException) -> None:
    """传输类失败 / 回执异常 ⇒ stderr 多一行「可能已生效」附注。

    判据：EmptyReceiptError（受理但没回数据），以及 OSError 族（urllib.error.URLError /
    socket.timeout 都是它的子类）与 ValueError 族（响应体不是 JSON）。其余 RuntimeError 是
    request / call 对**确定性**失败（JSON-RPC error / isError / ok=false）抛的 ⇒ 网关已明确拒绝，不附注。
    """
    if isinstance(error, EmptyReceiptError) or (
            isinstance(error, (OSError, ValueError)) and not isinstance(error, RuntimeError)):
        print(INDETERMINATE_NOTE, file=sys.stderr)


def checked_receipt(value, tool: str):
    """回执完整性闸：网关受理却没有回业务数据（缺 data / null / {}）⇒ 抛 EmptyReceiptError。

    why（task_1798516859291_87 · 父会话 2026-12-29 12:25 实证）：7724 短暂无响应期，调用方拿到
    裸 null + 退出码 0，分不清「空数据」与「调用失败」⇒ 盲重试。assign / result / merge 的回执
    不许是裸 null / 空 JSON；正常回执（非空 dict，以及任何 list / 标量）原样放行、形状逐字不变
    （list 原样透传；本闸不碰 status 子命令 —— driver_status=[] 的既有输出由套件钉住）。
    """
    if value is None or (isinstance(value, dict) and not value):
        raise EmptyReceiptError(
            f"{tool} 回执异常: 网关没有返回业务数据（非错误信封、isError 未置位）—— 调用是否生效未知")
    return value


def print_receipt(value, tool: str) -> None:
    """打印 stdout 回执并立即 flush：成功路径至少一行 JSON（先过回执完整性闸），字节当拍离开进程。"""
    print_json(checked_receipt(value, tool))
    sys.stdout.flush()


def summary_value(value) -> str:
    """摘要行里的值：字符串原样打印，其余（None / 缺省）打印 null。

    why 不直接用 json.dumps：摘要是给人读的 `key: 值` 行，标题不该带引号。
    """
    if value is None:
        return "null"
    if isinstance(value, str):
        return value
    return json.dumps(value, ensure_ascii=False)


def print_goal_title(envelope) -> None:
    """打印结果信封里的目标标题摘要行（没有 ⇒ null）。

    why 走 stderr：stdout 是结果信封的 JSON（调用方按行解析），摘要行混进去
    会让 stdout 不再是合法 JSON —— 既有行为保持逐字不变。
    """
    value = envelope.get("goalTitle") if isinstance(envelope, dict) else None
    print(f"goal_title: {summary_value(value)}", file=sys.stderr)


def run_result(base: str, task_id: str, wait: bool, wait_timeout: float | None) -> int:
    """读取任务结果。

    不带 wait：立即读一次（公开默认行为不变）。
    带 wait：复用 assign --wait 的 wait_until_terminal 等到终态，再读真实结果。
    """
    if not wait:
        try:
            envelope = checked_receipt(
                call(base, "stratix_task_result", {"task_id": task_id}), "stratix_task_result")
        except Exception as error:
            print(f"读取任务 {task_id} 结果失败: {error}", file=sys.stderr)
            warn_if_indeterminate(error)
            return 1
        print_receipt(envelope, "stratix_task_result")
        print_goal_title(envelope)
        return 0

    last_waited: list = []

    def remember(waited) -> None:
        last_waited.clear()
        last_waited.append(waited)

    try:
        waited = wait_until_terminal(base, task_id, wait_timeout, on_wait=remember)
    except TimeoutError as error:
        payload = {
            "timed_out": True,
            "taskId": task_id,
            "error": str(error),
        }
        if last_waited:
            payload["last_observed"] = last_waited[0]
        print_json(payload)
        print(f"result 等待超时，未到终态: {error}", file=sys.stderr)
        return 1
    except Exception as error:
        print(f"等待任务 {task_id} 失败: {error}", file=sys.stderr)
        warn_if_indeterminate(error)
        return 1

    print(f"等待到终态: {json.dumps(waited, ensure_ascii=False)}", file=sys.stderr)
    try:
        final = checked_receipt(
            call(base, "stratix_task_result", {"task_id": task_id}), "stratix_task_result")
    except Exception as error:
        print(f"读取任务 {task_id} 结果失败: {error}", file=sys.stderr)
        warn_if_indeterminate(error)
        return 1
    print_receipt(final, "stratix_task_result")
    print_goal_title(final)
    status = final.get("status") if isinstance(final, dict) else None
    if status in ("failed", "cancelled"):
        print(f"任务 {task_id} 终态为 {status}", file=sys.stderr)
        return 1
    return 0


def run_merge(base: str, args) -> int:
    """以父会话身份经 stratix_delivery_merge 收割指定交付（@since task_1798427409286_5）。

    身份通道：请求体带 driver（缺省 external:xunji，与 assign 的 driver_claim 同一身份）
    —— 公共端点缺省身份 external:mcp 不是项目活跃 driver，父会话直调会被
    driver_not_active 拒（2026-12-28 上午 docs 冒烟实证：收割缺父会话身份通道）。
    回执 stdout 纯 JSON（与 result 同形），摘要行（merge_status / merge_commit / detail /
    scene）走 stderr；merged / already_merged ⇒ 退出码 0，其余终态（dirty_tree 等）⇒ 1；
    MCP 报错 ⇒ 1 + stderr 一行死因（合并失败现场原样保留，绝不清洗）。
    """
    payload = {"task_id": args.task_id, "driver": args.driver}
    if args.instance:
        payload["instance"] = args.instance
    if args.rescue:
        payload["rescue"] = True
    if args.merge_failed:
        payload["merge_failed"] = True
    if args.supersede:
        payload["supersede"] = True
    # 假红裁决通道（@since task_1798569526236_40 · R2）：两个旗标同给时才出现这两个键（入口已拒
    #   单给形态）；证据原样对象透传（线上键 snake：review_override / review_evidence /
    #   sampled_scope —— MCP 侧方言层逐层归一）。不给 ⇒ 请求体不出现这两个键。
    if args.review_override:
        payload["review_override"] = True
        payload["review_evidence"] = args.review_evidence
    try:
        # 合并是真实 git 动作（no-ff 合并可能碰大 diff），超时给足 300s（不吃 call 缺省 90s）。
        receipt = checked_receipt(
            call(base, "stratix_delivery_merge", payload, timeout=300), "stratix_delivery_merge")
    except Exception as error:
        print(f"merge 失败: {error}", file=sys.stderr)
        warn_if_indeterminate(error)
        return 1
    # 回执完整性已过闸（空回执在上面就按失败退出）：stdout 至少一行 JSON；退出码按真实 status 判。
    print_receipt(receipt, "stratix_delivery_merge")
    status = receipt.get("status") if isinstance(receipt, dict) else None
    print(f"merge_status: {summary_value(status)}", file=sys.stderr)
    if isinstance(receipt, dict):
        for key in ("merge_commit", "detail", "scene"):
            if receipt.get(key) is not None:
                print(f"{key}: {summary_value(receipt.get(key))}", file=sys.stderr)
    return 0 if status in ("merged", "already_merged", "superseded") else 1


def parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("cmd", choices=["status", "assign", "result", "merge"])
    ap.add_argument("--instance", help="项目实例 id；assign 必给（driver_claim 与 stratix_task_assign 各透传一次）；"
                                          "merge 选给（透传 stratix_delivery_merge 的 instance，切到指定副本作用域）")
    ap.add_argument("--character",
                    help="角色 id（stratix_registry characters 里的 id，形如 character_<id>）；"
                         "角色名不接受，给了名字会先调 stratix_registry 确定性解析："
                         "唯一命中自动换 id，不存在/重名拒绝派单（exit 非 0，列出候选）；"
                         "character_ 前缀视为 id 直传，原样透传；"
                         "World 副本角色 id（mcp_role_<tail> 或 <roleId>_wsp_<instanceId>）同样直传")
    ap.add_argument("--prompt-file")
    ap.add_argument("--idempotency-key")
    ap.add_argument("--base-ref", default=None,
                    help="派单基线 ref（缺省 origin/master —— 对外安全缺省，语义不变；"
                         "--target-repo docs 时缺省 origin/docs/product-atlas）；"
                         "未显式给出且基线解析值 ≠ 本地主链 HEAD（master / docs 线 docs/product-atlas）时，"
                         "预检打一行基线漂移警告（不阻断派单）；"
                         "本地合并未 push 时必须用本旗标钉本地头（如 --base-ref master）；"
                         "没钉也不必让 worker 尝试 merge —— 沙箱 .git 只读、merge 不可达，"
                         "worker 记录 merge-base 与重叠面论证即可，父会话 union 合并兜底"
                         "是预期路径")
    # --continue-from-task-id（m45 · task_1797884560491_8）：续 WIP 派单入口。
    # 旗标名 kebab（--continue-from-task-id）、请求键 camel（continueFromTaskId）——
    # 线上名零映射（MCP schema 就是 continueFromTaskId，见 src/stratix-gateway/mcp/tools/task.ts
    # 的 readContinueFromTaskId）。缺省 None ⇒ 请求体不出现该键（既有请求形状逐字不变）。
    ap.add_argument("--continue-from-task-id", dest="continue_from_task_id",
                    type=continue_task_id_text, metavar="TASK_ID", default=None,
                    help="续 WIP 派单：给出上一轮任务的**任务号**，新任务从该任务"
                         "**登记处**的 WIP 快照提交起（基点由登记处解析，带防伪造校验）——"
                         "续 WIP / 返修链免去手抄上轮 WIP sha 走 --base-ref 那条绕开"
                         "登记处校验的路；"
                         "例：--continue-from-task-id task_1797841741629_8；"
                         "与 --base-ref 互斥（基点只有一个说法）：同给即入口拒收；"
                         "不传 ⇒ 请求体不出现 continueFromTaskId 键")
    ap.add_argument("--branch")
    # workspace.target_repo（@since task_1798354347777_3 · world-源任务交付形态）：
    # 旗标名 kebab（--target-repo）、请求键 snake（target_repo）—— 线上名零映射
    # （MCP schema 就是 workspace.target_repo，见 src/stratix-gateway/mcp/tools/task.ts
    # 的 optionalEnum(value, 'target_repo', TARGET_REPO_VALUES)）。
    # 缺省 None ⇒ 请求体不出现该键（缺省 server 语义，既有请求形状逐字不变）。
    # 显式 world ⇒ MCP 受理面按拆仓归属清单交叉校验写范围（归属冲突 ⇒ 零副作用拒收，
    # 报错含仓归属与改派建议），且 --instance 会随 assign 透传（定位 world 项目）。
    ap.add_argument("--target-repo", dest="target_repo", choices=sorted(TARGET_REPO_CHOICES),
                    default=None, metavar="{server,world,docs}",
                    help="目标仓：这条单的 worktree 物化在哪一份仓。"
                         "缺省（不给旗标）= server（Stratix 主仓，行为逐字不变）；"
                         "world = Stratix World 仓（UI / HUD / Electron / 画布份），"
                         "前提是该实例（--instance）已在 projectRegistry 按 projectId 直登 world 检出；"
                         "docs = 文档线（stratix 同仓长期分支 docs/product-atlas：worktree 从该分支 tip 拉起，"
                         "缺省基点改发 origin/docs/product-atlas，交付并回该分支而不是 master）；"
                         "受理面按拆仓归属清单（scripts/repo-split/manifest.json）交叉校验写范围，"
                         "归属冲突即拒收并给改派建议（docs 单：清单列到的代码面一条不受理）；"
                         "显式给出时 --instance 会随 assign 透传（world 定位 world 项目 / docs 落主仓）；"
                         "不传 ⇒ 请求体不出现 target_repo 键（既有请求形状逐字不变）")
    # --no-retain 缺省 None（不是 True）：「没给这个旗标」与「显式给了 false」是两回事 ——
    #   缺省 ⇒ 请求里不出现 retain 键（不被物化成「显式保留」）；
    #   给了 ⇒ retain=false 原样发出。
    ap.add_argument("--no-retain", dest="retain", action="store_false", default=None,
                    help="终态后**不**保留工作区目录（保存现场后回收目录，分支与登记记录保留）；"
                         "给了这个旗标 ⇒ 请求里显式带 retain=false；"
                         "不给 ⇒ 请求里**不出现** retain 键（缺省保留目录，且不算「显式保留」，"
                         "回收判据仍可正常考察这条工作区）")
    # workspace.extra_rw_paths（m128 · task_1797882307161_18）：附加可写仓路径。
    # 旗标名 kebab（--extra-rw-path）、请求键 snake（extra_rw_paths）—— 线上名零映射
    # （MCP schema 就是 workspace.extra_rw_paths，见 src/stratix-gateway/mcp/tools/task.ts
    # 的 readExtraRwPaths）。缺省 [] ⇒ 请求体不出现该键（与 retain 同一形态：缺省不物化）。
    ap.add_argument("--extra-rw-path", dest="extra_rw_path", action="append", default=[],
                    metavar="PATH",
                    help="附加可写仓路径：任务工作区**之外**的仓根**绝对路径**"
                         "（world 仓 / LPC 素材仓写域场景，例 /home/user/Work/stratix-world）；"
                         "可重复，每出现一次按序追加一条进 workspace.extra_rw_paths；"
                         "只放仓根（禁 .. 段 / .git 段 / / 本身 / /proc·/dev 之下），"
                         "非法路径由 MCP 派单面零副作用拒收；"
                         "不传 ⇒ 请求体不出现该键（既有请求形状逐字不变）")
    # whitespaceExemptPaths（G2 空白豁免 · task_1797978468578_15）：G2 内置空白
    # 检查（git diff --check）的豁免登记。旗标名 kebab（--whitespace-exempt-path）、
    # 请求键 camel（whitespaceExemptPaths）—— 线上名零映射（MCP schema 就是
    # whitespaceExemptPaths，见 src/stratix-gateway/mcp/tools/task.ts 的
    # optionalStringArray(args, 'whitespaceExemptPaths')）。
    # 缺省 [] ⇒ 请求体不出现该键（与 extra_rw_paths 同一形态：缺省不物化）。
    ap.add_argument("--whitespace-exempt-path", dest="whitespace_exempt_path",
                    action="append", default=[], type=whitespace_exempt_path_text,
                    metavar="PATH",
                    help="仅 G2 内置空白检查（git diff --check）豁免："
                         "真机捕获样例的合法尾随空白撞判罚时，命中条目的判罚行"
                         "从判罚集合摘出并留痕（audit.whitespaceCheck.exempted），"
                         "其余路径照旧判罚，红线零放宽；"
                         "条目是确定性路径前缀（文件路径逐字相等，或 `目录/` 前缀"
                         "匹配），禁冒号（判罚行定位是 `文件:行` 形状）；"
                         "可重复，每出现一次按序追加一条进 whitespaceExemptPaths"
                         "（trim 后透传，形态裁决留在 MCP）；"
                         "不传 ⇒ 请求体不出现该键（既有请求形状逐字不变）")
    # presetPaths（预置目录登记 · task_1798177939438_15）：父会话预复制进任务 worktree
    # 的运行时依赖（如 .kling-home 凭据目录）。旗标名 kebab（--preset-path）、
    # 请求键 camel（presetPaths）—— 线上名零映射（MCP schema 就是 presetPaths，见
    # src/stratix-gateway/mcp/tools/task.ts 的 optionalStringArray(args, 'presetPaths')）。
    # 缺省 [] ⇒ 请求体不出现该键（与 whitespaceExemptPaths 同一形态：缺省不物化）。
    ap.add_argument("--preset-path", dest="preset_path",
                    action="append", default=[], type=preset_path_text,
                    metavar="PATH",
                    help="预置目录登记（父会话预复制进任务 worktree 的运行时依赖，"
                         "如 .kling-home 凭据目录）：登记后 MCP 自动把条目并入"
                         " allowedPaths（写动不算越界）；但交付枚举与集成合并两层闸门"
                         "都会把命中条目剔除 —— 预置目录永不进交付物、永不进 master；"
                         "条目是 repo-relative 目录前缀（trim 后透传，形态裁决留在 MCP）；"
                         "可重复，每出现一次按序追加一条进 presetPaths；"
                         "不传 ⇒ 请求体不出现该键（既有请求形状逐字不变）")
    # sideEffectExemptPaths（已知副产物豁免登记 · task_1798322048567_1）：验收链里已知
    # 会改写仓内 tracked 文件的命令（如 pretypecheck→sync:dev-fallback 自动改写
    # scripts/repo-split/dev-fallback-manifest.json）产生的副产物不在合同写范围 ⇒
    # worker 只能发 blocking 提问停机等裁决。旗标名 kebab（--side-effect-exempt-path）、
    # 请求键 camel（sideEffectExemptPaths）—— 线上名零映射（MCP schema 就是
    # sideEffectExemptPaths）。缺省 [] ⇒ 请求体不出现该键（与 presetPaths 同一形态：
    # 缺省不物化，既有请求形状逐字不变）。
    ap.add_argument("--side-effect-exempt-path", dest="side_effect_exempt_path",
                    action="append", default=[], type=side_effect_exempt_path_text,
                    metavar="PATH",
                    help="已知副产物豁免登记（验收链里已知会改写仓内 tracked 文件的命令"
                         "产生的副产物，如 pretypecheck→sync:dev-fallback 改写的"
                         " dev-fallback-manifest.json）：登记后收尾在生成 WIP 快照/交付"
                         " diff 之前把命中条目恢复登记基点形态，使其不进交付 diff 与快照"
                         "（恢复留痕 sideEffectRestored）；条目是确定性路径前缀"
                         "（trim 后透传，形态裁决留在 MCP）；"
                         "可重复，每出现一次按序追加一条进 sideEffectExemptPaths；"
                         "不传 ⇒ 请求体不出现该键（既有请求形状逐字不变）")
    # workspaceExcludePaths（环境产物排除追加 · task_1798573079346_1）：往任务 worktree
    # 的 git exclude 追加**本单点名**的环境产物条目（网关 prepWorkspace 相位照写；
    # 默认清单 node_modules / scripts/repo-split/dev-fallback-manifest.json /
    # .git-local/ / .stratix-scratch/ 代码内置，合同只承载追加）。旗标名 kebab
    # （--workspace-exclude-path）、请求键 camel（workspaceExcludePaths）—— 线上名
    # 零映射（MCP schema 就是 workspaceExcludePaths，见 src/stratix-gateway/mcp/tools/task.ts）。
    # 缺省 [] ⇒ 请求体不出现该键（与 presetPaths 同一形态：缺省不物化，
    # 既有请求形状逐字不变）。
    ap.add_argument("--workspace-exclude-path", dest="workspace_exclude_path",
                    action="append", default=[], type=workspace_exclude_path_text,
                    metavar="PATH",
                    help="环境产物排除追加（往任务 worktree 的 git exclude 追加本单点名"
                         "的条目；默认清单 node_modules、dev-fallback-manifest.json、"
                         ".git-local/、.stratix-scratch/ 代码内置）：条目是 worktree 内"
                         "相对路径（目录带尾斜杠整树排除、文件不带，trim 后透传，"
                         "形态裁决留在 MCP —— 禁绝对路径 / .. / 反斜杠 / .git 段）；"
                         "可重复，每出现一次按序追加一条进 workspaceExcludePaths；"
                         "不传 ⇒ 请求体不出现该键（既有请求形状逐字不变）")
    # baselinePreflight 基线预检档位（mission_1798151338933_9 · task_1798153945382_13）：
    # 旗标名 kebab（--baseline-preflight）、请求键 camel（baselinePreflight）——
    # 线上名零映射（MCP schema 就是 baselinePreflight，见
    # src/stratix-gateway/mcp/tools/task.ts 的 BASELINE_PREFLIGHT_MODES 与
    # optionalEnum(args, 'baselinePreflight', ...)）。
    # 缺省 None ⇒ 请求体不出现该键（与 whitespaceExemptPaths 同一形态：缺省不物化，
    # 既有请求形状逐字不变）。
    ap.add_argument("--baseline-preflight", dest="baseline_preflight",
                    choices=list(BASELINE_PREFLIGHT_MODES), default=None,
                    metavar="MODE",
                    help="基线预检档位（透传 MCP 的 baselinePreflight，三值）："
                         "fast（MCP 公开缺省）只在临时基线 worktree 实跑快速档命令"
                         "（typecheck / eslint 类，jest / npm test 等长套件跳过）；"
                         "all 全部实跑（长套件场景显式选它）；off 完全不跑；"
                         "缺省不发送（公开默认：fast —— MCP 侧缺省生效）；"
                         "三值之外本地拒派（argparse 拒收，退出码 2，零副作用）")
    # 宿主 CLI 预检跳过旗标（本单 task_1798556009947_15）：纯本地预检开关 ——
    # 不透传 MCP，缺省 False ⇒ 预检生效（fail-closed）。
    ap.add_argument("--skip-host-cli-precheck", dest="skip_host_cli_precheck",
                    action="store_true", default=False,
                    help="跳过宿主 CLI 预检（预检 C）：不再判 PATH 上能否解析 stratix ——"
                         "带工作区的任务在 gateway 侧会被注入 worker 版本门（开工第一步"
                         "必须跑 stratix version --json），宿主解析不出 ⇒ worker 领单即死、"
                         "零交付；缺省不跳过（解析不出即本地拒派，exit 2，附 shim / "
                         "npm link 修复提示）；本旗标供未来非 CLI worker 形态显式豁免"
                         "（stderr 留痕），纯本地开关，不透传 MCP")
    # 仓落点预检跳过旗标（本单 task_1798586015494_5）：纯本地预检开关 ——
    # 不透传 MCP，缺省 False ⇒ 预检生效。
    ap.add_argument("--skip-checkout-scope-precheck", dest="skip_checkout_scope_precheck",
                    action="store_true", default=False,
                    help="跳过仓落点预检（--target-repo world 时判合同 allowedPaths 在实例"
                         "登记检出里是否全部不存在）：全部不存在 ⇒ 本地拒派（exit 2，"
                         "提示是否派错实例/仓）；部分存在 ⇒ 警告放行；检出根解析不出 ⇒ "
                         "整段跳过（fail-open）。缺省不跳过；本旗标供显式豁免"
                         "（stderr 留痕），纯本地开关，不透传 MCP")
    ap.add_argument("--allowed-path", action="append", default=[],
                    help="允许写入的 repo-relative 文件或目录前缀；可重复，至少一次；"
                         "每条额外派生一条「同目录树 __tests__」缺省白名单并入合同"
                         "（目录条目 src/app/services → src/app/__tests__；"
                         "文件条目 src/app/services/cli-transport.ts → src/app/__tests__）")
    ap.add_argument("--forbidden-path", action="append", default=[],
                    help="禁止写入的 repo-relative 文件或目录前缀；可重复，优先于 allowed；"
                         "与 allowed（含派生 __tests__ 条目）相等或构成路径段前缀关系时，"
                         "本地零副作用拒派（不 discover、不 driver_claim、不发 MCP 请求）")
    ap.add_argument("--verification-command", action="append", default=[],
                    help="在任务 worktree 内真实执行的验收命令；可重复，至少一次；"
                         "一律从任务 worktree 的仓根执行 —— 路径按仓根写"
                         "（正例 python3 scripts/tests/test_x.py；"
                         "反例 tests/test_x.py；缺 scripts/ 前缀派单前打警告放行，"
                         "启发式不拦派单，识别不出就不报）；"
                         "验收命令自己往仓里写文件也算写范围：命令显式把仓内路径写成输出"
                         "（--out / --json）且不在 allowed_paths 内 ⇒ 派单前零副作用拒派；"
                         "命令触发的已知检查脚本其仓内报告根不在 allowed_paths 内 ⇒ 警告放行")
    ap.add_argument("--extra-verify-glob", dest="extra_verify_glob", action="append",
                    default=[],
                    help="可选：追加进 verification_commands 尾部的定向门禁 glob；"
                         "可重复，每出现一次原样追加一条（顺序保持、不去重不改写）；"
                         "缺省不追加 —— 发给 MCP 的请求体与既有公开默认行为逐字一致；"
                         "纪律一句话：定向门禁必含改动域同层 __tests__ 契约文件")
    ap.add_argument("--timeout-ms", type=int,
                    help="可选：透传任务每轮 CLI 超时 timeout_ms（毫秒）；"
                         "缺省发送 1800000 —— MCP 侧缺省 600000，真实任务大概率超时误杀"
                         "（跑满 600s 被 SIGTERM / 排队时父会话取消避险）；"
                         "显式给了原样透传（用户值赢）")
    ap.add_argument("--idle-timeout-ms", type=budget_int, metavar="MS",
                    help="可选：透传 idle_timeout_ms（连续无输出判死阈值，毫秒）；"
                         "缺省不发送（公开默认 null = 不启用判死）；"
                         "传 0 由 MCP 展开为推荐默认 900000ms（15 分钟，静默思考期误杀防护），"
                         "正整数原样透传；上限 3600000")
    ap.add_argument("--provision-timeout-ms", type=budget_int, metavar="MS",
                    help="可选：透传 provision_timeout_ms（openclaw 受理段快速失败窗口，毫秒）；"
                         "受理段＝首个非 accepted 事件之前的窗口；"
                         "缺省不发送（运行时缺省 120000ms）；正整数原样透传，下限 1，"
                         "上限 3600000 —— 冷启动慢的执行体可显式放宽")
    ap.add_argument("--max-output-events", type=budget_int, metavar="N",
                    help="可选：透传 max_output_events（非终态输出事件数预算）；"
                         "缺省不发送（公开默认 null = 不限）；"
                         "传 0 由 MCP 展开为默认 10000，正整数原样透传；上限 1000000")
    ap.add_argument("--title", type=title_text, metavar="TITLE",
                    help="80 码点上限的目标标题（trim 后 1..80 码点、单行、不含换行）；"
                         "给了就 trim 后原样透传给 MCP 的 title；"
                         "缺省不发送（请求体不出现 title 键，标题由需求全文首句推导）；"
                         "空标题、含换行、超 80 码点在派单前直接拒绝（零副作用）")
    ap.add_argument("--mission-id", type=mission_id_text, metavar="ID",
                    help="128 码点上限的编组任务 id（trim 后 1..128 码点、单行、不含换行）；"
                         "把任务挂在这条编组任务上（id 须来自 stratix_mission_create 回执）；"
                         "给了就 trim 后原样透传给 MCP 的 mission_id，"
                         "任务 completed 时该编组任务自动收尾；"
                         "assign 前先经 stratix_mission_status 读 brief："
                         "deliverables 的交付路径须被 allowedPaths 覆盖"
                         "（漏列 ⇒ 本地拒派，退出码 2；--allow-contract-mismatch"
                         " 显式时降级为警告放行，审计留痕）；"
                         "constraints / 合同文本的 allowed 段授权路径做可比性预检"
                         "（越界 ⇒ 警告放行审计留痕，不拦派单 —— 历史授权不强制继承，"
                         "@since task_1798217753500_37）；"
                         "缺省不发送（请求体不出现 mission_id 键）；"
                         "空 id、含换行、超 128 码点在派单前直接拒绝（零副作用）")
    ap.add_argument("--allow-empty-delivery", dest="allow_empty_delivery",
                    action="store_true", default=False,
                    help="允许「零提交」交付（透传 MCP 的 allowEmptyDelivery，布尔）："
                         "缺省 false：相对基线没有非空合并 diff 时任务 failed(zero_change)；"
                         "且工作区压着未提交改动、没有新增 commit 时交付门禁拒收"
                         "（illegal_transition，提示先 git commit）；"
                         "只读调研/验收类任务显式给 true，零改动/不落提交才可 completed；"
                         "缺省不发送（请求体不出现 allowEmptyDelivery 键）")
    ap.add_argument("--allow-contract-mismatch", dest="allow_contract_mismatch",
                    action="store_true", default=False,
                    help="豁免「派单合同一致性预检」（透传 MCP 的 allowContractMismatch，布尔）："
                         "验收命令的写形状引用（重定向落点 / tee·mkdir·touch·cp·mv 目标）"
                         "不在 allowedPaths 内也照派（stderr 留痕一行）；"
                         "并联动豁免 brief.deliverables 覆盖预检 —— 历史交付路径漏列"
                         "从拒派降级为警告放行（@since task_1798217753500_37 案卷②）；"
                         "缺省 false：越界即本地拒派（退出码 2，不 driver_claim、不发 assign）；"
                         "只豁免派单预检 —— 交付门禁 G2 仍按同一份合同判越界")
    # verificationReadonly（@since task_1798217753500_37 · mission_1798192103818_6
    # 案卷①显式声明出口）：验收命令本质只读（关单验收单）的显式声明。旗标名 kebab
    # （--verification-readonly）、请求键 camel（verificationReadonly）—— 线上名零映射
    # （MCP schema 就是 verificationReadonly，见 src/stratix-gateway/mcp/tools/task.ts）。
    # 缺省 False ⇒ 请求体不出现该键（既有请求形状逐字不变，零回归）。
    ap.add_argument("--verification-readonly", dest="verification_readonly",
                    action="store_true", default=False,
                    help="声明验收命令本质只读（透传 MCP 的 verificationReadonly，布尔）："
                         "显式给出 ⇒ 派单合同一致性预检整段跳过（jest 位置参数 / 重定向落点 /"
                         " tee·mkdir·touch·cp·mv 的写落点都不再判），stderr 留痕一行"
                         "「声明只读验收 —— 合同一致性预检跳过（审计留痕）」；"
                         "纪律：只对本质只读的验收命令使用（跑测试 / 跑检查）——"
                         "命令真往仓里写文件时禁用（G2 交付门禁仍按同一份合同判越界，"
                         "写越界照样 write_scope_violation）；"
                         "缺省 False ⇒ 请求体不出现该键（既有请求形状逐字不变）")
    # 改道授权（R1 · task_1798051473178_18 口径）：点名角色在办达上限时本单该怎么办。
    # 旗标名 kebab（--allow-reroute / --reroute-policy）、请求键 snake
    # （allow_reroute / reroute_policy）—— 线上名零映射（MCP schema 就是这两个 snake 键，
    # 见 src/stratix-gateway/mcp/tools/task.ts 的 resolveReroutePolicy）。
    # 缺省两键都不进请求体 —— MCP 侧 resolveReroutePolicy 在两键都没给时裁决 reject
    # （缺省拒收），既有请求形状逐字不变（零回归）。
    ap.add_argument("--allow-reroute", dest="allow_reroute",
                    action="store_true", default=None,
                    help="显式授权按池均衡改道（透传 MCP 的 allow_reroute，布尔）："
                         "true = 点名角色在办达上限时允许改道落到别的空闲角色；"
                         "缺省不发送（公开默认：缺省拒收 —— 点名角色忙时零副作用拒派，"
                         "错误里点名「谁占着」）；"
                         "与 --reroute-policy 同给且语义矛盾（reject / queue）⇒ "
                         "本地零副作用拒派（退出码 2，对齐 MCP 的 "
                         "reroute_authorization_conflict）")
    ap.add_argument("--reroute-policy", dest="reroute_policy",
                    choices=list(REROUTE_POLICIES), default=None, metavar="POLICY",
                    help="点名角色忙（在办深度到上限）时的改道力度（透传 MCP 的 "
                         "reroute_policy）："
                         "allow_reroute（显式授权改道，落到别的空闲角色）/ "
                         "queue（忙则排队不落别的角色）/ "
                         "reject（忙则显式报错拒绝）；"
                         "缺省不发送（公开默认：reject —— 缺省拒收）；"
                         "与 --allow-reroute 同给且语义矛盾（reject / queue）⇒ "
                         "本地零副作用拒派（退出码 2）")
    ap.add_argument("--origin", choices=["mcp", "agent", "script"], default="agent")
    ap.add_argument("--driver", default="external:xunji")
    ap.add_argument("--task-id")
    # 收割身份通道（@since task_1798427409286_5）：merge 子命令以父会话身份（--driver，
    # 缺省 external:xunji）调 stratix_delivery_merge —— 直调公共端点缺省身份 external:mcp
    # 不是活跃 driver，会被 driver_not_active 拒。--rescue / --merge-failed 是 failed 交付
    # 的两条窄门，语义与 MCP 侧同名入参逐字一致（互斥，入口提前拒收）。
    ap.add_argument("--rescue", action="store_true", default=False,
                    help="merge 专用：failed 交付的救援补录窄门（透传 MCP 的 rescue，布尔）"
                         "—— 并回已是既成事实、只欠台账时用（血统探针证得才放行，"
                         "不重跑 git merge）；与 --merge-failed 互斥（同给退出码 2，"
                         "零副作用）；不给 ⇒ 请求体不出现 rescue 键")
    ap.add_argument("--merge-failed", dest="merge_failed", action="store_true", default=False,
                    help="merge 专用：failed 交付的原生并回通道（透传 MCP 的 merge_failed，"
                         "布尔）—— 这次失败留下了交付快照、要本产品直接并回时用；"
                         "与 --rescue 互斥（同给退出码 2，零副作用）；"
                         "不给 ⇒ 请求体不出现 merge_failed 键")
    ap.add_argument("--supersede", action="store_true", default=False,
                    help="merge 专用：supersede 快速放行道（透传 MCP 的 supersede，布尔）"
                         "—— 交付内容已随其它交付落库（adoption 判定 partially_adopted）"
                         "或调用方显式裁决不再重放 diff 时用：不做真合并，直接把该交付"
                         "记成 superseded 终态（未并回清单不再列它），回执 "
                         "merge_status=superseded；与 --rescue / --merge-failed 互斥"
                         "（同给退出码 2，零副作用）；不给 ⇒ 请求体不出现 supersede 键")
    # 假红裁决通道（@since task_1798569526236_40 · R2）：旗标名 kebab（--review-override /
    # --review-evidence）、请求键 snake（review_override / review_evidence）—— 线上名零映射
    # （MCP schema 就是这两个 snake 键，见 src/stratix-gateway/mcp/tools/orchestration.ts 的
    # readReviewOverride）。证据走 JSON 对象（脚本首个结构化旗标：理由正文里会有 = / ; ，
    # 键值串会被撞坏）；缺省都不发 ⇒ 请求体不出现这两个键（既有请求形状逐字不变）。
    ap.add_argument("--review-override", dest="review_override", action="store_true", default=False,
                    help="merge 专用：假红显式裁决（透传 MCP 的 review_override，布尔）—— "
                         "资格门因 verification_failed 拒收（典型：验收命令 "
                         "test -n \"$(git status --porcelain …)\" 在 worker 提交后恒空的假红）、"
                         "父会话复核 diff 确认交付完好时强行并回并留痕；"
                         "只对 verification_failed 形态开放（其余失败码 / 落盘侧守卫照旧不放宽）；"
                         "必须与 --review-evidence 同给（缺一退出码 2，零副作用）；"
                         "与 --rescue / --merge-failed / --supersede 互斥（照 MCP 侧 supersede 先例）；"
                         "不给 ⇒ 请求体不出现该键")
    ap.add_argument("--review-evidence", dest="review_evidence", type=review_evidence_text,
                    metavar="JSON", default=None,
                    help="merge 专用：--review-override 的复核证据，JSON 对象 "
                         "'{\"reviewer\": 复核人, \"sampled_scope\": 抽查范围, \"reason\": 理由}'"
                         "（三字段 trim 后非空、各 ≤500 码点、不许表外键；"
                         "形状不对退出码 2，零副作用）；透传 MCP 的 review_evidence（原样对象）")
    ap.add_argument("--wait", action="store_true",
                    help="循环等待到终态，再调用 result（assign 与 result 均适用）")
    ap.add_argument("--wait-timeout", type=float,
                    help="可选的总等待秒数；单次 MCP wait 始终不超过 60000ms")
    return ap


def main(argv: list[str] | None = None) -> int:
    ap = parser()
    a = ap.parse_args(argv)
    # --base-ref 哨兵：没给旗标（None）与显式给了缺省值（origin/master）是两回事 ——
    # 基线漂移警告只对「没给旗标」出；显式给了就是调用方自己的选择，不出警告。
    # 缺省基线语义不变：请求体 workspace.base_ref 照发 origin/master。
    base_ref_explicit = a.base_ref is not None
    # 基点缺省按目标仓选（@since task_1798415991026_31）：docs 线 ⇒ origin/docs/product-atlas；
    #   server / world ⇒ origin/master（既有语义逐字不变）。显式 --base-ref 赢。
    base_ref = a.base_ref if base_ref_explicit else BASE_REF_DEFAULT_BY_TARGET_REPO.get(
        a.target_repo, BASE_REF_DEFAULT)
    # 续 WIP 派单标记（m45 · task_1797884560491_8）：给了 --continue-from-task-id
    # ⇒ 基点由**登记处**解析（请求里不发 workspace.base_ref），下面几处按基点口径的
    # 本地预检（基线漂移警告 / 预检 A）改走跳过分支（各自留痕，不静默）。
    continue_order = a.continue_from_task_id is not None
    if a.wait_timeout is not None and a.wait_timeout <= 0:
        ap.error("--wait-timeout 必须大于 0")
    if a.cmd == "assign" and not all([a.instance, a.character, a.prompt_file]):
        ap.error("assign 需要 --instance、--character 和 --prompt-file")
    if a.cmd == "assign" and not a.allowed_path:
        ap.error("assign 至少需要一个显式 --allowed-path；脚本不会伪造默认白名单")
    if a.cmd == "assign" and not a.verification_command:
        ap.error("assign 至少需要一个显式 --verification-command；脚本不会伪造默认测试命令")
    if a.cmd == "assign" and a.timeout_ms is not None and a.timeout_ms <= 0:
        ap.error("--timeout-ms 必须大于 0")
    # 续 WIP 派单与 --base-ref 互斥（m45 · task_1797884560491_8）：
    #   基点只有一个说法 —— 要续接上一轮的 WIP 就只给 --continue-from-task-id
    #   （基点由登记处解析，带防伪造校验）；要自己指定基点就只给 --base-ref。
    #   语义同 MCP 侧 task.ts 的 continue_from_conflicts_with_base_ref；入口提前拒收
    #   （discover 之前 ⇒ 零副作用：不触网、不 driver_claim、不建单不派活）。
    if a.cmd == "assign" and continue_order and base_ref_explicit:
        ap.error("--continue-from-task-id 与 --base-ref 不能同时给（基点只有一个说法）—— "
                 "二选一：要续接上一轮的 WIP 就只给 --continue-from-task-id"
                 "（基点由登记处解析）；要自己指定基点就只给 --base-ref")
    if a.cmd == "result" and not a.task_id:
        ap.error("result 需要 --task-id")
    # merge 子命令门禁（@since task_1798427409286_5）：全部在 discover 之前拒收 ——
    # 零副作用（不触网、不占 driver、不动任何交付）。
    if a.cmd == "merge" and not a.task_id:
        ap.error("merge 需要 --task-id")
    if a.cmd == "merge" and a.wait:
        ap.error("--wait 只适用于 assign / result（merge 同步返回并回回执，不等待终态）")
    if a.cmd == "merge" and a.rescue and a.merge_failed:
        ap.error("--rescue 与 --merge-failed 不能同时给（补录与原生并回是两套证据口径）"
                 "—— 对齐 MCP 侧 invalid_arguments")
    if a.cmd == "merge" and a.supersede and (a.rescue or a.merge_failed):
        ap.error("--supersede 与 --rescue / --merge-failed 不能同时给（supersede 快速放行"
                 "与真并回两路是互斥的处置裁决）—— 对齐 MCP 侧 invalid_arguments")
    if a.cmd != "merge" and (a.rescue or a.merge_failed):
        ap.error("--rescue / --merge-failed 只适用于 merge")
    if a.cmd != "merge" and a.supersede:
        ap.error("--supersede 只适用于 merge")
    # 假红裁决通道入口门禁（@since task_1798569526236_40 · R2）：全部在 discover 之前拒收 —— 零副作用
    #   （不触网、不占 driver、不动任何交付）。语义与 MCP 侧 invalid_arguments 同形：两个旗标
    #   必须同给（证据没有开关可开 / 开关没有证据不算显式裁决）；与 --rescue / --merge-failed /
    #   --supersede 互斥（照 MCP 侧 supersede 先例）；只适用于 merge。
    if a.cmd != "merge" and (a.review_override or a.review_evidence is not None):
        ap.error("--review-override / --review-evidence 只适用于 merge")
    if a.cmd == "merge" and a.review_override != (a.review_evidence is not None):
        ap.error("--review-override 与 --review-evidence 必须同给"
                 "（复核证据没有开关可开 / 开关没有证据不算显式裁决）"
                 "—— 对齐 MCP 侧 invalid_arguments")
    if a.cmd == "merge" and a.review_override and (a.rescue or a.merge_failed or a.supersede):
        ap.error("--review-override 与 --rescue / --merge-failed / --supersede 不能同时给"
                 "（「复核后强开并回」与补录 / 原生并回显式档 / 快速放行是互斥的处置裁决）"
                 "—— 对齐 MCP 侧 invalid_arguments")
    # 预算参数门禁：必须在 discover / driver_claim 之前拒收，保证零副作用
    # （不建单、不派活、不占 driver）。0 是合法值 —— 由 MCP 展开成推荐默认，
    # 脚本不自行展开（权威门禁留在 MCP 侧）。
    prompt = ""
    # G2 空白豁免证据目录提示（task_1798315719212_72）的本地段结果：discover 之前
    # 先扫 allowedPaths / extra_rw_paths；--mission-id 的 brief 读到之后补扫四段时
    # 用它去重（只报本地段没报过的目录）。
    whitespace_evidence_hints: list[dict] = []
    if a.cmd != "assign":
        for flag, value in (("--idle-timeout-ms", a.idle_timeout_ms),
                            ("--provision-timeout-ms", a.provision_timeout_ms),
                            ("--max-output-events", a.max_output_events),
                            ("--title", a.title),
                            ("--mission-id", a.mission_id),
                            ("--extra-verify-glob", a.extra_verify_glob or None),
                            ("--extra-rw-path", a.extra_rw_path or None),
                            ("--whitespace-exempt-path", a.whitespace_exempt_path or None),
                            ("--preset-path", a.preset_path or None),
                            ("--side-effect-exempt-path", a.side_effect_exempt_path or None),
                            ("--workspace-exclude-path", a.workspace_exclude_path or None),
                            ("--target-repo", a.target_repo),
                            ("--continue-from-task-id", a.continue_from_task_id),
                            ("--allow-reroute", a.allow_reroute),
                            ("--reroute-policy", a.reroute_policy),
                            ("--baseline-preflight", a.baseline_preflight)):
            if value is not None:
                ap.error(f"{flag} 只适用于 assign")
    else:
        if a.idle_timeout_ms is not None:
            if a.idle_timeout_ms < 0:
                ap.error("--idle-timeout-ms 不能为负数")
            if a.idle_timeout_ms > MAX_IDLE_TIMEOUT_MS:
                ap.error(f"--idle-timeout-ms 不能超过 {MAX_IDLE_TIMEOUT_MS}")
        if a.provision_timeout_ms is not None:
            if a.provision_timeout_ms < 1:
                ap.error("--provision-timeout-ms 必须是正整数（≥1，0 无意义）")
            if a.provision_timeout_ms > MAX_PROVISION_TIMEOUT_MS:
                ap.error(f"--provision-timeout-ms 不能超过 {MAX_PROVISION_TIMEOUT_MS}")
        if a.max_output_events is not None:
            if a.max_output_events < 0:
                ap.error("--max-output-events 不能为负数")
            if a.max_output_events > MAX_OUTPUT_EVENTS:
                ap.error(f"--max-output-events 不能超过 {MAX_OUTPUT_EVENTS}")
        # 改道授权矛盾门禁：与 MCP 侧 resolveReroutePolicy 同一口径 ——
        # 两个入口语义同一件事（allow_reroute=true ⇔ reroute_policy=allow_reroute），
        # 同给且互相矛盾 ⇒ 入口直接拒（退出码 2，零副作用：不 discover、不 driver_claim、
        # 不发 assign）。位置在 discover 之前 —— 与 MCP 侧 invalid_arguments 同形同码。
        reroute_conflict = find_reroute_authorization_conflict(
            a.allow_reroute, a.reroute_policy)
        if reroute_conflict is not None:
            ap.error(reroute_conflict + "（改道授权只能给一个说法：要么 --allow-reroute，"
                         "要么 --reroute-policy queue / reject；不改道就都不给）"
                         "—— 对齐 MCP 侧的 reroute_authorization_conflict")
        # 写范围自洽预检（与 MCP 侧 task.ts 的 findScopeConsistencyConflict 同口径）：
        # 必须在 discover / driver_claim **之前**拒 —— 零副作用（不发 MCP 请求、
        # 不 discover、不 driver_claim、不建单不派活）。
        # 派生条目一并参与：脚本自动补的「同目录树 __tests__」白名单若被 forbidden
        # 压住，那份合同同样自相矛盾（派出去必然越界）。
        explicit_allowed_paths = list(a.allowed_path)
        derived_allowed_paths = deriveDefaultTestScopePaths(explicit_allowed_paths)
        # 自评目录缺省放行（@since task_1797477898078_3）：合同没显式列 docs/rubric
        # 时补一条 docs/rubric/**（幂等 + forbidden 压制优先，判据见
        # deriveDefaultRubricSelfEvalPaths）—— 只补白名单，forbidden 与门禁裁决不动。
        rubric_default_paths = deriveDefaultRubricSelfEvalPaths(
            explicit_allowed_paths, a.forbidden_path)
        # 生效写范围 = 显式条目 + 派生 __tests__ 白名单 + 自评目录缺省条目。
        # 三段同一份清单参与自洽预检、预检 A / B、交付物预检与合同装配 ——
        # 少一处参与就会出现「本地放行、MCP 拒收」的两层两种说法。
        effective_allowed_paths = (
            explicit_allowed_paths + derived_allowed_paths + rubric_default_paths)
        conflict = find_scope_consistency_conflict(
            effective_allowed_paths, a.forbidden_path)
        if conflict is not None:
            ap.error(scope_consistency_conflict_message(*conflict))
        # 基线漂移警告（task_1797804696360_7 · mission_1797769994841_9）：
        # 未显式 --base-ref 且 baseCommit（=origin/master 解析值）≠ 本地 master HEAD
        # ⇒ 一行醒目警告（warn-and-continue，不阻断派单，缺省基线语义不变）。
        # 位置：本地校验入口（discover 之前）⇒ 零副作用（只读 rev-parse，
        # 不发 MCP 请求、不 discover、不 driver_claim）。判不了 ⇒ 静默跳过
        # （origin/master 解析失败已有预检 A 的 fail-open 警告，不重复刷行）。
        drift_repo_root, _drift_reason = resolve_repo_root()
        if continue_order:
            # 基线漂移警告不适用于续 WIP 派单：那条警告劝的是「改用 --base-ref 钉本地头」，
            # 而两参互斥（基点只有一个说法）—— 把调用方引进一条走不通的路。
            # 留一行说明，不静默（stderr，与既有警告同一出口）。
            print("# 基线漂移警告跳过：续 WIP 派单（--continue-from-task-id）的基点由登记处解析，"
                  "不按 --base-ref 口径比漂移", file=sys.stderr)
        elif drift_repo_root is not None:
            drift_warning = find_base_ref_drift_warning(
                drift_repo_root, base_ref, base_ref_explicit,
                LOCAL_REF_BY_TARGET_REPO.get(a.target_repo, LOCAL_MASTER_REF))
            if drift_warning:
                print(drift_warning, file=sys.stderr)
        # 派单前预检 A：合同点名的删除/改名标识符 ⇒ 基线上的引用处必须都在写范围内。
        # 位置：本地校验入口（discover 之前）⇒ 零副作用（不发 MCP 请求、不占 driver）。
        # 合同文本（prompt / SPEC）要在这里读 —— 读取从 driver_claim **之后**提到
        # 预检之前：不做文本预检就拿不到合同文本，而提前读顺便把「读不到 prompt」
        # 从「占了 driver 才报错」变成零副作用的干净报错。
        try:
            with open(a.prompt_file, encoding="utf-8") as prompt_file:
                prompt = prompt_file.read()
        except OSError as error:
            print(f"读不到 prompt 文件 {a.prompt_file}: {error}", file=sys.stderr)
            return 2
        if continue_order:
            # 预检 A 跳过（续 WIP 派单）：预检 A 判的是「合同点名的删除/改名标识符在
            #   **基线**上的引用处」，而续接单的基线由登记处解析（入口无从得知那个 sha）。
            #   拿 origin/master 当基线跑这道闸 = 判错了东西：拒收文案会指向一个与本单
            #   无关的基线，把合法的续接单卡死（返修链最容易踩 —— 上一轮 WIP 已经动过
            #   那些引用处，origin/master 上的旧引用仍在）。
            #   口径同 MCP 侧：续 WIP 预检对续接单整段跳过；G2 事后审计口径一字不动。
            print("# 预检 A 跳过：续 WIP 派单（--continue-from-task-id）的基点由登记处解析，"
                  "入口无从得知该基点 —— fail-open 放行（G2 事后审计口径不变）",
                  file=sys.stderr)
        else:
            reference_violations, reference_warnings = precheck_reference_coverage(
                [prompt], effective_allowed_paths, base_ref)
            for warning in reference_warnings:
                print(warning, file=sys.stderr)
            if reference_violations:
                print(reference_scope_violation_message(reference_violations), file=sys.stderr)
                return 2
        # 验收命令 cwd 合同预检（warn-and-continue，本单 task_1797443908028_9）：
        # verification_commands 一律从 worktree 仓根执行；命令里写了仓根不可达的
        # .py 相对路径（典型：缺 scripts/ 前缀）⇒ stderr 打警告 + 修正建议，
        # **不拦派单**（exit 0 照常）—— 启发式识别判不准的代价高于漏报，绝不改写命令。
        # 仓根定位复用 resolve_repo_root（含 STRATIX_DISPATCH_REPO_ROOT 覆盖）；
        # 定位不到仓根 ⇒ 探测不了 ⇒ 跳过并说明（不静默）。
        repo_root, root_reason = resolve_repo_root()
        if repo_root is None:
            print(f"# 验收命令 cwd 预检跳过：{root_reason}（不拦派单）", file=sys.stderr)
        else:
            cwd_findings = find_repo_root_unreachable_relative_paths(
                list(a.verification_command), repo_root)
            if cwd_findings:
                print(cwd_contract_warning_message(cwd_findings), file=sys.stderr)
        # 验收命令输出副作用预检（@since task_1797515427097_81 · mission_1797506992990_50）：
        # 验收命令**自己**往仓里写文件也会撞写范围 —— 实证 task_1797504576321_19：
        # worker 跑 scripts/check-python-selftests.mjs，脚本往仓内 reports/release-acceptance/
        # 落了 10 份取证文件，合同 allowedPaths 未含该根 ⇒ write_scope_violation ⇒
        # 任务 failed、编组 mission_1797503725679_13 连坐 cancelled。预检 A / B 全绿放行
        # = fail-open 盲区（只管 brief 的交付路径，不管验收命令自己的落点）。
        # 分型（与 MCP 侧 verification-output-scope.ts 逐字同源）：
        #   B 显式输出路径（命令把仓内路径写死成输出且不在 allowedPaths 内）⇒ 零副作用拒派；
        #   A 已知脚本的缺省报告根（不在 allowedPaths 内）⇒ 警告放行。
        # 位置：本地校验入口（discover / driver_claim 之前）⇒ 零副作用拒单。
        output_findings = find_verification_output_scope_findings(
            list(a.verification_command), effective_allowed_paths)
        output_blocking = [item for item in output_findings
                           if item["kind"] == "explicit_output"]
        if output_blocking:
            print(verification_output_scope_violation_message(output_blocking), file=sys.stderr)
            return 2
        output_warnings = [item for item in output_findings
                           if item["kind"] == "default_root"]
        if output_warnings:
            print(verification_output_scope_warning_message(output_warnings), file=sys.stderr)
        # 派单合同一致性预检（@since task_1797528857056_6 · mission_1797528823832_9）：
        # m17 起判定**写形状**：验收命令的落盘落点（重定向目标 / tee·mkdir·touch·
        # cp·mv 的目标）不在 allowedPaths 内 ⇒ worker 无权写 ⇒ 验收命令注定失败；
        # jest 的只读位置参数（被验证对象）不要求进写域（m18 · task_1798217753500_37
        # 镜像同步 MCP 侧 m17 口径；实证 task_1798192047722_6 派单四连拒第一拒：
        # 关单验收命令 `npx jest src/app/__tests__` 被判「无权写测试目录」）。
        # 位置：本地校验入口（discover / driver_claim 之前）⇒ 零副作用（不发 MCP 请求、
        # 不 driver_claim、不建单不派活）。
        # 逃生门两枚：①--allow-contract-mismatch 显式豁免 ⇒ 放行但 stderr 留痕一行；
        # ②--verification-readonly 声明验收命令本质只读 ⇒ 整段跳过 + stderr 留痕
        # （@since task_1798217753500_37 · mission_1798192103818_6 案卷①显式出口）。
        if a.verification_readonly:
            print("派单合同一致性预检：声明只读验收 —— 合同一致性预检跳过（审计留痕）。",
                  file=sys.stderr)
        else:
            mismatch_findings = find_contract_mismatch_findings(
                list(a.verification_command), effective_allowed_paths)
            if mismatch_findings:
                if a.allow_contract_mismatch:
                    print(contract_mismatch_exemption_message(mismatch_findings), file=sys.stderr)
                else:
                    print(contract_mismatch_violation_message(mismatch_findings), file=sys.stderr)
                    return 2
        # 编译配置面闭包提示（@since task_1798039631194_26 · mission_1798039631194_26）：
        # 验收命令含 typecheck / jest / tsc 类命令 ⇒ tsconfig*.json / jest.config.js 是
        # 强制读入配置，合同漏列 ⇒ worker 无权补写 ⇒ 验收注定失败。**警告级**
        # （warn-and-continue，exit 0）：--allow-contract-mismatch 不豁免本提示
        # （它只管 mismatch 拦截），零命中 ⇒ 不打印（既有派单输出零回归）。
        compile_config_hints = find_compile_config_hints(list(a.verification_command))
        if compile_config_hints:
            print(compile_config_warning_message(compile_config_hints), file=sys.stderr)
        # tsc dist 构建前置提示（@since task_1798319735414_9）：复用上面的编译配置面
        # 命中（不新造判据），其中验收命令含 tsc / typecheck 词形的 ⇒ 在编译配置面
        # 提示输出之后追加一条前置提示 —— 验收链用 npm run typecheck（自带
        # build:task-engine 前置与专用 tsconfig.typecheck.json），勿裸跑
        # npx tsc --noEmit（双实证 TS6059：task_1798317732446_1 缺 dist /
        # task_1798319598398_7 rootDir+paths 裸跑必报）。**警告级**
        # （warn-and-continue，exit 0）：不拦派单、不改写合同；jest-only 命中
        # 不追加；tsc / typecheck 词形零命中 ⇒ 不打印（既有派单输出零回归）。
        tsc_dist_build_commands = find_tsc_dist_build_commands(
            list(a.verification_command))
        if tsc_dist_build_commands:
            print(tsc_dist_build_warning_message(tsc_dist_build_commands), file=sys.stderr)
        # 已知副产物改写提示（@since task_1798322048567_1）：验收命令含已知会改写仓内
        # tracked 文件的命令词形（pretypecheck / sync:dev-fallback 类）⇒ 提醒派单方
        # 登记 --side-effect-exempt-path（收尾快照前恢复基点，不进交付 diff）或补写范围
        # —— 实证 task_1798310733147_64：worker 只能发 blocking 提问停机等裁决。
        # **警告级**（warn-and-continue，exit 0）：不拦派单、不改写合同；
        # 词形零命中 ⇒ 不打印（既有派单输出零回归）。
        side_effect_rewrite_commands = find_side_effect_rewrite_commands(
            list(a.verification_command))
        if side_effect_rewrite_commands:
            print(side_effect_rewrite_warning_message(side_effect_rewrite_commands),
                  file=sys.stderr)
        # 验收命令词形提示 · 本地段（task_1798569526236_40 · R2）：--verification-command 里含
        # `git status --porcelain` / `-s` / `--short` 词形 ⇒ stderr 警告 + 继续派单（exit 0）。
        # 实证 task_1798565207495_26：`test -n "$(git status --porcelain docs/ reports/)"` 在
        # worker 按合同提交后恒空 ⇒ G2 verification_failed 假红，好交付被迫整轮 R2 重交付。
        # 与编译配置面提示同位置（discover 之前、零 MCP 调用）；--verification-readonly 不跳过
        # 本提示（它判的是验收命令的**语义有效性**，不是写范围）；不改写合同、不进差集；
        # 零命中不打印（既有派单输出零回归）。brief 四段在 brief 读到之后补扫（--mission-id 预检段）。
        porcelain_commands = find_git_status_porcelain_commands(list(a.verification_command))
        if porcelain_commands:
            print(verification_command_lint_warning_message(porcelain_commands), file=sys.stderr)
        # G2 空白豁免证据目录提示 · 本地段（task_1798315719212_72；判据扩宽
        # task_1798317765372_3）：判据 a 恒真（内置空白检查恒在；验收链含
        # git diff --check 词形时提示引用该命令）∧ 写范围里有证据型落点 ∧ 豁免
        # 条目未前缀覆盖 ⇒ stderr 警告（**warn-and-continue**，exit 0，证据型落点
        # 零命中不打印，不改写合同）。与编译配置面提示同位置（discover 之前、
        # 零 MCP 调用）；编组 brief 四段在 brief 读到之后补扫（见 --mission-id
        # 预检段）—— 两段式与预检 A 扫 brief 同形。
        whitespace_evidence_hints = find_whitespace_evidence_hints(
            list(a.verification_command),
            list(explicit_allowed_paths) + list(a.extra_rw_path),
            list(a.whitespace_exempt_path))
        if whitespace_evidence_hints:
            print(whitespace_evidence_warning_message(whitespace_evidence_hints),
                  file=sys.stderr)
        # 宿主 CLI 预检（预检 C · 本单 task_1798556009947_15）：assign 恒带 workspace
        # ⇒ gateway 恒注入 worker 版本门（workerPromptWithVersionGate：有
        # workspacePath 才注入），宿主解析不出 stratix ⇒ worker 领单第一步就死、
        # ~78 秒零交付（实证 task_1798554761904_3 / task_1798554803542_6）。
        # 派单侧 fail-fast：shutil.which('stratix') 判不出 ⇒ 业务拒绝（exit 2），
        # 位置在 discover 之前 ⇒ 零副作用（不触网、不 driver_claim、不建单不派活）。
        # --skip-host-cli-precheck 显式跳过（供未来非 CLI worker 形态；缺省不跳过，
        # 跳过时留痕一行，不静默）。
        if a.skip_host_cli_precheck:
            print("# 宿主 CLI 预检跳过：--skip-host-cli-precheck 显式给出 —— "
                  "不判宿主 stratix 可解析性（供非 CLI worker 形态；审计留痕）",
                  file=sys.stderr)
        elif shutil.which("stratix") is None:
            print(host_cli_precheck_violation_message(), file=sys.stderr)
            return 2

    base = discover()
    print(f"# MCP: {base}", file=sys.stderr)

    if a.cmd == "status":
        names = tools(base)
        print("可用工具:", ", ".join(names))
        if "stratix_driver_status" in names:
            print_json(call(base, "stratix_driver_status", {}))
        else:
            print("\n注意：运行中的服务没有 stratix_driver_status，说明它跑的是旧代码；\n"
                  "结果信封/driver/自循环相关工具需要重启服务到最新 master 后才可用。")
        return 0

    if a.cmd == "result":
        return run_result(base, a.task_id, a.wait, a.wait_timeout)

    # 收割（@since task_1798427409286_5）：必须在角色解析之前分流 —— merge 不带 --character，
    # 落进下面的 resolve_character 会拿 None 去查名册（把合并请求变成一次 registry 误调用）。
    if a.cmd == "merge":
        return run_merge(base, a)

    # 仓落点预检（@since task_1798586015494_5 · mission_1798582251273_31）：
    # --target-repo world 时判合同的生效写范围在 --instance 登记检出里是否**全部**
    # 不存在 —— 全部不存在 = 派错实例/仓，worker 领单无处下笔（实证
    # mission_1798580310948_3：阻塞 ~3.5 分钟零交付终态，白烧一轮派发）⇒ 零写副作用拒派。
    # 位置：discover 之后、driver_claim **之前** ⇒ 拒派不占 driver、不建单不派活；
    # 部分存在 ⇒ 警告放行；检出根解析不出 ⇒ 整段跳过（fail-open，不新增派单失败面）。
    # 续 WIP 派单整段跳过：world 单与 continueFromTaskId 在受理面互斥（基点只有
    # repo 相对一种说法），这条组合本来就派不出去。
    if (a.cmd == "assign" and a.target_repo in CHECKOUT_SCOPE_PROBE_TARGET_REPOS
            and a.instance and not continue_order):
        if a.skip_checkout_scope_precheck:
            print("# 仓落点预检跳过：--skip-checkout-scope-precheck 显式给出 —— "
                  "不判合同写范围在实例登记检出里的存在性（审计留痕）", file=sys.stderr)
        else:
            checkout_path = project_checkout_path_for_instance(base, a.instance)
            if checkout_path is None:
                print(f"# 仓落点预检跳过：实例「{a.instance}」的登记检出解析不出"
                      f"（读口失败 / 未登记 / 非活跃 / checkout_path 缺失或不存在）"
                      "—— fail-open 放行", file=sys.stderr)
            else:
                present_paths, missing_paths = probe_allowed_paths_against_checkout(
                    effective_allowed_paths, checkout_path)
                if missing_paths and not present_paths:
                    print(checkout_missing_scope_violation_message(
                        a.instance, checkout_path, missing_paths), file=sys.stderr)
                    return 2
                if missing_paths:
                    print(checkout_partial_scope_warning_message(
                        a.instance, checkout_path, missing_paths), file=sys.stderr)

    # 编组交付物必须在任何写调用之前本地预检；只读 status 失败时不派单。
    if a.mission_id is not None:
        try:
            mission_status = call(base, "stratix_mission_status", {
                "mission_id": a.mission_id,
            })
        except Exception as error:
            print(f"stratix_mission_status 读取失败，未派单: {error}", file=sys.stderr)
            return 1
        mission = mission_status.get("mission") if isinstance(mission_status, dict) else None
        brief = mission.get("brief") if isinstance(mission, dict) else None
        deliverables = brief.get("deliverables") if isinstance(brief, dict) else None
        uncovered, deliverable_warnings = find_uncovered_deliverable_entries(
            deliverables, effective_allowed_paths)
        # fail-open 警告（占位路径解析不出已知目录前缀 ⇒ 判不了 ⇒ 放行 + 留痕）。
        for warning in deliverable_warnings:
            print(warning, file=sys.stderr)
        if uncovered:
            if a.allow_contract_mismatch:
                # 出口 B（@since task_1798217753500_37 · mission_1798192103818_6
                # 案卷②）：--allow-contract-mismatch 显式豁免 ⇒ 降级为警告放行
                # （审计留痕，不静默）。历史交付路径不在本单合同内是常态而非异常；
                # G2 交付门禁仍按同一份合同判越界。
                print(deliverable_scope_exemption_message(uncovered), file=sys.stderr)
            else:
                print(deliverable_scope_violation_message(uncovered), file=sys.stderr)
                return 2
        # 派单前预检 B：allowed 段授权的路径必须都在合同的写范围（含派生集合）之内。
        # 位置：--mission-id 预检段（在 driver_claim **之前**）⇒ 零副作用（只读的
        # mission_status + 纯函数判定，不建单不派活）。约束文本取两份：编组任务的
        # brief.constraints 与合同文本（prompt）—— worker 读到的就是这两份。
        constraints = brief.get("constraints") if isinstance(brief, dict) else None
        requirements = brief.get("requirements") if isinstance(brief, dict) else None
        # 预检 A 也扫编组任务的 brief（requirements / constraints）—— worker 看到的
        # 需求正文与约束段同样会点名「要删/要改名的标识符」，那份文本漏列的登记处
        # 同样会让 worker 不越界做不到。续 WIP 派单同样跳过（基点由登记处解析，
        # 入口无从得知；跳过说明已在上面打过一行，不重复刷行）。
        if not continue_order:
            brief_violations, brief_warnings = precheck_reference_coverage(
                [text for text in (requirements, constraints) if isinstance(text, str)],
                effective_allowed_paths, base_ref)
            for warning in brief_warnings:
                print(warning, file=sys.stderr)
            if brief_violations:
                print(reference_scope_violation_message(brief_violations), file=sys.stderr)
                return 2
        constraint_violations, constraint_warnings = precheck_constraint_coverage(
            [text for text in (constraints, prompt) if isinstance(text, str)],
            effective_allowed_paths)
        for warning in constraint_warnings:
            print(warning, file=sys.stderr)
        if constraint_violations:
            # 出口 C（@since task_1798217753500_37 · mission_1798192103818_6 案卷③）：
            # 预检 B 从拒派降级为警告放行（fail-open 留痕，不静默）—— allowed 段是
            # 历史授权，不强制继承进本单写范围；G2 交付门禁仍按同一份合同判越界。
            print(constraint_scope_exemption_message(constraint_violations), file=sys.stderr)
        # G2 空白豁免证据目录提示 · brief 补扫段（task_1798315719212_72；判据扩宽
        # task_1798317765372_3）：编组 brief 四段（requirements / acceptance /
        # deliverables / constraints）也扫一遍证据型落点，只报本地段没报过的目录。
        # 位置在硬拒之后（拒派的单不必再提醒）；这次只读 status 调用本就发生 ——
        # 本提示零新增 MCP 调用，仍在 driver_claim 之前。
        brief_whitespace_hints = [
            hint for hint in find_whitespace_evidence_hints(
                list(a.verification_command), mission_brief_texts(brief),
                list(a.whitespace_exempt_path))
            if hint["directory"] not in {seen["directory"]
                                         for seen in whitespace_evidence_hints}]
        if brief_whitespace_hints:
            print(whitespace_evidence_warning_message(brief_whitespace_hints), file=sys.stderr)
        # 验收命令词形提示 · brief 补扫段（task_1798569526236_40 · R2）：brief 四段里的验收命令
        # （散文 + 反引号混排，按行扫）含 `git status --porcelain` 家族词形 ⇒ 警告放行。
        # 位置在硬拒之后（拒派的单不必再提醒）；这次只读 status 调用本就发生 —— 零新增 MCP
        # 调用，仍在 driver_claim 之前。本地段报的是命令原文，这里报的是 brief 命中的行。
        brief_porcelain_lines = find_git_status_porcelain_lines(mission_brief_texts(brief))
        if brief_porcelain_lines:
            print(verification_command_lint_warning_message([], brief_porcelain_lines),
                  file=sys.stderr)

    # --character 解析：名字 → id 的确定性换算发生在 driver_claim **之前** ——
    # 解析失败（不存在 / 重名）保持零副作用拒绝形态：不 discover 之后的所有写侧
    # 调用（不 driver_claim、不建单不派活），exit 非 0 如实报错。
    # id 直传（character_ 前缀 / World 副本角色 id）在这里零查询、逐字透传 ——
    # 既有行为不变。
    try:
        character = resolve_character(base, a.character)
    except CharacterResolutionError as error:
        print(f"--character 解析失败，未派单: {error}", file=sys.stderr)
        return 1
    if character != a.character:
        print(f"# --character「{a.character}」解析为 id: {character}", file=sys.stderr)

    try:
        call(base, "stratix_driver_claim", {"instance": a.instance, "driver": a.driver})
    except Exception as error:
        print(f"driver_claim 失败，未继续派单: {error}", file=sys.stderr)
        return 1

    # 真源版本自查（@since R1 task_1797619157775_3 · R2 收紧 task_1797622832672_7）：
    # 位置在 driver_claim 之后、发 assign 请求之前 —— 此前的既有拒派路径
    # （参数门禁 / 预检 A / B / character 解析 / driver_claim 失败）的 stdout
    # 保持逐字节不变；自查只读（rev-parse / fetch），落后 ⇒ stdout 显式警示
    # （非阻断），取不到 ⇒ 静默跳过零输出，HEAD == origin/master ⇒ 零新增输出行。
    maybe_warn_stale_source_version()

    # 合同文本已在预检段读过（提前到 driver_claim 之前）—— 这里直接复用。
    # retain：**缺省不物化**（task_1797610162708_9 · mission_1797604994863_1 的修法①）。
    #   缺省（没给 --no-retain）⇒ 请求里**不出现** retain 键 ⇒ 登记处不记「显式保留」
    #   （retainExplicit 只在显式 true 时为真）⇒ 回收判据可正常考察这条工作区；
    #   显式 --no-retain ⇒ retain=false 原样发出（显式 false 与缺省同义：都要被回收判据考察）。
    #   why 以前要物化：派单脚本过去一律发 retain=true（缺省也是 true）⇒ 登记处把「缺省保留」
    #   记成「人明确说了别删」⇒ 整批工作区在回收判据第一道就被挡下（reports/ops/workspace-reclaim-stall.md）。
    # 续 WIP 派单（m45 · task_1797884560491_8）：基点由**登记处**解析 ⇒ 请求里
    # **不出现** workspace.base_ref 键（MCP 侧 continueFromTaskId 与
    # workspace.base_ref 互斥，同给即 invalid_arguments 拒收 —— 入口已把
    # 「显式 --base-ref 与 --continue-from-task-id 同给」提前拒掉，这里是形状上的
    # 另一半：不发基点，基点由登记处说了算）。
    # 不给 --continue-from-task-id ⇒ 照旧发 workspace.base_ref（既有形状逐字不变）。
    workspace = {} if continue_order else {"base_ref": base_ref}
    if a.retain is not None:
        workspace["retain"] = a.retain
    if a.branch:
        workspace["branch"] = a.branch
    # 附加可写仓（m128 · task_1797882307161_18）：只在显式给旗标时拼进请求 ——
    # workspace.extra_rw_paths 线上键名 snake_case 零映射（append 顺序即 argv 顺序）；
    # 不传 ⇒ 键不出现，既有请求形状逐字不变（零回归）。
    if a.extra_rw_path:
        workspace["extra_rw_paths"] = a.extra_rw_path
    # 目标仓（@since task_1798354347777_3）：只在显式给旗标时拼进 workspace ——
    # target_repo 线上键名 snake_case 零映射；不传 ⇒ 键不出现（既有请求形状逐字不变）。
    target_repo_declared = a.target_repo is not None
    if target_repo_declared:
        workspace["target_repo"] = a.target_repo
    # 写范围缺省：显式条目原样保留（既有行为零改动），再并入派生出来的
    # 「同目录树 __tests__」白名单 —— 只补白名单，forbidden 判定不动。
    # （显式/派生两份清单在上面自洽预检那一步已算好，这里直接复用。）
    allowed_paths = effective_allowed_paths
    args = {
        "character": character,
        "prompt": prompt,
        "workspace": workspace,
        "allowedPaths": allowed_paths,
        "forbiddenPaths": a.forbidden_path,
        "verificationCommands": a.verification_command,
        "origin": a.origin,
        "driver": a.driver,
    }
    # 续 WIP 源任务号（m45 · task_1797884560491_8）：只在显式给旗标时透传
    # （trim 后的原值），缺省不发送 —— 请求体里不出现 continueFromTaskId 键
    # （既有请求形状逐字不变，零回归）。
    if continue_order:
        args["continueFromTaskId"] = a.continue_from_task_id
    # 目标仓单的实例定位（@since task_1798354347777_3）：显式 --target-repo 时才把
    # --instance 透传进 assign（MCP schema 顶层 instance；守门要求承接角色归属该副本，
    # world 项目按 projectId=实例 id 字面量直登）⇒ 派单根命中 world 登记检出。
    # 未声明 target_repo ⇒ 不发 instance 键（既有请求形状逐字不变，零回归）。
    if target_repo_declared:
        args["instance"] = a.instance
    # 定向门禁补强：只在调用方显式给了旗标时把 glob 追加进 verification_commands
    # 尾部（顺序保持、原样透传）；缺省不追加 —— 请求体与既有公开默认行为逐字一致。
    if a.extra_verify_glob:
        args["verificationCommands"] = [*args["verificationCommands"],
                                        *a.extra_verify_glob]
    # jest 削峰（task_1798589255167_17 · mission_1798589236956_27）：发给 MCP 的验收命令
    # 文本在**构造末尾**过一遍 —— jest 词形（npx jest / 直接 jest / npm test / npm run test）
    # 未带 --max-workers / --maxWorkers ⇒ 注入 --max-workers=JEST_MAX_WORKERS_INJECT；
    # 已有原样尊重、非 jest 词形零改动、注入发生 ⇒ stderr 每条一行（不静默）。只动这一层：
    # 已带 --runInBand 的（jest 串行旗标，与 --maxWorkers 互斥）⇒ 不注入任何 workers 旗标。
    # 上面所有本地预检（合同一致性 / 编译配置面 / 输出副作用 …）读的仍是原始命令，
    # 合同语义 / 预检门禁 / 退出码零改动；--extra-verify-glob 追加进来的命令同样过削峰。
    throttled_commands, jest_injections = throttle_jest_max_workers(args["verificationCommands"])
    if jest_injections:
        args["verificationCommands"] = throttled_commands
        print(jest_max_workers_injection_notice(jest_injections), file=sys.stderr)
    if a.idempotency_key:
        args["idempotencyKey"] = a.idempotency_key
    # 任务超时（task_1797616350988_28）：显式给了 --timeout-ms 原样透传（用户值赢）；
    # 没给就缺省发送 1800000 —— 不再「缺省不发送」让 MCP 侧 600000 缺省生效
    # （今日两单实证：漏传 ⇒ 真实任务大概率超时误杀）。
    args["timeout_ms"] = (a.timeout_ms if a.timeout_ms is not None
                          else DEFAULT_ASSIGN_TIMEOUT_MS)
    # 预算参数：只在调用方显式提供时透传（snake_case 原样交给 MCP），
    # 缺省不发送 —— 保持公开默认 idle_timeout_ms=null / max_output_events=null。
    # 0 也原样透传：MCP 负责把 0 展开成推荐默认，脚本不自行展开。
    if a.idle_timeout_ms is not None:
        args["idle_timeout_ms"] = a.idle_timeout_ms
    # 受理段窗口：只在调用方显式提供时透传，缺省不发送 —— 公开默认不带键
    # （运行时按缺省 120000ms 判，缺省语义零变化）。
    if a.provision_timeout_ms is not None:
        args["provision_timeout_ms"] = a.provision_timeout_ms
    if a.max_output_events is not None:
        args["max_output_events"] = a.max_output_events
    # 目标标题：只在调用方显式提供时透传（trim 后的原值），缺省不发送 ——
    # 请求体里不出现 title 键，标题由需求全文首句推导。
    if a.title is not None:
        args["title"] = a.title
    # 编组任务 id：只在调用方显式提供时透传（trim 后的原值），缺省不发送 ——
    # 请求体里不出现 mission_id 键（脚本不替 MCP 判断这个 id 存不存在）。
    if a.mission_id is not None:
        args["mission_id"] = a.mission_id
    # 改道授权（R1 · task_1798051473178_18 口径）：只在调用方显式给了旗标时透传
    # （线上键名 snake_case 零映射：allow_reroute / reroute_policy —— 见
    # src/stratix-gateway/mcp/tools/task.ts 的 resolveReroutePolicy 与 assign schema），
    # 缺省两键都不进请求体 —— MCP 侧两键都没给时裁决 reject（缺省拒收），
    # 既有请求形状逐字不变（零回归）。
    #   · --allow-reroute：布尔 store_true，只在 true 时发送（给了即授权改道）；
    #   · --reroute-policy：三值原样透传（allow_reroute / queue / reject）。
    # 矛盾组合（--allow-reroute 与 --reroute-policy reject / queue）已在入口拒掉
    # （见 find_reroute_authorization_conflict）—— 请求体里不会出现矛盾的组合。
    if a.allow_reroute:
        args["allow_reroute"] = True
    if a.reroute_policy is not None:
        args["reroute_policy"] = a.reroute_policy
    # 空交付合同：只在调用方显式给旗标时透传（MCP schema 字段名 allowEmptyDelivery，
    # camelCase 逐字一致 —— 见 src/stratix-gateway/mcp/tools/task.ts），缺省不发送 ——
    # 请求体里不出现 allowEmptyDelivery 键（MCP 侧缺省 false，零改动判 failed(zero_change)）。
    #
    # 语义延伸（@since task_1797555065214_35）：同一枚旗标也是「本单允许没有提交」的豁免 ——
    # 交付门禁的「未提交工作区」前置（src/stratix-gateway/service/delivery-commit-gate.ts）
    # 在工作区压着未提交改动、而 HEAD 仍停在登记基点时拒收；带了这枚旗标就放行。
    # 不另造旗标：零改动交付与「不落提交」交付是同一类豁免（合同层面一句话说清）。
    if a.allow_empty_delivery:
        args["allowEmptyDelivery"] = True
    # 合同一致性豁免（@since task_1797528857056_6）：只在调用方显式给旗标时透传
    # （MCP schema 字段名 allowContractMismatch，camelCase 逐字一致 ——
    # 见 src/stratix-gateway/mcp/tools/task.ts），缺省不发送 ——
    # 请求体里不出现 allowContractMismatch 键（MCP 侧缺省 false，越界即零副作用拒派）。
    if a.allow_contract_mismatch:
        args["allowContractMismatch"] = True
    # 只读验收声明（@since task_1798217753500_37）：只在调用方显式给旗标时透传
    # （MCP schema 字段名 verificationReadonly，camelCase 逐字一致 ——
    # 见 src/stratix-gateway/mcp/tools/task.ts），缺省不发送 ——
    # 请求体里不出现 verificationReadonly 键（既有请求形状逐字不变，零回归）。
    if a.verification_readonly:
        args["verificationReadonly"] = True
    # G2 空白豁免（task_1797978468578_15）：只在调用方显式给旗标时拼进请求 ——
    # whitespaceExemptPaths 线上键名 camelCase 零映射（trim 后的条目、append
    # 顺序即 argv 顺序）；不传 ⇒ 键不出现，既有请求形状逐字不变（零回归）。
    if a.whitespace_exempt_path:
        args["whitespaceExemptPaths"] = a.whitespace_exempt_path
    # 预置目录登记（task_1798177939438_15）：只在调用方显式给旗标时拼进请求 ——
    # presetPaths 线上键名 camelCase 零映射（trim 后的条目、append 顺序即 argv
    # 顺序）；不传 ⇒ 键不出现，既有请求形状逐字不变（零回归）。
    if a.preset_path:
        args["presetPaths"] = a.preset_path
    # 已知副产物豁免登记（task_1798322048567_1）：只在调用方显式给旗标时拼进请求 ——
    # sideEffectExemptPaths 线上键名 camelCase 零映射（trim 后的条目、append 顺序即
    # argv 顺序）；不传 ⇒ 键不出现，既有请求形状逐字不变（零回归）。
    if a.side_effect_exempt_path:
        args["sideEffectExemptPaths"] = a.side_effect_exempt_path
    # 环境产物排除追加（task_1798573079346_1）：只在调用方显式给旗标时拼进请求 ——
    # workspaceExcludePaths 线上键名 camelCase 零映射（trim 后的条目、append 顺序即
    # argv 顺序）；不传 ⇒ 键不出现，既有请求形状逐字不变（零回归）。
    if a.workspace_exclude_path:
        args["workspaceExcludePaths"] = a.workspace_exclude_path
    # 基线预检档位（mission_1798151338933_9）：只在调用方显式给旗标时透传 ——
    # 线上键名 camelCase 零映射（baselinePreflight，值原样透传，不改名、
    # 不改档位语义；MCP 侧 optionalEnum 枚举校验是权威门禁）；缺省不发送 ——
    # 请求体里不出现 baselinePreflight 键（既有请求形状逐字不变，零回归）。
    if a.baseline_preflight is not None:
        args["baselinePreflight"] = a.baseline_preflight
    try:
        out = checked_receipt(call(base, "stratix_task_assign", args), "stratix_task_assign")
    except Exception as error:
        # 失败走 stderr + 非零退出码；传输类失败 / 回执异常额外附注「可能已生效」（重试会建出第二条任务）。
        print(f"assign 失败: {error}", file=sys.stderr)
        warn_if_indeterminate(error)
        return 1
    print_receipt(out, "stratix_task_assign")
    task_id = task_id_of(out)
    if task_id:
        print(f"task_id: {task_id}")
    worktree_path = worktree_path_of(out)
    if worktree_path:
        print(f"worktree: {worktree_path}")
    # 回执里回显实际生效的预算值（MCP 展开后的真值），便于调用方确认。
    if isinstance(out, dict):
        for key in ("idle_timeout_ms", "provision_timeout_ms", "max_output_events"):
            value = out.get(key)
            if value is not None:
                print(f"{key}: {value}")
    # 回执里的目标标题：派单方给了才有，没给（或回执没带）是 null。
    print(f"title: {summary_value(out.get('title') if isinstance(out, dict) else None)}")
    # 写范围回显：显式条目、派生条目、自评目录缺省条目分开列 ——
    # 调用方一眼能看出哪些白名单是脚本补的（补的只是缺省 __tests__ 与自评目录，
    # 不是越权；自评缺省条目被 forbidden 压制时如实显示 none）。
    print(f"allowed_paths (explicit): {', '.join(explicit_allowed_paths) or 'none'}")
    print(f"allowed_paths (derived): {', '.join(derived_allowed_paths) or 'none'}")
    print(f"allowed_paths (rubric default): {', '.join(rubric_default_paths) or 'none'}")
    # 附加可写仓回显：显式给了才打一行，调用方一眼核对进合同的 extra_rw_paths。
    if a.extra_rw_path:
        print(f"extra_rw_paths: {', '.join(a.extra_rw_path)}")
    # G2 空白豁免回显：显式给了才打一行，调用方一眼核对进合同的 whitespaceExemptPaths。
    if a.whitespace_exempt_path:
        print(f"whitespaceExemptPaths: {', '.join(a.whitespace_exempt_path)}")
    # 预置目录登记回显：显式给了才打一行，调用方一眼核对进请求的 presetPaths。
    if a.preset_path:
        print(f"presetPaths: {', '.join(a.preset_path)}")
    # 已知副产物豁免登记回显：显式给了才打一行，调用方一眼核对进请求的 sideEffectExemptPaths。
    if a.side_effect_exempt_path:
        print(f"sideEffectExemptPaths: {', '.join(a.side_effect_exempt_path)}")
    # 环境产物排除追加回显：显式给了才打一行，调用方一眼核对进请求的 workspaceExcludePaths。
    if a.workspace_exclude_path:
        print(f"workspaceExcludePaths: {', '.join(a.workspace_exclude_path)}")
    # 基线预检档位回显：显式给了才打一行，调用方一眼核对进请求的 baselinePreflight。
    if a.baseline_preflight is not None:
        print(f"baselinePreflight: {a.baseline_preflight}")
    # 目标仓回显：显式给了才打一行，调用方一眼核对进 workspace.target_repo。
    if target_repo_declared:
        print(f"target_repo: {a.target_repo}")
    # 续 WIP 源任务号回显：显式给了才打一行，调用方一眼核对进请求的 continueFromTaskId。
    if continue_order:
        print(f"continue_from_task_id: {a.continue_from_task_id}")
    if a.wait:
        if not task_id:
            print("assign 回执缺少 task_id，无法等待", file=sys.stderr)
            return 1
        try:
            waited = wait_until_terminal(base, task_id, a.wait_timeout)
            print_receipt(waited, "stratix_task_wait")
            final = checked_receipt(
                call(base, "stratix_task_result", {"task_id": task_id}), "stratix_task_result")
        except Exception as error:
            print(f"等待任务 {task_id} 失败: {error}", file=sys.stderr)
            warn_if_indeterminate(error)
            return 1
        print_receipt(final, "stratix_task_result")
    sys.stdout.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main())
