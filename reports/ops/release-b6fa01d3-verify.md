# 发版验收 b6fa01d3：新基线真机核验（第七轮）

- SPEC：mission_1797695478103_5
- 执行：试锋（dsh 通道）
- 日期：2026-12-20
- 工作区：/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797695493050_1/worktree
- 分支：stratix/release-verify-b6fa01d3（快照交付，未 commit / 未 push / 未 merge / 未 amend）

## 1. 环境与基点

| 项 | 值 | 备注 |
| --- | --- | --- |
| node | v23.11.1 | `PATH="$(mise where node@23.11.1)/bin:$PATH"` 注入，`node -v` 实测 |
| npm | 10.9.2 | 同上 `npm -v` |
| 基点 | `git rev-parse --short origin/master` = `b6fa01d3` | **与预期一致，无漂移** |
| 开工记录 | `pwd` = worktree 根；`git rev-parse --abbrev-ref HEAD` = `stratix/release-verify-b6fa01d3` | 已在执行报告开头贴出 |

## 2. 双面 typecheck（退出码 0 / 0）

前台串行执行，无并行全量：

```
=== HEARTBEAT typecheck ===
[task-engine dist] 清单已写入 .../packages/task-engine/dist/build-manifest.json
  fingerprint=02009b42df1b5abf6c66474df709f5216a5b3ac7197952672e9930d64548c21c files=28
EXIT_TYPECHECK=0

=== HEARTBEAT typecheck:tests ===
[task-engine dist] 清单已写入 ... fingerprint=02009b42... files=28
EXIT_TYPECHECK_TESTS=0
```

- `npm run -s typecheck` 退出码 **0**，0 错。
- `npm run -s typecheck:tests` 退出码 **0**，0 错。
- 与宿主机结论「双面 0 错」**一致**。

## 3. 沙箱双桩 jest（退出码 1：19 过 / 1 挂 / 1 skip）

命令（前台，`--maxWorkers=1`）：

```
npx jest src/app/__tests__/minimax-sandbox-writable.test.ts \
  src/app/__tests__/sandbox-whitelist.test.ts --maxWorkers=1
```

原始输出摘要：

```
PASS src/app/__tests__/minimax-sandbox-writable.test.ts
  minimax 通道沙箱可写面：六通道状态目录都收编        ✓ 2/2
  minimax 通道沙箱可写面：任务 spawn 的首次写路径      ✓ 3/3
  minimax 通道沙箱可写面：真 bwrap 行为（环境探测）
    ○ skipped 沙箱内写 ~/.minimax 成功｜跳过原因：本机 ~/.minimax 在当前进程视角下不可写（外层只读沙箱）

FAIL src/app/__tests__/sandbox-whitelist.test.ts (6.908 s)
  只读收口 R2：共享白名单构造            ✓ 5/5
  只读收口 R2：任务工作区认领（fail closed） ✓ 3/3
  只读收口 R2：六通道共用同一份白名单      ✓ 4/4
  只读收口 R2：真 bwrap 行为（环境探测）   ✓ 3/4（见失败明细）

Tests: 1 failed, 1 skipped, 19 passed, 21 total
EXIT_JEST=1
```

### 失败明细（未改断言、未 skip，如实定性）

```
● 只读收口 R2：真 bwrap 行为（环境探测） › HOME 非白名单只读；白名单里的缓存可写
  Expected substring: "cache_rc=0"
  Received string:    "home_rc=1\n cache_rc=1\n"
  at Object.<anonymous> (src/app/__tests__/sandbox-whitelist.test.ts:504:31)
```

### 与宿主机结论的差异与归因

- 宿主机口径：**21/21 全绿**。本沙箱口径：**19 过 + 1 skip + 1 挂**，差异 = 1 挂 + 1 skip，均为「真 bwrap 行为（环境探测）」段。
- 归因：**沙箱套沙箱的环境限制，不是断言或代码回归**。证据链：
  1. 用例把 `~/.npm` 列入白名单后经 bwrap bind 再写探针（src/app/__tests__/sandbox-whitelist.test.ts:479-489 构造 argv、:504 断言 `cache_rc=0`）；
  2. 但外层 DSH 通道本身运行在只读沙箱里：直接 `touch /home/hotjp/.npm/_stratix_probe` 得「只读文件系统」，`mkdir` 于 `~` 亦 EROFS（进程视角 HOME 非白名单）；
  3. 因此内层 bwrap 的写洞落在一个外层就不可写的源上，`cache_rc=1` 必然；`home_rc=1`（只读半边）反而照常通过；
  4. 同源佐证：minimax 桩的真 bwrap 用例自带 fail-open 探测并按同因跳过（src/app/__tests__/minimax-sandbox-writable.test.ts:278「外层只读沙箱」）。
- 佐证（非本类）：白名单/认领/六通道一致性等纯构造断言全部通过，说明被测逻辑本身没有回归。
- 处置：按纪律不改断言、不加 skip；结论采信宿主机 21/21 绿为发版口径，本沙箱差异定性为**环境受限的已知偏差**。

## 4. 结论

| 检查 | 宿主机 | 本沙箱 | 差异定性 |
| --- | --- | --- | --- |
| typecheck | 0 错 | 退出码 0 | 一致 |
| typecheck:tests | 0 错 | 退出码 0 | 一致 |
| 沙箱双桩 jest | 21/21 绿 | 19 过/1 挂/1 skip | 环境受限（沙箱套沙箱 EROFS），非回归 |

发版验收结论：**双面 0 锚、沙箱白名单逻辑核验通过；唯一失败用例归因外层只读沙箱，不构成发版阻断**。
