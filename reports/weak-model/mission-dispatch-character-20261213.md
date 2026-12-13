# stratix-dispatch 角色参数：帮助示例可执行 + 角色名确定性解析

- 任务号：task_1797133455971_1 · SPEC：mission_1796617749459_64
- 执行角色：试锋（dsh 通道）
- 分支：`stratix/task_1797133455971_1`
- 开工时 `pwd` / `git rev-parse --abbrev-ref HEAD`（实际执行输出）：

```
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797133455971_1/worktree
stratix/task_1797133455971_1
```

---

## 1. 取舍说明

**两个都做了**：最小修（帮助示例可执行）+ 加分项（`--character` 角色名确定性解析）。

两段口径（帮助文本与实际行为一致，不混用含糊）：

1. **id 直传优先，逐字不变**：`character_` 前缀的值一律视为角色 id，strip 后逐字透传给
   MCP 的 `character`，**不做二次查询**（不调 `stratix_registry`）。
   `--character character_xxx` 的既有行为零改动。
2. **其余值按角色名确定性解析**：先调 `stratix_registry`（只读）读 `characters` 名册，
   角色名 strip 后**精确全等**匹配（不做模糊/前缀猜测）：
   - 唯一命中 ⇒ 自动换 id 再派单，stderr 记一行换算回显（`# --character「kimi」解析为 id: character_xxx`）；
   - 不存在 ⇒ exit 1，报错点名当前名册（id＋名字），如实拒绝；
   - 同名多个 ⇒ exit 1，列出全部同名候选（id＋名字），不做静默猜测；
   - `stratix_registry` 调用失败 / 返回里没有 characters 名册 ⇒ 同样 exit 1 如实拒绝，不猜。
3. **零副作用保持**：解析发生在 `driver_claim` **之前** —— 解析失败 = 不 driver_claim、
   不建单不派活，与 `--title` / `--mission-id` 的既有「派单前零副作用拒绝」形态一致
   （区别仅在于那两者是 exit 2 用法错，本解析失败是 exit 1 运行期拒绝）。
4. 除 `character` 键换值外，`stratix_task_assign` 请求体其余部分逐字不变（有钉住用例：
   名字路径与 id 直传路径的请求体除 character 键外完全相等）。

## 2. 实现映射（file:line）

### `scripts/stratix-dispatch.py`

| 位置 | 内容 |
|---|---|
| `scripts/stratix-dispatch.py:6` | 用法示例改 `--character character_<id>`（原为 `kimi`） |
| `scripts/stratix-dispatch.py:15-22` | 新增「角色参数（仅 assign 生效）」帮助段：id 形态、名字不接受、解析规则、零副作用承诺 |
| `scripts/stratix-dispatch.py:369` | `CHARACTER_ID_PREFIX = "character_"`（与 MCP 侧 character id 生成器 `character_<时间戳>_<序号>` 同前缀形状，`src/core/character/manager.ts:226`） |
| `scripts/stratix-dispatch.py:372` | `CharacterResolutionError`（带 `candidates: [(id, name)]`） |
| `scripts/stratix-dispatch.py:381` | `character_id_of()`：`character_` 前缀且非裸前缀 ⇒ id 直传，否则 None |
| `scripts/stratix-dispatch.py:389` | `fetch_registry_characters()`：只读 `stratix_registry`；调用失败 / 缺 characters 名册 ⇒ 如实拒绝不猜 |
| `scripts/stratix-dispatch.py:408` | `resolve_character()`：id 直传优先；名字 strip 后精确全等；唯一命中换 id；不存在/重名抛错列候选 |
| `scripts/stratix-dispatch.py:590-594` | argparse `--character` help：id 形态 + 名字解析规则 + 直传口径 |
| `scripts/stratix-dispatch.py:706-716` | `main()` assign 路径：`driver_claim` 之前解析；失败 exit 1（零副作用）；换算成功 stderr 回显 |
| `scripts/stratix-dispatch.py:734` | `stratix_task_assign` 请求体 `"character": character`（解析结果） |

### 测试

| 位置 | 内容 |
|---|---|
| `scripts/tests/test_stratix_dispatch_character.py` | 新增 12 用例（registry 全打桩，零真实 MCP） |
| `scripts/tests/test_stratix_dispatch.py:102,119,147,168,344,353` | 夹具 `kimi` → `character_kimi`（id 直传口径，语义不变：桩服务器不做角色校验） |
| `scripts/tests/test_stratix_dispatch_write_scope.py:89` | 同上 |

新增 12 用例覆盖（对应行为要求 2）：

| 用例 | 钉住 |
|---|---|
| `test_unique_name_resolves_to_id_and_assigns` | 唯一名成功：registry → claim → assign 顺序、请求体换 id、stderr 回显 |
| `test_unique_name_resolution_changes_nothing_else_in_request_body` | 名字路径与 id 直传路径请求体除 character 键外逐字相等 |
| `test_name_match_is_exact_and_trimmed` | strip 后精确全等；子串「执」≠「执矩」，报不存在 |
| `test_unknown_name_fails_before_claim_with_zero_side_effects` | 不存在名 exit 1、点名名册、只调 registry（不 claim/assign） |
| `test_registry_failure_fails_honestly_without_assign` | registry 报错 ⇒ 如实拒绝、不猜、不派 |
| `test_registry_without_characters_fails_without_guessing` | 回执缺 characters 名册 ⇒ 如实拒绝 |
| `test_ambiguous_name_lists_all_candidates_and_fails` | 重名 exit 1、列全部候选、不含无关角色 |
| `test_character_id_passthrough_never_queries_registry` | id 直传零查询（registry 不在调用序列）、逐字透传 |
| `test_character_id_shape_tolerates_surrounding_whitespace` | 直传口径 strip 后透传 |
| `test_bare_prefix_is_not_treated_as_id` | 裸 `character_` 不算 id，按名字走解析 |
| `test_help_example_uses_character_id_placeholder` | 4 种终端宽度下 help 都含 `character_<id>` 与 `stratix_registry` |
| `test_module_docstring_no_longer_shows_bare_name_example` | 模块 docstring 不再出现 `--character kimi` 示例 |

## 3. 验证输出（worktree 内亲跑）

### 3.1 `python3 scripts/stratix-dispatch.py assign --help`（exit 0，节选）

```
usage: stratix-dispatch.py [-h] [--instance INSTANCE] [--character CHARACTER]
                           [--prompt-file PROMPT_FILE]
...
  --character CHARACTER
                        角色 id（stratix_registry characters 里的 id，形如
                        character_<id>）；角色名不接受，给了名字会先调 stratix_registry
                        确定性解析：唯一命中自动换 id，不存在/重名拒绝派单（exit 非 0，列出候选）；character_
                        前缀视为 id 直传，原样透传
```

用法示例段（同一输出内）：

```
stratix-dispatch.py assign --instance wsp_xxx --character character_<id> --prompt-file spec.md ...
```

### 3.2 `python3 -m pytest scripts/tests -q` → 本机无 pytest，等价命令实测

```
$ python3 -m pytest scripts/tests -q
/usr/bin/python3: No module named pytest
```

既有脚本测试均为零第三方依赖的 `unittest`（文件头自述「python3 直接跑」），按仓库既有跑法实测：

```
$ python3 -m unittest discover -s scripts/tests -p "test_*.py"
Ran 66 tests in 31.956s

OK
```

verbose 里新增 12 用例全部 `ok`（`test_stratix_dispatch_character.CharacterResolutionTest.*`），全量 `Ran 66 tests / OK`（54 既有 + 12 新增）。

### 3.3 `npm run typecheck && npx jest --silent`（全量）

`npm run typecheck`：通过（tsc --noEmit 无输出，exit 0；task-engine dist 清单正常写入）。

`npx jest --silent` 全量两次，结果有抖动：第一次 2 suite 失败、第二次 3 suite 失败
（且两次失败集合不同，中间 `--onlyFailures` 甚至查不到失败集）。**逐 suite 隔离排查 +
A/B 对照后定性：全部为环境结构性 / 并发抖动问题，与本单改动无关**，证据链如下：

1. **`tests/asset-pipeline/vite-watch-ignores.test.ts`（6 例）— 结构性必挂**：
   失败根因是探针报 `EROFS: read-only file system, rmdir
   '.../worktree/node_modules/.vite/deps'`。实测 `findmnt -T node_modules/.vite`：
   worktree 的 `node_modules` 是从主检出 bind mount 进来的**只读挂载**
   （`btrfs ro,nosuid,nodev`），手工 `rmdir` 同样 `EROFS`。该探针必须重写 vite 缓存目录 ⇒
   在任务 worktree 里**必挂**。
2. **A/B 对照实锤与本单无关**：把本单 4 个文件全部还原成 HEAD 版本（`git stash` 因
   `.git/worktrees` 同为只读挂载不可用，改用手工还原）后，在干净树上单跑同样两个 suite，
   依旧 `Tests: 7 failed`、同样的 EROFS 报错；随后本单改动完整恢复（复跑脚本测试 66 OK 无损）。
3. **`src/app/__tests__/sandbox-whitelist.test.ts`（1 例）— 并发抖动**：干净树单跑全过、
   带本单改动单跑也全过（61/61），仅全量并发跑时偶发挂一次 —— 与本单改动无关。
4. **`tests/stratix-agent/runtime/SessionRuntime.test.ts` — 并发抖动**：单跑 72/72 全过。

隔离复跑结果（带本单改动）：

```
$ npx jest tests/stratix-agent/runtime/SessionRuntime.test.ts --silent --maxWorkers=1
Tests:       72 passed, 72 total          # 全过（全量时偶挂 = 并发抖动）

$ npx jest src/app/__tests__/sandbox-whitelist.test.ts tests/asset-pipeline/vite-watch-ignores.test.ts --silent --maxWorkers=1
Tests:       7 failed, 14 passed, 21 total   # 仅 vite-watch 组挂，根因 EROFS（见上）

$ # HEAD 干净树（本单改动临时还原）跑同样两 suite：
Tests:       7 failed, 14 passed, 21 total   # 同样 7 failed + 同样 EROFS ⇒ 与本单无关
```

**结论**：本单改动（纯 `scripts/` Python）与 jest 失败零交集 —— typecheck 全绿、
全量 jest 除上述环境性失败外 11595+ 通过；失败 suite 全部落在 `tests/`、`src/app/__tests__`
（本单未触碰），根因分别是只读 bind mount 的 node_modules（结构性）与全量并发抖动（隔离复跑即绿）。

### 3.4 `git diff --check`

```
$ git diff --check
DIFF_CHECK_EXIT=0
```

（无空白错误；`git status --short` 仅 4 个写范围内文件，见 §4。）

## 4. 写范围自查（G1）

改动文件全清单：

| 文件 | 状态 | 写范围判定 |
|---|---|---|
| `scripts/stratix-dispatch.py` | 修改 | ✅ 允许清单点名 |
| `scripts/tests/test_stratix_dispatch.py` | 修改 | ✅ 允许清单 `scripts/tests/` |
| `scripts/tests/test_stratix_dispatch_write_scope.py` | 修改 | ✅ 允许清单 `scripts/tests/` |
| `scripts/tests/test_stratix_dispatch_character.py` | 新增 | ✅ 允许清单 `scripts/tests/`（SPEC 点名的确切文件名） |

- 未触碰禁改清单：`src/**`、`packages/**`、`docs/**`、`.long-run-agent/**` 零触碰；
  除上表 4 个文件与本报点名文件外，未改动任何其他文件（A/B 对照时的临时还原已完整恢复，见 §3.3）；
- 未 push / 未开 PR / 未 merge；未写主检出；未调用真实 MCP（测试全打桩）；
- 未执行 git commit、未生成 bundle / HANDOFF / 临时 GIT_DIR（本通道仅快照交付）；
- 注：jest/typecheck 运行会在 `packages/task-engine/dist/`、`.cache/` 等处产生未跟踪的构建产物，
  属工具链副产物，不在本单改动清单内，Stratix 收尾快照按写范围合同裁剪即可。

## 5. 行为要求逐条对照

1. **两种方式不混用**：帮助文本（docstring §角色参数 + argparse help）与实际行为一致 —— id 直传零查询、名字解析失败零副作用 exit 1；`--character character_xxx` 直传行为逐字不变（id 直传优先、不做二次查询，钉住用例 `test_character_id_passthrough_never_queries_registry`）。✅
2. **解析覆盖测试**：唯一名成功 / 不存在名报错 / 重名报错列候选，全部有（见 §2 用例表）；`stratix_registry` 在测试中全部打桩（本地 HTTP MCP 桩），零真实 MCP 调用。✅
3. **status/assign/result 既有行为逐字不变**：幂等键、写范围、`--mission-id` 透传逻辑零改动（diff 仅 `character` 取值来源一行 + 新增解析段）；既有 54 用例全绿（夹具仅把 `kimi` 换成合法 id 形态 `character_kimi`，桩服务器本就不校验角色）。✅
4. **脚本可解析性**：`python3 scripts/stratix-dispatch.py assign --help` exit 0 无报错（§3.1）。✅
