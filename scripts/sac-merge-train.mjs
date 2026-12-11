#!/usr/bin/env node
/**
 * SAC 合并列车（merge train）
 * ---------------------------------------------------------------------------
 * 把若干条切片分支按给定顺序逐条合进一个「集成检出」，每合一条就跑一遍门禁，
 * 任一条红就停下并把现场写进 markdown 报告。冲突不自动解 —— 只记下冲突文件清单。
 *
 * 用法：
 *   node scripts/sac-merge-train.mjs \
 *     --repo <检出路径> --base <基线ref> --branches <分支1,分支2,…> \
 *     --out <报告路径> [--push] [--skip-final-review]
 *
 * 设计约束（来自 SAC 批次 1 合同 specs/COMMON.md 与 D09 任务书）：
 *   · 只用 node 内置模块，无第三方依赖（L3 冲突合同查表 import 同目录
 *     scripts/sac-conflict-contracts.mjs，也只含内置模块）。
 *   · 不切分支：合并落到 --repo 当前检出的分支上。
 *   · CPU 密集型门禁串行跑；若设了 SAC_CPU_LOCK（锁脚本路径），每条门禁都经它执行。
 *   · 幂等：已合入的分支（git merge-base --is-ancestor）自动跳过。
 *   · --push 时才 push + 开 PR；推 master 一律拒绝。
 *   · 冲突合同查表（L3）：合并冲突时读目标检出 docs/sac-conflict-contracts.json，命中输出
 *     该文件的合同（拥有段 / 让位规则 / 核对清单），未命中输出「无合同，需副驾裁决」，然后
 *     照旧停 —— 查表只是停止前多输出信息，不改冲突语义。
 *   · 波级跨模型终评（W6，缺省开）：波内切片全合入后、进 master（push / PR）前，用 CC 无头
 *     （复用 tmp/sac/cc-run.sh 的调用形态）起一轮跨模型快评（只验本轮 diff 闭环）；
 *     verdict approve 才放行，request_changes / verdict 读不出 / CC 调用失败都停车不 push。
 *     终评是 LLM 调用（非 CPU 密集），不占 SAC_CPU_LOCK。
 *
 * 环境变量（给端到端用例与特殊现场用）：
 *   SAC_CPU_LOCK            锁脚本路径；未设则不加锁
 *   SAC_MT_GATE_BUILD       代替 `npm run build:task-engine`
 *   SAC_MT_GATE_TYPECHECK   代替 `npm run typecheck`
 *   SAC_MT_GATE_TYPECHECK_APP   代替 `npm run typecheck:app`
 *   SAC_MT_GATE_TYPECHECK_TESTS 代替 `npm run typecheck:tests`
 *   SAC_MT_GATE_JEST        代替 `npx jest --maxWorkers=4`
 *   SAC_MT_RETRY_MAX        瞬时失败（429 / 网络）重试次数，默认 2
 *   SAC_MT_RETRY_DELAY_MS   重试间隔毫秒，默认 60000
 *   SAC_MT_TAIL_LINES       报告里每条命令保留的输出尾行数，默认 20
 *   STRATIX_FINAL_REVIEW_MODEL       终评模型覆盖，缺省 MiniMax-M3.1-Flash
 *   STRATIX_FINAL_REVIEW_CMD         代替终评 CC 无头命令（测试注入用，生产不要设）
 *   STRATIX_FINAL_REVIEW_REPORT      终评报告路径覆盖；缺省 <repo>/reports/sac/REVIEW-final-<日期>.md
 *   SAC_MT_FINAL_REVIEW_TIMEOUT_SEC  终评 CC 调用超时秒数，默认 7200
 *   SAC_MT_FINAL_REVIEW_DIFF_LINES   终评 brief 内嵌 diff 的最大行数，默认 2000
 */

import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync, existsSync, statSync } from 'node:fs'
import path from 'node:path'
import { loadContractTable, findContract, formatContractText } from './sac-conflict-contracts.mjs'

const USAGE = `用法：
  node scripts/sac-merge-train.mjs --repo <检出路径> --base <基线ref> \\
    --branches <分支1,分支2,…> --out <报告路径> [--push] [--skip-final-review]

参数：
  --repo      目标检出（被合并的那个仓库），必填
  --base      基线 ref，用于最后的 git diff --check；不填则取 origin/master，退回 master
  --branches  分支列表（逗号分隔），按给定顺序逐条合并
  --out       markdown 报告输出路径，必填
  --push      全绿后才 push origin HEAD 并 gh pr create --base master --fill
  --final-review       波级跨模型终评（W6，缺省开）：切片全合入后、push/PR 前，CC 无头起一轮
                       跨模型快评（只验本轮 diff 闭环）；verdict approve 才放行
  --skip-final-review  显式跳过终评（报告会写明这一轮没有终评背书）
  -h/--help   打印本用法

退出码：
  0  全部成功（含「已合入自动跳过」；没请求 push 时也算成功）
  1  有失败：合并冲突 / 门禁红 / diff --check 红 / 分支不存在 / push 失败 /
     终评拦截（request_changes / verdict 读不出 / CC 调用失败）
  2  用法错误

注意：\`gh\` 不存在或开 PR 失败只写进报告，不改退出码（没 push 时退出码是 0）。
`

/** 默认门禁序列：先构建引擎，再 typecheck ×3，最后全量 jest。 */
const DEFAULT_GATES = [
  { key: 'build', label: '构建 task-engine', env: 'SAC_MT_GATE_BUILD', cmd: 'npm run build:task-engine' },
  { key: 'typecheck', label: 'typecheck', env: 'SAC_MT_GATE_TYPECHECK', cmd: 'npm run typecheck' },
  { key: 'typecheckApp', label: 'typecheck:app', env: 'SAC_MT_GATE_TYPECHECK_APP', cmd: 'npm run typecheck:app' },
  { key: 'typecheckTests', label: 'typecheck:tests', env: 'SAC_MT_GATE_TYPECHECK_TESTS', cmd: 'npm run typecheck:tests' },
  { key: 'jest', label: '全量 jest', env: 'SAC_MT_GATE_JEST', cmd: 'npx jest --maxWorkers=4' },
]

/** 瞬时失败的判据：上游 429 / 限流 / 网络抖动。只在命令失败时看。 */
const TRANSIENT_RE =
  /Too Many Requests|HTTP[ /]?429\b|status(?: code)?[ :=]+429|EAI_AGAIN|ETIMEDOUT|ECONNRESET|ENOTFOUND|EAI_FAIL|socket hang up/i

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------

function fail(message, code = 2) {
  process.stderr.write(`${message}\n\n${USAGE}`)
  process.exit(code)
}

function quoteShell(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`
}

function sleepSync(ms) {
  const shared = new Int32Array(new SharedArrayBuffer(4))
  Atomics.wait(shared, 0, 0, ms)
}

function tail(text, lines) {
  const all = String(text ?? '').replace(/\s+$/, '').split('\n')
  return all.slice(Math.max(0, all.length - lines)).join('\n')
}

/** 跑一条 git 命令（不经 shell，参数按数组传）。 */
function git(repo, args) {
  const res = spawnSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
  })
  return {
    rc: res.status === null ? 1 : res.status,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    output: `${res.stdout || ''}${res.stderr || ''}`,
    error: res.error ? String(res.error.message || res.error) : null,
  }
}

/** 跑一条 shell 命令（门禁用；命令本身可含管道 / 参数）。 */
function runShell(cmd, cwd, extraEnv = {}) {
  const started = Date.now()
  const res = spawnSync(cmd, {
    cwd,
    env: { ...process.env, ...extraEnv },
    shell: true,
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
  })
  return {
    rc: res.status === null ? (res.error ? 127 : 1) : res.status,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    output: `${res.stdout || ''}${res.stderr || ''}`,
    error: res.error ? String(res.error.message || res.error) : null,
    durationMs: Date.now() - started,
  }
}

/** 失败且像瞬时故障（429 / 网络）时按 60 秒间隔重试，最多两次。 */
function runWithRetry(cmd, cwd, extraEnv, { maxRetries, delayMs }) {
  let attempt = 0
  for (;;) {
    const result = runShell(cmd, cwd, extraEnv)
    const transient = result.rc !== 0 && TRANSIENT_RE.test(result.output)
    if (result.rc === 0) return { ...result, attempts: attempt + 1, transient: false }
    if (!transient || attempt >= maxRetries) {
      return { ...result, attempts: attempt + 1, transient }
    }
    attempt += 1
    process.stderr.write(
      `[merge-train] 疑似瞬时失败（429 / 网络），第 ${attempt} 次重试，${delayMs}ms 后重跑：${cmd}\n`,
    )
    sleepSync(delayMs)
  }
}

// ---------------------------------------------------------------------------
// 参数
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const opts = { repo: '', base: '', branches: [], out: '', push: false, finalReview: true, help: false }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const value = () => {
      const next = argv[i + 1]
      if (next === undefined) fail(`参数 ${arg} 缺少取值`)
      i += 1
      return next
    }
    switch (arg) {
      case '--repo':
        opts.repo = value()
        break
      case '--base':
        opts.base = value()
        break
      case '--branches':
        opts.branches = value()
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean)
        break
      case '--out':
        opts.out = value()
        break
      case '--push':
        opts.push = true
        break
      case '--final-review':
        opts.finalReview = true
        break
      case '--skip-final-review':
        opts.finalReview = false
        break
      case '-h':
      case '--help':
        opts.help = true
        break
      default:
        fail(`未知参数：${arg}`)
    }
  }
  return opts
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

function resolveBase(repo, requested) {
  if (requested) {
    const res = git(repo, ['rev-parse', '--verify', `${requested}^{commit}`])
    return { ref: requested, sha: res.rc === 0 ? res.stdout.trim() : null, source: '命令行' }
  }
  for (const candidate of ['origin/master', 'master']) {
    const res = git(repo, ['rev-parse', '--verify', `${candidate}^{commit}`])
    if (res.rc === 0) return { ref: candidate, sha: res.stdout.trim(), source: '缺省' }
  }
  return { ref: 'master', sha: null, source: '缺省' }
}

function currentBranch(repo) {
  const res = git(repo, ['rev-parse', '--abbrev-ref', 'HEAD'])
  return res.rc === 0 ? res.stdout.trim() : null
}

function isAncestor(repo, sha, head) {
  const res = git(repo, ['merge-base', '--is-ancestor', sha, head])
  return res.rc === 0
}

function workingTreeDirty(repo) {
  // 只看已跟踪文件的改动：未跟踪文件（报告、日志之类）不挡合并，
  // 真会被覆盖的未跟踪文件由 git 自己报错。
  const res = git(repo, ['status', '--porcelain', '--untracked-files=no'])
  return { dirty: res.rc === 0 && res.stdout.trim().length > 0, lines: res.stdout.trim() }
}

function conflictedFiles(repo) {
  const res = git(repo, ['diff', '--name-only', '--diff-filter=U'])
  if (res.rc !== 0) return []
  return res.stdout.split('\n').map((line) => line.trim()).filter(Boolean)
}

/** 冲突合同表在目标检出里的位置（L3：docs/sac-conflict-contracts.json）。 */
const CONTRACTS_RELATIVE = path.join('docs', 'sac-conflict-contracts.json')

/**
 * 冲突合同查表（L3 · PLATFORM-DESIGN §5.2）：停止前多输出信息，**不改「冲突即停」语义**。
 * 表缺失 / 破损 / 文件未命中都不算失败 —— 记为「无合同，需副驾裁决」，列车照旧停。
 */
function lookupConflictContracts(repo, conflicts) {
  const lookup = { table: CONTRACTS_RELATIVE, tableFound: false, note: null, hits: [] }
  if (conflicts.length === 0) return lookup
  const { ok, table, problems } = loadContractTable(path.join(repo, CONTRACTS_RELATIVE))
  if (!ok) {
    lookup.note = `冲突合同表缺失或破损（${path.join(repo, CONTRACTS_RELATIVE)}）：${problems[0] ?? '未知原因'}`
    // 表没了 = 谁都没有合同：每个冲突文件照样给一行「无合同，需副驾裁决」（口径与表在但未命中一致）。
    lookup.hits = conflicts.map((file) => ({ file, found: false }))
    return lookup
  }
  lookup.tableFound = true
  lookup.hits = conflicts.map((file) => {
    const found = findContract(table, file)
    if (found.error) return { file, found: false, note: found.error }
    return found.contract ? { file, found: true, contract: found.contract } : { file, found: false }
  })
  return lookup
}

/** 查表结果打 stdout（命中 → 合同全文；未命中 → 无合同，需副驾裁决）。 */
function printConflictContracts(lookup) {
  if (!lookup) return
  if (lookup.note) process.stdout.write(`[merge-train] 冲突合同：${lookup.note}\n`)
  for (const hit of lookup.hits ?? []) {
    if (hit.found) {
      process.stdout.write(`[merge-train] 冲突合同命中 ${hit.file}，解冲突前先读：\n`)
      for (const line of formatContractText(hit.contract).split('\n')) {
        process.stdout.write(`[merge-train]   ${line}\n`)
      }
    } else {
      process.stdout.write(`[merge-train] 冲突合同 ${hit.file}：无合同，需副驾裁决${hit.note ? `（${hit.note}）` : ''}\n`)
    }
  }
}

function gateCommand(gate) {
  const override = process.env[gate.env]
  const cmd = override && override.trim() ? override.trim() : gate.cmd
  const lock = process.env.SAC_CPU_LOCK
  return {
    cmd,
    locked: Boolean(lock && lock.trim()),
    full: lock && lock.trim() ? `bash ${quoteShell(lock.trim())} ${cmd}` : cmd,
  }
}

function runGates(repo, tailLines) {
  const maxRetries = Number.parseInt(process.env.SAC_MT_RETRY_MAX ?? '2', 10) || 0
  const delayMs = Number.parseInt(process.env.SAC_MT_RETRY_DELAY_MS ?? '60000', 10) || 0
  const results = []
  for (const gate of DEFAULT_GATES) {
    const spec = gateCommand(gate)
    process.stdout.write(`[merge-train]   门禁 ${gate.label}：${spec.full}\n`)
    const res = runWithRetry(spec.full, repo, {}, { maxRetries, delayMs })
    results.push({
      key: gate.key,
      label: gate.label,
      cmd: spec.cmd,
      fullCmd: spec.full,
      locked: spec.locked,
      rc: res.rc,
      durationMs: res.durationMs,
      attempts: res.attempts,
      transient: res.transient,
      error: res.error,
      tail: tail(res.output, tailLines),
    })
    if (res.rc !== 0) break
  }
  return results
}

// ---------------------------------------------------------------------------
// 波级跨模型终评（W6 · PLATFORM-DESIGN §9 wave-e · 合同 specs/W6-final-review-in-train.md）
// 今天每波手动排终评（R5/R6/R7 模式）→ 内建进列车：切片全合入后、进 master 前自动跑一轮
// 跨模型快评（只验本轮 diff 闭环），approve 才放行。终评是 LLM 调用，不占 SAC_CPU_LOCK。
// ---------------------------------------------------------------------------

const FINAL_REVIEW_MODEL_DEFAULT = 'MiniMax-M3.1-Flash'
const FINAL_REVIEW_CMD_ENV = 'STRATIX_FINAL_REVIEW_CMD'
const FINAL_REVIEW_MODEL_ENV = 'STRATIX_FINAL_REVIEW_MODEL'
const FINAL_REVIEW_REPORT_ENV = 'STRATIX_FINAL_REVIEW_REPORT'
const FINAL_REVIEW_TIMEOUT_ENV = 'SAC_MT_FINAL_REVIEW_TIMEOUT_SEC'
const FINAL_REVIEW_DIFF_LINES_ENV = 'SAC_MT_FINAL_REVIEW_DIFF_LINES'
/** 报告里「终评员原始输出」的行数上限（防一份失控输出把报告撑爆）。 */
const FINAL_REVIEW_RAW_CAP_LINES = 800
/** findings 解析条数上限（对齐评审裁决的 32 条量级，留余量）。 */
const FINAL_REVIEW_FINDINGS_CAP = 64
/** 终评 verdict 行：只认 approve / request_changes 两个词族；加粗、列表记号都容忍。 */
const FINAL_REVIEW_VERDICT_RE =
  /^\s*(?:[-*>]|\d+\.)?\s*(?:\*\*)?verdict(?:\*\*)?\s*[:：]\s*(?:\*\*)?(approve(?:[ds])?|request[\s_-]*changes)(?:\*\*)?\s*[.！!]?\s*$/i
const FINAL_REVIEW_FINDING_RE = /^\s*[-*]\s*\[(blocker|major|minor)\]\s*(.+?)\s*$/i

const FINAL_REVIEW_STATUS_LABEL = {
  approved: 'approve（放行）',
  'request-changes': 'request_changes（停车）',
  unreadable: 'verdict 读不出（按拦截处理）',
  failed: '终评没做成（CC 调用失败）',
  skipped: '跳过（--skip-final-review）',
  'not-run': '未跑（终评前本轮已失败）',
}

function localDateString(now = new Date()) {
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function clockStamp(now = new Date()) {
  const hh = String(now.getHours()).padStart(2, '0')
  const mi = String(now.getMinutes()).padStart(2, '0')
  const ss = String(now.getSeconds()).padStart(2, '0')
  return `${hh}${mi}${ss}`
}

function resolveFinalReviewModel() {
  const override = process.env[FINAL_REVIEW_MODEL_ENV]
  if (override && override.trim()) return { model: override.trim(), source: `${FINAL_REVIEW_MODEL_ENV} 覆盖` }
  return { model: FINAL_REVIEW_MODEL_DEFAULT, source: '缺省' }
}

/** 终评报告路径：缺省 <repo>/reports/sac/REVIEW-final-<日期>.md；同日重跑撞名加 -run-<时刻>[-<序>] 后缀，不覆盖旧报告。 */
function resolveFinalReviewReportPath(repo) {
  const override = process.env[FINAL_REVIEW_REPORT_ENV]
  const p = path.resolve(
    override && override.trim()
      ? override.trim()
      : path.join(repo, 'reports', 'sac', `REVIEW-final-${localDateString()}.md`),
  )
  if (!existsSync(p)) return p
  const stamp = clockStamp()
  let candidate = p.replace(/\.md$/, `-run-${stamp}.md`)
  for (let n = 2; existsSync(candidate); n += 1) {
    candidate = p.replace(/\.md$/, `-run-${stamp}-${n}.md`)
  }
  return candidate
}

/** verdict 从后往前扫，最后一个合法 verdict 行赢（口径同评审裁决解析的 last-valid-wins）。 */
function extractFinalReviewVerdict(text) {
  const lines = String(text ?? '').split('\n')
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const m = lines[i].match(FINAL_REVIEW_VERDICT_RE)
    if (m) {
      const token = m[1].toLowerCase()
      return {
        verdict: token.startsWith('approve') ? 'approve' : 'request_changes',
        raw: lines[i].trim(),
      }
    }
  }
  return { verdict: null, raw: null }
}

function extractFinalReviewFindings(text, cap = FINAL_REVIEW_FINDINGS_CAP) {
  const out = []
  for (const line of String(text ?? '').split('\n')) {
    const m = line.match(FINAL_REVIEW_FINDING_RE)
    if (m) out.push({ severity: m[1].toLowerCase(), text: m[2], raw: line.trim() })
    if (out.length >= cap) return out
  }
  return out
}

function buildSliceTable(entries) {
  const lines = ['| # | 分支 | 分支头 | 状态 | 合并提交 |', '|---|---|---|---|---|']
  entries.forEach((entry, index) => {
    lines.push(
      `| ${index + 1} | \`${entry.branch}\` | \`${entry.branchSha ?? '—'}\` | ${STATUS_LABEL[entry.status] ?? entry.status} | \`${entry.mergeCommit ?? '—'}\` |`,
    )
  })
  return lines.join('\n')
}

/** 每条切片带进来的改动：合并提交对第一父的 diff --stat（merge 的 show --stat 对干净合并是空的）。 */
function buildSliceStats(repo, entries) {
  const blocks = []
  for (const entry of entries) {
    const head = [
      `### 切片：\`${entry.branch}\` —— ${STATUS_LABEL[entry.status] ?? entry.status}`,
      `- 分支头：\`${entry.branchSha ?? '—'}\`${entry.mergeCommit ? `｜合并提交：\`${entry.mergeCommit}\`` : ''}`,
    ]
    if (entry.mergeCommit) {
      const stat = git(repo, ['diff', '--stat', `${entry.mergeCommit}^1`, entry.mergeCommit])
      if (stat.rc === 0 && stat.stdout.trim()) {
        head.push('- 该切片带进来的改动（`git diff --stat <合并提交>^1 <合并提交>`）：', '', '```', stat.stdout.trim().slice(0, 4000), '```')
      }
    }
    blocks.push(head.join('\n'))
  }
  return blocks.join('\n\n')
}

function buildReviewDiff(repo, baseRef) {
  const res = git(repo, ['diff', `${baseRef}..HEAD`])
  const all = res.rc === 0 ? res.stdout : ''
  const allLines = all.length ? all.split('\n') : []
  const maxLines = Math.max(1, Number.parseInt(process.env[FINAL_REVIEW_DIFF_LINES_ENV] ?? '2000', 10) || 2000)
  const maxChars = 800000
  let text = allLines.slice(0, maxLines).join('\n')
  let truncated = allLines.length > maxLines
  if (text.length > maxChars) {
    text = text.slice(0, maxChars)
    truncated = true
  }
  return {
    text,
    totalLines: allLines.length,
    includedLines: truncated ? text.split('\n').length : allLines.length,
    truncated,
  }
}

function buildFinalReviewBrief({ repo, baseRef, branchName, entries, diff, briefPath }) {
  const mergedCount = entries.filter((e) => e.status === 'merged').length
  const skippedCount = entries.filter((e) => e.status === 'skipped').length
  return `# SAC 波级跨模型终评（final review · 快评模式）

你是本轮合并列车的**跨模型终评员**（W6：终评常态化进列车，PLATFORM-DESIGN §9 wave-e）。
这是一次快评：只验「本轮 diff 闭环」，不做全仓深审。你在目标检出里有只读自由
（git log / git diff / git show / 读文件都可以），但**不要改任何文件、不要提交、不要跑 CPU 密集命令**。

## 本轮范围
- 目标检出：\`${repo}\`
- 列车分支：\`${branchName ?? '（未知）'}\`｜基线：\`${baseRef}\`
- 终评对象：\`git diff ${baseRef}..HEAD\`（本轮将带进 master 的全部改动）
- 切片：${entries.length} 条（本轮合入 ${mergedCount} 条，幂等跳过 ${skippedCount} 条）
- 本 brief 全文也落了盘：\`${briefPath}\`（列车脚本会把你的输出装配成终评报告，你不用写文件）

## 切片清单
${buildSliceTable(entries)}

${buildSliceStats(repo, entries)}

## 逐切片验收点（每条切片都过一遍）
1. 交付物在 diff 里真实存在：切片声称要做的事，能在 \`git diff ${baseRef}..HEAD\` / 对应合并提交里指认出来。
2. 没有越界改动：没碰其它切片的文件域，没有顺手重构 / 改既有语义的夹带。
3. 测试随代码走：新增 / 改动行为有对应用例；没有「删测试 / skip 测试」换绿灯。
4. 明显的破损：语法 / 引用一眼错的、明显跑不通的路径、死代码、调试残留。

## 本轮 diff（共 ${diff.totalLines} 行${
    diff.truncated
      ? `；下面只内嵌前 ${diff.includedLines} 行，需要更多请自己跑 \`git diff ${baseRef}..HEAD\``
      : ''
  })

\`\`\`\`diff
${diff.text || '（空 diff —— 本轮没有带进任何改动？请核查切片清单）'}
\`\`\`\`

## 你要输出什么（格式是合同，脚本按它解析）
1. \`## findings\` 一节：逐条问题，每条一行、格式严格为：
   \`- [blocker|major|minor] <文件或主题>: <一句话说明>\`
   没有问题就写 \`（无）\`。blocker = 必须修完才能进 master；major = 应该修但不挡；minor = 顺手记一笔。
2. 一段简短结论（你核对了什么、每条切片的验收结论）。
3. **最后一行必须是 verdict 行，只能是下面两种之一**（脚本按最后一个 verdict 行解析，解析不出按拦截处理）：
   - \`verdict: approve\`
   - \`verdict: request_changes\`

有 blocker 就 request_changes；只有 major/minor 可以 approve（findings 里写清楚）。
`
}

function finalReviewCommand(model, briefPath) {
  const override = process.env[FINAL_REVIEW_CMD_ENV]
  if (override && override.trim()) return { cmd: override.trim(), injected: true }
  // 复用 tmp/sac/cc-run.sh 的调用形态：cd 到目标检出，brief 当 -p 参数，json 信封回 stdout。
  const timeoutSec = Math.max(1, Number.parseInt(process.env[FINAL_REVIEW_TIMEOUT_ENV] ?? '7200', 10) || 7200)
  return {
    cmd: `timeout ${timeoutSec} claude -p "$(cat ${quoteShell(briefPath)})" --model ${quoteShell(model)} --permission-mode bypassPermissions --output-format json`,
    injected: false,
  }
}

function renderFinalReviewReport(fr, { repo, branchName, entries }) {
  const lines = []
  const push = (line = '') => lines.push(line)
  push(`# REVIEW-final · 波级跨模型终评（\`${branchName ?? '（未知）'}\`）`)
  push()
  push(`> 日期：${localDateString()}｜模型：\`${fr.model}\`（${fr.modelSource}）`)
  push(
    `> 范围：\`${fr.range}\`｜diff 共 ${fr.diffTotalLines} 行${fr.diffTruncated ? `（brief 只内嵌前 ${fr.diffIncludedLines} 行）` : ''}`,
  )
  push(
    `> CC 调用：退出码 ${fr.ccRc}｜耗时 ${fr.durationMs} ms${
      fr.envelopeDurationMs != null ? `｜envelope duration_ms ${fr.envelopeDurationMs}` : ''
    }${fr.envelopeModel ? `｜envelope model \`${fr.envelopeModel}\`` : ''}`,
  )
  push(
    `> 命令：\`${fr.cmd}\`（${fr.injected ? `注入 ${FINAL_REVIEW_CMD_ENV}` : 'CC 无头，复用 tmp/sac/cc-run.sh 调用形态'}）`,
  )
  push(`> brief 全文：\`${fr.briefPath}\`｜列车报告对应小节：§4 跨模型终评`)
  push()
  push('## 0. verdict')
  push()
  if (fr.status === 'approved') push(`**approve**（原始行：\`${fr.verdictRaw}\`）—— 放行，列车继续（push / PR 照常）`)
  else if (fr.status === 'request-changes')
    push(`**request_changes**（原始行：\`${fr.verdictRaw}\`）—— 停车：没有 push / 开 PR，处理完 findings 重跑列车`)
  else if (fr.status === 'unreadable') push('**读不出** —— 终评输出里没有合法 verdict 行，按拦截处理（宁可拦错、不可放错）')
  else push(`**没做成**（CC 退出码 ${fr.ccRc}${fr.envelopeIsError ? '，envelope is_error=true' : ''}）—— 评审没发生，按拦截处理`)
  push()
  push('## 1. 切片清单')
  push()
  push(buildSliceTable(entries))
  push()
  push('## 2. findings')
  push()
  if (fr.findings.length) for (const f of fr.findings) push(`- \`[${f.severity}]\` ${f.text}`)
  else if (fr.status === 'approved' || fr.status === 'request-changes') push('（无）')
  else push('（终评没做成 / verdict 读不出，没有可解析的 findings）')
  push()
  push('## 3. 终评员原始输出')
  push()
  push('````')
  const textLines = String(fr.text ?? '').replace(/\s+$/, '').split('\n')
  if (textLines.length > FINAL_REVIEW_RAW_CAP_LINES) {
    for (const l of textLines.slice(0, FINAL_REVIEW_RAW_CAP_LINES)) push(l)
    push(`……（后面还有 ${textLines.length - FINAL_REVIEW_RAW_CAP_LINES} 行，没进报告）`)
  } else {
    for (const l of textLines) push(l)
  }
  push('````')
  if (fr.stderrTail) {
    push()
    push('## 4. CC stderr 尾部')
    push()
    push('```')
    push(fr.stderrTail)
    push('```')
  }
  push()
  push('## 口径')
  push()
  push('- 快评模式（合同 specs/W6-final-review-in-train.md）：只验本轮 diff 闭环，不做全仓深审。')
  push('- 本文件由列车脚本从 CC 输出装配（评审员不改文件不提交）；同日重跑撞名时文件名加 `-run-<时刻>` 后缀。')
  push('- verdict 按评审员输出里「最后一个合法 verdict 行」解析；解析不出按拦截处理。')
  push(`- 目标检出：\`${repo}\`。`)
  push()
  return lines.join('\n')
}

/**
 * 跑一轮波级终评：写 brief → CC 无头（或注入命令）→ 解析 verdict / findings → 装配终评报告。
 * 返回摘要给列车报告（§4）用；调用方按 status 决定放行还是停车。
 */
function runFinalReview({ repo, base, branchName, entries, tailLines }) {
  const { model, source: modelSource } = resolveFinalReviewModel()
  const reportPath = resolveFinalReviewReportPath(repo)
  const briefPath = reportPath.replace(/\.md$/, '.brief.md')
  mkdirSync(path.dirname(reportPath), { recursive: true })
  const diff = buildReviewDiff(repo, base.ref)
  writeFileSync(
    briefPath,
    buildFinalReviewBrief({ repo, baseRef: base.ref, branchName, entries, diff, briefPath }),
    'utf8',
  )

  const { cmd, injected } = finalReviewCommand(model, briefPath)
  process.stdout.write(`[merge-train] 终评命令：${cmd}\n`)
  const res = runShell(cmd, repo, { STRATIX_FINAL_REVIEW_BRIEF: briefPath })
  const stderrTail = tail(res.stderr, tailLines)

  // --output-format json 的信封：取 result 文本当评审员输出；不是 JSON（注入命令输出裸文本等）就整段当文本
  let text = ''
  let envelopeModel = null
  let envelopeIsError = null
  let envelopeDurationMs = null
  const raw = res.stdout.trim()
  if (raw) {
    try {
      const envelope = JSON.parse(raw)
      if (envelope && typeof envelope === 'object') {
        if (typeof envelope.result === 'string') text = envelope.result
        if (typeof envelope.model === 'string') envelopeModel = envelope.model
        if (typeof envelope.is_error === 'boolean') envelopeIsError = envelope.is_error
        if (typeof envelope.duration_ms === 'number') envelopeDurationMs = envelope.duration_ms
      }
    } catch {
      // 不是 JSON 信封：整段 stdout 当评审员输出
    }
    if (!text) text = res.stdout
  }

  const { verdict, raw: verdictRaw } = extractFinalReviewVerdict(text)
  const findings = extractFinalReviewFindings(text)

  let status
  if (res.rc !== 0 || envelopeIsError === true) status = 'failed'
  else if (verdict === 'approve') status = 'approved'
  else if (verdict === 'request_changes') status = 'request-changes'
  else status = 'unreadable'

  const fr = {
    status,
    model,
    modelSource,
    cmd,
    injected,
    ccRc: res.rc,
    durationMs: res.durationMs,
    envelopeModel,
    envelopeIsError,
    envelopeDurationMs,
    text,
    verdict,
    verdictRaw,
    findings,
    diffTotalLines: diff.totalLines,
    diffIncludedLines: diff.includedLines,
    diffTruncated: diff.truncated,
    reportPath,
    briefPath,
    range: `${base.ref}..HEAD`,
    stderrTail,
  }
  writeFileSync(reportPath, renderFinalReviewReport(fr, { repo, branchName, entries }), 'utf8')
  process.stdout.write(`[merge-train] 终评报告已写到 ${reportPath}\n`)
  return fr
}

function renderReport(result) {
  const {
    startedAt,
    finishedAt,
    repo,
    base,
    head,
    branchName,
    pushRequested,
    entries,
    finalHead,
    finalDiffCheck,
    finalReview,
    push: pushResult,
    pr: prResult,
    exitCode,
    notes,
  } = result

  const lines = []
  const push = (line = '') => lines.push(line)

  push('# SAC 合并列车报告')
  push()
  push(`> 目标检出：\`${repo}\`｜当前分支：\`${branchName ?? '（未知）'}\`｜基线：\`${base.ref}\`（${base.source}）`)
  push(`> 起始头：\`${head ?? '（未知）'}\``)
  push(`> 分支顺序：${entries.map((e) => `\`${e.branch}\``).join(' → ') || '（空）'}`)
  push(`> 开始：${startedAt}｜结束：${finishedAt}`)
  push(`> 退出码：${exitCode}（${exitCode === 0 ? '全绿' : '有失败，见 §2 与 §4'}）｜push：${pushRequested ? '请求了' : '没请求'}`)
  if (finalReview) {
    push(
      `- 跨模型终评：${FINAL_REVIEW_STATUS_LABEL[finalReview.status] ?? finalReview.status}（模型 \`${
        finalReview.model ?? '—'
      }\`${finalReview.reportPath ? `｜报告：\`${finalReview.reportPath}\`` : ''}）`,
    )
  }
  push()

  push('## 0. 结论')
  push()
  const merged = entries.filter((e) => e.status === 'merged')
  const skipped = entries.filter((e) => e.status === 'skipped')
  const failed = entries.filter((e) => e.status !== 'merged' && e.status !== 'skipped')
  push(`- 合入 ${merged.length} 条：${merged.map((e) => `\`${e.branch}\``).join('、') || '（无）'}`)
  push(`- 跳过 ${skipped.length} 条（已合入，幂等）：${skipped.map((e) => `\`${e.branch}\``).join('、') || '（无）'}`)
  push(`- 失败 ${failed.length} 条：${failed.map((e) => `\`${e.branch}\``).join('、') || '（无）'}`)
  push(`- 最终头：\`${finalHead ?? '（未知）'}\``)
  push(`- 收尾：${finalDiffCheck ? `\`git diff --check ${base.ref}..HEAD\` → rc=${finalDiffCheck.rc}` : '（未跑）'}`)
  if (pushResult) push(`- 推送：${pushResult.status}${pushResult.detail ? ` —— ${pushResult.detail}` : ''}`)
  if (prResult) push(`- PR：${prResult.status}${prResult.detail ? ` —— ${prResult.detail}` : ''}`)
  push()

  push('## 1. 合并顺序与结果')
  push()
  push('| 序 | 分支 | 分支头 | 状态 | 合并提交 | 冲突文件 |')
  push('|---|---|---|---|---|---|')
  entries.forEach((entry, index) => {
    push(
      `| ${index + 1} | \`${entry.branch}\` | \`${entry.branchSha ?? '—'}\` | ${STATUS_LABEL[entry.status] ?? entry.status} | \`${entry.mergeCommit ?? '—'}\` | ${
        entry.conflicts?.length ? entry.conflicts.length + ' 个' : '0'
      } |`,
    )
  })
  push()

  push('## 2. 逐条明细')
  push()
  entries.forEach((entry, index) => {
    push(`### 2.${index + 1} \`${entry.branch}\``)
    push()
    push(`- 状态：**${STATUS_LABEL[entry.status] ?? entry.status}**`)
    if (entry.branchSha) push(`- 分支头：\`${entry.branchSha}\``)
    if (entry.mergeCommit) push(`- 合并提交：\`${entry.mergeCommit}\``)
    if (entry.detail) push(`- 说明：${entry.detail}`)
    if (entry.conflicts?.length) {
      push('- **冲突文件清单（未自动解）**：')
      for (const file of entry.conflicts) push(`  - \`${file}\``)
    }
    if (entry.contractLookup) {
      push('- **冲突合同查表（L3，停止前的信息输出；解冲突前读，解完跑 `node scripts/sac-conflict-contracts.mjs check <file>` 逐项核对）**：')
      if (entry.contractLookup.note) push(`  - ${entry.contractLookup.note}`)
      for (const hit of entry.contractLookup.hits) {
        if (hit.found) {
          push(`  - \`${hit.file}\`：**命中合同**`)
          push()
          push('  ```text')
          for (const line of formatContractText(hit.contract).split('\n')) push(`  ${line}`)
          push('  ```')
        } else {
          push(`  - \`${hit.file}\`：无合同，需副驾裁决${hit.note ? `（${hit.note}）` : ''}`)
        }
      }
    }
    if (entry.mergeOutput) {
      push()
      push('合并命令输出尾部：')
      push()
      push('```')
      push(entry.mergeOutput)
      push('```')
    }
    if (entry.gates?.length) {
      push()
      push('门禁结果：')
      push()
      push('| 门禁 | 命令 | 退出码 | 耗时 | 输出尾部 |')
      push('|---|---|---|---|---|')
      for (const gate of entry.gates) {
        const gateTail = gate.tail ? gate.tail.replace(/\|/g, '\\|').replace(/\n/g, '<br>') : '（无输出）'
        push(`| ${gate.label} | \`${gate.cmd}\` | ${gate.rc} | ${gate.durationMs} ms | ${gateTail} |`)
      }
    }
    push()
  })

  push('## 3. 收尾')
  push()
  if (finalDiffCheck) {
    push(`### 3.1 \`git diff --check ${base.ref}..HEAD\``)
    push()
    push(`- 退出码：${finalDiffCheck.rc}`)
    push()
    push('```')
    push(finalDiffCheck.tail || '（无输出）')
    push('```')
    push()
  }
  if (pushResult) {
    push('### 3.2 push')
    push()
    push(`- 状态：**${pushResult.status}**${pushResult.detail ? ` —— ${pushResult.detail}` : ''}`)
    if (pushResult.output) {
      push()
      push('```')
      push(pushResult.output)
      push('```')
    }
    push()
  }
  if (prResult) {
    push('### 3.3 PR')
    push()
    push(`- 状态：**${prResult.status}**${prResult.detail ? ` —— ${prResult.detail}` : ''}`)
    if (prResult.output) {
      push()
      push('```')
      push(prResult.output)
      push('```')
    }
    push()
  }

  push('## 4. 跨模型终评（wave final review · W6）')
  push()
  const fr =
    finalReview ?? {
      status: 'not-run',
      note:
        finalDiffCheck && finalDiffCheck.rc !== 0
          ? '`git diff --check` 红，终评没有跑（本轮已判失败，不烧这次 LLM 调用）'
          : '合并阶段已失败，终评没有跑',
    }
  push(`- 状态：**${FINAL_REVIEW_STATUS_LABEL[fr.status] ?? fr.status}**${fr.note ? ` —— ${fr.note}` : ''}`)
  if (fr.status !== 'not-run' && fr.status !== 'skipped') {
    push(`- 模型：\`${fr.model}\`（${fr.modelSource}）`)
    push(`- 命令：\`${fr.cmd}\`（${fr.injected ? `注入 ${FINAL_REVIEW_CMD_ENV}` : 'CC 无头，复用 tmp/sac/cc-run.sh 调用形态'}）`)
    push(
      `- 范围：\`${fr.range}\`（diff 共 ${fr.diffTotalLines} 行${fr.diffTruncated ? `，brief 截取前 ${fr.diffIncludedLines} 行` : ''}）`,
    )
    push(`- CC 退出码：${fr.ccRc}｜耗时：${fr.durationMs} ms`)
    push(`- 终评报告：\`${fr.reportPath}\`｜brief：\`${fr.briefPath}\``)
    push(`- verdict 原始行：${fr.verdictRaw ? `\`${fr.verdictRaw}\`` : '（没解析到合法 verdict 行）'}`)
    if (fr.findings.length) {
      push(`- findings（${fr.findings.length} 条，摘要最多列 32 条）：`)
      for (const f of fr.findings.slice(0, 32)) push(`  - \`[${f.severity}]\` ${f.text}`)
    } else {
      push('- findings：（无）')
    }
    if (fr.stderrTail) {
      push()
      push('CC stderr 尾部：')
      push()
      push('```')
      push(fr.stderrTail)
      push('```')
    }
  }
  if (fr.status === 'skipped') {
    push('- 终评被显式跳过：这一轮没有跨模型终评背书，进 master 的决定完全由人负责。')
  }
  push()

  push('## 5. 留给人的提示')
  push()
  if (failed.length === 0 && exitCode === 0) {
    push(
      merged.length === 0
        ? '- 没有待处理的人工项：本次没有需要合入的分支（全部已合入，被幂等跳过）。'
        : '- 没有待处理的人工项：门禁全绿。',
    )
  }
  for (const entry of failed) {
    if (entry.status === 'conflict') {
      push(
        `- **\`${entry.branch}\` 冲突未解**：脚本不做自动解冲突，请人工在 \`${repo}\` 里解完后重跑（重跑会跳过已合入的分支）。冲突文件与合同查表结果见 §2.${entries.indexOf(entry) + 1}。`,
      )
    } else if (entry.status === 'gate-failed') {
      const bad = entry.gates.find((g) => g.rc !== 0)
      push(
        `- **\`${entry.branch}\` 门禁红**：${bad ? `\`${bad.cmd}\`（rc=${bad.rc}）` : '见 §2'}。修完在 \`${repo}\` 里重跑本脚本即可继续后面的分支。`,
      )
    } else if (entry.status === 'missing') {
      push(`- **\`${entry.branch}\` 不存在**：分支名解析不到提交，核对名字后再跑。`)
    } else if (entry.status === 'dirty') {
      push(`- **\`${entry.branch}\` 未合并**：目标检出有未提交改动，先清理工作区再跑。`)
    } else {
      push(`- **\`${entry.branch}\` 失败**：见 §2.${entries.indexOf(entry) + 1}。`)
    }
  }
  for (const entry of entries) {
    if (entry.status === 'skipped') {
      push(`- \`${entry.branch}\` 之前已经合入（\`git merge-base --is-ancestor\` 为真），本次跳过。`)
    }
  }
  if (entries.filter((e) => e.status === 'pending').length) {
    push('- 后续分支未处理（前面的分支失败即停）：' +
      entries
        .filter((e) => e.status === 'pending')
        .map((e) => `\`${e.branch}\``)
        .join('、'))
  }
  if (finalReview && finalReview.status === 'request-changes') {
    push(
      `- **跨模型终评 request_changes**：停车，没有 push / 开 PR。findings 见 §4 与终评报告；处理完在 \`${repo}\` 重跑本脚本（已合入分支幂等跳过，终评会重新跑）。`,
    )
  }
  if (finalReview && finalReview.status === 'unreadable') {
    push(
      '- **终评 verdict 读不出**：按拦截处理（宁可拦错、不可放错）。人工核对 §4 的原始输出后：要修就修完重跑；确认没问题就 `--skip-final-review` 显式跳过并自己签字。',
    )
  }
  if (finalReview && finalReview.status === 'failed') {
    push(
      `- **终评没做成（CC 调用失败，rc=${finalReview.ccRc}）**：是评审没发生，不是评审说了什么。看 §4 的 stderr 尾部，修好现场重跑。`,
    )
  }
  if (!pushRequested) {
    push('- 本次没有 `--push`：只合进了本地，没有推远端，也没有开 PR。')
  }
  if (pushResult && pushResult.status !== '已推送') {
    if (pushResult.blockedByReview) {
      push(
        `- push 被终评拦下（${pushResult.detail}）：findings 处理完重跑列车，别绕过终评人工推。`,
      )
    } else {
      push(`- push 未完成（${pushResult.status}）：远端没有这条合并，需要人自己推。`)
    }
  }
  if (prResult && prResult.status !== '已开 PR') {
    push(`- PR 未开成（${prResult.status}）：需要人自己开，或者带上 \`--push\` 重跑。`)
  }
  push('- 报告本身要提交到分支上；合并提交已经在目标检出的当前分支上。')
  push()

  push('## 6. 口径与说明')
  push()
  push('- 合并：`git merge --no-ff --no-edit <分支>`，串行逐条；冲突即失败，不自动解。')
  push('- 冲突合同查表（L3）：冲突时读目标检出的 `docs/sac-conflict-contracts.json`，命中输出该文件合同（拥有段 / 让位规则 / 核对清单），未命中输出「无合同，需副驾裁决」；查表只是停止前多输出信息，不改「冲突即停」。')
  push('- 门禁顺序：`npm run build:task-engine` → typecheck ×3 → 全量 `npx jest --maxWorkers=4`。')
  push('- 幂等：`git merge-base --is-ancestor <分支> HEAD` 为真就跳过这条分支。')
  push('- CPU 锁：`SAC_CPU_LOCK` 指向的锁脚本用于串行化 CPU 密集型门禁；未设则不加锁。')
  push('- 波级跨模型终评（W6）：切片全合入后、进 master（push / PR）前自动跑一轮终评（快评模式：只验本轮 diff 闭环）；`verdict: approve` 才放行，request_changes / verdict 读不出 / CC 调用失败都停车不 push。`--skip-final-review` 显式跳过（跳过 = 人签字放行）。终评是 LLM 调用，不占 CPU 锁。')
  push(`- 终评模型：\`${FINAL_REVIEW_MODEL_ENV}\` 可覆盖（缺省 \`${FINAL_REVIEW_MODEL_DEFAULT}\`）；测试 / 特殊现场可用 \`${FINAL_REVIEW_CMD_ENV}\` 注入命令（生产不要设）。`)
  push(`- 终评报告：\`<repo>/reports/sac/REVIEW-final-<日期>.md\`（同日重跑撞名加 \`-run-<时刻>\` 后缀；\`${FINAL_REVIEW_REPORT_ENV}\` 可整体改路径）。`)
  for (const note of notes) push(`- ${note}`)
  push()

  return lines.join('\n')
}

const STATUS_LABEL = {
  merged: '已合入（门禁全绿）',
  skipped: '已跳过（已合入，幂等）',
  conflict: '失败（合并冲突）',
  'merge-failed': '失败（合并命令报错）',
  'gate-failed': '失败（门禁红）',
  missing: '失败（分支不存在）',
  dirty: '失败（工作区不干净）',
  pending: '未处理（前面的失败让它停了）',
}

function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) {
    process.stdout.write(USAGE)
    return
  }
  if (!opts.repo) fail('缺 --repo')
  if (!opts.branches.length) fail('缺 --branches')
  if (!opts.out) fail('缺 --out')

  const repo = path.resolve(opts.repo)
  if (!existsSync(repo) || !statSync(repo).isDirectory()) {
    fail(`--repo 不是目录：${repo}`)
  }
  const tailLines = Number.parseInt(process.env.SAC_MT_TAIL_LINES ?? '20', 10) || 20
  const startedAt = new Date().toISOString().replace('T', ' ').slice(0, 19)

  const base = resolveBase(repo, opts.base)
  const branchName = currentBranch(repo)
  const head = git(repo, ['rev-parse', 'HEAD'])
  const notes = []

  const entries = []
  let exitCode = 0
  let stopped = false

  for (const branch of opts.branches) {
    const entry = { branch, status: 'pending', conflicts: [], gates: [] }
    entries.push(entry)
    if (stopped) continue

    const rev = git(repo, ['rev-parse', '--verify', `${branch}^{commit}`])
    if (rev.rc !== 0) {
      entry.status = 'missing'
      entry.detail = `分支解析不到提交：${rev.output.trim()}`
      exitCode = 1
      stopped = true
      continue
    }
    entry.branchSha = rev.stdout.trim()

    const headSha = git(repo, ['rev-parse', 'HEAD']).stdout.trim()
    if (isAncestor(repo, entry.branchSha, headSha)) {
      entry.status = 'skipped'
      entry.detail = '已经是当前头的祖先（幂等跳过）'
      continue
    }

    const dirty = workingTreeDirty(repo)
    if (dirty.dirty) {
      entry.status = 'dirty'
      entry.detail = `目标检出有未提交改动，先清理：\n\`\`\`\n${dirty.lines}\n\`\`\``
      exitCode = 1
      stopped = true
      continue
    }

    const merge = git(repo, ['merge', '--no-ff', '--no-edit', branch])
    entry.mergeOutput = tail(merge.output, tailLines)
    if (merge.rc !== 0) {
      entry.conflicts = conflictedFiles(repo)
      // L3 冲突合同查表：停止前多输出信息（命中 → 合同；未命中 → 无合同，需副驾裁决）。
      // 查表只读不动现场；下面照旧 abort + 停，语义不变。
      entry.contractLookup = lookupConflictContracts(repo, entry.conflicts)
      printConflictContracts(entry.contractLookup)
      const abort = git(repo, ['merge', '--abort'])
      entry.status = entry.conflicts.length ? 'conflict' : 'merge-failed'
      entry.detail = entry.conflicts.length
        ? `合并冲突；已执行 \`git merge --abort\`（${abort.rc === 0 ? '成功' : '失败：' + abort.output.trim()}），工作区已还原`
        : `合并命令失败：${merge.output.trim()}${abort.rc === 0 ? '（已 abort）' : ''}`
      exitCode = 1
      stopped = true
      continue
    }

    entry.mergeCommit = git(repo, ['rev-parse', 'HEAD']).stdout.trim()
    entry.status = 'merged-pending-gates'
    entry.gates = runGates(repo, tailLines)
    const failedGate = entry.gates.find((gate) => gate.rc !== 0)
    if (failedGate) {
      entry.status = 'gate-failed'
      entry.detail = `门禁 \`${failedGate.cmd}\` 红（rc=${failedGate.rc}），后面的分支不再处理`
      exitCode = 1
      stopped = true
      continue
    }
    entry.status = 'merged'
  }

  const finalHead = git(repo, ['rev-parse', 'HEAD']).stdout.trim()
  let finalDiffCheck = null
  let finalReview = null
  let push = null
  let pr = null

  if (exitCode === 0) {
    const diffCheck = git(repo, ['diff', '--check', `${base.ref}..HEAD`])
    finalDiffCheck = { rc: diffCheck.rc, tail: tail(diffCheck.output, tailLines) }
    if (diffCheck.rc !== 0) {
      exitCode = 1
      notes.push('`git diff --check` 报了空白问题，合并没有停在这一步之前，但这一条算失败。')
    }

    // —— W6 波级终评：切片全合入后、进 master（push / PR）前。前面已红就不烧这次调用。——
    if (exitCode === 0) {
      if (!opts.finalReview) {
        finalReview = { status: 'skipped', note: '--skip-final-review 显式跳过，这一轮没有跨模型终评背书' }
        process.stdout.write('[merge-train] 终评：--skip-final-review，跳过\n')
      } else {
        process.stdout.write('[merge-train] 波内切片全合入，开始跨模型终评（快评模式，只验本轮 diff）\n')
        finalReview = runFinalReview({ repo, base, branchName, entries, tailLines })
        if (finalReview.status === 'approved') {
          process.stdout.write('[merge-train] 终评 verdict：approve —— 放行\n')
        } else if (finalReview.status === 'request-changes') {
          process.stdout.write(
            `[merge-train] 终评 verdict：request_changes —— 停车，没有 push / 开 PR（findings ${finalReview.findings.length} 条）\n`,
          )
          for (const f of finalReview.findings.slice(0, 32)) {
            process.stdout.write(`[merge-train]   - [${f.severity}] ${f.text}\n`)
          }
        } else if (finalReview.status === 'unreadable') {
          process.stdout.write('[merge-train] 终评 verdict 读不出 —— 按拦截处理，没有 push / 开 PR\n')
        } else {
          process.stdout.write(
            `[merge-train] 终评没做成（rc=${finalReview.ccRc}）—— 按拦截处理，没有 push / 开 PR\n`,
          )
        }
        if (finalReview.status !== 'approved') exitCode = 1
      }
    } else {
      notes.push('`git diff --check` 红，终评没有跑（本轮已判失败，不烧这次 LLM 调用）。')
    }

    if (opts.push && finalDiffCheck.rc === 0) {
      const reviewAllowsPush =
        !finalReview || finalReview.status === 'approved' || finalReview.status === 'skipped'
      if (!reviewAllowsPush) {
        push = {
          status: '未推送',
          blockedByReview: true,
          detail: `跨模型终评没放行（${FINAL_REVIEW_STATUS_LABEL[finalReview.status] ?? finalReview.status}），按「approve 才放行」不 push`,
        }
        notes.push('终评没放行：没有 push / 开 PR。这条合并按合同不该进 master，也别绕过终评人工推。')
      } else {
        const protectedBranch = branchName === 'master' || branchName === 'main'
        if (protectedBranch) {
          push = { status: '已拒绝', detail: `当前分支是 \`${branchName}\`，按铁律不推 master/main` }
          notes.push('push 被拒：目标检出在 master/main 上。')
          exitCode = 1
        } else {
          const pushRes = git(repo, ['push', 'origin', 'HEAD'])
          push = {
            status: pushRes.rc === 0 ? '已推送' : '推送失败',
            detail: pushRes.rc === 0 ? `推到 \`origin/${branchName}\`` : pushRes.output.trim(),
            output: tail(pushRes.output, tailLines),
          }
          if (pushRes.rc !== 0) {
            notes.push('push 失败：远端没有这条合并，需要人自己推（这一条算失败）。')
            exitCode = 1
          } else {
            const gh = runShell('gh pr create --base master --fill', repo)
            pr = {
              status: gh.rc === 0 ? '已开 PR' : '开 PR 失败',
              detail: gh.rc === 0 ? 'gh pr create --base master --fill 成功' : (gh.error || gh.output.trim()),
              output: tail(gh.output, tailLines),
            }
            if (gh.rc !== 0) {
              notes.push('`gh` 不可用或开 PR 失败：不影响退出码，需要人自己开 PR。')
            }
          }
        }
      }
    } else if (opts.push) {
      notes.push('`git diff --check` 没通过，没有 push / 开 PR。')
    }
  } else {
    notes.push('有失败，没有跑 `git diff --check`，也没有 push / 开 PR。')
  }

  const finishedAt = new Date().toISOString().replace('T', ' ').slice(0, 19)
  const report = renderReport({
    startedAt,
    finishedAt,
    repo,
    base,
    head: head.stdout.trim(),
    branchName,
    pushRequested: opts.push,
    entries,
    finalHead,
    finalDiffCheck,
    finalReview,
    push,
    pr,
    exitCode,
    notes,
  })

  const outPath = path.resolve(opts.out)
  mkdirSync(path.dirname(outPath), { recursive: true })
  writeFileSync(outPath, report, 'utf8')

  process.stdout.write(`[merge-train] 报告已写到 ${outPath}\n`)
  process.stdout.write(`[merge-train] 最终头 ${finalHead}｜退出码 ${exitCode}\n`)
  process.exit(exitCode)
}

main()
