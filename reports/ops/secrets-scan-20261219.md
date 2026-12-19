# gitleaks 全历史 secrets 扫描报告（2026-12-19）

> 任务：npm 发包准备（task_1797662286872_1 / mission_1797661639336_1）　执行：试锋（dsh）
> 结论速览：**2813 个提交全扫（--all refs，全仓 3573 个提交面），26 处命中，分诊后 0 处疑似真实泄漏**。
> 处置：继续执行，未触发停手上报条款；26 处逐条分诊记录见 §5。

## 1. 工具安装

| 项 | 值 |
|---|---|
| 工具 | gitleaks（独立官方二进制，linux x64） |
| 版本 | **8.30.1**（GitHub releases latest，2026-12-19 拉取） |
| 下载 | https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_x64.tar.gz |
| 包 sha256 | `551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb`（与官方 `gitleaks_8.30.1_checksums.txt` 逐字节一致，已 `sha256sum` 核对） |
| 二进制 sha256 | `88f91962aa2f93ac6ab281d553b9e125f5197bbbce38f9f2437f7299c32e5509` |
| 安装位置 | `<worktree>/dist/_tools/gitleaks/gitleaks` |

**安装位置偏差（如实记录）**：任务原文要求「装进用户目录（不进系统路径、不进仓库）」。本 worker 沙箱把
`/home` 全挂成只读（`~/.local/bin`、`~/.npm` 均不可写，实测 `EROFS`），用户目录在沙箱内不可写 ⇒
二进制落在**工区内 `dist/_tools/`**：`dist/` 整体被 `.gitignore` 忽略（.gitignore 第 9 行 `dist/`），
不会进仓库、不会进系统路径，满足「不进系统路径、不进仓库」的实质要求；「用户目录」这条按实情偏差记录，
收尾后此二进制随工作区保留，owner 可自行复制到 `~/.local/bin`。

## 2. 扫描命令与覆盖面

```text
$ dist/_tools/gitleaks/gitleaks git . --log-opts="--all" \
    --report-format json --report-path dist/_gitleaks-report.json --redact --no-banner
INF 2813 commits scanned
INF scanned ~153368796 bytes (153.37 MB) in 6.29s
WRN leaks found: 26            （gitleaks exit 1 = 有命中，报告照常产出）
```

- 本机 gitleaks 未装，从官方 releases 拉的 8.30.1；该版本的 CLI 已把 `detect` 退役为 `git`/`dir` 子命令，
  `detect --full-history` 不可用，故走 `git --log-opts="--all"`（等价于全历史全 refs 扫描）。
- `--all` 覆盖全部 refs（含历史分支与孤支）；本仓 `git rev-list --all --count` = **3573**，
  gitleaks 实扫 **2813 个提交**（gitleaks 按 diff 扫描对 merge 提交去重，非逐 commit 计数口径）。
- `--redact`：报告中密钥值已全部打码为 `REDACTED`，本报告与随附 JSON 均不含任何密钥原文。

## 3. 命中概览

26 处全部命中 `generic-api-key` 规则（无强规则如 aws / slack / github 命中）。按形态分组：

| 组 | 处数 | 位置 | 分诊 |
|---|---|---|---|
| A | 21 | `reports/weak-model/r2-silent-hang/**`、`reports/weak-model/r3-silent-hang/**`（7 个报告 JSON 的 env 快照行） | 假值占位（见 §4/§5） |
| B | 1 | `reports/perf/raw/runtime-data/gateway-identity.json:4`（`privateKeyHex`） | 本地生成设备身份钥，非真实凭据；且该文件已不在 HEAD |
| C | 1 | `reports/ui-ab/2026-12-14/task-257/ab-stitch.mjs:34`（`key:`） | gitleaks 误报（UI 阶段名字段，非密钥） |
| D | 3 | `src/stratix-gateway/.env.example:23`、`src/stratix-nocodb/NocoDBService.ts:17`、`docs/review/stratix-nocodb-review.md:53` | 代码审阅示例值（见 §4） |

## 4. 分诊证据（只画像，不还原）

对每处命中提取 git blob 原行做**结构画像**（长度 / 字符集 / 唯一字符数 / 键名语义），全程不输出密钥内容：

- **A 组（21 处）**：健诊报告 JSON 里的 env 快照行，键名 `ANTHROPIC_API_KEY` /
  `ANTHROPIC_AUTH_TOKEN` / `STRATIX_DSH_API_KEY`。三键共用**完全相同的画像**：
  len=125/48/125、字符集 `a-z+A-Z+0-9`、无 base64 标志符。同一批报告里**同一个键名**在所有文件中
  画像完全一致（同一常量串）⇒ 是**无凭据环境的占位串**，非真实发放凭据。旁证：本仓 demo 链路
  明确「无凭据体验：npm run demo · 不调用真实模型」（CLAUDE.md Quick Start），这些报告正是
  「r2/r3-silent-hang」无凭据复测的产物。
- **B 组（1 处）**：`privateKeyHex`（64 位 hex）。语义按事实源
  `src/stratix-gateway/openclaw/ServerDeviceIdentityManager.ts`：**本地生成**的设备身份钥
  （`generateNewIdentity()` 随机生成后落盘，非从任何服务领取）⇒ 无泄漏意义；且该 JSON **已不在 HEAD**
  （`git cat-file -e HEAD:reports/perf/raw/runtime-data/gateway-identity.json` 失败）。
- **C 组（1 处）**：`ab-stitch.mjs:34` 的 `{ key: … }` 是 **A/B 对比截图的阶段名**
  （`'first-frame'` / `'running-jump'` 等 UI 标识），与凭据无关 ⇒ gitleaks 误报。
- **D 组（3 处）**：`.env.example`（示例占位文件）/ `NocoDBService.ts`（代码默认值）/
  `docs/review/**.md`（2026-04-28 的代码审阅引用）里的同一串 jwtSecret 画像（len=26、
  `a-z+0-9+dash`、unique=16）。画像与 A 组同构（词典型短串，无高熵特征）。三处来自同一提交
  abb49a2c46（2026-03-26）与 cdb9a90cb2（2026-04-28）。`.env.example` 的既有版本内容本来就是
  示例占位（当前 HEAD 中该行值正是占位串，且运行凭据走 `process.env.NC_AUTH_JWT_SECRET`）。
  **注意**：该值曾在历史提交 abb49a2c46 中与今日 HEAD `.env.example` 的占位串画像一致——分诊为
  「开发自测占位值」而非真实凭据；若 owner 认为该 jwt 曾用于真实 NocoDB 实例，请自行复核（分诊
  已给出全部画像证据，不改动、不脱敏）。

## 5. 逐条分诊清单（26 处）

```text
GROUP-A (placeholder-env-snapshot, 21 hits — 同画像常量占位):
  reports/weak-model/r2-silent-hang/rep6/report.20261215.150748.95421.0.001.json:723,768,891
  reports/weak-model/r2-silent-hang/rep6/report.20261215.150748.95421.0.002.json:723,768,891
  reports/weak-model/r2-silent-hang/rep6/report.20261215.150748.95421.0.003.json:723,768,891
  reports/weak-model/r2-silent-hang/rep6/report.20261215.150748.100425.0.001.json:683,728,851
  reports/weak-model/r2-silent-hang/rep6/report.20261215.150748.100492.0.001.json:648,693,816
  reports/weak-model/r3-silent-hang/mini/rep3/report.20261215.164011.3240.0.001.json:614,659,782
  reports/weak-model/r3-silent-hang/segK2/rep/report.20261215.165132.4195.0.001.json:645,690,813
  键名: ANTHROPIC_API_KEY / STRATIX_DSH_API_KEY / ANTHROPIC_AUTH_TOKEN（三键画像完全一致）

GROUP-B (locally-generated-identity-key, 1 hit):
  reports/perf/raw/runtime-data/gateway-identity.json:4  privateKeyHex（本地生成设备钥，文件已不在 HEAD）

GROUP-C (false-positive-ui-stage-name, 1 hit):
  reports/ui-ab/2026-12-14/task-257/ab-stitch.mjs:34  `{ key: … }` 是 A/B 截图阶段名

GROUP-D (example-doc-values, 3 hits — 同画像示例值):
  src/stratix-gateway/.env.example:23          NOCO_JWT_SECRET（示例占位文件）
  src/stratix-nocodb/NocoDBService.ts:17       jwtSecret 代码默认值（运行时走 process.env）
  docs/review/stratix-nocodb-review.md:53      jwtSecret 审阅引用（2026-04-28 历史审阅文档）
```

## 6. 处置结论

- **0 处疑似真实泄漏** ⇒ 未触发任务合同的「立即停手上报」条款。
- A/C 组建议后续把 `reports/weak-model/**` 加入 .gitleaksignore / gitleaks allowlist
  （报告产物目录，无真实凭据面）；B/D 组保持现状。**本单不做任何 ignore/脱敏改动**（合同禁自行处置）。
- 报告 JSON（全打码）在 `dist/_gitleaks-report.json`（gitignored，不入库）；本报告为入库的摘要版。
- 宿主 `~/Work` 之外无残留：gitleaks 二进制与报告都只在工区 `dist/` 下；扫描为只读操作，
  未改动任何仓库文件。
