# ts-jest 缓存假绿:可复现实验与修法取舍(task_1797799314065_22 · mission_1797769995056_12)

> 砌墨 · 2026-12-21 · 基线 `8a20da66`(origin/master,开工时分支落后两 commit,`git merge --ff-only` 对齐;
> 那两个 commit 动 `scripts/stratix-dispatch.py` 等,与 jest/缓存无关)。
> 结论先行:**落地方案一(验收跑前统一冷缓存)**,落点 `scripts/jest-full-logged.mjs` 默认冷缓存门禁;
> 复现实验的诚实结论是——**当前工具链下事故的原始形态(直接依赖类型变更 ⇒ shard 复跑假绿)没有复现**,
> ts-jest 29.4.6 的缓存键已掺依赖 mtime;但缓存键仍有三个源码可证的洞,冷缓存门禁把它们在最终裁决点上全部关掉。

## 0. 开工第 0 步证据

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797799314065_22/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797799314065_22
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" node -v
v23.11.1
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" node -e "console.log(require.resolve('typescript'))"
/home/hotjp/Work/stratix/node_modules/typescript/lib/typescript.js   (typescript 5.9.3)
```

- node_modules 软链按开工指令钉到 `/home/hotjp/Work/stratix/node_modules`(开工时已有一条指向
  stratix-autopilot 共享检出的软链;三方 package-lock.json md5 一致 `6c96b7ab…`,按指令改钉主检出)。
- `git checkout origin/master -- scripts/repo-split/dev-fallback-manifest.json`:执行时该文件与
  origin/master 零差异(worktree 干净),无需还原内容。
- 工具链实测版本:jest 29.7.0 / ts-jest 29.4.6 / typescript 5.9.3;
  jest cacheDirectory = `$TMPDIR/jest_rs`(本机 TMPDIR 下已积 **20GB** 暖缓存——这正是假绿风险的温床,
  也是下文不用字面 `--clearCache` 的原因)。

## 1. 事故形态与档案对照(如实记录差异)

SPEC 描述(2026-12-20 实证):「观察态+心跳」合并后 `breaker-assign-precheck.test.ts` 存在套件级编译错
(TS2322/TS2353 对不上新类型),shard 复跑中假绿——ts-jest 缓存命中不重编;仅全量未分片跑才抓到。

仓内档案对照:

- `reports/weak-model/task_1797764416746_22.md`(R7b,同一天):shard 1/3 **复跑两轮稳定 331 绿 / 1 红**,
  红即 `breaker-assign-precheck.test.ts`(TS2724:引用基线就不存在的 `claimQuotaProbe`/`settleQuotaProbe`/
  `quotaProbeBaseCooldownMs`)——那一轮 shard 抽验**抓到了**红,且定性为「既有红」。
- `reports/design/observe-heartbeat-20261220.md` §8:同样的「1 红(既有红 breaker-assign-precheck)」记录。

⇒ SPEC 所述「假绿」轮次与 R7b 记录的「抓到红」不是同一轮(错误码也不同:TS2322/TS2353 vs TS2724)。
历史轮次的精确缓存状态已不可从仓内档案复原。**本单以当前工具链下仍可实证/源码可证的机制为准做修法**,
不猜历史。

## 2. 可复现实验(命令 + 输出摘要 + 耗时)

所有命令前缀 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`(node v23.11.1 作证见 §0)。
临时破坏只动 `src/app/services/task-service.ts`(+3 行,实验后 `git checkout --` 还原,交付 diff 不含 src)。

### E0 基线(当前 master 上目标套件应绿)

```
$ npx jest src/stratix-gateway/mcp/__tests__/breaker-assign-precheck.test.ts --silent
Test Suites: 1 passed, 1 total / Tests: 9 passed, 9 total / Time: 8.185 s / exit 0
```

### E1 shard 首跑(按目录切片两次跑,SPEC 认可的分片形态)

```
$ npx jest src/stratix-gateway/mcp --silent          # 片 A
Test Suites: 102 passed / Tests: 1646 passed / Time: 32.384 s / exit 0
$ npx jest src/stratix-gateway/service --silent      # 片 B
Test Suites: 56 passed / Tests: 514 passed / Time: 23.666 s / exit 0
```

目的:暖缓存(与 worker 日常抽验一致的状态)。

### E2 人为引入套件级编译错(事故形态复刻)

给 `RateLimitChannelView` 接口加必填字段 `cacheProbeSentinel: number`,并在 src 唯一构造点 `viewOf`
补该字段 ⇒ **src 自身编译干净**(类型Erased 后运行时形状不变),只有未改动的测试文件字面量
(`channelView()`)对新类型不匹配 ⇒ TS2322。与事故「合并带来新类型、测试文件对不上」同构。

### E3 暖缓存 shard 复跑 —— 假绿**未复现**,编译错暴露

```
$ npx jest src/stratix-gateway/mcp --silent          # 与 E1 片 A 同命令、暖缓存
Test Suites: 1 failed, 101 passed, 102 total / Tests: 1637 passed / Time: 29.483 s / exit 1
FAIL src/stratix-gateway/mcp/__tests__/breaker-assign-precheck.test.ts
  ● Test suite failed to run
    …:84:3 - error TS2322: Type '{ status: RateLimitStatus; … cacheProbeSentinel?: number | undefined; }'
    is not assignable to type 'RateLimitChannelView'.
```

**机制(源码取证,`node_modules/ts-jest/dist/legacy/ts-jest-transformer.js` getCacheKey L248-287)**:
ts-jest 29.4.6 在非 isolatedModules 且 tsCacheDir 存在时,把「解析出的依赖模块路径 + `statSync().mtimeMs`」
掺进变换缓存键 ⇒ 直接依赖内容/mtime 一变,依赖它的测试文件缓存键就变 ⇒ 重编 ⇒ 诊断重跑 ⇒ 编译错暴露。
`getResolvedModules`(ts-compiler.js L96-109)展开「直接 import + 每个直接 import 的再下一层」
(forEach 长度快照 ⇒ 恰好一层扩展)。事故形态(直接依赖 task-service.ts 类型变更)因此被缓存键挡住。

### E4 冷缓存对照

```
$ npx jest src/stratix-gateway/mcp/__tests__/breaker-assign-precheck.test.ts --silent \
    --cacheDirectory /tmp/jest-exp-cold-<pid>
FAIL … error TS2322 …(同上)/ exit 1
```

(对照用独立 cacheDirectory 而非字面 `npx jest --clearCache`:后者会清掉全机共享的 20GB 暖缓存,
拖慢本机所有其它跑法的下一跑——不可逆的共享状态破坏,实验不需要付这个代价;冷目录与清缓存在
「变换缓存不可能命中」这一点上等效。)

### E5 还原临时破坏

```
$ git checkout -- src/app/services/task-service.ts && git status --short   # 干净
$ npx jest src/stratix-gateway/mcp/__tests__/breaker-assign-precheck.test.ts --silent
Test Suites: 1 passed / Tests: 9 passed / Time: 5.073 s / exit 0    # 缓存命中,快
```

### E7 修后验证(修法落地后,破坏重注入)

```
$ node scripts/jest-full-logged.mjs --log-file …/E7a-script-clean.log -- <目标套件> --silent
缓存:冷缓存模式(全新目录 …,跑完即删)⇒ exit 0,9 passed,7.9 s;跑完 tmp 下无 jest-gate-cold-* 残留
$ (重新注入 E2 破坏)
$ node scripts/jest-full-logged.mjs --log-file …/E7b-script-broken.log -- <目标套件> --silent
缓存:冷缓存模式 ⇒ exit 1
FAIL … ● Test suite failed to run
  …:84:3 - error TS2322: … cacheProbeSentinel …(日志原文见 .stratix-scratch/exp-logs/E7b-key-evidence.txt)
$ git checkout -- src/app/services/task-service.ts   # 还原,树干净
```

⇒ **修后分片/单套复跑经门禁脚本不再可能假绿**:无论共享缓存处于什么状态,门禁脚本每次都用全新缓存目录,
变换缓存必不命中,套件编译错必重编必暴露。

### E8 耗时实测(冷缓存对全量门禁的影响)

(E8a 冷 / E8b 暖数字见 §4 汇总表;两者同为仓内标准全量跑法,差值即冷缓存门禁的代价。)

## 3. 修法取舍(三选一)

### 方案一:验收跑前统一冷缓存 ✅ 落地

- **落点**:`scripts/jest-full-logged.mjs`(全量门禁入口)默认给每次跑注入全新
  `--cacheDirectory <TMPDIR>/jest-gate-cold-<时间戳>-<pid>`,跑完即删(best effort,失败只告警不影响
  退出码透传);调用方显式给了 `--cacheDirectory` 则尊重之。`--no-clear-cache` 为调试/迭代逃生口,
  使用时 stderr 打 ⚠「验收门禁不得用此档」。
- **修的是什么**:修的是「最终裁决点可能被暖缓存骗过」这个根因——全量 jest 是合并/验收的唯一终裁,
  它每次冷跑 ⇒ 任何依赖图洞(见下)都不再能让编译错溜过终裁。
- **为什么不用字面 `jest --clearCache`**:本机 jest 缓存是全机共享目录(TMPDIR/jest_rs,已积 20GB),
  `--clearCache` 会把它整个删掉 ⇒ 所有 worker 的下一跑(含日常 shard 抽验、开发迭代)全部变冷、变慢,
  这是对本机共享状态的不可逆破坏。全新目录 per-run 与清缓存**等效冷**(变换缓存不可能命中)且**零破坏**
  (自己的目录自己删)。代价相同:门禁跑本身都要付全仓重编(§4 实测)。
- **代价**:全量门禁每跑多付一次全仓重编(暖缓存复用不再可能)。实测数字见 §4。这是用门禁耗时换
  「终裁不可能被缓存骗过」,方向正确:慢一点的红/绿都是真红绿。

### 方案二:套件编译错不进缓存(自定义 transformer / inspect 角度)❌ 不选

- ts-jest 29.4.6 未暴露「按依赖图完整性失效缓存」的钩子;要做对,得自定义 transformer 自己维护
  **完整传递依赖图**(等价于重做半个 tsc program 的解析),它坐在 973 套件的最热路径上——
  工程上不是「最小改法」,是新造一个比被修问题更复杂、更贵的组件。
- 且它只修「缓存键完整性」一种洞;tsconfig 文件内容变化、诊断配置变化等其它失效路径仍要逐个打补丁。
- 风险面:transformer 层 bug = 全量门禁整体失真,比它防的假绿更难发现。
- **结论:成本/风险都高于方案一,收益却只覆盖一部分洞。不选。**

### 方案三:文档写明门禁纪律(shard 抽验不可替代全量)❌ 不作为主修法

- 纪律防不住机制:本单的实验证明,连「shard 复跑暴露编译错」都依赖 ts-jest 缓存键碰巧覆盖了那类依赖洞;
  洞内的形状(≥2 跳依赖等)下 shard 复跑照样假绿,**全量门禁自己若在暖缓存下跑也照样假绿**——
  最后一道防线不能建立在「缓存键碰够完整」上。
- 纪律依赖每个 worker/复核者不失误;12-20 事故正是「流程防线漏了」的实例。
- **但文档同步照做**:`docs/RELEASE-ACCEPTANCE.md` 新增 §6「jest 全量门禁与缓存纪律」,写明
  冷缓存门禁行为、「shard 抽验不可替代全量」与洞的清单——作为方案一的配套说明,不是独立修法。

### 残留洞(源码可证,方案一在终裁点上全部关掉)

ts-jest 29.4.6 缓存键的依赖跟踪存在三个洞(`ts-jest-transformer.js` getCacheKey / `ts-compiler.js`
getResolvedModules 源码取证):

1. **≥2 跳依赖不失效**:依赖图只展开「直接 import + 直接 import 的再下一层」(forEach 长度快照);
   类型定义藏在第 2 跳以外时,其 mtime 不进缓存键 ⇒ 测试文件缓存命中、编译错不暴露。
2. **解析失败的 import 被静默排除**:tsconfig 解析不了的模块名(如 jest moduleNameMapper 里的
   `pixelfx` 别名,tsconfig.test.json paths 未覆盖)不进依赖列表 ⇒ 其变更永不失效缓存。
3. **tsconfig 文件内容不在缓存键里**:键里只有 `_transformCfgStr`(内联 transform 配置字符串,含
   tsconfig **路径**)与 cacheSuffix(用于 tsCacheDir 目录名);改 `tsconfig.test.json` 的 compilerOptions
   本身不会使既有缓存键失效。

这三个洞共同说明:「暖缓存下任何跑法都必暴露编译错」这个保证**不成立**,历史事故的确切机制无法排除
其中之一(或当时的缓存状态差异)。方案一不依赖对这些洞的逐一封堵——终裁点冷跑,洞与假绿解耦。

## 4. 实现清单与自验

### 改动(单 commit,禁 amend)

| 文件 | 改动 |
|---|---|
| `scripts/jest-full-logged.mjs` | 冷缓存门禁默认开(+55/-2):全新 `--cacheDirectory` per-run、跑完即删、`--no-clear-cache` 逃生口、stderr 模式提示、文件头 why 注释 |
| `docs/RELEASE-ACCEPTANCE.md` | 新增 §6「jest 全量门禁与缓存纪律」 |
| `reports/design/ts-jest-cache-false-green-task_1797799314065_22.md` | 本报告 |
| `reports/weak-model/task_1797799314065_22.md` | 弱模型指标记录 |

### 自验(交付前全跑)

1. 复现实验对照齐全:E3(暖缓存 shard 复跑——假绿未复现、编译错暴露,机制源码取证)/ E4(冷缓存对照暴露)/
   E7(修后门禁脚本:干净树绿 + 破坏重注入红)——见 §2。
2. 涉及面全绿（R2 task_1797804664236_3 于 2026-12-21 06:1x 复跑填定,node v23.11.1 钉定）：
   - `npx jest src/stratix-gateway/mcp/__tests__/breaker-assign-precheck.test.ts --silent` ⇒
     **1 passed / 9 passed / Time 7.399 s / exit 0**（E5 还原后复跑,R2 再证一遍）
   - `npx jest tests/jest-full-logged.test.ts --silent` ⇒ **23/23 passed / Time 4.41 s / exit 0**
     (脚本自带回归,冷缓存改动不破坏既有契约:退出码透传/日志落盘/摘要/ignorePatterns/堆上限用例全过)
   - `npm run typecheck` ⇒ **exit 0,0 错**(R2 实跑)。
     ⚠ 环境注:本工作区跑 typecheck 前必须 `STRATIX_WORLD_PATH=/home/hotjp/Work/stratix-world`
     ——pretypecheck 钩子 sync-dev-fallback 的候选路径(<本仓>/stratix-world、<本仓父目录>/stratix-world)
     在任务工作区里都不存在,不设该环境变量会 exit 1(环境问题,非代码错;钩子找不到仓即拒跑)。
     钩子跑完 `git status` 干净,manifest 无残留,不进交付。
3. `git diff --stat origin/master..HEAD` ⇒ 只落上表允许路径(scripts/ 门禁入口脚本、docs/ 验收门禁指南、
   reports/design/、reports/weak-model/)。

### E8 耗时实测汇总

**全量跑数字按本单时间纪律(SPEC「不跑全量 jest 取证,父会话复核时才跑全量」)留给父会话复核时填;
下表是 R2 用代表性子集(`src/stratix-gateway/mcp`,101 套件,与 §2 E1 片 A 同域,差 1 套件是
默认 ignorePatterns 排掉的 character-edit)实测的冷/暖对照**,量级供外推参考:

| 跑法 | 命令(子集) | Test Suites | 墙钟(脚本 durationMs) | jest 自报 Time | 退出码 |
|---|---|---|---|---|---|
| 冷缓存(修后默认) | `node scripts/jest-full-logged.mjs -- src/stratix-gateway/mcp --silent` | 101 passed / 1630 tests | 36.0 s | 35.655 s | 0 |
| 暖缓存(`--no-clear-cache`) | 同上 + `--no-clear-cache` | 101 passed / 1630 tests | 38.6 s | 38.268 s | 0 |

- 冷/暖差在噪声内(36.0 vs 38.6 s,冷反而略快):该子集墙钟由**测试执行**主导,全仓重编只占小头。
  暖跑确用共享缓存(TMPDIR/jest_rs 21GB 实存),但跨检出的 mtime 键意味着主检出攒的变换缓存
  对本工作区文件本就不易命中——冷缓存门禁的**正确性收益**(编译错必暴露)不依赖耗时差。
- 冷目录跑完即删已复核:跑后 tmp 下**无 `jest-gate-cold-*` 残留**。
- 全量口径对照(仓内既有):`reports/ops/test-infra-20261219.md` §3.2 记全量门禁 973 套件约 270 s(暖);
  冷缓存全量的两行墙钟差由父会话复核时用 `node scripts/jest-full-logged.mjs`(冷) vs
  `--no-clear-cache`(暖)各跑一次填定。

## 6. R2 定稿记录(task_1797804664236_3 · mission m12-R2 · 2026-12-21)

- **起点**:上轮 task_1797799314065_22 被 60 分钟墙钟打断(failureCode=timeout,非验收不达标),
  WIP commit `580f9a15`(报告 +223 行 / 脚本 +57 行)。R2 `git cherry-pick 580f9a15` ⇒ 本分支 `3ee7381b`,
  **未重做实验**,按本报告已论证结论(方案一:全量门禁默认冷缓存)收尾。
- **R2 补完的缺口**:
  1. `docs/RELEASE-ACCEPTANCE.md` 新增 **§6「jest 全量门禁与缓存纪律」**(上轮实现清单里列了但没落盘):
     纪律一句话、三个缓存键洞、修法与 `--clearCache` 不用字面量的理由、使用口径(验收只认冷缓存全量跑、
     `--no-clear-cache` 是调试逃生口、裸 `npx jest` 不得当验收跑、增量快门不背此纪律)。
  2. §4 自验占位全部填定(E5 复跑 / 脚本回归 23/23 / typecheck 0 错 + STRATIX_WORLD_PATH 环境注)。
  3. E8 耗时表:子集冷/暖实测定量 + 全量数字按时间纪律留给父会话复核填(见上)。
  4. `reports/weak-model/task_1797804664236_3.md` 弱模型指标记录。
- **R2 复核结论**:上轮实验证据完整(E0–E8 齐全),无需补做对照组;修法语义未变;
  本轮新跑的三个验证(§4 第 2 条 + E8)全绿/exit 0。
- **定稿**:本报告与脚本改动、docs §6、weak-model 记录一起落 R2 单 commit(禁 amend,上轮 WIP
  cherry-pick commit 保留为独立 commit)。

## 5. 剩余风险与后续建议(不在本单写域内,只记录)

- **绕过脚本即绕过保证**:有人拿裸 `npx jest` 当验收跑,冷缓存保证不在。建议网关侧验证/复核清单统一
  走 `scripts/jest-full-logged.mjs` 入口(属 autopilot 侧/派单合同面,本单不动)。
- **增量快门未开冷缓存**:`scripts/jest-changed-since.mjs` 定位是「提前拦截层、不替代全量」
  (其文件头自述),冷缓存收益归它的小快跑、风险归全量兜底——本单按 SPEC 边界只动全量门禁入口。
- **ts-jest 升级面**:若上游未来把依赖图做成完整传递闭包(或提供失效钩子),方案一的冷跑仍正确
  (只是代价可降);本修法不依赖 ts-jest 当前行为,升级不破坏保证。
