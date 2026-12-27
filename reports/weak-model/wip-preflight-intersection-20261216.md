# WIP 派单预检交集化 — 验证报告（task_1797377409906_4）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797377409906_4/worktree
$ git branch --show-current
stratix/task_1797377409906_4
$ git diff --stat
 .../__tests__/failed-delivery-discard.test.ts      |  4 ++
 .../__tests__/task-wip-scope-preflight.test.ts     | 63 ++++++++--------
 src/stratix-gateway/mcp/tools/task.ts              | 80 ++++++++++++++------
 3 files changed, 99 insertions(+), 48 deletions(-)
```

- 执行模型：glm-5.3-flash（自报），DSH 通道 worker「试锋」。
- 本报告未收到 steer。

## 一、原逻辑 vs 交集化对照

| 维度 | 原逻辑（task_1797257833770_50） | 交集化后（@since task_1797377409906_4） |
| --- | --- | --- |
| 裁决面 | 全量 touched：任一触点落在合同外即拒 | 只看「触点 ∩ 合同」（`wipContractIntersection`，复用 G2 归一化后的 allowed/forbidden 前缀） |
| 拒收触发 | violations 非空 | **骑线混合**：交集非空 ∧ violations 非空 |
| `foreign` 语义 | touched − allowed 的越界差集 | **交集清单**（触点 ∩ 合同；keys 不变，内容口径变） |
| 零交集（纯合同外触点） | 拒单（把它当越界证据） | 整段静默：不拒、不警示、回执不带 `wipPreflight` 键 |
| covered 回执 | foreign=[] | foreign=[]（violations 空时 `foreign` 恒 []，不依赖回执条件） |
| allowed_foreign | 越界清单 | 交集清单 + warn（被钉关键词 `续WIP预检显式放行`/`G2`/文件名全保留） |
| 拒收信封 | reason=`wip_touched_outside_allowed` | 键名/取值逐字不变：`reason='wip_touched_outside_allowed'`、`hint` 含 `allowForeign`、message 前缀「续 WIP 预检」（message/hint 正文按交集口径改写） |

### foreign 语义变化的裁决依据（报告如实记录，不静默弱化）

- 上一份压缩摘要的模型（foreign = violations ∩ 交集）在本轮地面真相下**自相矛盾**：
  纯 `allowedPaths=['src']` 合同下 violations ⊆ allowed 补集，而交集 ⊆ allowed ∪ forbidden，
  forbidden 为空时二者**恒不相交** ⇒ 该模型下 foreign 恒空，钉③④与主套件用例 1 的拒收叙事
  全部死亡。
- 主套件中段（106–600 行）精读后钉死地面真相：用例 4（covered）钉 `wip.foreign = []`；
  拒收/allowed_foreign 各用例钉 foreign 非空清单 —— ⇒ 拒收面必须**有交集**且 foreign **非空**。
- 终局模型（骑线混合）：拒收触发 = `交集非空 ∧ violations 非空`；foreign = 触发时的
  **交集清单**（含合同内文件，message/hint/warn 已按「相交 N 个 + 压着合同外改动」改写）；
  covered = 交集非空 ∧ violations 空。零交集（含纯越界 docs 触点）⇒ 整段静默。
- discard 套件（钉③④）叙事靠给 `assignCall` 合同补 `forbiddenPaths: ['docs','reports']`
  保活：触点既相交（forbidden 命中 = 交集命中）又越界，骑线混合成立 ⇒ 拒收叙事与全部
  断言一字不动存活。钉②同样借 `src/` 触点骑线存活。
- 摘要另一处误指同步纠正：docs/MCP-SPEC.md §2.2 的「预检」段从未写过续 WIP 预检
  （只有 mission 交付路径预检 / baselinePreflight / 凭据预检），**SPEC 无需改**，
  该待办取消。

## 二、代码改动面（3 文件，未 commit / 未 push / 未 merge）

### src/stratix-gateway/mcp/tools/task.ts（+64/−16）

1. 新增 helper `wipContractIntersection`（~404 行）：`touched` 中落在
   `allowedPaths ∪ forbiddenPaths` 归一化前缀内的文件 = 交集；复用同文件既有
   `isPathPrefix`（与 G2 `matchesPathPrefix` 同语义）；audit 返回值里的前缀已是
   归一化合同，零重复归一化。类型 `TaskDeliveryWriteScopeAudit` 补进
   `@stratix-rts/task-engine` import 块（type import，typecheck 前缺，已补）。
2. 预检裁决块重写：`contractTouched`（交集）与 `violations`（audit 全量越界结论）
   双读数；`ridingTheLine = 交集非空 ∧ violations 非空`；拒收 throw / warn /
   allowed_foreign 回执全部挂在骑线混合上；零交集 ⇒ `wipPreflight` 保持 null 且
   回执条件改挂 `contractTouched.length > 0 || discardedSkipped > 0`（修掉上一手
   半成品的 `touched > 0` 挂条件 bug —— 纯越界触点场景不再冒出假 covered 回执）。
3. message/hint/warn 措辞按交集口径改写，钉住的「续 WIP 预检」前缀、`allowForeign`
   hint 关键词、「续WIP预检显式放行」/「G2」全部保留。
4. 描述文案四处同步交集口径：@since 头（~72-86）、预检段引言注释（~1876）、
   notes 两条（~1300）、allowForeign schema description（~1410）。键名/取值
   （reason/wipPreflight/allowForeign/status 三态）全部保持。

### 主套件 task-wip-scope-preflight.test.ts（+36/−27）

- 头注释改交集口径；用例 1 改骑线混合（`['docs/governance-note.md','src/app/inside-contract.ts']`），
  断言 foreign=交集 `['src/app/inside-contract.ts']`、message 含 src 不含 docs；
- 用例 3（同角色续用）改零交集静默放行叙事（不拒、无 wipPreflight 键、无 warn、
  1 任务建成）；
- 用例 5 改骑线混合 + allowForeign：foreign=交集 `['src/app/riding.ts']`、warn 点名 src；
- 用例 6（snake 拼写）触点改骑线混合，拒收叙事保活；
- 用例 9（未标记不跳过）触点改 `docs/alive-delivery-wip.md + src/alive-code.ts`：
  断言 touchedCount=2、foreign=交集含 src 不含 docs；
- 用例 2/4/7/8/10 与探针 describe 块（含 cap500）未动（原叙事在新模型下仍成立）。

### discard 套件 failed-delivery-discard.test.ts（+4）

- `assignCall` 合同补 `forbiddenPaths: ['docs','reports']`（带 why 注释）；钉③④
  触点与断言一字不动存活（骑线混合下拒收叙事成立）。

## 三、守卫清单（新模型下的断言钉）

| 守卫 | 用例 | 钉住的行为 |
| --- | --- | --- |
| G-A 零交集静默 | 用例 3（重写） | 纯合同外触点 ⇒ 建单、回执**不带 wipPreflight 键**、无 warn、探针被调（枚举过触点）、1 任务 |
| G-B 骑线混合拒收 | 用例 1（重写） | reason=`wip_touched_outside_allowed`、foreign=交集清单（含 src 不含 docs）、message 含 src 不含 docs、hint 含 `allowForeign`、0 任务、probe 收到 `baseRef:'HEAD'`、无 warn |
| G-C 骑线混合 + allowForeign | 用例 5（改触点） | 建单、status=`allowed_foreign`、foreign=交集、warn 恰 1 次且含 `续WIP预检显式放行`/文件名/`G2` |
| G-D covered 形状 | 用例 4（未动） | 全合同内 ⇒ covered、foreign=[]、无 warn |
| G-E 废弃跳过 | 用例 8/10（未动） | 已废弃工作区不枚举/discard 后回执 discardedSkipped=1 且 covered |

## 四、验证结果

| 验证 | 命令 | 结果 |
| --- | --- | --- |
| typecheck | `npx tsc --noEmit -p tsconfig.json` | **0 错**（跑两轮：import 补后、测试改后） |
| 主套件 | `npx jest .../task-wip-scope-preflight.test.ts --maxWorkers=1` | **14/14 绿** |
| discard 套件 | `npx jest .../failed-delivery-discard.test.ts --maxWorkers=1` | **5/5 绿** |
| 其余目标 | task.test / task-approval / dispatch-policy / workspace-branch-precheck / delivery-discard / core task.test，`--maxWorkers=1` | **6 套件 204/204 绿** |

合计 8 套件 223 用例全绿，全部 `--maxWorkers=1`（CPU 纪律），全绿即停，
未跑全量 jest（守卫「全绿即停」）。

## 五、范围外发现（如实记录，未扩面）

1. **SPEC 无需改**（原待办取消）：docs/MCP-SPEC.md §2.2 的「预检」是 mission
   交付路径预检 / baselinePreflight / 凭据预检，全文从未写过续 WIP 预检段。
2. **摘要模型矛盾与裁决**：压缩摘要给的两个候选模型（violations∩交集）在
   forbiddenPaths 为空的合同下 foreign 恒空（两集合恒不相交），且摘要同文既说
   「docs 触点翻成放行」又说「触点改 src 保叙事」，自相矛盾。终局以主套件地面
   真相（covered 钉 foreign=[]、拒收钉 foreign 非空）裁决为骑线混合模型，并在
   discard 套件以 forbiddenPaths 保叙事 —— 裁决依据已写进本报告第一节。
3. discard 套件钉③后置段钉 `wip.foreign = []`，与主套件 covered 口径一致，佐证
   「covered ⇒ foreign 恒 []」是契约面钉，非偶然实现细节。
