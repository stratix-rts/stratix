# task_219 R1b 执行报告（凭据按引用供给：gateway 启动时导入 systemd 凭据目录）

**任务**：task_219「DSH 纳入 Stratix 指挥」里「凭据不落明文」的**供给侧**（R1b，小单）。
**本单做什么**：gateway 启动时，把 systemd `LoadCredential=` 挂进来的只读凭据目录
（`$CREDENTIALS_DIRECTORY`）读进 **service 进程的环境变量** —— CLI worker（claude / kimi / dsh …）
的凭据是从进程环境里读的（`node-process.ts` 约 77 行：子进程环境 = `{ ...process.env, ...options.env }`），
所以「Stratix 不碰密钥值」的唯一供给方式就是「service 进程的环境里有这个变量」。

---

## 一、执行事实

| 项 | 值 |
|---|---|
| 执行者 | 衡宇（claude-code 通道 worker） |
| 实际模型身份 | `MiniMax-M3.1-Flash`（环境变量 `ANTHROPIC_MODEL` 的值，本会话 harness 自报） |
| worktree 绝对路径 | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796621068180_6/worktree` |
| 分支 | `autopilot/task-219b-credential-import` |
| 基线 HEAD（开工时） | `aea2050b`（Merge pull request #125 …） |
| 开工时间（UTC） | `2026-12-07T05:24:32Z` |
| 交表时间（UTC） | `2026-12-07T05:32:18Z` |
| 质量返修轮数 | **0**（实现一次写成；无返修） |
| 一次通过率 | **待父会话复核**（本 worker 不预写通过 / 不通过） |
| 越界（写范围外）改动文件数 | **0** |
| 既有断言改动 | **0 条**（只新增一个测试文件；既有测试文件一字未改） |

改动统计（`git diff --stat` + 新文件行数）：

```
 src/stratix-gateway/index.ts                              |   5 +++++
 src/stratix-gateway/service/index.ts                      |   1 +
 src/stratix-gateway/service/credential-import.ts          | 192 ++++++++++++（新增）
 src/stratix-gateway/service/__tests__/credential-import.test.ts | 309 +++++++++++++（新增）
 reports/weak-model/task_219b.md                           |   （本报告，新增）
```

---

## 二、A–C 逐条「做了什么」

### A. 新模块 `src/stratix-gateway/service/credential-import.ts`（唯一的文件 IO 口）✅

关键行号（`grep -n` 实测）：

| 行 | 内容 |
|---|---|
| 37 | `export const CREDENTIALS_DIRECTORY_ENV_VAR = 'CREDENTIALS_DIRECTORY';` |
| 40 | `export const CREDENTIAL_ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;` |
| 48 | `export type CredentialSkipReason = 'already-set' \| 'invalid-name' \| 'not-regular-file' \| 'empty';` |
| 50–61 | `export interface CredentialImportDeps`（`env` / `listEntries` / `isRegularFile` / `readFile` / `logger`，全部可注入、全部有缺省） |
| 63–70 | `export interface CredentialImportResult`（`imported` / `skipped` / `directory`） |
| 78–86 | `stripOneTrailingNewline(content)` —— 去掉末尾**恰好一个**换行（`\n`；若其前还有 `\r` 一并去掉） |
| 94 | `export function importCredentialDirectory(deps: CredentialImportDeps = {})` —— 合同里那条函数本体 |
| 187 | `export function importSystemdCredentials()` —— 生产入口（等价于 `importCredentialDirectory({ env: process.env, logger: console.log })`） |

逐条规则落点：

1. **规则 1（没配 ⇒ 零 IO、零日志）**：`credential-import.ts:98–102` —— 先读 `env[CREDENTIALS_DIRECTORY_ENV_VAR]`，
   缺失或空白 ⇒ **立即**返回 `{ imported: [], skipped: [], directory: null }`。
   `listEntries` / `isRegularFile` / `readFile` 的**调用点在它之后**（105 行起），所以没配时这三个函数一次都不会被调到；
   `logger` 的调用点也全在之后 ⇒ 一行日志都不记。
2. **规则 2（目录读不了 ⇒ 告警、不抛）**：`credential-import.ts:119–128` —— `listEntries(directory)` 包在 `try/catch` 里；
   失败时 `logger('[credentials] 凭据目录不可读：<dir>（<错误消息>）')`，返回 `directory` = 该路径、两个数组为空、**不抛**。
3. **规则 3（逐项五种去向）**：`credential-import.ts:134–176`
   - 名字不匹配 `CREDENTIAL_ENV_NAME_PATTERN` ⇒ `skipped{invalid-name}` + 一行告警（只写名字）；
   - `isRegularFile` 判定不是普通文件（子目录 / 符号链接）⇒ `skipped{not-regular-file}` + 一行告警。
     缺省实现是 `fs.lstatSync(file).isFile()`（**不跟随符号链接**）—— 凭据目录是 systemd 挂进来的只读目录，里面出现链接就是异常；
   - `env[name] !== undefined` ⇒ `skipped{already-set}` + 一行说明「环境里已有同名变量，显式环境优先，不覆盖」（**不覆盖**）；
   - 读内容 ⇒ `stripOneTrailingNewline` 去掉末尾恰好一个换行（`\r\n` 的 `\r` 一并去掉），**值内部的换行原样保留**；
     去掉后为空 ⇒ `skipped{empty}` + 一行告警；
   - 否则 `env[name] = 内容`，`imported` 记名，`logger('[credentials] 已导入凭据「<name>」')`。
4. **规则 4（任何日志都不许出现值）**：本模块**只**把**名字 / 目录路径 / 错误消息**写进日志；
   凭据值只流向 `env[name] = …` 这一处，不进任何 `logger` 调用、不缓存、不打印。
5. **规则 5（确定性顺序）**：`credential-import.ts:134` —— `[...entries].sort()` 后逐项处理 ⇒ `imported` 顺序 = 目录项字典序。

**额外加固（合同未要求，但同一原则内）**：读文件本身抛错（权限等）时不炸 gateway —— 记一行
`读取失败（…），已跳过` 并归入 `skipped{empty}`（语义：没拿到可用值）；`lstatSync` 抛错时 `isRegularFile` 返回 `false`
⇒ 归 `not-regular-file`。理由与规则 2 同源：**凭据是增强，不该让 gateway 起不来**。

### B. 接线（只加两处）✅

1. `src/stratix-gateway/service/index.ts:17` —— 追加一行 `export * from './credential-import';`（文件头「出口只做再导出」的禁令未破：本文件仍零逻辑）。
2. `src/stratix-gateway/index.ts`：
   - `:86` 追加 `import { importSystemdCredentials } from './service/credential-import';`；
   - `:153–160` 在 `loadDotenvConfig(...)`（`:155`）**紧后面**加 `importSystemdCredentials();`（`:159`），
     位置在 `captureRuntimeIdentity()`（`:161`）之前 ⇒ 在 service boot / agent 探测 / 执行环启动之前，环境已齐。
     **位置未再往后挪**（合同明令）。

> 为什么是这个位置：dotenv 先落（显式环境 / `.env` 优先），再把 systemd 凭据备好 ——
> 于是「显式环境优先、不覆盖」这条规则在真实启动路径上是真的成立（`.env` 里同名变量不会被凭据目录覆盖）。

### C. 测试（新文件 `src/stratix-gateway/service/__tests__/credential-import.test.ts`）✅

真实临时目录（`fs.mkdtempSync(os.tmpdir())`）+ **假值**，不 mock 任何 fs 行为 —— 符号链接 / 子目录这些语义必须用真 fs 才测得到。
既有测试文件**一字未改**。

新用例的名字（16 条）：

| # | 用例名 | 覆盖 |
|---|---|---|
| 1 | 规则 1：没配 CREDENTIALS_DIRECTORY → 不做任何 IO、不记日志，目录为 null | 规则 1 |
| 2 | 规则 1：环境变量是空白串时同样什么都不做 | 规则 1 |
| 3 | 规则 2：目录不存在时告警、不抛，directory 仍是那个路径 | 规则 2 |
| 4 | 规则 3：导入两个凭据，顺序按目录项字典序 | 规则 3 / 规则 5 |
| 5 | 规则 3：去掉末尾恰好一个换行 | 规则 3 |
| 6 | 规则 3：CRLF 行尾的 \r\n 一起去掉 | 规则 3 |
| 7 | 规则 3：值内部的换行原样保留 | 规则 3 |
| 8 | 规则 3：环境里已有同名变量时不覆盖 | 规则 3 |
| 9 | 规则 3：非法环境变量名（bad-name / 1abc）被跳过并告警 | 规则 3 |
| 10 | 规则 3：子目录不是普通文件，被跳过 | 规则 3 |
| 11 | 规则 3：符号链接不被跟随（当作非普通文件跳过） | 规则 3 |
| 12 | 规则 3：空文件被跳过 | 规则 3 |
| 13 | 规则 3：只有一个换行的文件，去掉换行后为空 ⇒ 跳过 | 规则 3 |
| 14 | 规则 4：哨兵值不出现在任何一行日志里 | 规则 4 |
| 15 | 出口与常量：凭据名正则只认合法环境变量名 | 常量 |
| 16 | 出口与常量：经 service 出口能拿到生产入口 importSystemdCredentials，且它是函数 | 出口 |

哨兵值 = `sk-SENTINEL-NOT-IN-LOGS`（用例 14 把它放进凭据文件、非法名文件、空文件、子目录，
断言 `logger` 的**每一行**都不含它）。

---

## 三、验证命令的真实输出摘要

按合同顺序**真实执行**（本 worktree 内，`node_modules` 是指向主检出的符号链接，未动；
CPU 密集命令**串行**跑，未并行）：

### 1) 受影响 + 架构铁律 Jest

```
npx jest src/stratix-gateway/service/__tests__/credential-import.test.ts \
  src/stratix-gateway/service/__tests__/runtime-identity.test.ts \
  src/stratix-gateway/service/__tests__/boot.test.ts \
  src/stratix-gateway/service/__tests__/task-engine-build-evidence.test.ts \
  src/architecture --runInBand
```

输出摘要（末行）：

```
Test Suites: 7 passed, 7 total
Tests:       67 passed, 67 total
Snapshots:   0 total
Time:        6.459 s
```

（第一次跑同一命令是 `7 passed / 67 passed / Time: 7.721 s`，同样全绿；单跑新文件时
`16 passed / 16 total / Time: 2.862 s`。）

> 过程记录：单跑新测试文件时**失败 1 处**（不是父会话返修轮，返修轮数仍为 0）——
> 符号链接用例里我断言 `logger.mock.calls[1]` 是链接的告警，但字典序是 `LINK_KEY < TARGET_KEY`，
> 链接的告警其实在 **index 0** ⇒ 改成断言 `calls[0]` 是「不是普通文件」、`calls[1]` 是「已导入凭据「TARGET_KEY」」。
> 逻辑本身（不跟随符号链接 ⇒ `LINK_KEY` 归 `not-regular-file`、`env.LINK_KEY` 未被写）当时就已通过。

### 2) 三段 typecheck

```
npm run typecheck        → 退出码 0（tsc --noEmit，无诊断输出）
npm run typecheck:app    → 退出码 0（tsc -p tsconfig.app.json --noEmit，无诊断输出）
npm run typecheck:tests  → 退出码 0（tsc -p tsconfig.test.json --noEmit，无诊断输出）
```

（三条都以 task-engine 的 `dist/build-manifest.json` 写入行结束：
`fingerprint=96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966 files=9`。）

### 3) ESLint（只 lint 三个源码文件，**不列测试文件**）

```
npx eslint --max-warnings 0 src/stratix-gateway/service/credential-import.ts \
  src/stratix-gateway/service/index.ts src/stratix-gateway/index.ts
```

输出摘要：**无任何输出**，退出码 **0**。
（按仓内既有教训：验收命令**不列** `__tests__/` 下的文件 —— ESLint 的 `ignorePatterns` 会把它们判死；
单独跑新测试文件时输出为 `0:0 warning File ignored because of a matching ignore pattern`，属预期。）

### 4) 空白/冲突检查

```
git diff --check  → 退出码 0（无输出）
```

### 5) 写范围核对

```
git status --porcelain
 M src/stratix-gateway/index.ts
 M src/stratix-gateway/service/index.ts
?? src/stratix-gateway/service/__tests__/credential-import.test.ts
?? src/stratix-gateway/service/credential-import.ts
?? reports/weak-model/task_219b.md
```

⇒ 越界文件数 **0**（`reports/weak-model/task_219b.md` 为合同指定的报告文件）。
**未跑全量 Jest**（合同规定父会话负责）。未改依赖 / lockfile；未写主检出与 `.long-run-agent`；
`packages/task-engine/**` 一个字未动（typecheck 里的 `build:task-engine` 只是重建 dist 产物，源码未改，
`git status` 里没有它的任何条目）。

---

## 四、偏差清单（凡与本合同不一致处逐条列出，由父会话裁决）

**本单实现与合同逐条一致，无功能性偏差。** 以下三处是**合同未规定、我自行决定的实现细节**，列出供父会话知悉/否决：

| # | 事项 | 我的决定 | 理由 |
|---|---|---|---|
| 1 | **读文件本身抛错**（权限 / IO 错）时的归宿 | 记一行 `读取失败（…），已跳过`，归 `skipped{empty}` | 合同只规定了「目录读不了」的归宿；同源原则（凭据是增强，不该让 gateway 起不来）⇒ 不能因一个文件炸掉整个启动。语义上「没拿到可用值」确实落在 `empty` 桶里 |
| 2 | **`lstatSync` 抛错**时 `isRegularFile` 的返回值 | 返回 `false` ⇒ 归 `not-regular-file` | 与上一条同源：拿不到元信息就不认它是普通文件（不跟随链接这条铁律不许因为异常而破） |
| 3 | **「值为空」的判定用 `value.length === 0`**（严格空） | 只有去换行后**完全为空**才算 `empty` | 合同原文「去掉后为空 ⇒ skipped{empty}」；纯空白（`"   "`）严格说不是空，按字面执行。若父会话认为「纯空白也应算空」，改一行即可（`value.trim().length === 0`） |

另：**未引入新依赖**、**未改 lockfile**、**未改任何既有测试文件**、**未碰 `packages/task-engine/**`**。

---

## 五、未验证项（如实列出）

1. **真机 systemd 端到端**：本单只在**临时目录 + 假值**上验证了导入逻辑；
   `LoadCredential=` → `$CREDENTIALS_DIRECTORY` → gateway 启动导入 → CLI 子进程继承这条链，
   在**真 systemd unit** 上的端到端行为**未在本单验证**（父会话 2026-12-07 13:22 已在真机 262 上验过
   `LoadCredential` 生效、`ImportCredential=` 不是「导入成环境变量」那两条事实）。
2. **CLI 子进程真的拿到了导入的变量**：本单**没有**起一个真 CLI（claude / kimi / dsh）去读环境变量 ——
   依据是 `node-process.ts` 约 77 行的既有语义（`{ ...process.env, ...options.env }`），
   父会话已核过该文件；本单**未新增**该链路的测试。
3. **gateway 启动路径的接线**：接线只有一行 `importSystemdCredentials();`，**未起真 gateway 进程**验证
   「启动时确实调用了它」（起 gateway 需要拉端口 / 数据库，超出小单范围）。单测覆盖的是 `importCredentialDirectory`
   与出口可达性。
4. **全量 Jest** 未跑（合同规定父会话负责）。
5. **性能**：本单是**启动时一次性**动作 —— 列一次目录 + 每个凭据读一次文件，无定时器 / 无监听器 / 无常驻资源；
   凭据目录通常只有个位数文件。没有引入无界增长的数据结构。

---

## 六、备注

- 未 push、未开 PR、未 merge / rebase / amend；只在 `autopilot/task-219b-credential-import` 分支上提交**一个** commit
  （message 含 `task_219b`）。
- 语义边界一句话：**本单只做「按引用供给」的最后一公里** ——
  值永远只在 systemd 挂进来的只读文件里和进程内存里，Stratix **不落明文、不打日志、不缓存**；
  没配 `CREDENTIALS_DIRECTORY` 的部署，行为与今天**逐字节相同**（零 IO、零日志）。
