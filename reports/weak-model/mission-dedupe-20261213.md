```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797144108453_19/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797144108453_19
```

# 建单前查重交付报告

## 交付结论

`stratix_mission_create` 现在会对照当前副本创建前快照里的在途编组任务，以及 `taskResults` 最近终态任务。命中时创建照常成功，回执条件性增加 `duplicate_suspect.candidates`；无命中时回执形状保持原样。没有新增硬拦截、回滚或错误路径。

## 纯函数落点与判定口径

- 新模块：`packages/task-engine/src/mission-duplicate.ts:1-130`；统一出口：`packages/task-engine/src/index.ts:9`。
- 纯函数入口：`packages/task-engine/src/mission-duplicate.ts:109-130`，只接收候选标题、需求文本、missions 快照、近期终态清单与阈值，不做 I/O。
- 世界态在途口径：`packages/task-engine/src/mission-duplicate.ts:115-119` 排除 `done/cancelled`，其余相位全部算在途；与 `packages/task-engine/src/mission-machine.ts:48-65` 的终态定义一致，`awaiting_review` 仍在途。
- 文本先经 NFKC、英文小写与 trim 归一（`packages/task-engine/src/mission-duplicate.ts:50-56`）。汉字连续段取二字词组，英文/数字段取长度至少 2 的词；常用结构词进入停用词表（`packages/task-engine/src/mission-duplicate.ts:43-73`）。
- 标题共享词组每个 2 分，需求文本共享词组每个 1 分；加权分达到阈值即命中（`packages/task-engine/src/mission-duplicate.ts:82-107`）。创建工具把 brief 的 requirements / acceptance / deliverables / constraints 四段按行合并为需求文本（`src/stratix-gateway/mcp/tools/mission.ts:2229-2231`）。
- 去除标点后的规范化标题完全相同则直接命中，即使提高阈值也不会漏掉完全同名任务；证据的 `exact_title=true`。这一规则覆盖“查重”这类只有一个二字词组的短标题。
- 每条候选都带 `evidence.source / exact_title / title_terms / requirement_terms / score`，能直接看到为什么相似，不是裸分数。按分数降序、来源与 id 稳定排序，最多返回 5 条（`packages/task-engine/src/mission-duplicate.ts:124-129`）。

## 阈值配置与缺省口径

- 默认常量为 4：`packages/task-engine/src/mission-duplicate.ts:1`。
- `stratix_mission_create` 新增可选入参 `duplicate_check_threshold`：`src/stratix-gateway/mcp/tools/mission.ts:290-295`；读取方式照 token 预估链的可空整数参数先例：`src/stratix-gateway/mcp/tools/mission.ts:323-327`。
- **选择的缺省口径：缺省按阈值 4 启用提示。** 无命中时不增加任何回执键，因此现状回执形状不变；传 `null` 完全关闭查重，也不会读取 `taskResults`；传正整数可覆盖阈值。

## 近期终态窗口与降级口径

- 读取接线：`src/stratix-gateway/mcp/tools/mission.ts:375-390`；读取器：`src/stratix-gateway/mcp/tools/mission.ts:2201-2227`。
- 窗口：当前活跃副本内分别读取 `done`、`failed` 视图各最近 20 条，合并后按 `endedAt`（缺省时 `timing.completedAt`）降序，取前 20 条。窗口常量见 `src/stratix-gateway/mcp/tools/mission.ts:198-199`。
- 可比字段：批量结果信封实际提供 `goalTitle`，可选 `goalPrompt` 也纳入需求文本；真实字段合同见 `packages/task-engine/src/result.ts:111-149`。结果信封没有输出摘要字段，本实现不虚构摘要。
- 结果信封同样没有 `missionId`。因此近期终态候选的 `mission_id` 承载其任务结果 `taskId`，并用 `evidence.source=recent_terminal` 明示来源；在途候选的 `mission_id` 才是世界态编组 id。
- 宿主未挂 `taskResults`，或任一读取抛错：近期清单降级为空，只对照创建前的世界态在途编组任务；不抛错、不阻止创建（`src/stratix-gateway/mcp/tools/mission.ts:2205-2226`）。

## 回执字段 diff

命中时在既有 `blocked_by_gates` 之后、`next` 之前条件性加入（`src/stratix-gateway/mcp/tools/mission.ts:504-514`）：

```json
{
  "duplicate_suspect": {
    "candidates": [
      {
        "mission_id": "mission_active",
        "title": "建单查重：pending 单创建重复提示",
        "phase": "draft",
        "evidence": {
          "source": "active_mission",
          "exact_title": false,
          "title_terms": ["建单", "查重", "pending"],
          "requirement_terms": [],
          "score": 12
        }
      }
    ]
  }
}
```

无候选时整个 `duplicate_suspect` 键缺席。查重在 `mission.create` 派发前使用创建前快照，不会把新任务匹配成它自己；命中后仍继续原有 create / assign / confirm 流程。

## 用例证据

- 纯函数 5 例：`packages/task-engine/tests/mission-duplicate.test.ts:7-111`，覆盖可解释标题命中、短同名标题、终态排除、需求段命中、自定义阈值、近期终态来源与 5 条上限。
- MCP 6 例：`src/stratix-gateway/mcp/tools/__tests__/mission-duplicate.test.ts:114-217`：
  - 无命中回执逐字段等于旧形状；
  - 在途命中带证据，且名册从新任务 1 条变为 2 条，证明创建未拦截；
  - `done/failed` 两个视图均被读取，近期结果可命中；
  - `null` 禁止读取与提示；
  - 高阈值压掉非完全相同标题；
  - `taskResults` 读取失败仍返回世界态命中并成功创建。
- 既有 token 预估套件同轮回归通过，确认新异步读取与既有建单/拆单链兼容。

聚焦验证原始汇总：

```text
Test Suites: 3 passed, 3 total
Tests:       17 passed, 17 total
Snapshots:   0 total
Time:        3.281 s, estimated 5 s
```

## 合同验证输出

以下命令均在指定 worktree 内亲自执行，未使用重定向。

`npm run typecheck`：

```text
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit

> stratix@0.1.0 build:task-engine
> npm --prefix packages/task-engine run build

> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')" && node scripts/write-dist-manifest.mjs

[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797144108453_19/worktree/packages/task-engine/dist/build-manifest.json fingerprint=de36fa231b900f8787b22b5f0873c57e9ed9ec6bf441b70247ac738693a7e806 files=10
```

`npx jest --silent` 原始末尾汇总：

```text
Test Suites: 1 skipped, 712 passed, 712 of 713 total
Tests:       19 skipped, 11640 passed, 11659 total
Snapshots:   1 passed, 1 total
Time:        182.51 s
```

`git diff --check`：

```text
（无输出，退出码 0）
```

## 写范围自查

实际改动仅：

- `packages/task-engine/src/mission-duplicate.ts`（新模块）
- `packages/task-engine/src/index.ts`（新模块出口）
- `packages/task-engine/tests/mission-duplicate.test.ts`（新测试）
- `src/stratix-gateway/mcp/tools/mission.ts`
- `src/stratix-gateway/mcp/tools/__tests__/mission-duplicate.test.ts`（新测试）
- `reports/weak-model/mission-dedupe-20261213.md`（本报告）

未改 SPEC 禁止的 `delivery-gates.ts / result.ts / types.ts / mission-machine.ts / decomposition.ts`，未触碰 `src/app/services/**`、`src/core/**`、`context.ts`、`service/**`、HUD/world/scripts/docs 等禁写范围。未 push、未开 PR、未 merge、未调用 MCP、未触碰运行实例。
