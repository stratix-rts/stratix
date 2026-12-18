# 启动链去壳取证报告：gateway 服务切 node dist（task_1797549487579_12）

> 2026-12-18 · 试锋（dsh）· 依据 rss-composition-2026-12-18.md §2.5 P1（tsx→dist 去壳省 ~97 MiB RSS / ~40 MiB PSS）
> 基线对照：`reports/perf/baseline-2026-12-18.md`（M1，tsx 直跑 src 旧链）

## 0. 现场证据

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797549487579_12/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797549487579_12
$ git log -1 --oneline
4d8311bf Merge pull request #205 ...
$ git status --short
 M package.json
 M scripts/start-gateway-verified.mjs
?? reports/perf/raw/start-chain-dist/
?? scripts/__tests__/start-gateway-verified.test.mjs
```

（`.tmp-run-data/` 临时 dataDir 已清；dist/ 与 packages/task-engine/dist 为 gitignore 构建产物，不入库。）

## 1. 改动内容

| 文件 | 改动 |
| --- | --- |
| `scripts/start-gateway-verified.mjs` | 门④ spawn 目标 `[tsxCli, 'src/stratix-gateway/index.ts']` → `spawn(process.execPath, [dist/stratix-gateway/index.js, ...passThrough])`；门②通过后新增 gateway dist 入口在位检查（缺失 ⇒ 报错 + exit 1）；三道门语义与 `--gates-only` 语义不变 |
| `package.json` | scripts 新增 `"start:dist": "npm run start:verified"`（别名入口；`start` 原本已是 `node dist/stratix-gateway/index.js`，未动） |
| `scripts/__tests__/start-gateway-verified.test.mjs` | 新增守卫测试（4 用例，node:test；详见 §5） |

## 2. 验收 1：实跑取证（临时端口 7731/7732，独立 dataDir，未触碰 7724/7725 生产实例）

实跑命令：`STRATIX_DATA_DIR=$PWD/.tmp-run-data PORT=7731 WS_PORT=7732 npm run start:verified`

```
$ curl http://127.0.0.1:7731/api/health
{"status":"ok","booted":true,"version":"0.1.0","commit":"4d8311bf4d0b2ffd14d7fdefd44e58c85e66cd9c","timestamp":1797550475763}
```

启动日志门序原文（`raw/start-chain-dist/real-run.stdout.log`）：

```
[start:verified] ① 构建 task-engine：npm run build:task-engine
[task-engine dist] 清单已写入 ... fingerprint=aec64f6301626c5c9ee90c3ef1438ad3e96628c56373ff25e1d026dc7173d523 files=21
[start:verified] ② dist stale 检查：.../write-dist-manifest.mjs --check
[task-engine dist] status=fresh fresh=true source=aec64f63... dist=aec64f63...
[start:verified] ③ python 自测：.../scripts/check-python-selftests.mjs
[python-selftest] 判定：绿（放行）
[start:verified] 构建指纹核实 + python 自测通过，启动 gateway…
[start:verified] gateway dist 入口在位：.../dist/stratix-gateway/index.js
Starting Gateway in standalone mode...
```

### 进程树取证（同一 PID namespace 内 `pstree -p -s` + `ps --forest`）

```
npm run start:v(6)-+-node-MainThread(25)-+-node-MainThread(2103)-+-{node-MainThread}...
      \_ npm run start:verified          \_ node scripts/start-gateway-verified.mjs
                                         \_ /home/hotjp/.local/share/mise/installs/node/26.14.0/bin/node .../dist/stratix-gateway/index.js
```

**链上无 tsx、无 esbuild service**（`ps-filtered.txt` 全文 grep 佐证；旧链此处是 `tsx src/stratix-gateway/index.ts` + esbuild service 两个常驻进程）。启动期 agent-detector 探测 CLI 版本的瞬时子进程（kimi-code --version）已自行退出，非常驻、不入账。

信号透传：`kill -TERM` 包装器 → `chain_exit=0`，3s 后 7731/7732 端口全部释放（`ss-after-kill.txt`）。

## 3. 验收 2：RSS 采样（proc-sample.sh，baseline 同款只读采样器）

```
label	pid	ppid	comm	rss_kb	pss_kb	rss_anon_kb	rss_file_kb	threads	cpu_pct
dist-run	6	2	npm	74600	35219	20360	54240	11	0.0
dist-run	25	6	node-MainThread	59464	26586	16384	43080	7	0.0
dist-run	2103	25	node-MainThread	186592	144103	127112	59480	11	0.8
```

## 4. 验收 4：启动耗时与内存对比（vs M1 口径）

**耗时**（t0=npm 启动 → t1=7731 监听，`t0-ms.txt`/`t1-ms.txt`）：

- 全链到端口可服务：**35.3 s**。分解：三道门禁 ~34.5 s（同口径负路径「入口缺失」跑满门禁后落在入口检查耗时 35 s 可倒推；其中门③ python 自测占大头），**spawn node dist → 端口监听 ≲ 1 s**，health 即时 200（booted:true）。
- 旧链门禁相同（三道门原样保留），差量只在门④：tsx 现场编译 TS 移除后，spawn 到监听进入亚秒级。

**内存**（kB）：

| 口径 | M1 旧链（tsx 直跑 src） | 本实测（node dist） | 差值 |
| --- | --- | --- | --- |
| gateway 服务进程 RSS | 347,296 | 186,592 | **−157 MiB（−46%）** |
| gateway 服务进程 RssAnon | 286,924 | 127,112 | **−156 MiB** |
| gateway 服务进程 PSS | 304,552 | 144,103 | −157 MiB |
| 壳层常驻（tsx 52,246 + esbuild 16,160） | 66.8 MiB RSS / ~40 MiB PSS | **0（两层进程不存在）** | −66.8 MiB |
| 链合计 RSS | 五进程 ~505 MiB | 三进程 313 MiB | **−192 MiB（−38%）** |

结论：§2.5 P1 预估的 ~97 MiB 壳层收益**兑现且超出**——gateway 进程本体也因加载编译产物（而非 tsx 内存中转译+执行）再省 ~157 MiB。新链三进程 RSS 合计 320,656 kB ≈ 313 MiB。

## 5. 验收 5：守卫测试

`scripts/__tests__/start-gateway-verified.test.mjs`（node:test，仓库既有 .mjs 测试惯例）4 用例：

1. 源码静态断言：spawn 的是 `process.execPath + dist/stratix-gateway/index.js`，代码不接 tsx / esbuild（剥注释后断言）；
2. 沙箱实跑正对照：门禁替身全绿时，被执行子进程就是 dist 入口（探针标记 `spawn-target-probe`）；
3. **指纹不符拒启**：把仓库真实 `write-dist-manifest.mjs` 复制进沙箱，先写 fresh 清单跑通正对照，再篡改指纹一字节 ⇒ 启动器非零退出、探针未执行、报错点名「② dist stale 检查 失败」；
4. dist 入口缺失拒启：非零退出 + 报错含 `build:backend` 指引。

验收口径命令留痕（`raw/start-chain-dist/guard-tests.txt`）：

```
$ npx jest --ci --passWithNoTests scripts/__tests__
No tests found, exiting with code 0
（root jest.config.js testMatch 仅 **/*.test.ts 且 roots 不含 scripts ⇒ 无匹配即绿，exit 0）
$ node --test scripts/__tests__/start-gateway-verified.test.mjs
ℹ tests 4  ℹ pass 4  ℹ fail 0  ℹ skipped 0   （exit 0）
```

## 6. 验收 3：指纹破坏 → 拒启 → 还原（完整事实链）

**关键发现（自愈语义）**：启动器门① 永远先 `build:task-engine`，构建末步会重写 fresh 清单 ⇒ 对完整链做「篡改清单再启动」会被门①自愈后照常启动（实测：篡改 first byte `aec64f63→1ec64f63`，`negative-run.stdout.log` 出现 Starting Gateway）。这是启动器的**设计行为**（头注释：构建与 stale 检查硬编码进启动序列，防「新 commit + 旧 dist」）。拒启语义的真实承担者有两个，均取证如下：

1. **门② 单独对账**（防构建链漂移的那道门）——篡改清单一字节后直跑门②原命令：
   ```
   $ node packages/task-engine/scripts/write-dist-manifest.mjs --check   （exit 1）
   [task-engine dist] status=stale fresh=false source=aec64f63... dist=1ec64f63...
   [task-engine dist] dist 指纹 1ec64f63... 与源码指纹 aec64f63... 不一致：旧 dist + 新 src，必须重新构建后才能发布
   还原一字节后复跑：status=fresh fresh=true（exit 0）
   ```
2. **守卫测试用例 3**（沙箱内模拟启动器面对 stale 清单）：真实指纹门实现 + 篡改清单 ⇒ 启动器非零退出且服务进程未 spawn（§5）。

**本任务新增门的负路径**（真实全链可复现）：移走 `dist/stratix-gateway/index.js` 后跑完整启动链 ⇒ 三道门全绿后入口检查拒启：

```
$ node scripts/start-gateway-verified.mjs   （exit 1）
[start:verified] gateway dist 入口缺失（.../dist/stratix-gateway/index.js）：task-engine 的指纹门
只对账 task-engine 自己的 dist，gateway 的 dist 缺入口不归它管；先 npm run build:backend 生成 dist 再启动，中止。
还原文件后：入口在位（89658 字节）、清单 fresh=true。
```

篡改的清单字节已还原并复核 fresh（`MANIFEST-STILL-FRESH`）；`--gates-only` 语义复核不变（免 spawn，门照跑）。

## 7. 证据文件索引（reports/perf/raw/start-chain-dist/）

| 文件 | 内容 |
| --- | --- |
| `real-run.stdout.log` / `real-run.stderr.log` | 正路径实跑全量日志 |
| `ss-listen.txt` / `health.json` | 7731/7732 监听 + health 200 原文 |
| `pstree.txt` / `ps-forest-full.txt` / `ps-filtered.txt` | 进程树取证（无 tsx/esbuild） |
| `rss-sample.txt` / `pids.txt` / `t0-ms.txt` / `t1-ms.txt` | RSS 采样与耗时 |
| `gate2-tamper.*` / `tampered-fingerprint.txt` / `build-manifest.json.bak*` | 指纹破坏/还原记录 |
| `entry-missing.*` / `entry-restored.txt` | gateway dist 入口缺失负路径 |
| `gatesonly-negative.*` / `gatesonly-restore.*` | --gates-only 语义复核 |
| `guard-tests.txt` / `git-status.txt` | 验收命令与 git 状态留痕 |

## 8. 边界自检

- 只改 `scripts/start-gateway-verified.mjs`、新增 `scripts/__tests__/*.mjs`、root `package.json` scripts 一行；`src/**`、`packages/task-engine/**`（源码）、`docs/**` 零改动。
- 未 git commit / push / PR；临时端口 7731/7732、临时 dataDir 已清；生产 7724/7725 实例与 stratix-autopilot.service 未触碰。
- 测试沙箱均在 os.tmpdir()，不含真实端口/数据；CPU 单线程序（门禁、测试均串行跑）。
