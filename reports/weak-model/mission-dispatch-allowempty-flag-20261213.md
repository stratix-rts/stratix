# dispatch 脚本 --allow-empty-delivery 旗标透传 · 交付报告

- 任务号：task_1797137558055_1
- 通道：dsh（试锋）
- worktree：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797137558055_1/worktree`
- 开工时实际目录与分支（worktree 内亲跑）：

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797137558055_1/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797137558055_1
```

## 改动清单

| 文件 | 改动 |
|---|---|
| `scripts/stratix-dispatch.py` | argparse 新增 `--allow-empty-delivery`（store_true、default False）+ 帮助文本；assign payload 在调用方显式给旗标时透传 `allowEmptyDelivery: true`；docstring 用法行与空交付合同段落 |
| `scripts/tests/test_stratix_dispatch.py` | 4 条新测试（透传形状 / 缺省不含键 / 其余键逐字不变 / 帮助文本含旗标说明） |

其余脚本行为零改动：幂等键、写范围（allowed/forbidden + 派生 `__tests__`）、`--mission-id` / `--character` 解析、自洽预检、退出码一律照旧。

## 字段位置对照（file:line）

**MCP schema（只读对照，未改动）** — `src/stratix-gateway/mcp/tools/task.ts`：

- `task.ts:1175` — schema 里字段名 `allowEmptyDelivery`（camelCase，`type: 'boolean'`，`default: false`，描述「是否允许零改动交付。缺省 false：相对基线没有非空合并 diff 时任务 failed(zero_change)；只读调研/验收任务应显式传 true」）
- `task.ts:347` — `const allowEmptyDelivery = optionalBoolean(args, 'allowEmptyDelivery', false);`（payload 组装侧读取的键名）
- `task.ts:364` — `...(args.allowEmptyDelivery !== undefined ? { allowEmptyDelivery } : {})`（键**未出现**时不下发 —— 与脚本「缺省不发送」对齐）

**脚本侧（本单改动）** — `scripts/stratix-dispatch.py`：

- `stratix-dispatch.py:642-647` — argparse 定义：`--allow-empty-delivery`、`dest="allow_empty_delivery"`、`action="store_true"`、`default=False`；帮助文本写明语义（缺省 false = 零改动判 failed(zero_change)）与适用（只读调研/验收类）
- `stratix-dispatch.py:781-782` — payload 组装：`if a.allow_empty_delivery: args["allowEmptyDelivery"] = True`（键名与 MCP schema 逐字一致；缺省不发送 → 请求体不出现该键）
- `stratix-dispatch.py:8` — docstring 用法行追加 `[--allow-empty-delivery]`
- `stratix-dispatch.py:56-62` — docstring「空交付合同」段落：语义、适用、反面劝阻（有写产出的实现类任务不要给，留 zero_change 门禁兜底）

**测试侧（本单改动）** — `scripts/tests/test_stratix_dispatch.py`：

- `:692` `test_assign_passes_allow_empty_delivery_true` — 旗标透传形状：`args["allowEmptyDelivery"] is True`
- `:705` `test_assign_omits_allow_empty_delivery_key_by_default` — 缺省不含该字段
- `:718` `test_allow_empty_delivery_changes_nothing_else_in_the_request_body` — 带旗标 payload 去掉该键后与不带旗标 payload **逐字相等**（不多不少，钉住现状快照/键集）
- `:737` `test_allow_empty_delivery_help_documents_semantics_and_audience` — 4 种终端宽度（40/60/80/120 列）下 help 都含 `--allow-empty-delivery` / `allowEmptyDelivery` / 「零改动」/「只读调研」

## 验证输出（worktree 内亲跑）

### 1. `python3 scripts/stratix-dispatch.py assign --help`（节选；usage 行与 options 段均含新旗标）

```
                           [--max-output-events N] [--title TITLE]
                           [--mission-id ID] [--allow-empty-delivery]
                           ...
  --allow-empty-delivery
                        允许零改动交付（透传 MCP 的 allowEmptyDelivery，布尔）；缺省
                        false：相对基线没有非空合并 diff 时任务
                        failed(zero_change)；只读调研/验收类任务显式给 true，零改动才可
                        completed；缺省不发送（请求体不出现 allowEmptyDelivery 键）
```

（完整输出见上方执行记录；docstring 正文同步出现「空交付合同」段落。）

### 2. 三条定向测试套件

```
$ python3 scripts/tests/test_stratix_dispatch.py
Ran 38 tests in 27.483s
OK

$ python3 scripts/tests/test_stratix_dispatch_write_scope.py
全部通过：11 条        （exit 0）

$ python3 scripts/tests/test_stratix_dispatch_character.py
Ran 12 tests in 6.060s
OK
```

### 3. `python3 -m unittest discover -s scripts/tests`

```
Ran 70 tests in 33.489s
OK
（discover 退出码 0）
```

### 4. `npm run typecheck`

```
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && ...
[task-engine dist] 清单已写入 .../packages/task-engine/dist/build-manifest.json fingerprint=02cd8cf0...
（退出码 0）
```

注：typecheck 附带重建了 `packages/task-engine/dist`，但该目录不在 git 追踪内 —— `git status --porcelain` 只剩两个改动文件（见写范围自查），无范围外脏改动。

### 5. `git diff --check`

```
$ git diff --check
（无输出，退出码 0）
```

## 写范围自查（G1）

- 允许区改动：`scripts/stratix-dispatch.py`、`scripts/tests/test_stratix_dispatch.py`、`reports/weak-model/mission-dispatch-allowempty-flag-20261213.md`（本报告）
- `git status --porcelain`（收尾时点）：

```
 M scripts/stratix-dispatch.py
 M scripts/tests/test_stratix_dispatch.py
```

- 禁止区（`src/**`、`packages/**`、`docs/**`、`.long-run-agent/**`）零改动；`src/…/task.ts` 只读对照
- 未 push / 未开 PR / 未 merge；未写主检出；未碰运行实例、未调用 MCP；未执行 git commit，未生成 bundle / HANDOFF / 临时 GIT_DIR（仅快照交付）
