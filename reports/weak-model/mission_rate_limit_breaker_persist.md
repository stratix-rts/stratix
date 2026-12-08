# task_1796755150215_15 执行报告：限流熔断状态跨服务重启持久化

> worker：砌墨（OpenClaw 通道）· 首轮（R1），返修 0 轮 · 一次通过率：待父会话复核

## 0. 开工现场（实际输出）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796755150215_15/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/mission-rate-limit-breaker-persist
```

| 项 | 值 |
|---|---|
| 自报模型标识 | `newapi/glm-5.4`（运行时上下文 Current model identity） |
| 运行时 | `node -v` = v23.11.1，`npm -v` = 10.9.2（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`） |
| 任务号 / 编组任务 | `task_1796755150215_15` / `mission_1796731777735_9`（取自派单信封；数据目录按合同不许打开，未另行核实） |
| 开工 HEAD | `1363a9c3`（= 开工时 `origin/master`，`git log HEAD..origin/master` 为空，基线漂移 0） |
| 开工时 `git status --short` | 空 |
| 耗时 | 未自测，以 Stratix 时间戳为准（本机 `date -u` 留痕：最后一轮验收 18:56:28Z → 19:01:05Z） |

## 1. 改动文件

新增：

- `src/app/services/rate-limit-breaker-store.ts` —— 端口类型 + 纯校验（快照通道 `:36`、快照 `:50`、端口 `:58`、`parseRateLimitBreakerSnapshot` `:108`）
- `src/app/services/rate-limit-breaker-store-node.ts` —— Node 实现，文件 `<dataDir>/rate-limit-breaker.json`（`:33`、`:39`；原子写 rename `:85`）
- `src/app/__tests__/rate-limit-breaker-store.test.ts`
- `src/app/__tests__/task-service-rate-limit-persist.test.ts`

修改：

- `src/app/services/task-service.ts` —— `RateLimitBreakerOptions` 增 `persistence` / `logger`（`:420`、`:425`）；`RateLimitChannelView.restored`（`:462`）；启动恢复 `restore()`（`:788`，构造期调用 `:854`）；落盘 `persist()`（`:867`）；`admit` / `settle` 外面包一层（`:1031`、`:1045`），既有裁决整体挪进 `admitInner` / `settleInner`（`:892`、`:931`）**一字未改**；done 收尾清 `restored`（`:1010`）；`TaskServiceDeps.rateLimitBreakerPersistence`（`:1583`）与并入参数（`:1790`、`:1799`）
- `src/stratix-gateway/service/task-execution.ts` —— 缺省注入 Node 持久化（`:62`、`:314`），显式注入优先
- `src/stratix-gateway/api/routes/rate-limit.ts` —— 每条通道增 `restored`（`:47`、`:83`）
- `src/stratix-gateway/api/routes/__tests__/rate-limit.test.ts` —— 追加 1 条用例（`:134`）
- `src/stratix-gateway/service/__tests__/task-execution.test.ts` —— 追加 1 条接线用例（`:591`、`:614`；该文件 diff 为纯新增 127 行、0 删除）

## 2. 新增用例（共 35 条）

- `rate-limit-breaker-store.test.ts`（18 条）：纯校验 `:72`–`:181`（合法 / 非对象 / 版本不对 / 字段缺失 / status 非法 / 负数·NaN·Infinity / lastKind / key 类型 / key 取值放行 / 重复通道键）；Node 落盘 `:197`–`:320`（原子写 = 同目录临时文件 + rename、建目录、整份覆盖、文件不存在、坏 JSON、校验不过、读失败、写失败不抛）
- `task-service-rate-limit-persist.test.ts`（15 条）：熔断器 `:120`–`:449`（额度耗尽落盘 → 重启恢复 → admit 被拒 → 试通 → closed 清 restored；已过期不恢复；恰好等于现在算过期；half_open → open + 短冷却；transient 也落盘；换代丢弃 / 通道本来通不落盘；非法 kind 跳过；真实文件混不认识的 kind；无快照；分组按当前配置重新落位；并组合并；save 抛错；load 抛错；没接持久化 restored=false）；task-service `:570`（经 `createTaskService`：重启后同通道**零 spawn** 被拒 → 冷却到期放一路试通 → closed）
- 路由 `rate-limit.test.ts:134`：payload 带 `restored`（true / false / 布尔类型）
- 组合根 `task-execution.test.ts:614`：缺省注入了持久化（额度耗尽 → 文件落盘 → 重建执行环 → 同通道零 spawn 快速失败）

## 3. 验收（最后一次代码改动之后按派单顺序重跑）

| 命令 | 退出码 | 关键行 |
|---|---|---|
| `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | 0 / 0 / 0 | 三份日志 `error TS` 计数均为 0 |
| 目标 jest（6 文件 + `src/stratix-gateway/api/routes`） | 0 | `Test Suites: 10 passed, 10 total`；`Tests: 295 passed, 295 total`（基线 276，+19 = store 18 + 路由 1） |
| `npx jest src/architecture --runInBand` | 0 | `Tests: 31 passed, 31 total` |
| `npx jest --maxWorkers=4`（跑前 `nproc`=20，load 4.52） | 0 | `Test Suites: 1 skipped, 532 passed, 532 of 533 total`；`Tests: 19 skipped, 8675 passed, 8694 total`（skipped 均为既有，本单未加 skip） |
| `git diff --check` | 0 | 无输出 |

新源码文件单独跑 ESLint：退出码 0（期间红过一次 `import/order`，已调整 `task-execution.ts` 的导入顺序）。

### 变异抽检

针对最终代码的 16 处类型合法变异全部被杀、0 存活：恢复不标 restored、不清 restored、过期判定失效、half_open 不给短冷却、settle 不落盘、admit 翻 half_open 不落盘、非法 kind 守卫换掉 / 不记日志、并组合并取反、路由不带 restored、组合根落到别的目录、数值校验去掉非负、key 类型校验失效、Node 实现去掉 rename、写失败改成抛、过期日志删除。改法与结果：每处都确认 `Tests:` 行有 failed（非 `Test suite failed to run`），跑完逐字节还原源码。
另有 3 次尝试作废不计：2 次因编译失败（去掉 `continue` 后 `key` 类型不收窄）、1 次因替换串没匹配上，都换成类型合法的改法重跑。另有 M14（解析层 kind 合法性）当时被杀，但那行在之后的设计修正里已移到熔断器，改由 M07a / M07c 覆盖，不计入 16。M11 跑在设计修正之前，但被改的函数与杀它的用例之后都没动过。

### 恢复日志真实输出

用一次性临时测试驱动**真实 Node store + 熔断器**的输出（临时文件跑完即删，未提交；`<dataDir>` 为临时目录）：

```
[1 首次启动 · Node store]
[rate-limit-breaker] 限流熔断无快照可恢复（<dataDir>/rate-limit-breaker.json）：文件不存在
[2 额度耗尽后落盘的文件]
{
  "version": 1,
  "savedAt": 1762000000000,
  "channels": [
    { "key": "claude-code", "status": "open", "cooldownUntil": 1762018000000, "failures": 0,
      "quotaFailures": 1, "lastKind": "quota_exhausted", "generation": 1 }
  ]
}
[3 重启 +10min · 恢复日志]
[task-service] 限流熔断恢复：claude-code（claude-code）冷却剩余约 17400 秒
[4 过期 / half-open / 非法 key · 恢复日志]
[task-service] 限流熔断恢复：kimi（kimi）冷却已过期，不恢复
[task-service] 限流熔断恢复：codex（codex）上次停在试通中（half-open），试通任务随旧进程消失，短冷却后再放一路试通（冷却约 60 秒）
[task-service] 限流熔断恢复跳过：「kind-from-old-version」不是合法的 agent kind
```

（[2] 的文件原样是逐字段换行的缩进 JSON，这里为省篇幅并成一行，值未改。）

## 4. 偏差（请父会话裁决）

1. **既有路由测试夹具补了两行**：`src/stratix-gateway/api/routes/__tests__/rate-limit.test.ts:53`、`:119` 各加 `restored: false,`。原因：合同把 `restored` 定为必填，既有夹具是按 `TaskRateLimitSnapshot` 写的全形状字面量，缺字段过不了类型检查。**既有断言一条没动**；既有全形状 `toEqual`（`cli-transport-rate-limit.test.ts` 里拿熔断器自己的输出互比）没有因此变红。
2. **解析层对 `key` 只校验「是字符串」，不校验是不是合法 kind**（与「任一字段不合法 ⇒ null」的字面有出入）：合法性在熔断器恢复时裁决（跳过并记日志）。理由：内置 kind 一旦改名 / 删除，整份判损坏会把其余还生效的额度冷却一起丢掉，重启后全部放行 —— 正是本单要修的事故形态。合同自己把「key 不是合法 kind ⇒ 跳过并记日志」写在熔断器那一段，解析层用例清单里没有它。
3. **并组合并规则（合同没写）**：多条快照通道按当前配置落到同一条组通道时，保留冷却**更晚结束**的那条，两种先后各记一行日志。理由：并组后额度是同一份，短的那一方不代表整组已恢复。
4. **「文件不存在」也记一行日志**：合同 B 句没列，但端口注释写了「由实现方记日志」，且重启后查日志要分得清「没有快照」与「读快照出错」。
5. **`admit` / `settle` 的落盘方式**：既有函数体整体改名为 `admitInner` / `settleInner`、外面包一层判「态确实变了才落盘」，裁决与文案一字未改；没接持久化时直通。
6. **熔断器的 logger 只在注入了持久化端口时才由 `createTaskService` 传入**，没注入时参数对象原样透传（渲染侧 / 既有单测逐字不变）。

## 5. 已知限制 / 未验证项

- 真机验收（人为触发额度耗尽 → 重启 → 接口仍列出冷却 → 派单零 spawn）按合同由父会话在合并重启后做，本单未做。
- 时钟回拨时，恢复的冷却按**绝对时刻**顺延，未做夹紧（合同写「原样恢复」）；没有远程解封口子，要手动清只能停服务后删 `<dataDir>/rate-limit-breaker.json`。
- `restored` 只在通道转到 closed 时清回 false（试通失败重新开闸后仍是 true）—— 按合同字面。
- 单机单写、不做跨进程锁（与 task-continuations 同一前提）；渲染进程侧不接持久化，仍是内存态。
- 观察（本单没动）：`task-execution.ts` 的组合根没有把 `deps.rateLimitBreaker`（熔断参数）透传给 `createTaskService`，生产走 env 解析；单测注入的该参数在 service 侧不生效。
