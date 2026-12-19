# npm engines 策略与门0 语义拆分：设计稿

> mission_1797692845733_81 第一棒 · 仅设计不实施。门0（start:verified）语义变更须 owner 裁决后方可动工。
> 证据基线：worktree `stratix/task_1797707323748_16` @ `5368cef5`（2026-12-20）。

---

## 1. 现状与问题

### 1.1 现 engines 窗

`package.json:37-40`：

```json
"engines": {
  "node": ">=23.11.0 <24",
  "npm": ">=10.9.0 <11"
}
```

配套约束：`packageManager: "npm@10.9.2"`（L36）、`.nvmrc` / `.mise.toml` 钉 node 23.11.1、README「要求 Node.js 23.11+（23.x）和 npm 10.9+」（`README.md:189`）、`scripts/doctor.mjs:26,32` 硬校验同口径。**23.11 非 LTS、23.x 已 EOL**（2025-06-30 维护期结束），24 是现行 Active LTS，20/22 仍在维护面。

### 1.2 它挡住了谁

npm engines 缺省是**警告不阻断**（`engine-strict` 默认 false），所以「挡」分三层：

| 用户群 | engines.node 判定 | 实际后果 |
| --- | --- | --- |
| node 20/22 LTS 用户 | 不满足 `>=23.11.0 <24` | npm 装包时打 EBADENGINE 警告；开启 engine-strict / corepack 场景直接拒装。**被挡主力** |
| node 24 LTS 用户 | 不满足 `<24` | 同上；且 24 是当前推荐 LTS，被挡面最大 |
| node 23.11 以下 23.x | 不满足 `>=23.11.0` | 同上 |
| npm ≤10.8 / npm 11+ 用户 | 不满足 `>=10.9.0 <11` | engines.npm 警告；npm 11 已随 node 22.9+/24 成为默认，**被挡面持续扩大** |
| node 23.11.x + npm 10.9.x（仓库钉定组合） | 满足 | 唯一绿区 |

owner 反馈定性：这个窗对**终端用户**过苛 —— 它是「开发验证窗」被原样发布成了「用户运行窗」。

### 1.3 boolean 弃用警告的完整依赖链

`npm i -g stratix` 出 `boolean@3.2.0` deprecation 警告。溯源（package-lock.json 实测）：

```
stratix npm 包（发布物）
└─ electron 33.4.11            ← 发布打包时被显式注入 dependencies
   ├─ @electron/get 2.0.3      （electron 的 dependencies；lockfile:4896 附近）
   │  └─ devDependencies: global-agent ^3.0.0（lockfile:762）
   │     ├─ boolean ^3.0.1     ← 直接依赖（lockfile:8605）
   │     └─ roarr 2.15.4
   │        └─ boolean ^3.0.1  ← 二次引入（lockfile:13636）
   └─ extract-zip / got / sumchecker / semver …（electron 安装期工具树）
```

锁定版本：`node_modules/boolean` 3.2.0（lockfile:5504）、`node_modules/global-agent` 3.0.0（lockfile:8597）。

**为什么它出现在 `npm i -g` 里**：npm 安装依赖树时，默认会安装每个包的 devDependencies（除根包外）。electron 把 `global-agent` 声明在自己的 devDependencies 里，于是 global-agent→boolean 全树随 electron 一起落盘。而 electron 之所以进了 npm 包的运行时闭包，是 G1 产物面不隔离的实害：

- **G1 结论**（`reports/design/split-m2/build-face.md:402`）：`build:backend` 编译整棵 `src/**`（含 hud/world/electron 面）⇒ 产物面不隔离；隔离责任归路径过滤，该单未改。
- 同报告 `:241` 明确拒绝给根 `package.json` 加 files 白名单（根 manifest 是整应用语义，`main` 指向 `dist/electron/electron/main.js`）；`:242` 选了服务端专用 manifest 模板路线。
- 发布侧事实（`reports/design/split-m2/npm-public-package.md:60`）：electron 被**显式注入 dependencies**（因 `scripts/dev.mjs` 有 `require('electron')` 探测），runtimeDependencies 15 = 14 闭包推导 + electron 显式注入。`:221` 验收记录：`npm i -g` added 177 packages —— electron 全树（含 boolean）就在这 177 个里。

一句话：**桌面壳的安装期工具链（global-agent/boolean）借道 electron 混进了纯服务端用户的 `npm i -g` 安装面** —— 这就是 G1「产物面不隔离」从构建面延伸到发布面的实害，不是纯 cosmetic：弃用警告污染安装体验，且 global-agent 链在服务端运行时根本无人 require。

---

## 2. engines 策略两案对比

前置共识：engines 元数据的受众是 npm 用户；「验证过组合」的承诺只对 owner 自部署路径有意义。

### 2.1 对比表

| 维度 | 案 A「放宽 + 标注」 | 案 B「双轨」 |
| --- | --- | --- |
| engines.node | 改 `>=20`（保守）或 `>=22`（推荐，20 将于 2026-04 EOL；两版都列出供 owner 选） | npm 包 manifest 同案 A；**仓库根 package.json 保持 `>=23.11.0 <24` 不变**（见 2.4 语义拆分点） |
| engines.npm | 放宽到 `>=10.9.0`（去掉 `<11` 上限；npm 11 需 node ≥22.9，与 node>=22 正交自洽） | 同左 |
| 23.11 的角色 | README / package.json description 标注「23.11 为开发验证版本，非运行要求」 | 同左（只标 npm 包侧） |
| engine-strict | 保持默认 false（警告不阻断） | 保持默认 false |
| 改动文件 | ① 根 `package.json` engines；② `README.md:189` 版本段；③ `scripts/doctor.mjs:26,32`（若保留 doctor 对开发者窗的对齐需同步，见裁决单）；④ `.nvmrc` / `.mise.toml` 不动（钉定 23.11.1 照旧） | npm 包侧同左（模板/打包器注入面）；仓库根 engines **零改动**；`scripts/start-gateway-verified.mjs` 零改动（门⓪继续读根 engines，天然维持严格窗） |
| 发布物与仓库关系 | 单一 engines，发布物=仓库窗，**失去「发布物=验证过组合」声明** | npm 包窗宽、仓库窗窄，两个 manifest 各表其意 |
| 风险 | ① 20/22/24 未验证组合进入支撑面声明，issue 面变宽；② 门⓪读根 engines（`scripts/start-gateway-verified.mjs:134`），engines 一放宽**门0 自动跟着松**，owner 自部署验证窗被静默削弱（本方案的隐藏代价，必须配合第 3 节拆分或明示接受）；③ doctor 校验与 engines 漂移 | ① 两处 engines 口径需文档写明，否则贡献者困惑「为何装包警告但 start:verified 拒启」；② npm 包打包器需维护「发布窗 ≠ 仓库窗」的注入逻辑；③ 双口径漂移无门禁守卫（可在 check:lockfile 类门补一条，列为可选项） |
| 回滚方式 | 单 commit revert engines/README/doctor 三点即可；门⓪行为随根 engines 自动还原 | npm 包侧 revert 注入点；仓库根本就未动，owner 路径零回滚面 |

### 2.2 推荐口径（待 owner 裁决）

**案 B 骨架 + 案 A 的 README 标注**，理由：

1. owner 痛点是「终端用户被挡」——npm 包窗放宽直接解决；
2. 「发布物=验证过组合」的保守姿势不丢，只是**搬家**：从 engines 元数据搬到门0（第 3 节），这正是语义拆分点；
3. 回滚面最小：仓库根与 owner 部署链完全不动。

### 2.3 node 窗取值建议

- `>=22`：22 为现行维护 LTS、24 为 Active LTS，`>=22` 同时覆盖两者且不含 20（2026-04-30 EOL，声明它等于声明一个将死窗）。
- `>=20`：仅当 owner 要照顾仍滞留 20 的用户；需在 README 标「20 于 2026-04 EOL，建议升 22/24」。
- 不建议加 `<25` 类上限：上限就是本次问题的根源，engines 上限只用于已知坏版本（如某大版本确认破坏性变更时补 `<x`）。

### 2.4 语义拆分点（两案共同的定桩）

- **放开的一层**：npm 用户拿到的 engines 元数据 —— 宽窗（`node >=22`、`npm >=10.9.0`），警告不阻断；
- **保留严格的一层**：owner 自部署的 `start:verified` 门⓪ —— 钉定验证组合 node 23.11.x（+ 仓库 npm 10.9.x）不变；
- 一句话：**engines 描述「我们支持谁」，门0 守卫「我们验证过什么」——两者本就不该是同一个表达式。**

---

## 3. 门0 语义拆分设计

### 3.1 `start:verified` 现在做什么（读实现，给行号）

`start:verified` = `node scripts/start-gateway-verified.mjs`（`package.json:83`；`start:dist` 同链 L84）。该脚本是七道门的发布启动器（头注 `:32` 总序）：

> ⓪ node 版本对账 → ① 构建 → ② 指纹 → ③ python 自测 → ④ dist 新鲜度 → ⑤ 软链族 → ⑥ src 树产物守卫 → ⑦ spawn

**门⓪（node 版本对账）实现**：

- `versionSatisfies(version, range)`：`scripts/start-gateway-verified.mjs:96-131`。零依赖 AND 比较器（只支持 `>= > = == != <= <` 空格/and 连接，不支持 OR/通配；认不出的子句按不满足处理，宁拒启不放过）。
- `readEnginesNode()`：`:134-141`。**读根 `package.json` 的 `engines.node`**，读不动/没写返回 null（门⓪按「无法对账」拒启）。
- `checkNodeVersion({ range })`：`:144-165`。null → 拒启；`process.version` 不满足 range → 拒启（fixes 提示 mise exec node@23.11.1 / 检查服务单元 NODE_BIN）；满足 → 留痕。
- 执行点：`:452-470`。失败 `process.exit(1)` 绝不起服务；成功打印 `[start:verified] node 版本对账： vX.Y.Z ✓ engines（<范围>）`（`:467-470`）。
- 存在理由（头注 `:23-25`，实证）：版本不对时构建链与后续门的绿不可信 —— **fs.rmSync 软链语义在 23 与 24 上不同，同一验证套件 24 全绿、23 红**。
- npm 版本现状：门⓪**只对账 node，不对账 npm**（脚本里无 npm 版本检查；`scripts/doctor.mjs:32` 只在 doctor 链查 npm 10.9+）。

### 3.2 关键耦合（拆分要解的结）

门⓪的验证窗**不是独立常量，而是透传根 engines.node**（`:134-141`）。这意味着第 2 节案 A 一旦放宽 engines，门0 语义自动放宽 —— owner 没拍板就被改了门。所以语义拆分的第一步是**解耦数据源**，第二步才是定义两窗各自取值。

### 3.3 拆分后两路校验差异

| | owner 自部署路径 | npm 用户路径 |
| --- | --- | --- |
| 入口 | `npm run start:verified`（或 systemd → restart.sh → 同链） | `npm i -g stratix` → `stratix start`（@stratix/service 包 bin） |
| 是否过门⓪ | **是**（`scripts/start-gateway-verified.mjs`） | **否**（npm 包不携带 start:verified 链；npm 侧 engines 只产生警告） |
| node 窗 | 严格：钉定验证组合（node 23.11.x） | 宽：engines 元数据 `>=22`（或 `>=20`），警告不阻断 |
| npm 窗 | 仓库 toolchain npm 10.9.x（packageManager 锁） | `>=10.9.0`，无上限 |
| 未验证组合 | 拒启（exit 1，附修法） | 可跑，出问题按「未验证环境」定性 |

### 3.4 门0 两案对比与推荐

| 维度 | 门0案 1：严格保留在门0（推荐） | 门0案 2：门0 也放宽只警告 |
| --- | --- | --- |
| 做法 | 门⓪数据源与根 engines 解耦：钉定范围改为**独立常量**（如 `VERIFIED_NODE_RANGE = '>=23.11.0 <24'`，头注同步）或改读 `.nvmrc`；根 engines 按第 2 节放宽后，门0 行为**逐字节不变** | 门⓪继续读 engines，但对「不满足」从 exit 1 改为告警放行（或只对大版本告警） |
| 「验证过组合」承诺 | 完整保留：owner 起的服务必在钉定版本上 | 名存实亡：非验证版本可起服务，验证结论漂移风险回归（fs.rmSync 23/24 实证即前科） |
| 变更面 | `scripts/start-gateway-verified.mjs` 一个函数的数据源（约 8 行 + 头注）+ 测试 | 同文件门⓪失败分支语义 |
| 风险 | 常量与 engines/README 三处口径需同步（可在 check 门加一致性断言，可选） | 门0 从「门」降级为「提示」，与它建立时的立门事故（4c093207 stale、版本对账门立门动机）直接冲突 |
| 回滚 | revert 单 commit | revert 单 commit |

**推荐门0案 1**。门⓪立门理由（验证结论依赖运行 node 大版本，`:23-25`）今天依然成立；放它等于把唯一守卫「验证过组合」的层也拆掉。案 1 让「放宽」只发生在 npm 元数据层，owner 拍板成本最低。

> 实施注意（非本单范围）：versionSatisfies 若维持零依赖实现，`>=23.11.0 <24` 这类 AND 表达式已支持，无需引 semver（`:90-93` 注释已声明取舍）。

---

## 4. boolean 警告消除路径（设计级）

### 4.1 目标

`npm i -g stratix` 的安装闭包里不再出现 `global-agent → boolean`（顺带不再出现 electron 的安装期工具树 got/extract-zip/sumchecker 等），弃用警告随之消失。

### 4.2 三方案

**方案 Ⅰ：electron 相关依赖挪出 npm 包运行时闭包（推荐）**

- 现状：`npm-public-package.md:60` 记载 electron 被显式注入 dependencies（理由：`scripts/dev.mjs` 有 `require('electron')` 探测）。但 **`stratix start`（服务端）运行时不 require('electron')**——那个探测是 dev 启动器逻辑，属于桌面壳面。
- 做法（设计口径）：npm 发布物中 electron 从 dependencies 摘除，改为 `optionalDependencies`（或纯 peerDependenciesMeta optional 声明）。桌面用户走 electron:dev/dev 链在自己 checkout 里装（仓库 devDependencies 已有 electron ^33.4.11），`npm i -g stratix` 的纯服务端用户不再拉 electron→@electron/get→global-agent→boolean 全树。
- 效果预估：安装闭包从 177 包显著缩表（electron 树含 @electron/get/got/fs-extra/extract-zip/global-agent/roarr/boolean 等约 30+ 节点，实测清单见 §4.4 对照）；boolean 警告**根除**而非掩盖。
- 风险：① `scripts/dev.mjs` 的 `require('electron')` 探测在全局包场景会 miss —— 需在该链路给「electron 缺失 → 提示走桌面安装路径」的降级（设计级标注，实施单处理）；② optionalDependencies 仍会被 npm 安装（只是失败不阻断）——**要彻底不装必须摘出 dependencies**，optional 只是半步（下表对照）。

**方案 Ⅱ：降为 optionalDependencies（半步，不推荐单用）**

- npm 对 optionalDependencies 仍执行安装，仅失败免阻断 ⇒ boolean 照常落盘、警告照旧。唯一收益是 exotic 平台装不上 electron 时 npm i -g 不红。**必须与方案 Ⅰ 的「摘出」组合才有意义**，单独采用 = 无效改动。

**方案 Ⅲ：单独拉取 / overrides（不推荐）**

- `overrides` 砍 global-agent：动 electron 的内部依赖声明，发布物与 electron 上游声明漂移，升级 electron 时冲突面不可控；
- 「用户单独拉取 electron」：`npm i -g stratix && npm i -g electron` 体验割裂，且 electron 全局安装无意义（它是项目本地依赖语义）。

### 4.3 依赖树前后对照（口径示意）

```
前（npm i -g stratix，added 177，节选）          后（方案 Ⅰ）
stratix                                          stratix
├─ express / langchain / mcp-sdk / zod …（14 闭包推导，不变）
├─ ws（fromDevDependency 注入，不变）
└─ electron 33.4.11                ← 摘除        （无此子树）
   ├─ @electron/get 2.0.3
   │  ├─ got/cacheable-request/fs-extra/semver …
   │  └─ devDeps: global-agent 3.0.0
   │     ├─ boolean 3.2.0         ← deprecation 警告源
   │     └─ roarr → boolean（二次）
   └─ extract-zip / sumchecker / progress …
```

发布依赖面口径一句话：**npm 包 dependencies = 服务端运行时闭包（14 闭包推导 + ws）**；electron 是桌面壳依赖，归 checkout 的 devDependencies，不进全局包。此口径正是 G1 缺口在发布面的收口。

### 4.4 与 mission_1797693408981_87（体积优化）的接口点

- 该单做 **files 精简**（tarball 内容面）；本设计只声明**依赖面口径**（dependencies 里有什么）。两者正交但同向：files 精简减 tarball 体积，依赖摘除减安装闭包与 boolean 警告。
- 接口约定：该单不改 dependencies；本设计不改 files。若该单的 files 白名单触及 `dist/electron/` 面，以「electron 依赖摘除」为前置输入重排（依赖摘除后 electron 产物面是否还进 files，属该单+实施单联席裁决项，已在裁决单列点）。
- 顺序建议：依赖面摘除（本设计落地）先行，files 精简在其后，避免同一 tarball 两次大改。

---

## 5. node 22/24 启动兼容性预判

读 `package.json` 依赖后的**实际 native / 平台敏感依赖清单**：

| 依赖 | 版本 | 性质 | 22/24 风险点 | 需真机验证项 |
| --- | --- | --- | --- | --- |
| better-sqlite3 | 12.9.0（devDependencies，运行时经 `src/app/services/persistence/*` 与 `cli-transport/native-preflight.ts` 使用） | native（NODE_MODULE_VERSION ABI 绑定） | node 22=ABI 127、24=ABI 137；v12 线声称覆盖新 ABI，prebuild-install 拉不到预编译时回退 node-gyp 源码编译（Windows 需 VS Build Tools + Python） | 22/24 真机 `npm i` 观察 prebuild 命中；Windows 无工具链机器的失败路径；native-preflight 的降级提示是否覆盖 ABI miss |
| prebuild-install 7.1.3 + node-abi 3.89.0 | （better-sqlite3 的依赖） | 安装期 | node-abi 版本旧于 runtime 时新 ABI 映射失败 → 全量源码编译 | `npx node-abi` 对 22/24 的映射输出 |
| node-gyp 12.4.0 | devDependencies | 编译期 | 需 Python3 + 编译链；node 24 头文件兼容已知良好 | Windows 真机源码编译演练（最坏路径） |
| esbuild 0.28.2（+ @esbuild/* 平台二进制 24 个） | dependencies/dev | 平台二进制（非 ABI，纯可执行） | 按 platform/arch 择包，与 node 版本无关；22/24 无已知风险 | 无（低风险） |
| tsx 内嵌 esbuild 0.27.7 | dev | 同上 | 同上 | 无 |
| fsevents 2.3.3 | optional（mac） | native（mac 专属） | 只影响 macOS；22/24 ABI 变化会触发重编，optional 失败不阻断 | macOS 真机（owner 是 Windows，可缓） |
| sql.js | dependencies | WASM（网关存储驱动，`src/stratix-gateway/service/storage.ts:973`） | 纯 wasm，node 版本无关 | 无 |
| express/langchain/mcp-sdk/zod 等 | dependencies | 纯 JS | node 24 `require(esm)` 默认开启、V8 13.6 变更面；纯 JS 栈风险集中在 engines 误标引擎特性的包（现无） | 22/24 真机冒烟 `stratix doctor` + `/health` |
| 仓库自身行为 | — | 脚本 | **fs.rmSync 软链语义 23≠24（仓库实证：同一验证套件 24 全绿 23 红，`start-gateway-verified.mjs` 头注 `:23-25`）**——24 上起服务/门禁行为的回归必须真机过 | 24 真机跑 `start:verified` 七门 + npm 11 装包冒烟 |

预判结论：**标准 TS/express 栈在 22/24 无结构性阻塞**；风险集中在 better-sqlite3 的 ABI 命中与 Windows 编译回退路径，全部收敛为上表「需真机验证项」，应由实施单在 owner 真机走一轮（装包 → doctor → start → /health → sqlite 读写）后，才把 22/24 写进支撑面声明。

---

## 6. owner 裁决单

每点一行（问题 / 两案 / 推荐 / 影响面），逐条勾选即可开工：

| # | 问题 | 案 1 | 案 2 | 推荐 | 影响面 |
| --- | --- | --- | --- | --- | --- |
| D1 | npm 包 engines.node 放宽到哪 | `>=20`（含将 EOL 的 20） | `>=22`（22 维护 LTS + 24 Active LTS） | **案 2** | npm 包 manifest + README 版本段 |
| D2 | npm 窗上限 | 保持 `<11` | 放开为 `>=10.9.0` 无上限 | **案 2**（npm 11 已成默认，上限持续误伤） | 同 D1 |
| D3 | 仓库根 engines 是否动 | 同步放宽（单一口径） | **不动**（保留 `>=23.11.0 <24` 为开发验证窗） | **案 2** | 根 package.json / README / doctor.mjs |
| D4 | 门⓪数据源 | 解耦为独立常量（或读 .nvmrc），行为不变 | 门⓪继续透传 engines（若 D3 选案 1 则门0 被动放宽） | **案 1**（配合 D3=案 2 必选） | scripts/start-gateway-verified.mjs 约 8 行 + 头注 |
| D5 | 门⓪失败语义 | 维持拒启（exit 1） | 降级为警告放行 | **案 1**（fs.rmSync 23/24 实证在前，降级=放弃验证承诺） | owner 自部署路径 |
| D6 | doctor 版本硬校验口径 | 与 npm 包宽窗对齐 | 保持 23.11+ 开发窗（doctor 是开发者工具） | **案 2** | scripts/doctor.mjs:26,32 |
| D7 | electron 依赖摘除 | 摘出 npm 包 dependencies（dev 链照装，桌面用户无感） | 降为 optionalDependencies（仍会装，警告不消） | **案 1**（optional 是半步，boolean 警告不消） | npm 发布物 + dev.mjs require 探测降级提示 |
| D8 | 23.11 标注位置 | 仅 README | README + npm 包 description | **案 2** | README.md:189 / manifest description |
| D9 | electron 产物面是否随依赖摘除移出发布 files | 移出（配合 mission_…87 精简） | 保留（桌面单文件分发另议） | **待 mission_…87 联席** | files 白名单 / 打包器 |
| D10 | 真机验证窗（第 5 节清单） | 22/24 各一轮全链冒烟后写入支撑面 | 先放宽后补验证 | **案 1**（先验证后声明） | owner Windows 真机 |

---

*设计稿完。实施单待 owner 对 D1–D10 勾选后另行派单；本单未改任何代码/配置/package.json。*
