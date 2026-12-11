#!/usr/bin/env node
/**
 * SAC 发版与回滚（D10）
 * ---------------------------------------------------------------------------
 * 把「打 tag → 部署检出切 tag → 重启 stratix-autopilot → 冒烟门禁 → 失败回滚」
 * 的既有手工流程做成一个可重复执行的脚本。
 *
 * 用法：
 *   node scripts/sac-release.mjs release --version <tag> [--ref <ref>] [--out <报告路径>] [--full]
 *   node scripts/sac-release.mjs smoke [--full]
 *   node scripts/sac-release.mjs rollback [--out <报告路径>]
 *
 * 子命令：
 *   release   master（或 --ref 指定的提交）打 annotated tag → 部署检出 checkout 该 tag
 *             → systemctl --user 重启服务 → 冒烟门禁（API success + 服务 active +
 *             NRestarts 未增）→ 输出发版报告。冒烟（或 checkout / restart）失败时
 *             **自动回滚**到上一个 tag 并把回滚结果写进同一份报告，退出码非 0。
 *   smoke     只跑冒烟门禁（可单独验证当前部署）。
 *   rollback  回滚到上一个可用 tag（按创建时间排序取比当前部署更旧的一个；当前部署
 *             不在 tag 列表里则回到最新 tag）→ 重启 → 冒烟 → 报告。
 *
 * --full 档（W8）：smoke / release 可加 --full —— 轻量冒烟绿之后再跑真机四项冒烟
 *   （scripts/sac-smoke-full.mjs：tools/list 工具面 / 入队 / 认领签发 / 带令牌交付 + 清理），
 *   四项或清理任一红 ⇒ 冒烟整体红；release 里即发版失败并走自动回滚。轻量冒烟红时跳过
 *   真机四项（服务都没起来，没有可测的端点）。rollback 不受 --full 影响（救场永远轻量）。
 *
 * 设计约束（承 scripts/sac-merge-train.mjs 同款纪律）：
 *   · 只用 node 内置模块，无第三方依赖。
 *   · 纯函数（tag 列表解析 / 冒烟判定 / 回滚选择）从本文件 export，用例直接测；
 *     systemctl / curl 可执行文件用环境变量注入 stub（见下）。
 *   · 门禁真实可失败：API 非 success / 服务非 active / NRestarts 增长 ⇒ 报告 failure
 *     并 exit 非 0。
 *   · 不 push、不动工作检出的分支；只写 tag（refs/tags 全仓库共享，部署检出立即可见）
 *     和部署检出的 HEAD。
 *
 * 环境变量（给端到端用例与特殊现场用）：
 *   SAC_RELEASE_DEPLOY          部署检出路径，缺省 /home/hotjp/Work/stratix-autopilot
 *   SAC_RELEASE_SERVICE         systemd 单元名，缺省 stratix-autopilot.service
 *   SAC_RELEASE_SMOKE_URL       冒烟 URL，缺省 http://127.0.0.1:7724/api/tasks
 *                               （autopilot 实例 PORT=7724 来自 transient 单元 Environment）
 *   SAC_RELEASE_PREFIX          发版 tag 前缀，缺省 v-（排除仓里既有的 v3.2 等非发版 tag）
 *   SAC_RELEASE_SYSTEMCTL       systemctl 可执行文件（测试注入假 stub）
 *   SAC_RELEASE_CURL            curl 可执行文件（测试注入假 stub）
 *   SAC_RELEASE_SMOKE_TRIES     冒烟轮询次数，缺省 30
 *   SAC_RELEASE_SMOKE_INTERVAL_MS  轮询间隔毫秒，缺省 2000（服务 tsx 冷启动要几秒）
 *   SAC_RELEASE_TAIL_LINES      报告里每步保留的输出尾行数，缺省 20
 *   SAC_RELEASE_SMOKE_FULL_TIMEOUT  真机四项冒烟子进程的超时毫秒，缺省 300000
 *   SAC_RELEASE_SMOKE_FULL_SCRIPT   真机四项冒烟脚本路径，缺省与本脚本同目录的 sac-smoke-full.mjs
 *
 * 真机四项冒烟脚本继承本进程的环境变量（STRATIX_MCP_URL 等原样传下去）。
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const USAGE = `用法：
  node scripts/sac-release.mjs <子命令> [参数]

子命令：
  release --version <tag> [--ref <ref>] [--out <报告路径>] [--full]
      打 tag 并发版：master（或 --ref 指定的提交）→ 部署检出 → 重启服务 → 冒烟。
      失败自动回滚到上一个 tag。
  smoke [--full]
      只跑冒烟门禁（API success + 服务 active + NRestarts 未增）。
  rollback [--out <报告路径>]
      回滚到上一个可用 tag（按 tag 创建时间，比当前部署旧一个）。

参数：
  --full           追加真机四项冒烟（scripts/sac-smoke-full.mjs）：轻量冒烟绿之后再跑，
                   任一红 ⇒ 冒烟整体红；release 即发版失败并自动回滚
  --version <tag>  发版 tag 名（须匹配前缀 ${'v-'}，如 v-wave-c）
  --ref <ref>      打 tag 的目标提交，缺省 master
  --repo <路径>    tag 目标仓库（refs 共享，任一检出皆可），缺省当前目录
  --deploy <路径>  部署检出，缺省 /home/hotjp/Work/stratix-autopilot
  --service <名>   systemd 单元名，缺省 stratix-autopilot.service
  --out <路径>     markdown 报告输出路径，缺省 reports/sac/release-<子命令>-<时间>.md
  --prefix <前缀>  发版 tag 前缀过滤，缺省 v-
  -h/--help        打印本用法

退出码：
  0  成功（冒烟全绿）
  1  失败（冒烟红 / 回滚红 / checkout / restart / tag 失败；报告里有明细）
  2  用法错误
`

/** tag 名合法性：字母数字开头，只许字母数字与 . _ -（git ref 语义安全）。 */
const TAG_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------

function fail(message, code = 2) {
  process.stderr.write(`${message}\n\n${USAGE}`)
  process.exit(code)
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
function git(repo, args, timeoutMs = 120000) {
  const res = spawnSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: timeoutMs,
  })
  return {
    rc: res.status === null ? 1 : res.status,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    output: `${res.stdout || ''}${res.stderr || ''}`,
    error: res.error ? String(res.error.message || res.error) : null,
  }
}

/** 跑一条外部命令（systemctl / curl 及注入的 stub）。 */
function runCmd(exe, args, timeoutMs = 60000) {
  const started = Date.now()
  const res = spawnSync(exe, args, {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    timeout: timeoutMs,
  })
  return {
    rc: res.status === null ? (res.error ? 127 : 1) : res.status,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    error: res.error ? String(res.error.message || res.error) : null,
    durationMs: Date.now() - started,
  }
}

// ---------------------------------------------------------------------------
// 纯函数（用例直测的部分）
// ---------------------------------------------------------------------------

/**
 * 解析 `git for-each-ref refs/tags --sort=-creatordate` 的输出。
 * 行格式：name<TAB>creatordate:unix<TAB>*objectname<TAB>objectname
 * （annotated tag 的 *objectname 是被指提交；lightweight tag 该列为空，用 objectname。）
 * 返回 {name, createdAt, sha}[]，新的在前（稳定排序，同秒保持输入序）。
 */
export function parseTagList(forEachRefOutput) {
  const tags = []
  for (const line of String(forEachRefOutput ?? '').split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const [name, ts, deref, direct] = trimmed.split('\t')
    if (!name) continue
    tags.push({
      name,
      createdAt: Number.parseInt(ts, 10) || 0,
      sha: deref || direct || '',
    })
  }
  tags.sort((a, b) => b.createdAt - a.createdAt)
  return tags
}

/** 只留发版前缀的 tag（缺省 v-，把仓里既有的 v3.2 之类排除在外）。 */
export function filterTagsByPrefix(tags, prefix) {
  if (!prefix) return tags
  return tags.filter((tag) => tag.name.startsWith(prefix))
}

/**
 * 回滚目标选择。tags 必须新→旧排列。
 *   · 当前部署是列表里的一个 → 取它后面（更旧）那个；
 *   · 当前部署不在列表里（没打 tag / 前缀外）→ 回到最新 tag（回到已知最近发版点）；
 *   · 已是最旧 → no older tag 可回，失败；
 *   · 列表为空 → 失败。
 */
export function chooseRollbackTag(tags, currentTag) {
  if (!tags.length) {
    return { ok: false, reason: 'no-tags', message: '前缀内没有任何 tag，无处可回。' }
  }
  const index = currentTag ? tags.findIndex((tag) => tag.name === currentTag) : -1
  if (index === -1) {
    return {
      ok: true,
      tag: tags[0],
      reason: 'current-not-tagged',
      message: `当前部署${currentTag ? `（${currentTag}）` : ''}不在发版 tag 列表里，回退到最新 tag ${tags[0].name}。`,
    }
  }
  if (index + 1 >= tags.length) {
    return {
      ok: false,
      reason: 'oldest',
      message: `${currentTag} 已是最旧发版 tag，没有更旧的可用点可回。`,
    }
  }
  const target = tags[index + 1]
  return {
    ok: true,
    tag: target,
    reason: 'previous',
    message: `回退到上一个 tag ${target.name}（${index + 1} 处于列表第 ${index + 1} 位）。`,
  }
}

/**
 * 冒烟 API 响应判定：curl 退出码 0 + 响应是 JSON + success===true + data.tasks 是数组。
 * 返回 {ok, detail, taskCount?}。
 */
export function parseSmokeResponse(res) {
  const { rc, stdout, stderr } = res ?? {}
  if (typeof rc !== 'number' || rc !== 0) {
    return {
      ok: false,
      detail: `curl 失败 rc=${rc ?? '?'}${stderr ? `：${stderr.trim().slice(0, 200)}` : ''}`,
    }
  }
  let body
  try {
    body = JSON.parse(stdout)
  } catch {
    return { ok: false, detail: `响应不是 JSON：${String(stdout).trim().slice(0, 120) || '（空）'}` }
  }
  if (body?.success !== true) {
    return { ok: false, detail: `success !== true（body=${String(stdout).trim().slice(0, 120)}）` }
  }
  if (!Array.isArray(body?.data?.tasks)) {
    return { ok: false, detail: 'data.tasks 不是数组（口径不符）' }
  }
  return { ok: true, detail: `success=true，tasks ${body.data.tasks.length} 条`, taskCount: body.data.tasks.length }
}

/**
 * 解析 `systemctl --user show <svc> -p ActiveState -p SubState -p NRestarts -p MainPID`
 * 的输出（Key=Value 每行一对）。按名取值，不依赖 systemctl 的属性输出顺序
 * （真机踩过：--value 行序会被 systemctl 重排，按行序解析会把 MainPID 当成 NRestarts）。
 * 读不到（空输出 / 单元不存在 / 没有 ActiveState）返回 null。
 */
export function parseServiceProps(stdout) {
  const props = {}
  for (const line of String(stdout ?? '').split('\n')) {
    const idx = line.indexOf('=')
    if (idx <= 0) continue
    props[line.slice(0, idx).trim()] = line.slice(idx + 1).trim()
  }
  if (!props.ActiveState) return null
  return {
    activeState: props.ActiveState,
    subState: props.SubState ?? '',
    nRestarts: Number.parseInt(props.NRestarts, 10) || 0,
    mainPid: props.MainPID ?? '',
  }
}

/**
 * 冒烟门禁判定（三项，全部通过才算绿）：
 *   1. API：GET /api/tasks success
 *   2. 服务：ActiveState === 'active'
 *   3. NRestarts：未比重启前增长（增长 ⇒ 服务在冒烟窗口内崩过被 systemd 拉起）
 */
export function judgeSmoke({ api, serviceProps, nRestartsBefore }) {
  const checks = [
    {
      key: 'api',
      label: 'GET /api/tasks success',
      ok: Boolean(api?.ok),
      detail: api?.detail ?? '（没拿到响应）',
    },
    {
      key: 'active',
      label: '服务 ActiveState=active',
      ok: serviceProps?.activeState === 'active',
      detail: serviceProps
        ? `ActiveState=${serviceProps.activeState} SubState=${serviceProps.subState} MainPID=${serviceProps.mainPid}`
        : '（读不到服务状态：单元可能不存在）',
    },
    {
      key: 'nRestarts',
      label: 'NRestarts 未增长',
      ok: (serviceProps?.nRestarts ?? Number.POSITIVE_INFINITY) <= (nRestartsBefore ?? 0),
      detail: `before=${nRestartsBefore ?? '?'} after=${serviceProps?.nRestarts ?? '?'}`,
    },
  ]
  return { ok: checks.every((check) => check.ok), checks }
}

// ---------------------------------------------------------------------------
// 报告渲染（纯字符串拼接，用例可断言内容）
// ---------------------------------------------------------------------------

const CHECK_LABEL = {
  api: 'API success',
  active: '服务 active',
  nRestarts: 'NRestarts 未增',
}

function renderStepTable(steps) {
  const lines = []
  lines.push('| 步骤 | 命令 | 退出码 | 耗时 | 输出尾部 |')
  lines.push('|---|---|---|---|---|')
  for (const step of steps) {
    const tailText = step.tail ? step.tail.replace(/\|/g, '\\|').replace(/\n/g, '<br>') : '（无输出）'
    lines.push(`| ${step.label} | \`${step.cmd}\` | ${step.rc} | ${step.durationMs ?? '—'} ms | ${tailText} |`)
  }
  return lines
}

function renderSmokeSection(smoke) {
  if (!smoke) {
    return ['- （没跑到冒烟：前面的步骤就失败了）']
  }
  const lines = []
  lines.push(`- 轮询：${smoke.tries} 次（间隔 ${smoke.intervalMs} ms），耗时 ${smoke.elapsedMs} ms`)
  lines.push(`- 判定：**${smoke.judge?.ok ? 'PASS' : 'FAIL'}**`)
  lines.push()
  lines.push('| 检查项 | 结果 | 明细 |')
  lines.push('|---|---|---|')
  for (const check of smoke.judge?.checks ?? []) {
    lines.push(`| ${CHECK_LABEL[check.key] ?? check.key} | ${check.ok ? '✅' : '❌'} | ${check.detail.replace(/\|/g, '\\|')} |`)
  }
  return lines
}

function renderSmokeFullSection(gate) {
  if (!gate) return []
  if (gate.skipped) {
    return [`- （跳过：${gate.reason}）`]
  }
  const lines = []
  lines.push(`- 判定：**${gate.ok ? 'PASS' : 'FAIL'}**（子进程退出码 ${gate.rc}，耗时 ${gate.durationMs} ms）`)
  if (gate.reportPath) lines.push(`- 四项明细报告：\`${gate.reportPath}\``)
  lines.push('- 脚本输出尾部：')
  lines.push('')
  lines.push('```')
  for (const line of String(gate.tail ?? '').split('\n')) lines.push(line)
  lines.push('```')
  return lines
}

export function renderReport(run) {
  const lines = []
  const push = (...ls) => lines.push(...ls)
  // 节号动态编：--full 档在冒烟门禁后多一节「真机四项」，后面的节顺延；
  // 没跑 --full 时编号与既有报告逐字节一致。
  let section = 3
  const head = (title) => {
    push(`## ${section}. ${title}`)
    push()
    section += 1
  }

  push(`# SAC 发版报告（${run.command}）`)
  push()
  push(`> 子命令：\`${run.command}\`｜tag：\`${run.tag ?? '—'}\`（\`${run.tagSha ?? '—'}\`）｜部署检出：\`${run.deploy}\`｜服务：\`${run.service}\``)
  push(`> 冒烟口：\`${run.smokeUrl}\`｜tag 目标 ref：\`${run.ref ?? '—'}\`（\`${run.refSha ?? '—'}\`）`)
  push(`> 开始：${run.startedAt}｜结束：${run.finishedAt}｜退出码：${run.exitCode}`)
  push()

  push('## 0. 结论')
  push()
  push(`- ${run.verdict}`)
  if (run.rollback) {
    push(`- **自动回滚**：${run.rollback.verdict}（目标 \`${run.rollback.tag}\`，冒烟 ${run.rollback.smoke?.judge?.ok ? 'PASS' : 'FAIL'}）`)
  }
  push()

  push('## 1. 步骤时间线')
  push()
  push(...renderStepTable(run.steps))
  push()

  push('## 2. 冒烟门禁')
  push()
  push(...renderSmokeSection(run.smoke))
  push()

  if (run.smokeFull) {
    head('真机四项冒烟（--full）')
    push(...renderSmokeFullSection(run.smokeFull))
    push()
  }

  if (run.rollback) {
    head('自动回滚')
    push(`- 原因：${run.rollback.cause}`)
    push(`- 目标：\`${run.rollback.tag}\`（\`${run.rollback.tagSha ?? '—'}\`）—— ${run.rollback.choiceMessage}`)
    push(`- 结论：${run.rollback.verdict}`)
    push()
    push('回滚步骤：')
    push()
    push(...renderStepTable(run.rollback.steps))
    push()
    push('回滚冒烟：')
    push()
    push(...renderSmokeSection(run.rollback.smoke))
    push()
    head('留给人的提示')
    for (const note of run.notes) push(`- ${note}`)
    push()
    head('口径与说明')
    push(...(run.footnotes ?? []))
    push()
    return lines.join('\n')
  }

  head('留给人的提示')
  for (const note of run.notes) push(`- ${note}`)
  push()
  head('口径与说明')
  push(...(run.footnotes ?? []))
  push()
  return lines.join('\n')
}

const FOOTNOTES = [
  '- tag 打成 annotated（`git tag -a`），refs/tags 全仓库共享（部署检出是同仓库 worktree），立即可见、无需 fetch/push。',
  '- 重启走 `systemctl --user restart`：服务是 systemd-run 创建的 transient 单元，systemd-run 本身没有 restart 子命令；单元的 PORT/DATA_DIR 等 Environment 在重启间保持。',
  '- 冒烟三项全过才算绿：API success（且 data.tasks 是数组）、ActiveState=active、NRestarts 相对重启前未增长（增长 ⇒ 冒烟窗口内服务崩过）。',
  '- 自动回滚触发：tag 已打上后，checkout / restart / 冒烟任一失败 —— 这些状态说明生产已经离开上一可用点，回滚比冒烟红更紧急。',
  '- 回滚后的失败 tag 保留不删：留给人工定位；修复后发下一个版本号，废弃 tag 由人工处置。',
  '- 本脚本不 push：master 合并与 push 属于列车流程（scripts/sac-merge-train.mjs），发版只消费已合并的 master。',
]

// ---------------------------------------------------------------------------
// 配置
// ---------------------------------------------------------------------------

function readConfig(opts) {
  return {
    repo: path.resolve(opts.repo || process.cwd()),
    deploy: path.resolve(opts.deploy || process.env.SAC_RELEASE_DEPLOY || '/home/hotjp/Work/stratix-autopilot'),
    service: opts.service || process.env.SAC_RELEASE_SERVICE || 'stratix-autopilot.service',
    smokeUrl: process.env.SAC_RELEASE_SMOKE_URL || 'http://127.0.0.1:7724/api/tasks',
    prefix: opts.prefix || process.env.SAC_RELEASE_PREFIX || 'v-',
    systemctl: process.env.SAC_RELEASE_SYSTEMCTL || 'systemctl',
    curl: process.env.SAC_RELEASE_CURL || 'curl',
    smokeTries: Number.parseInt(process.env.SAC_RELEASE_SMOKE_TRIES ?? '30', 10) || 30,
    smokeIntervalMs: Number.parseInt(process.env.SAC_RELEASE_SMOKE_INTERVAL_MS ?? '2000', 10) || 2000,
    tailLines: Number.parseInt(process.env.SAC_RELEASE_TAIL_LINES ?? '20', 10) || 20,
    full: opts.full === true,
    smokeFullScript: path.resolve(
      process.env.SAC_RELEASE_SMOKE_FULL_SCRIPT
        || path.join(path.dirname(fileURLToPath(import.meta.url)), 'sac-smoke-full.mjs'),
    ),
    smokeFullTimeoutMs: Number.parseInt(process.env.SAC_RELEASE_SMOKE_FULL_TIMEOUT ?? '300000', 10) || 300000,
    out: opts.out || '',
  }
}

/**
 * 真机四项冒烟门禁（W8 --full 档）：子进程跑 scripts/sac-smoke-full.mjs，
 * 继承本进程环境（STRATIX_MCP_URL 等原样传下去）。rc 0 = 绿；非 0 = 红（尾部输出进报告）。
 * 脚本自己的 markdown 报告路径从它的 stdout 行里抓出来，给发版报告指路。
 */
export function parseSmokeFullOutput(stdout) {
  const hit = String(stdout ?? '').split('\n').find((line) => line.includes('报告已写到'))
  if (!hit) return null
  const idx = hit.indexOf('报告已写到')
  return hit.slice(idx + '报告已写到'.length).trim() || null
}

function runSmokeFullGate(cfg) {
  const res = runCmd(process.execPath, [cfg.smokeFullScript], cfg.smokeFullTimeoutMs)
  const reportPath = parseSmokeFullOutput(res.stdout)
  const output = `${res.stdout}${res.stderr}`.trim()
  return {
    ok: res.rc === 0,
    rc: res.rc,
    durationMs: res.durationMs,
    tail: tail(output, cfg.tailLines),
    reportPath,
    script: cfg.smokeFullScript,
  }
}

function systemctlShowArgs(cfg) {
  // 不用 --value：systemctl 会按自己的规范序重排属性列，--value 纯行输出没法按名对号；
  // Key=Value 形式按名解析，列序无关。
  return [
    '--user',
    'show',
    cfg.service,
    '-p',
    'ActiveState',
    '-p',
    'SubState',
    '-p',
    'NRestarts',
    '-p',
    'MainPID',
  ]
}

function step(label, cmd, result) {
  return {
    label,
    cmd,
    rc: result.rc,
    durationMs: result.durationMs,
    output: result.output ?? `${result.stdout ?? ''}${result.stderr ?? ''}`,
    tail: tail(result.output ?? `${result.stdout ?? ''}${result.stderr ?? ''}`, 8),
  }
}

// ---------------------------------------------------------------------------
// 流程件
// ---------------------------------------------------------------------------

/** 读服务当前属性（单元不存在 ⇒ null）。 */
function readServiceProps(cfg) {
  const res = runCmd(cfg.systemctl, systemctlShowArgs(cfg), 20000)
  if (res.rc !== 0) return null
  return parseServiceProps(res.stdout)
}

/**
 * 冒烟门禁：轮询 API（容忍 tsx 冷启动），然后读服务状态做三项判定。
 * nRestartsBefore 由调用方在 restart 之前取好传入。
 */
function pollAndJudge(cfg, nRestartsBefore) {
  const started = Date.now()
  let attempts = 0
  let api = null
  for (;;) {
    const res = runCmd(cfg.curl, ['-fsS', '-m', '10', cfg.smokeUrl], 20000)
    attempts += 1
    api = parseSmokeResponse({ rc: res.rc, stdout: res.stdout, stderr: res.stderr })
    if (api.ok || attempts >= cfg.smokeTries) break
    sleepSync(cfg.smokeIntervalMs)
  }
  const serviceProps = readServiceProps(cfg)
  const judge = judgeSmoke({ api, serviceProps, nRestartsBefore })
  return {
    tries: attempts,
    intervalMs: cfg.smokeIntervalMs,
    elapsedMs: Date.now() - started,
    api,
    serviceProps,
    judge,
  }
}

/** 发版 tag 列表（解析 + 前缀过滤），新→旧。 */
function listReleaseTags(cfg) {
  const res = git(cfg.repo, [
    'for-each-ref',
    'refs/tags',
    '--sort=-creatordate',
    '--format=%(refname:short)%09%(creatordate:unix)%09%(*objectname)%09%(objectname)',
  ])
  if (res.rc !== 0) return { ok: false, error: `git for-each-ref 失败：${res.stderr.trim()}`, tags: [] }
  return { ok: true, tags: filterTagsByPrefix(parseTagList(res.stdout), cfg.prefix) }
}

/** 当前部署检出的 tag 名（不在前缀内 / 没打 tag ⇒ null）。 */
function deployedTagName(cfg) {
  const res = git(cfg.deploy, ['describe', '--tags', '--exact-match', 'HEAD'])
  if (res.rc !== 0) return null
  const name = res.stdout.trim()
  return name.startsWith(cfg.prefix) ? name : null
}

/** 部署检出切 tag（分离头；跟踪文件脏则拒绝，未跟踪文件不管——git 自己会挡覆盖）。 */
function checkoutDeployTag(cfg, tagName) {
  const dirty = git(cfg.deploy, ['status', '--porcelain', '--untracked-files=no'])
  if (dirty.rc === 0 && dirty.stdout.trim()) {
    return {
      ok: false,
      step: step(`部署检出工作区脏（${tagName}）`, 'git status --porcelain --untracked-files=no', { ...dirty, durationMs: undefined }),
      detail: `部署检出有未提交改动，先清理再发版：\n${dirty.stdout.trim()}`,
    }
  }
  const checkout = git(cfg.deploy, ['checkout', '--detach', tagName])
  if (checkout.rc !== 0) {
    return { ok: false, step: step(`部署检出 checkout ${tagName}`, `git checkout --detach ${tagName}`, checkout), detail: checkout.output.trim() }
  }
  const head = git(cfg.deploy, ['rev-parse', 'HEAD'])
  return { ok: true, step: step(`部署检出 checkout ${tagName}`, `git checkout --detach ${tagName}`, checkout), headSha: head.stdout.trim() }
}

/** systemctl --user 重启 transient 单元。 */
function restartService(cfg) {
  const res = runCmd(cfg.systemctl, ['--user', 'restart', cfg.service], 120000)
  const output = `${res.stdout}${res.stderr}`.trim()
  return {
    ok: res.rc === 0,
    step: step('重启 stratix-autopilot', `systemctl --user restart ${cfg.service}`, { ...res, output }),
    detail: res.rc === 0 ? 'restart 成功' : output || res.error || 'restart 失败',
  }
}

// ---------------------------------------------------------------------------
// 子命令
// ---------------------------------------------------------------------------

function doSmoke(cfg) {
  const run = {
    command: 'smoke',
    tag: null,
    tagSha: null,
    ref: null,
    refSha: null,
    deploy: cfg.deploy,
    service: cfg.service,
    smokeUrl: cfg.smokeUrl,
    startedAt: nowStr(),
    steps: [],
    notes: [],
    footnotes: FOOTNOTES,
  }
  const deployedHead = git(cfg.deploy, ['rev-parse', 'HEAD'])
  const deployedTag = deployedTagName(cfg)
  run.tagSha = deployedHead.stdout.trim() || null
  run.tag = deployedTag
  const before = readServiceProps(cfg)
  const smoke = pollAndJudge(cfg, before?.nRestarts ?? 0)
  run.smoke = smoke
  let smokeFull = null
  if (cfg.full) {
    smokeFull = smoke.judge.ok
      ? runSmokeFullGate(cfg)
      : { ok: false, skipped: true, reason: '轻量冒烟红 —— 服务不可用，真机四项没有可测的端点', script: cfg.smokeFullScript }
    run.smokeFull = smokeFull
    run.notes.push('`--full` 档：轻量冒烟之外追加真机四项（tools/list / 入队 / 认领签发 / 带令牌交付 + 清理），任一红即冒烟红；四项明细见 sac-smoke-full 自己的报告。')
  }
  const fullOk = !cfg.full || smokeFull?.ok === true
  run.exitCode = smoke.judge.ok && fullOk ? 0 : 1
  run.verdict = smoke.judge.ok
    ? fullOk
      ? `当前部署（HEAD \`${run.tagSha}\`${deployedTag ? `，tag \`${deployedTag}\`` : '，无发版 tag'}）冒烟全绿（含真机四项）。`
      : '轻量冒烟绿，但真机四项冒烟红（--full）：端点活着，worker 拉取链路不可用（明细见 §3）。'
    : '冒烟门禁红了：当前部署不可用（明细见 §2）。'
  run.notes.push('`smoke` 只读不改：没动 tag、没动部署检出、没重启服务。')
  return finishRun(cfg, run)
}

function doRelease(cfg, tag, ref) {
  const run = {
    command: 'release',
    tag,
    tagSha: null,
    ref,
    refSha: null,
    deploy: cfg.deploy,
    service: cfg.service,
    smokeUrl: cfg.smokeUrl,
    startedAt: nowStr(),
    steps: [],
    notes: [],
    footnotes: FOOTNOTES,
    rollback: null,
  }

  // 1. 目标提交
  const resolve = git(cfg.repo, ['rev-parse', '--verify', `${ref}^{commit}`])
  run.steps.push(step(`解析目标提交 ${ref}`, `git rev-parse --verify ${ref}^{commit}`, resolve))
  if (resolve.rc !== 0) {
    run.exitCode = 1
    run.verdict = `失败：目标 ref \`${ref}\` 解析不到提交，tag 没打，部署没动。`
    run.notes.push(`核对 \`${ref}\` 是否存在于本仓库（本脚本不 fetch）。`)
    return finishRun(cfg, run)
  }
  run.refSha = resolve.stdout.trim()

  // 2. tag 名与占用检查
  if (!TAG_NAME_RE.test(tag)) {
    run.exitCode = 1
    run.verdict = `失败：tag 名 \`${tag}\` 不合法（字母数字开头，只许字母数字与 . _ -）。`
    return finishRun(cfg, run)
  }
  const exists = git(cfg.repo, ['rev-parse', '-q', '--verify', `refs/tags/${tag}`])
  if (exists.rc === 0) {
    run.exitCode = 1
    run.verdict = `失败：tag \`${tag}\` 已存在（${exists.stdout.trim()}），不覆盖。换一个版本号。`
    run.notes.push(`废弃 tag 的删除是人工决定：git tag -d ${tag}（本脚本永不删 tag）。`)
    return finishRun(cfg, run)
  }

  // 3. 打 annotated tag
  const tagging = git(cfg.repo, ['tag', '-a', tag, '-m', `SAC release ${tag} (${run.refSha.slice(0, 12)})`, run.refSha])
  run.steps.push(step(`打 tag ${tag}`, `git tag -a ${tag} -m '…' ${run.refSha.slice(0, 12)}`, tagging))
  if (tagging.rc !== 0) {
    run.exitCode = 1
    run.verdict = `失败：打 tag 报错，部署没动。`
    return finishRun(cfg, run)
  }
  run.tagSha = run.refSha

  // —— 从这里起部署已被意图改变，后面任何一步失败都触发自动回滚 ——
  let failed = false
  let failReason = ''

  // 4. 部署检出切 tag
  const checkout = checkoutDeployTag(cfg, tag)
  run.steps.push(checkout.step)
  if (!checkout.ok) {
    failed = true
    failReason = `部署检出 checkout 失败：${checkout.detail}`
  }

  let nRestartsBefore = null
  if (!failed) {
    nRestartsBefore = readServiceProps(cfg)?.nRestarts ?? 0
    // 5. 重启服务
    const restart = restartService(cfg)
    run.steps.push(restart.step)
    if (!restart.ok) {
      failed = true
      failReason = `服务重启失败：${restart.detail}`
    }
  }

  // 6. 冒烟门禁
  let smoke = null
  if (!failed) {
    smoke = pollAndJudge(cfg, nRestartsBefore ?? 0)
    run.smoke = smoke
    if (!smoke.judge.ok) {
      failed = true
      failReason = '冒烟门禁红（明细见 §2）'
    }
  }

  // 6b. 真机四项冒烟（--full 档）：轻量冒烟绿之后再跑；红 ⇒ 发版失败走自动回滚。
  let smokeFull = null
  if (!failed && cfg.full) {
    smokeFull = runSmokeFullGate(cfg)
    run.smokeFull = smokeFull
    if (!smokeFull.ok) {
      failed = true
      failReason = '真机四项冒烟红（--full，明细见 sac-smoke-full 的报告）'
    }
  }

  if (!failed) {
    run.exitCode = 0
    run.verdict = cfg.full
      ? `发版成功：\`${tag}\`（\`${run.tagSha}\`）已部署，冒烟全绿（含真机四项）。`
      : `发版成功：\`${tag}\`（\`${run.tagSha}\`）已部署，冒烟全绿。`
    if (cfg.full) run.notes.push('`--full` 档：真机四项（tools/list / 入队 / 认领签发 / 带令牌交付 + 清理）全绿才算发版成功。')
    run.notes.push(`出问题时回滚：node scripts/sac-release.mjs rollback（会回到 \`${tag}\` 的上一个 tag）。`)
    return finishRun(cfg, run)
  }

  // 7. 失败 ⇒ 自动回滚（回滚冒烟绿不改变 release 的失败判定）
  run.smoke = smoke
  const tags = listReleaseTags(cfg)
  const choice = chooseRollbackTag(tags.tags, tag)
  const rollback = {
    cause: failReason,
    tag: choice.ok ? choice.tag.name : null,
    tagSha: choice.ok ? choice.tag.sha : null,
    choiceMessage: choice.ok ? choice.message : choice.message,
    steps: [],
    smoke: null,
    verdict: '',
  }
  if (!choice.ok) {
    rollback.verdict = `无法回滚：${choice.message}`
    run.notes.push(`**自动回滚没跑成**：${choice.message} 生产可能停在坏版本上，需要人工立刻处置（查看服务日志 / 手工 checkout 上一可用点）。`)
  } else {
    run.notes.push(`自动回滚目标：\`${choice.tag.name}\`（${choice.message}）`)
    const rbCheckout = checkoutDeployTag(cfg, choice.tag.name)
    rollback.steps.push(rbCheckout.step)
    if (!rbCheckout.ok) {
      rollback.verdict = `回滚失败：部署检出 checkout \`${choice.tag.name}\` 报错：${rbCheckout.detail}`
      run.notes.push('**回滚 checkout 失败**：生产可能停在坏版本上，需要人工立刻处置。')
    } else {
      const rbBefore = readServiceProps(cfg)?.nRestarts ?? 0
      const rbRestart = restartService(cfg)
      rollback.steps.push(rbRestart.step)
      if (!rbRestart.ok) {
        rollback.verdict = `回滚失败：服务重启报错：${rbRestart.detail}`
        run.notes.push('**回滚 restart 失败**：需要人工立刻处置。')
      } else {
        const rbSmoke = pollAndJudge(cfg, rbBefore)
        rollback.smoke = rbSmoke
        rollback.verdict = rbSmoke.judge.ok
          ? `已回滚到 \`${choice.tag.name}\`，冒烟全绿。`
          : `已回滚到 \`${choice.tag.name}\` 但冒烟仍红——坏点可能不止一层，需要人工介入。`
        if (!rbSmoke.judge.ok) run.notes.push('**回滚后冒烟仍红**：需要人工介入（服务日志 + 逐层回退）。')
      }
    }
  }
  run.rollback = rollback
  run.exitCode = 1
  run.verdict = `发版失败：${failReason}。${rollback.verdict}`
  return finishRun(cfg, run)
}

function doRollback(cfg) {
  const run = {
    command: 'rollback',
    tag: null,
    tagSha: null,
    ref: null,
    refSha: null,
    deploy: cfg.deploy,
    service: cfg.service,
    smokeUrl: cfg.smokeUrl,
    startedAt: nowStr(),
    steps: [],
    notes: [],
    footnotes: FOOTNOTES,
  }

  const tags = listReleaseTags(cfg)
  if (!tags.ok) {
    run.exitCode = 1
    run.verdict = `失败：${tags.error}`
    return finishRun(cfg, run)
  }
  const current = deployedTagName(cfg)
  const choice = chooseRollbackTag(tags.tags, current)
  run.notes.push(`当前部署 tag：${current ?? '（无，分离头不在发版 tag 上）'}；候选列表（新→旧）：${tags.tags.map((t) => t.name).join('、') || '（空）'}`)
  if (!choice.ok) {
    run.exitCode = 1
    run.verdict = `失败：${choice.message}`
    return finishRun(cfg, run)
  }
  run.tag = choice.tag.name
  run.tagSha = choice.tag.sha
  run.notes.push(`回滚选择：${choice.message}`)

  const checkout = checkoutDeployTag(cfg, choice.tag.name)
  run.steps.push(checkout.step)
  if (!checkout.ok) {
    run.exitCode = 1
    run.verdict = `失败：部署检出 checkout \`${choice.tag.name}\` 报错：${checkout.detail}`
    return finishRun(cfg, run)
  }

  const before = readServiceProps(cfg)?.nRestarts ?? 0
  const restart = restartService(cfg)
  run.steps.push(restart.step)
  if (!restart.ok) {
    run.exitCode = 1
    run.verdict = `失败：服务重启报错：${restart.detail}`
    run.notes.push('部署检出已经切到回滚点，但服务没起来：人工检查服务状态后手工 restart。')
    return finishRun(cfg, run)
  }

  const smoke = pollAndJudge(cfg, before)
  run.smoke = smoke
  run.exitCode = smoke.judge.ok ? 0 : 1
  run.verdict = smoke.judge.ok
    ? `回滚成功：已回到 \`${choice.tag.name}\`（\`${choice.tag.sha}\`），冒烟全绿。`
    : `回滚动作完成（部署检出与服务已切到 \`${choice.tag.name}\`）但冒烟仍红——需要人工介入。`
  return finishRun(cfg, run)
}

function nowStr() {
  return new Date().toISOString().replace('T', ' ').slice(0, 19)
}

function finishRun(cfg, run) {
  run.finishedAt = nowStr()
  const report = renderReport(run)
  const outPath = path.resolve(cfg.out || `reports/sac/release-${run.command}-${Date.now()}.md`)
  mkdirSync(path.dirname(outPath), { recursive: true })
  writeFileSync(outPath, report, 'utf8')
  process.stdout.write(`[sac-release] 报告已写到 ${outPath}\n`)
  process.stdout.write(`[sac-release] ${run.command}｜退出码 ${run.exitCode}｜${run.verdict}\n`)
  return { exitCode: run.exitCode, outPath }
}

// ---------------------------------------------------------------------------
// 参数
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const opts = { command: '', version: '', ref: 'master', repo: '', deploy: '', service: '', out: '', prefix: '', full: false, help: false }
  const rest = []
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const value = () => {
      const next = argv[i + 1]
      if (next === undefined) fail(`参数 ${arg} 缺少取值`)
      i += 1
      return next
    }
    switch (arg) {
      case '--version':
        opts.version = value()
        break
      case '--ref':
        opts.ref = value()
        break
      case '--repo':
        opts.repo = value()
        break
      case '--deploy':
        opts.deploy = value()
        break
      case '--service':
        opts.service = value()
        break
      case '--out':
        opts.out = value()
        break
      case '--prefix':
        opts.prefix = value()
        break
      case '--full':
        opts.full = true
        break
      case '-h':
      case '--help':
        opts.help = true
        break
      default:
        if (!arg.startsWith('-')) {
          rest.push(arg)
          break
        }
        fail(`未知参数：${arg}`)
    }
  }
  opts.command = rest[0] ?? ''
  return opts
}

function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) {
    process.stdout.write(USAGE)
    return
  }
  if (!['release', 'smoke', 'rollback'].includes(opts.command)) {
    fail(`未知子命令：${opts.command || '（空）'}`)
  }
  const cfg = readConfig(opts)
  if (!existsSync(cfg.deploy) || !statSync(cfg.deploy).isDirectory()) {
    fail(`部署检出不是目录：${cfg.deploy}`)
  }

  let result
  if (opts.command === 'release') {
    if (!opts.version) fail('release 缺 --version <tag>')
    result = doRelease(cfg, opts.version, opts.ref)
  } else if (opts.command === 'smoke') {
    result = doSmoke(cfg)
  } else {
    result = doRollback(cfg)
  }
  process.exit(result.exitCode)
}

// 只在直接执行时跑 CLI：用例会 import 本文件的纯函数，import 不能触发 main()。
const invokedAsScript =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedAsScript) main()
