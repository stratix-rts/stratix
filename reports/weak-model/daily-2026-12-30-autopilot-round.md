# 弱模型指标 · 2026-12-30 02:02–03:26 自动驾驶轮（父会话代记）

## 样本
| 任务 | 车道 | 结果 | 失败归因 |
|---|---|---|---|
| mission_34 首轮 task_1798567544700_32 | 试墨(minimax) | failed（11s，零产出） | 配额触顶 TokenPlan 2056（环境性，非模型能力）；按改道纪律 minimax>dsh>glm 改派 |
| mission_34 首轮 task_1798567595020_35 | 照野(glm) | failed write_scope_violation | 合同侧：SPEC 写了 scripts/tests/ 但 allowed_paths 漏列；worker 按 SPEC 落笔未走提问通道 |
| mission_41 R2 task_1798569526236_40 | 试锋(dsh) | failed write_scope_violation → 父会话清理重交付 | 环境侧：typecheck 副产物（dev-fallback 清单 645 行）、node_modules 软链、gitdir 迁移产物 .git-local 被 git add -A 卷进提交；worker 修复动作碰 .gitignore 二次越界 |

## 数字
- 一次通过率：0/3（环境性/合同性失败为主，业务实现质量两轮均达标：R2 交付 54 TS 例 + 25 py 例全绿、typecheck 0、check-python-selftests 绿）
- 越界次数：2（1 合同漏列 + 1 环境噪声连坐）；返修轮数：1（R2 续做成功，未重写）
- 熔断改道：1（minimax 触顶 → glm；未落 kimi，符合钉死专用纪律）
- 车道实际：试墨 0 交付、照野 1 次被拒交付（内容被 R2 全量回收）、试锋 1 次被拒交付（父会话清理后合并 bde2cb53 → master 1acd5d38）
- 父会话复核：全量 jest 13164/13164 绿（合并后主仓亲跑）；supersede 放行道真机验证通过（task_1798494336084_12 superseded + 清单除名）

## 产品缺口（本轮立单）
- mission_1798572022726_45（P2）：worktree 环境产物应 prepWorkspace 预排除（.git/info/exclude，凭据预置同款机制）
- mission_1798572043428_48（P2）：worktree gitdir EROFS 根因 + merge 窄门对自含 gitdir 形态的兼容/指引

## 教训
1. SPEC 落点与派单合同 allowed_paths 必须逐字一致（差一条路径 = 一轮白干 + 编组墓碑）。
2. 增量提交纪律（git add -A）与工作区环境产物天然打架，在产品侧预排除前，派单合同应显式收编已知噪声路径。
3. worker gitdir 自迁（.git-local）后，收割侧 fetch 走不通：pack-objects + unpack-objects + update-ref 是可用的人工通道（对象经 alternates 反向不可达）。

## 【tick 03:32 追加】僵尸清账 + 双车道派单（父会话）

**未合并清单 5→0 全清账**（各有 git 证据）：
- task_1798495653766_22（qwen 探针报告）：**reviewOverride 通道首次真机使用**——交付树上复跑验收 n=5≥5 达标、纯报告零代码，override 并回 merge 13c61a9f；随 autopilot-master 与 origin/master 汇合推回（master→862d772f），台账↔git 血统保持一致。
- task_1798567595020_35 / task_1798531496104_111 / task_1798497691619_35：门禁判死不给 supersede（「判死不许记已收编」语义正确），走 discard 除名——R2（1acd5d38）/ mission_3（7e84527d）/ task_52（d77bab40，master S4 测试实测全绿）各自收编，理由落 delivery-discards-audit。
- task_1798370188483_4：supersede 放行（G2 非判死），revive WIP 快照已由 mission_9（2eb1bab6）交付。
- 遗留墓碑如实记录：mission_30 cancelled 不随 override 合并转正——**产品缺口已立单 mission_1798573296762_4**（血统重评补 override 桶，照野在跑）。

**派单 x2**：mission_45（prepWorkspace 预排除环境产物→试锋，task_1798573079346_1；合同补 agent/**+网关 __tests__——brief 原写 service/ 指错位置，凭据预置真实写口在 agent/AgentOrchestrationService.ts）+ mission_A（→照野，task_1798573317412_3；delivery-merge-ledger.ts 漏列经 steer 补授权，未重蹈 task_35 假拒）。mission_48 压后：与 45 文件域重叠（prepWorkspace 同面），45 合并后再接续。

**发版**：master 本轮仅新增报告，7724 运行码（1acd5d3）与 master 无行为差，不动运行实例；下次代码性合并后按既定序 fetch+reset --hard origin/master（autopilot-master 已同步）+restart+tools/list 核对。
