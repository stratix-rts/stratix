# 拆仓 M2 准备④：scripts/promo-stats.mjs 对外数字一键重算（口径定义 + 真跑输出 + 使用说明）

- 任务号：task_1797643772247_5（编组 mission_1797640996606_10 子任务，角色：试锋 / dsh）
- 交付物：`scripts/promo-stats.mjs`（新文件，node 直跑、无构建依赖，样式对齐 `scripts/repo-split/gen-manifest.mjs`）
- 日期：2026-12-19；现场：worktree 分支 `stratix/task_1797643772247_5`，HEAD `6171e7a2`，Node v23.11.1

## 1. 为什么脚本化

推广物料的数字（提交总数 / 套件数 / 用例数）会随开发漂移：参考口径 2026-12-18 全量 954 套件 14541 例，
本单真跑时 `--listTests` 已经是 **962** 套件（差 +8，几天内的正常漂移）。手抄数字必然过期，
所以一律 `node scripts/promo-stats.mjs` 现场重算，物料不存死数。

## 2. 每个数字的口径定义

| 字段 | 口径命令 | 含义 | 缺失行为 |
|------|----------|------|----------|
| `commits.total` | `git rev-list --count HEAD` | 当前 HEAD 血统上的提交总数（本仓 master 历史全量，含 merge 提交） | 不缺失（git 仓外直接报错退出） |
| `jest.suites` | `npx jest --listTests`（stdout 非空行数） | 当前 jest 配置发现的测试套件**文件**数（快速口径，不执行测试） | 不缺失 |
| `jest.tests` | 最近一次**全量** jest 的汇总行 `Tests:` 的 total 数 | 已执行用例数（唯一可信来源是全量跑完的真实汇总输出） | 缺 `--jest-output` 时如实 `null` + `testsMissingReason` 说明，不硬凑 |

## 3. 用法

```bash
env PATH="$(mise where node@23.11.1)/bin:$PATH" node scripts/promo-stats.mjs                       # 快速口径：提交数 + 套件数
env PATH="$(mise where node@23.11.1)/bin:$PATH" node scripts/promo-stats.mjs --jest-output <文件>   # 补用例数
```

- 输出：stdout 先 JSON（机器口径，稳定字段名），再人读三行文本；进度走 stderr。
- `--jest-output <文件>`：喂 jest 全量跑的**完整汇总输出**（stdout 或 stdout+stderr 混存均可，
  脚本按「行首 `Tests:` / `Test Suites:`」过滤，取最后一组汇总——多项目输出时最后一组是总计）。
  文件放 `/tmp` 即可，不进仓。

## 4. 一次真跑输出（2026-12-19，本 worktree）

### 4.1 快速口径（缺参路径）

```
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" node scripts/promo-stats.mjs
{
  "generatedBy": "scripts/promo-stats.mjs",
  "commits": { "total": 3159, "source": "git rev-list --count HEAD" },
  "jest": {
    "suites": 962,
    "suitesSource": "npx jest --listTests（输出行数）",
    "tests": null,
    "testsSource": null,
    "testsMissingReason": "未提供 --jest-output（脚本不代跑全量 jest；收割会话全量跑完把汇总输出喂进来对账）",
    "summaryLines": null
  }
}

── 推广物料数字（人读口径）──────────────────────
master 提交总数     ：3159
jest 套件数         ：962
jest 用例数         ：null（未提供 --jest-output（脚本不代跑全量 jest；收割会话全量跑完把汇总输出喂进来对账））
```

### 4.2 `--jest-output` 样例演示（自造小样例，断言数字）

样例文件 `/tmp/promo-stats-sample-jest-output.txt`（不进仓）：

```
PASS src/core/__tests__/sample-a.test.ts
PASS src/core/__tests__/sample-b.test.ts
FAIL src/hud/__tests__/sample-c.test.ts
  ● sample-c › 断言失败样例
Test Suites: 2 passed, 1 failed, 3 total
Tests:       7 passed, 1 failed, 8 total
Snapshots:   0 total
Time:        12.345 s
Ran all test suites.
```

命令与输出（exit=0）：

```
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" node scripts/promo-stats.mjs --jest-output /tmp/promo-stats-sample-jest-output.txt
（JSON 摘录）
  "jest": {
    "suites": 962,
    "tests": 8,
    "summaryLines": {
      "suites": "Test Suites: 2 passed, 1 failed, 3 total",
      "tests": "Tests:       7 passed, 1 failed, 8 total"
    }
  }
── 推广物料数字（人读口径）──────────────────────
master 提交总数     ：3159
jest 套件数         ：962
jest 用例数         ：8
```

断言：样例 `Tests: 7 passed, 1 failed, 8 total` → 解析出 `tests = 8` ✅（取 total，与 passed/failed 无关）。

## 5. 验收双口径对照（全 0）

| 口径 | 脚本输出 | 原生命令 | 一致 |
|------|----------|----------|------|
| 提交数 | `master 提交总数：3159` | `git rev-list --count HEAD` → `3159` | ✅ |
| 套件数 | `jest 套件数：962` | `npx jest --listTests` 管道 `wc -l` → `962` | ✅ |

## 6. 收割时如何喂全量汇总对账

1. 收割会话跑全量（如 `npx jest --maxWorkers=1` 或按性能预算分片），把**完整输出**存文件：
   `npx jest ... > /tmp/jest-full-output.txt 2>&1`（jest 汇总行可能在 stderr，务必 2>&1）。
2. 喂回脚本：
   `env PATH="$(mise where node@23.11.1)/bin:$PATH" node scripts/promo-stats.mjs --jest-output /tmp/jest-full-output.txt`
3. 对账断言：`jest.tests` 应等于 jest 自己汇总行里的 total（脚本已原样回显 `summaryLines` 供肉眼核对）；
   `jest.suites` 与汇总行 `Test Suites:` 的 total 若有出入（跳过/未跑的套件），以汇总行为准并在物料里注明差异原因。
4. 物料发布取这一跑的三个数字；此后任何数字变动都重跑脚本，不手抄。

## 7. 边界遵守

- 白名单落点：`scripts/promo-stats.mjs`（新）+ 本报告 + `reports/weak-model/task_1797643772247_5.md`；样例文件在 `/tmp`。
- 未跑全量 jest（本单只 `--listTests` 快速口径 + 样例演示）；未碰 package.json / docs / src / 运行实例；git 只读。
