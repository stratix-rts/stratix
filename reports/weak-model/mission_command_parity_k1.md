# mission_1796653799586_19 · K1 执行报告（验潮 · OpenClaw 通道）

**任务**：架构铁律 —— 界面命令与 MCP 工具对等矩阵，K1 先落地测试与矩阵。全部是新增文件，不改既有代码。

---

## 一、执行事实

| 项 | 值 |
|---|---|
| 执行者 | 验潮（OpenClaw 通道 worker） |
| 实际模型身份 | `newapi/glm-5.4`（运行时上下文的 Current model identity） |
| worktree 绝对路径 | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796679578579_6/worktree` |
| 分支 | `autopilot/mission-command-parity-k1` |
| 基线 HEAD（开工时） | `c3924126`，等于 `origin/master`；`git log c3924126..origin/master` 为空，无漂移 |
| 开工时间（UTC） | `2026-12-07T21:39:56Z`（`date -u +"%Y-%m-%dT%H:%M:%SZ"`，即 2026-12-08 05:39:56 +08:00） |
| 取报告时间（UTC） | `2026-12-07T21:48:56Z`（同一条命令的真实输出；报告在该时刻之后写成，提交紧随其后） |
| 运行时 | `node -v` → `v23.11.1`，`npm -v` → `10.9.2`。每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`；没钉的默认 node 是 `v24.22.1` |
| 质量返修轮数 | 0 |
| 一次通过率 | 待父会话复核 |
| 越界（写范围外）改动文件数 | 0（`git status --short` 自始至终只有写范围内的 5 个新文件） |
| 提交 | 1 个 commit，message 含 `mission_1796653799586_19` 与 `K1`；哈希见 `git log --oneline -1`（报告先于提交写成、不许 amend，不回填） |

## 二、新增文件（4 个，463 行）

| 文件 | 行数 | 内容 |
|---|---|---|
| `src/architecture/command-parity.ts` | 146 | 取数器：`listHudCommandTypes`（:71）、`collectMcpCommandLiterals`（:105）；只 import `fs` / `path` / `typescript` |
| `src/architecture/command-parity-ledger.ts` | 77 | 显式账本，逐字照抄合同：COVERED 17 / UI_ONLY 16 / GAP 13，GAP 统一挂 `mission_1796679285548_11` |
| `src/architecture/__tests__/command-parity.test.ts` | 131 | 铁律测试 6 个用例（:43 / :48 / :58 / :70 / :83 / :90），逐字照抄合同 |
| `docs/COMMAND-PARITY.md` | 109 | 人读矩阵：引言、`## 现状`（:22）、`## 矩阵`（:29，46 行数据）、`## 新增命令怎么登记`（:86）、`## 双向都没有的命令`（:99）、`## 维护规则`（:105） |

矩阵表 46 行没有手抄：在 worktree 根跑合同给的 `npx tsx -e …`（输出 46 行），用 `cat` 拼到表头下面。

## 三、真实仓库上的取数结果

- `listHudCommandTypes`：**46** 个 type（`src/core/types.ts:1615` 的 `HudCommand` 联合类型，到 :1721 结束）。与账本 46 条双向比对，「在类型里不在账本」与「在账本里不在类型」都是空集。
- `collectMcpCommandLiterals`：**17** 个命令带 `{ type: '…' }` 派发字面量，共 **19** 处，恰好是账本的 COVERED 17 条；COVERED 里没有「既无字面量、也没点名工具」的条目。
  - `tools/character.ts` 6 个命令 6 处；`tools/mission.ts` 6 个命令 8 处（`mission.confirm` ×2、`mission.remove` ×2）；`tools/session.ts` 3 个命令 3 处；`tools/task.ts` 2 个命令 2 处。
  - 其余 29 条（UI_ONLY 16 + GAP 13）在 MCP 非测试源码里没有派发字面量。
- AST 口径的反例佐证：`tools/mission.ts:20` 注释里的 `type: 'mission.decompose'` 没被收。`grep` 数到 2 处，取数器只认 :592 那 1 处。

## 四、验收（最后一次代码改动之后，按派单顺序跑，全绿）

| # | 命令 | 退出码 | 输出摘要 |
|---|---|---|---|
| 1 | `npx jest src/architecture --runInBand` | 0 | `Test Suites: 4 passed, 4 total`；`Tests: 27 passed, 27 total` |
| 2 | `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | 0 | 三段各 13 行输出，`error TS` 0 条 |
| 3 | `npx eslint --max-warnings 0 src/architecture/command-parity.ts src/architecture/command-parity-ledger.ts` | 0 | 无输出（0 字节） |
| 4 | `git diff --check` | 0 | 无输出 |

- 动手前在干净基线上跑过验收 1、2、4，全绿（验收 3 的两个文件当时还不存在，没跑）。基线是 3 套件 21 用例，现在是 4 套件 27 用例，多出来的 1 套件 6 用例就是本单。
- 验收 4 的说明：四个源码 / 文档文件此刻还是未跟踪文件，`git diff --check` 对它们是空跑。所以暂存前先对每个文件跑了 `git diff --no-index --check /dev/null <文件>`（4 个文件都没有报出空白符问题），暂存后再以 `git diff --cached --check` 当提交闸门，退出码不为 0 就不提交。

## 五、变异抽检与探针

都在 `git archive HEAD` 的导出树 `/tmp/k1_mut` 上跑（`ln -s` 主检出的 `node_modules`），worktree 没有被变异过。

**变异 18 处：杀死 16、存活 2、与预期不符 0。** 校准：导出树上的基线 6 用例全绿；M01 是已知必死项，确实变红。

- 杀死的 16 项：
  - 账本 8 项：漏登一条、重复登记、已派发的命令被改判 UI_ONLY、点名的工具不存在、GAP 改 COVERED 却无字面量也无工具、GAP 的 reason 清空、GAP 摘掉 followUp、UI_ONLY 挂了后续单。
  - 文档 4 项：统计行过期（17→16）、矩阵表少一行、一行被手改、夹带一行账本里没有的行。
  - 取数器 4 项：找不到 HudCommand 不再抛错、不按 HudCommand 名单过滤（schema 的 `object` 也被收）、目录过滤与文件名过滤同时去掉、认错别名（整个套件在 describe 里抛错）。
- **存活 2 项**：M12 只去掉 `__tests__` 目录过滤；M13 只去掉 `.test.` / `.spec.` 文件名过滤。原因是合同的夹具只有一个 `__tests__/a.test.ts`，同时命中两条过滤，去掉任意一条结果都不变；两条同时去掉（M14）被杀。要各自钉住，夹具得补一个 `__tests__/b.ts` 和一个 `tools/c.test.ts`。合同要求测试逐字照抄，本单没加，留给父会话裁决。
- 取数器相关的变异（M11–M16）在最后一次改动（只改了一句报错文案）之后重跑过一遍，结论不变。

**探针（合同测试没覆盖的抛错分支）**：6 种形状全部抛错，6/6 —— 成员是类型引用、成员的 `type` 不是字符串字面量、`HudCommand` 不再是联合类型、文件里没有 `HudCommand`、空联合、MCP 目录不存在（`ENOENT`）。探针同时确认：同一文件多次出现会重复记、路径是仓库相对的 posix 形式、注释与普通字符串里的字面量不收、两次取数顺序一致。探针跑完即弃，不进仓。

## 六、偏差与自裁

1. **取数器比合同多三处「拒绝静默」。** 合同只写了「结果为空就抛错」。我另加了：联合成员不是对象字面量类型就抛错；成员的 `type` 不是字符串字面量就抛错；`HudCommand` 在但不是联合类型时给单独文案的抛错。理由：这三种形状下，按合同字面算法会把命令静默漏掉，铁律就出现没人看得见的洞。真实仓库 46 个成员都是对象字面量，现状不受影响。这三处抛错**没有 jest 用例**（合同测试逐字照抄，没加），只有上面第五节的探针证据。
2. **目录遍历按文件名排序。** 合同没规定顺序；`fs.readdirSync` 不保证顺序，排序后同一份源码每次取数的结果顺序一致。只影响 Map 的键顺序和路径数组的顺序，不影响内容。
3. **文档比合同的六节多了状态引言块和两条说明 bullet**（`## 现状` 下的 GAP 归属与「统计行由测试现算」）。矩阵表 46 行由合同命令生成，顺序与账本一致。
4. **变异抽检与探针都在导出树上跑**，不在 worktree 里做临时变异：合同禁改 `src/core/**`，而 `types.ts` 是夹具之外最该变异的文件。

## 七、未验证项

- M12 / M13 两处存活（夹具覆盖不足），要钉住必须改合同的测试文件。
- 第六节第 1 条的三处严格抛错没有进 jest，只有探针证据。
