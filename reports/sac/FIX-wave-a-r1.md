# FIX wave-a r1 —— 跨模型评审 blocker / major 收修报告

> 状态：**进行中**（本文件随每条裁决提交增量更新；最后一节的「门禁」只在实际跑过后才写结果）。
> 分支 `sac/fix-wave-a-r1`（基线 `sac/wave-a` @ `f6b4b974`，已含 B04 / B05）。收修者：Claude（worker 模型 glm-5.4）；实现者 glm-5.4。
> 工作清单：`reports/sac/REVIEW-wave-a.md`（36 条）。现场与铁律：`~/.openclaw/workspace/research/designs-2026-12-09/sac/specs/COMMON.md`。

## 0. 结论（三句话）

（收尾时填）

## 1. 评审对象与基线的差异（先说清）

评审针对的是 B04 / B05 合并**之前**的 wave-a（`6ef455d4`）；本单的基线已经并入 B04 / B05。因此个别 finding 在本基线上已经不成立或口径变了，逐条见 §2。

## 2. blocker 与 major 逐条去向

| # | 评审编号 | 等级 | 去向 | 提交 |
|---|---|---|---|---|
| 1 | A3-2 令牌前缀判定大小写敏感 | blocker | **已修** | `46cffe5d` |
| 2 | A3-1 作用域令牌没有签发点 | blocker | **已修** | `c169f6df` |
| 3 | A0-1 / A0-2 / INT-1 词表校验口与引用计数没接线 | major | 进行中 | — |
| 4 | A0-3 副驾端点缺件 | major | 进行中 | — |
| 5 | A2-1 策略没有消费者 | major | 待核 | — |
| 6 | A2-3 / A2-4 / A2-6 池名两套规范 / 档位两份实现 | major | 进行中 | — |
| 7 | A0-5 inputSchema 与实现不一致 | major | 进行中 | — |
| 8 | B06a-1 deny 清单与 S00 不一致 | major | 进行中 | — |
| 9 | B06a-7 `--config-override` 替换语义没写明 | major | 进行中 | — |
| 10 | A1-1 / A1-2 认领原子性只在单进程 | major | 未修（见 §4） | — |
| 11 | A2-5 池唤醒间隔字段 | major | 未修（见 §4） | — |

### A3-2（blocker，已修，`46cffe5d`）

- 修了什么：`scope-guard.ts` 的 `scopeTokenFromAuthorization` 末尾改走 `hasScopeTokenPrefix`（`slice(0, 3).toLowerCase() === 'st_'`），返回的仍是凭据原文。前缀语义不变（`st_` 开头才算作用域令牌），只是比较改大小写不敏感。
- 为什么够：凭据口的形状校验只认小写 `st_` ⇒ `ST_…` 到校验口判 `malformed` 被拒，不再退回 legacy 全权。
- 用例：`scope-guard.test.ts` +4（纯函数层 / 在期 / 过期 / 已吊销的改写令牌都回 `malformed` / 协议层一例 / HTTP 层一例）。**修前这 4 条全红（4 failed / 44 passed），修后 48 passed。**

### A3-1（blocker，已修，`c169f6df`）

- 修了什么：`TaskServiceDeps` 新增可选端口 `taskClaimCredentials`（只取签发口）；`finishPullClaim` 在隔离工作区备好之后、回执之前调 `issueTaskClaimCredential({ taskId, workerId, characterId, epoch, ttlMs })`，`ttlMs` = 这次认领的租约时长（`leaseUntil - claimedAt`）；回执 `scope_token` 从恒 `null` 改为令牌明文。组合根（`index.ts`）把凭据服务的创建点前移到 `bootStratixService` 之前并传入，经 `boot.ts` → `task-execution.ts` 转发到 `createTaskService`；公共端点与副驾端点仍共用同一个实例。
- 不签发的情形：票无效 / 没有可领任务 / 认领提交失败 / 租约已过期 / 隔离工作区备不出来 / 端口没接。
- 签发失败：任务 `failed`，回 `workspace_unavailable` + `claimed: true`（与「工作区备不出来」同一处置，不凭空造新码）。
- 同一票幂等重入：靠 A1 既有的在途回执缓存（`pullClaimOutcomes` / `pullTicketOutcomes`，同一个 Promise）回同一份回执 ⇒ 同一枚令牌。**凭据服务未改**（见 §3 取舍①）。
- 用例：`pull.test.ts` +4、`task-service.test.ts` +4（清单见提交说明）。定向三份 291 passed。

## 3. 与裁决的偏差与取舍

① 裁决 2 括号里写「凭据服务按 taskId + epoch 幂等」。实现上**没有改凭据服务**：它落盘只存 sha256、A3 SPEC 明写「明文只返回一次」，服务级缓存明文会违背该条。「同一票回同一令牌」由 A1 既有的在途回执缓存保证（同一张票重放拿到的是同一个 Promise）。括号那句按「同 taskId + epoch 重复签发不改变授权范围、不互相吊销」理解，现有实现已满足。

## 4. 未修的 major 与理由

（收尾时填）

## 5. 留给下一批

（收尾时填）

## 6. 五条门禁

（收尾时填）
