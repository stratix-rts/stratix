#!/usr/bin/env node
/**
 * SAC 冲突合同表（L3 · PLATFORM-DESIGN §5.2）：查表器 + 渲染器。
 * ---------------------------------------------------------------------------
 * 合同表是**机器可读 + 人可读**同源的：数据只有一份（docs/sac-conflict-contracts.json），
 * 人读的 docs/SAC-CONFLICT-CONTRACTS.md 由本脚本 render 生成 —— 改合同改 JSON，再 render。
 *
 * 用法：
 *   node scripts/sac-conflict-contracts.mjs list                 列出全部合同（文件 + 拥有段计数）
 *   node scripts/sac-conflict-contracts.mjs show <file>          打印该文件的完整合同
 *   node scripts/sac-conflict-contracts.mjs check <file>         打印该文件的合并后核对清单（解完冲突逐项核对）
 *   node scripts/sac-conflict-contracts.mjs validate [<json>]    校验合同表 schema + 文件路径存在
 *   node scripts/sac-conflict-contracts.mjs render [<json> <md>] 从 JSON 渲染 markdown（缺省仓内同源两件）
 *
 * <file> 接受合同表里的路径（如 src/app/services/wake-adapter.ts），也接受唯一可判定的
 * 尾段（如 wake-adapter.ts）；歧义时报错列出候选。
 *
 * 设计约束：
 *   · 只用 node 内置模块，无第三方依赖（合并列车会 import 本模块，不加新依赖面）。
 *   · 合并列车（scripts/sac-merge-train.mjs）冲突时经 loadContractTable / findContract /
 *     formatContractText 查表输出 —— 本模块被 import 时不得执行 main（文末守卫）。
 *   · 查表只提供信息，不裁决：表缺失 / 文件未命中都不算错，调用方（列车）按「无合同，需副驾裁决」走。
 */

import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const DEFAULT_JSON = path.join(REPO_ROOT, 'docs', 'sac-conflict-contracts.json')
const DEFAULT_MD = path.join(REPO_ROOT, 'docs', 'SAC-CONFLICT-CONTRACTS.md')

const USAGE = `用法：
  node scripts/sac-conflict-contracts.mjs <命令> [参数]

命令：
  list                  列出全部合同（文件 + 拥有段/规则/核对项/事故计数）
  show <file>           打印该文件的完整合同（列车冲突输出同款格式）
  check <file>          打印该文件的合并后核对清单（解完冲突逐项核对用）
  validate [<json>]     校验合同表（schema 完整性 + 合同文件在仓内真实存在；缺省仓内表）
  render [<json> <md>]  从 JSON 渲染 markdown（缺省 docs/sac-conflict-contracts.json
                        → docs/SAC-CONFLICT-CONTRACTS.md，人读件与机器读件同源）
  -h/--help             打印本用法

退出码：
  0  成功（validate 另要求 0 问题）
  1  失败：文件未命中 / 表缺失 / 校验有 problem / 渲染写不进去
  2  用法错误
`

// ---------------------------------------------------------------------------
// 加载与校验
// ---------------------------------------------------------------------------

/**
 * 读并校验一份合同表。返回 { ok, table, problems }：
 *   ok=false 时 table 为 null，problems 给出人话清单（schema 破损 / 文件读不到）。
 * 校验失败的表**不许被消费方猜** —— 列车拿到 ok=false 按「无合同」走。
 */
export function loadContractTable(jsonPath) {
  const problems = []
  let raw
  try {
    raw = readFileSync(jsonPath, 'utf8')
  } catch (error) {
    return { ok: false, table: null, problems: [`合同表读不到（${jsonPath}）：${describe(error)}`] }
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    return { ok: false, table: null, problems: [`合同表不是合法 JSON（${jsonPath}）：${describe(error)}`] }
  }
  problems.push(...validateContractTable(parsed, { checkFiles: false, repoRoot: path.dirname(jsonPath) }))
  if (problems.length > 0) return { ok: false, table: null, problems }
  return { ok: true, table: parsed, problems: [] }
}

/** schema 校验：结构完整 + 字段非空。checkFiles=true 时再核对合同文件在仓内真实存在。 */
export function validateContractTable(table, { checkFiles = false, repoRoot = REPO_ROOT } = {}) {
  const problems = []
  const at = (label) => `合同表${label}`
  if (table === null || typeof table !== 'object' || Array.isArray(table)) {
    return [at('顶层必须是对象')]
  }
  if (table.version !== 1) problems.push(at('version 必须是 1'))
  if (!Array.isArray(table.contracts) || table.contracts.length === 0) {
    problems.push(at('contracts 必须是非空数组'))
    return problems
  }
  const seen = new Map()
  table.contracts.forEach((contract, index) => {
    const label = (contract && typeof contract.file === 'string' && contract.file) || `#${index + 1}`
    if (contract === null || typeof contract !== 'object' || Array.isArray(contract)) {
      problems.push(at(`第 ${index + 1} 条必须是对象`))
      return
    }
    if (typeof contract.file !== 'string' || contract.file.length === 0) {
      problems.push(at(`${label} 缺 file`))
    } else {
      if (seen.has(contract.file)) problems.push(at(`${contract.file} 重复（与 ${seen.get(contract.file)} 同路径）`))
      seen.set(contract.file, `#${index + 1}`)
      if (checkFiles && !existsSync(path.resolve(repoRoot, contract.file))) {
        problems.push(at(`${contract.file} 在仓内不存在（合同写的路径必须真实）`))
      }
    }
    if (!isNonEmptyStringArray(contract.ownership, { objects: ['region', 'owner'] })) {
      problems.push(at(`${label} 的 ownership 必须是非空的 {region, owner} 数组`))
    }
    if (!isNonEmptyStringArray(contract.fieldRules, { objects: ['field', 'rule'] })) {
      problems.push(at(`${label} 的 fieldRules 必须是非空的 {field, rule} 数组`))
    }
    if (!isNonEmptyStringArray(contract.callSiteChecklist)) {
      problems.push(at(`${label} 的 callSiteChecklist 必须是非空字符串数组`))
    }
    if (!isNonEmptyStringArray(contract.knownIncidents, { objects: ['date', 'incident', 'resolution'] })) {
      problems.push(at(`${label} 的 knownIncidents 必须是非空的 {date, incident, resolution} 数组`))
    }
  })
  return problems
}

function isNonEmptyStringArray(value, { objects } = {}) {
  if (!Array.isArray(value) || value.length === 0) return false
  return value.every((item) => {
    if (objects) {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) return false
      return objects.every((key) => typeof item[key] === 'string' && item[key].length > 0)
    }
    return typeof item === 'string' && item.length > 0
  })
}

/**
 * 查一条合同：先精确匹配合同表里的 file 字段，再退到尾段匹配（以 / 分隔的最后一段
 * 或整条路径以后缀结尾）。多个命中 = 歧义，返回 { error } 让调用方列候选。
 */
export function findContract(table, target) {
  const wanted = String(target ?? '').trim()
  if (!wanted) return { error: '没有给文件路径' }
  const contracts = table?.contracts ?? []
  const exact = contracts.filter((contract) => contract.file === wanted)
  if (exact.length === 1) return { contract: exact[0] }
  if (exact.length > 1) return { error: `歧义：${wanted} 命中多条合同` }
  const suffix = contracts.filter(
    (contract) => contract.file === wanted || contract.file.endsWith(`/${wanted}`) || wanted.endsWith(`/${contract.file}`)
  )
  if (suffix.length === 1) return { contract: suffix[0] }
  if (suffix.length > 1) {
    return { error: `歧义：${wanted} 命中多条合同（${suffix.map((c) => c.file).join('、')}），给全路径` }
  }
  return { contract: null }
}

// ---------------------------------------------------------------------------
// 渲染（stdout 文本 与 markdown 同源自一份 JSON）
// ---------------------------------------------------------------------------

/** 列车 / show 用的纯文本格式（停止前给解冲突的人读的那份）。 */
export function formatContractText(contract) {
  const lines = []
  lines.push(`合同 · ${contract.file}`)
  lines.push('拥有段（冲突时先认领归属，别按行号想当然）：')
  for (const item of contract.ownership) lines.push(`  - ${item.region} ← ${item.owner}`)
  lines.push('让位规则（字段冲突按这条合）：')
  for (const item of contract.fieldRules) lines.push(`  - ${item.field}：${item.rule}`)
  lines.push('合并后核对清单（解完逐项核对）：')
  contract.callSiteChecklist.forEach((item, index) => lines.push(`  ${index + 1}. ${item}`))
  if (contract.knownIncidents.length > 0) {
    lines.push('历史冲突事故（同一处别再踩）：')
    for (const item of contract.knownIncidents) {
      lines.push(`  - [${item.date}] ${item.incident}`)
      lines.push(`    解法：${item.resolution}`)
    }
  }
  return lines.join('\n')
}

/** check 子命令：只要核对清单。 */
export function formatChecklistText(contract) {
  const lines = [`核对清单 · ${contract.file}（合并后逐项核对）`]
  contract.callSiteChecklist.forEach((item, index) => lines.push(`${index + 1}. ${item}`))
  return lines.join('\n')
}

function mdCell(text) {
  return String(text).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
}

/** 人读件渲染：docs/SAC-CONFLICT-CONTRACTS.md 全文。 */
export function renderMarkdown(table) {
  const contracts = table.contracts
  const lines = []
  lines.push('# SAC 冲突合同表')
  lines.push()
  lines.push('> **机器可读源**：[`docs/sac-conflict-contracts.json`](sac-conflict-contracts.json) —— 本文件由它渲染，**同源生成**：改合同改 JSON，再跑 `node scripts/sac-conflict-contracts.mjs render`，不要手改本文件。')
  lines.push(`> 来源：${table.source ?? 'PLATFORM-DESIGN §5.2'}`)
  lines.push('> 用法：解冲突前 `node scripts/sac-conflict-contracts.mjs show <file>`；解完后 `node scripts/sac-conflict-contracts.mjs check <file>` 逐项核对。合并列车（scripts/sac-merge-train.mjs）冲突时自动查表输出，无合同的文件按「需副驾裁决」停下。')
  lines.push(`> 版本 ${table.version}｜生成于 ${table.generatedAt ?? '（未记）'}｜共 ${contracts.length} 份合同。`)
  lines.push()
  lines.push('## 目录')
  lines.push()
  lines.push('| # | 文件 | 拥有段 | 让位规则 | 核对项 | 事故 |')
  lines.push('|---|---|---|---|---|---|')
  contracts.forEach((contract, index) => {
    lines.push(
      `| ${index + 1} | [\`${mdCell(contract.file)}\`](#${index + 1}-${mdCell(anchorSlug(contract.file))}) | ${contract.ownership.length} | ${contract.fieldRules.length} | ${contract.callSiteChecklist.length} | ${contract.knownIncidents.length} |`
    )
  })
  lines.push()
  contracts.forEach((contract, index) => {
    lines.push(`## ${index + 1}. \`${contract.file}\``)
    lines.push()
    lines.push('### 拥有段')
    lines.push()
    lines.push('| 区域（锚点符号为准，行号会漂移） | 所属切片 |')
    lines.push('|---|---|')
    for (const item of contract.ownership) lines.push(`| ${mdCell(item.region)} | ${mdCell(item.owner)} |`)
    lines.push()
    lines.push('### 字段让位规则')
    lines.push()
    for (const item of contract.fieldRules) {
      lines.push(`- **${mdCell(item.field)}**：${mdCell(item.rule)}`)
    }
    lines.push()
    lines.push('### 合并后核对清单')
    lines.push()
    for (const item of contract.callSiteChecklist) lines.push(`- [ ] ${mdCell(item)}`)
    lines.push()
    lines.push('### 已知冲突事故')
    lines.push()
    if (contract.knownIncidents.length === 0) {
      lines.push('（无记录）')
    } else {
      lines.push('| 日期 | 事故 | 解法 |')
      lines.push('|---|---|---|')
      for (const item of contract.knownIncidents) {
        lines.push(`| ${mdCell(item.date)} | ${mdCell(item.incident)} | ${mdCell(item.resolution)} |`)
      }
    }
    lines.push()
  })
  lines.push('## 维护口径')
  lines.push()
  lines.push('- 新增 / 修订合同：改 `docs/sac-conflict-contracts.json` → `node scripts/sac-conflict-contracts.mjs render` → 两个文件同一提交。')
  lines.push('- 行号是「写当时的坐标」，会漂移；拥有段以函数名 / 段落锚点为准，行号只作落点提示。')
  lines.push('- 撞了新的冲突且解法有普适口径 ⇒ 落一条 fieldRule；踩了旧坑 ⇒ 往 knownIncidents 追一行（date 用 ISO 日期）。')
  lines.push('- 查表只提供信息、不裁决：没有合同的共享文件冲突，仍按列车语义停下叫副驾。')
  return lines.join('\n')
}

/** GitHub 中文锚点：去符号、空格转连字符、保小写。只用于目录跳转，不参与任何逻辑。 */
function anchorSlug(file) {
  return file
    .toLowerCase()
    .replace(/[^a-z0-9.\-/一-鿿]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function describe(error) {
  return error instanceof Error ? error.message : String(error)
}

// ---------------------------------------------------------------------------
// 命令
// ---------------------------------------------------------------------------

function fail(message, code = 2) {
  process.stderr.write(`${message}\n\n${USAGE}`)
  process.exit(code)
}

function main(argv) {
  const [command, ...rest] = argv
  if (command === undefined || command === '-h' || command === '--help') {
    process.stdout.write(USAGE)
    return 0
  }
  if (command === 'list') {
    if (rest.length > 0) fail(`list 不收参数（收到：${rest.join(' ')}）`)
    const { ok, table, problems } = loadContractTable(DEFAULT_JSON)
    if (!ok) {
      process.stderr.write(`${problems.join('\n')}\n`)
      return 1
    }
    process.stdout.write(`SAC 冲突合同表 v${table.version}（${table.generatedAt ?? '日期未记'}）—— ${table.contracts.length} 份：\n\n`)
    for (const contract of table.contracts) {
      process.stdout.write(
        `- ${contract.file}\n` +
          `    拥有段 ${contract.ownership.length}｜让位规则 ${contract.fieldRules.length}｜核对项 ${contract.callSiteChecklist.length}｜事故 ${contract.knownIncidents.length}\n`
      )
    }
    process.stdout.write(`\n看单条：show <file>｜解完核对：check <file>\n`)
    return 0
  }
  if (command === 'show' || command === 'check') {
    if (rest.length !== 1) fail(`${command} 收一个文件参数`)
    const { ok, table, problems } = loadContractTable(DEFAULT_JSON)
    if (!ok) {
      process.stderr.write(`${problems.join('\n')}\n`)
      return 1
    }
    const found = findContract(table, rest[0])
    if (found.error) {
      process.stderr.write(`${found.error}\n`)
      return 2
    }
    if (!found.contract) {
      process.stderr.write(`没有 ${rest[0]} 的合同（表里共 ${table.contracts.length} 份；list 看全部）。无合同 ≠ 能乱合 —— 冲突时需副驾裁决。\n`)
      return 1
    }
    process.stdout.write((command === 'show' ? formatContractText(found.contract) : formatChecklistText(found.contract)) + '\n')
    return 0
  }
  if (command === 'validate') {
    const jsonPath = rest[0] === undefined ? DEFAULT_JSON : path.resolve(rest[0])
    if (rest.length > 1) fail('validate 至多收一个 json 路径')
    const problems = []
    let parsed
    try {
      parsed = JSON.parse(readFileSync(jsonPath, 'utf8'))
    } catch (error) {
      process.stderr.write(`合同表读不到 / 不是合法 JSON（${jsonPath}）：${describe(error)}\n`)
      return 1
    }
    problems.push(...validateContractTable(parsed, { checkFiles: true, repoRoot: path.resolve(path.dirname(jsonPath), '..') }))
    if (problems.length > 0) {
      process.stderr.write(`合同表校验 ${problems.length} 个 problem：\n${problems.map((p) => `- ${p}`).join('\n')}\n`)
      return 1
    }
    process.stdout.write(`合同表 OK：${parsed.contracts.length} 份合同，schema 完整，文件路径都在仓内（${jsonPath}）\n`)
    return 0
  }
  if (command === 'render') {
    const jsonPath = rest[0] === undefined ? DEFAULT_JSON : path.resolve(rest[0])
    const mdPath = rest[1] === undefined ? DEFAULT_MD : path.resolve(rest[1])
    if (rest.length > 2) fail('render 至多收 json 与 md 两个路径')
    const { ok, table, problems } = loadContractTable(jsonPath)
    if (!ok) {
      process.stderr.write(`${problems.join('\n')}\n`)
      return 1
    }
    try {
      mkdirSync(path.dirname(mdPath), { recursive: true })
      writeFileSync(mdPath, `${renderMarkdown(table)}\n`, 'utf8')
    } catch (error) {
      process.stderr.write(`markdown 写不进去（${mdPath}）：${describe(error)}\n`)
      return 1
    }
    process.stdout.write(`已从 ${jsonPath} 渲染 ${mdPath}（${table.contracts.length} 份合同）\n`)
    return 0
  }
  fail(`未知命令：${command}`)
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
if (isMain) process.exit(main(process.argv.slice(2)))
