/**
 * SAC 冲突合同表（L3 · PLATFORM-DESIGN §5.2）用例。
 *
 * 三块：
 *   · 合同表 schema 校验 —— docs/sac-conflict-contracts.json 结构完整，且合同写的文件路径
 *     在仓内真实存在、点名的拥有段符号在当前代码里真实存在（拥有段必须核实，不许编）；
 *   · 渲染器同源 —— docs/SAC-CONFLICT-CONTRACTS.md 由 JSON 渲染生成，两件必须一致；
 *     查表器（scripts/sac-conflict-contracts.mjs）list / show / check / validate 真实跑；
 *   · 列车冲突路径查表 —— scripts/sac-merge-train.mjs 冲突时命中输出合同、未命中输出
 *     「无合同，需副驾裁决」，退出码与「冲突即停」语义不变；无冲突时不查表。
 *
 * 列车用例照 tests/sac-merge-train.test.ts 的路数：临时裸 git 仓库当靶子，门禁命令用
 * 环境变量换成恒绿假命令，只测编排不把 jest/tsc 拖进来。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '..')
const JSON_PATH = path.join(ROOT, 'docs', 'sac-conflict-contracts.json')
const MD_PATH = path.join(ROOT, 'docs', 'SAC-CONFLICT-CONTRACTS.md')
const CLI = path.join(ROOT, 'scripts', 'sac-conflict-contracts.mjs')
const TRAIN = path.join(ROOT, 'scripts', 'sac-merge-train.mjs')
const NODE = process.execPath

interface RunResult {
  rc: number
  stdout: string
  stderr: string
}

function run(cmd: string, args: string[], cwd: string, env?: Record<string, string>): RunResult {
  const res = spawnSync(cmd, args, { cwd, encoding: 'utf8', env: { ...process.env, ...(env ?? {}) } })
  return { rc: res.status === null ? 1 : res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' }
}

function git(repo: string, args: string[]): RunResult {
  return run('git', ['-C', repo, ...args], repo)
}

interface ContractTable {
  version: number
  generatedAt: string
  source: string
  contracts: Array<{
    file: string
    ownership: Array<{ region: string; owner: string }>
    fieldRules: Array<{ field: string; rule: string }>
    callSiteChecklist: string[]
    knownIncidents: Array<{ date: string; incident: string; resolution: string }>
  }>
}

function loadTable(): ContractTable {
  return JSON.parse(readFileSync(JSON_PATH, 'utf8')) as ContractTable
}

describe('sac-conflict-contracts 合同表本体', () => {
  it('schema 完整：version=1，每条合同 file/ownership/fieldRules/callSiteChecklist/knownIncidents 齐全且非空', () => {
    const table = loadTable()
    expect(table.version).toBe(1)
    expect(Array.isArray(table.contracts)).toBe(true)
    expect(table.contracts.length).toBeGreaterThanOrEqual(7)
    const files = new Set<string>()
    for (const contract of table.contracts) {
      expect(typeof contract.file).toBe('string')
      expect(contract.file.length).toBeGreaterThan(0)
      expect(files.has(contract.file)).toBe(false) // 同一文件不许两条合同
      files.add(contract.file)
      expect(contract.ownership.length).toBeGreaterThan(0)
      for (const item of contract.ownership) {
        expect(item.region.trim().length).toBeGreaterThan(0)
        expect(item.owner.trim().length).toBeGreaterThan(0)
      }
      expect(contract.fieldRules.length).toBeGreaterThan(0)
      for (const item of contract.fieldRules) {
        expect(item.field.trim().length).toBeGreaterThan(0)
        expect(item.rule.trim().length).toBeGreaterThan(0)
      }
      expect(contract.callSiteChecklist.length).toBeGreaterThan(0)
      for (const item of contract.callSiteChecklist) expect(item.trim().length).toBeGreaterThan(0)
      expect(contract.knownIncidents.length).toBeGreaterThan(0)
      for (const item of contract.knownIncidents) {
        expect(item.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
        expect(item.incident.trim().length).toBeGreaterThan(0)
        expect(item.resolution.trim().length).toBeGreaterThan(0)
      }
    }
    // SPEC 点名的六个共享文件 + MCP-SPEC 版本表，一条不少
    for (const required of [
      'src/app/services/delivery-gate-service.ts',
      'src/app/services/wake-adapter.ts',
      'src/app/services/dispatch-pump-service.ts',
      'src/app/services/task-service.ts',
      'src/app/services/review-service.ts',
      'src/core/dispatch/pump.ts',
      'docs/MCP-SPEC.md',
    ]) {
      expect(files.has(required)).toBe(true)
    }
  })

  it('合同写的文件路径在仓内真实存在（拥有段不编：文件都没有 = 合同是编的）', () => {
    for (const contract of loadTable().contracts) {
      expect(existsSync(path.join(ROOT, contract.file))).toBe(true)
    }
  })

  it('行号锚点抽查：合同里点名的拥有段符号在当前代码里真实存在', () => {
    const read = (file: string): string => readFileSync(path.join(ROOT, file), 'utf8')
    // delivery-gate：归档语义 + fail-closed 早退在 Promise 之前
    const gate = read('src/app/services/delivery-gate-service.ts')
    expect(gate).toContain('export async function archiveReworkWorkspace')
    expect(gate).toContain('沙箱建立失败（fail closed，不回退宿主直跑）')
    expect(gate.indexOf('沙箱建立失败（fail closed')).toBeLessThan(gate.indexOf('return await new Promise'))
    // wake-adapter：B06a argv 形态 + rig 桩形态
    const wake = read('src/app/services/wake-adapter.ts')
    expect(wake).toContain('buildOpenclawExecArgs')
    expect(read('src/app/__tests__/wake-adapter.test.ts')).toContain("patch.env ?? { STRATIX_SANDBOX_RO: '0' }")
    // dispatch-pump：claimEpoch 必填 + 票召回 + 备选绑定
    const pump = read('src/app/services/dispatch-pump-service.ts')
    expect(pump).toContain('readonly claimEpoch: number')
    expect(pump).toContain('recallConsumedWakeTicket')
    expect(pump).toContain('recalled?.consumedForTaskId ?? info.taskId')
    // task-service：绑定票校验 + goal 快照
    const task = read('src/app/services/task-service.ts')
    expect(task).toContain("'wake_receipt_mismatch'")
    expect(task).toContain('...(task.goal !== undefined ? { goal: task.goal } : {})')
    // review-service：attempt 同口径 + 合同改写守卫
    const review = read('src/app/services/review-service.ts')
    expect(review).toContain('recycleRetainedWorkspace')
    expect(review).toContain('target.pipeline?.attempts ?? 1')
    expect(review).toContain('roundOneHead !== undefined')
    // core 泵：decide / workerGroupsOf / match 得分
    expect(read('src/core/dispatch/pump.ts')).toContain('export function decide(')
    expect(read('src/core/dispatch/pump.ts')).toContain('export function workerGroupsOf(')
    expect(read('src/core/dispatch/match.ts')).toContain('rankWorkersForTask')
    // MCP-SPEC：演进表 + v1.37 FIX5 锚点仍在（E15 重编号后按评审要求原样保留的那 5 处）
    const spec = read('docs/MCP-SPEC.md')
    expect(spec).toContain('### 5.5 版本演进记录')
    expect(spec).toContain('| v1.37 |')
    expect(spec).toContain('| v1.41 |')
  })

  it('渲染器同源：checked-in 的 md 与 json 渲染结果逐字节一致；改 json 后渲染必须带上改动', () => {
    const checkedIn = readFileSync(MD_PATH, 'utf8')
    const outDir = mkdtempSync(path.join(tmpdir(), 'sac-contract-render-'))
    const outMd = path.join(outDir, 'render.md')
    const rendered = run(NODE, [CLI, 'render', JSON_PATH, outMd], ROOT)
    expect(rendered.rc).toBe(0)
    expect(rendered.stderr).toBe('')
    const fresh = readFileSync(outMd, 'utf8')
    expect(fresh).toBe(checkedIn)
    for (const contract of loadTable().contracts) {
      expect(fresh).toContain(`\`${contract.file}\``)
    }
    // json 一改，md 必须跟着变（同源关系本身；改合同改 json 再 render 的纪律在 md 抬头写着）
    const mutated: ContractTable = { ...loadTable(), contracts: [...loadTable().contracts] }
    mutated.contracts[0] = { ...mutated.contracts[0], fieldRules: [{ field: '探针', rule: '渲染器要带上这条' }] }
    const dirtyJson = path.join(outDir, 'table.json')
    writeFileSync(dirtyJson, JSON.stringify(mutated))
    const dirtyMd = path.join(outDir, 'dirty.md')
    expect(run(NODE, [CLI, 'render', dirtyJson, dirtyMd], ROOT).rc).toBe(0)
    expect(readFileSync(dirtyMd, 'utf8')).toContain('渲染器要带上这条')
    expect(readFileSync(dirtyMd, 'utf8')).not.toBe(fresh)
    rmSync(outDir, { recursive: true, force: true })
  })
})

describe('sac-conflict-contracts 查表器 CLI', () => {
  it('list：7 份合同一个不少；validate：exit 0（schema + 文件路径都在仓内）', () => {
    const list = run(NODE, [CLI, 'list'], ROOT)
    expect(list.rc).toBe(0)
    for (const contract of loadTable().contracts) {
      expect(list.stdout).toContain(contract.file)
    }
    const validate = run(NODE, [CLI, 'validate'], ROOT)
    expect(validate.rc).toBe(0)
    expect(validate.stdout).toContain('合同表 OK')
  })

  it('show：完整合同（拥有段/让位规则/核对清单/事故都在）；check：只给核对清单（尾段匹配也认）', () => {
    const show = run(NODE, [CLI, 'show', 'src/app/services/wake-adapter.ts'], ROOT)
    expect(show.rc).toBe(0)
    expect(show.stdout).toContain('合同 · src/app/services/wake-adapter.ts')
    expect(show.stdout).toContain('拥有段')
    expect(show.stdout).toContain('让位规则')
    expect(show.stdout).toContain('合并后核对清单')
    expect(show.stdout).toContain('历史冲突事故')

    const check = run(NODE, [CLI, 'check', 'wake-adapter.ts'], ROOT)
    expect(check.rc).toBe(0)
    expect(check.stdout).toContain('核对清单 · src/app/services/wake-adapter.ts')
    expect(check.stdout).toContain('1. ')
    expect(check.stdout).not.toContain('拥有段')
  })

  it('未命中的文件：exit 1 + 指路 list + 副驾口径；参数缺失：exit 2', () => {
    const miss = run(NODE, [CLI, 'show', 'src/app/services/does-not-exist.ts'], ROOT)
    expect(miss.rc).toBe(1)
    expect(miss.stderr).toContain('没有 src/app/services/does-not-exist.ts 的合同')
    expect(miss.stderr).toContain('需副驾裁决')
    const bad = run(NODE, [CLI, 'show'], ROOT)
    expect(bad.rc).toBe(2)
  })
})

// ---------------------------------------------------------------------------
// 列车冲突路径查表（scripts/sac-merge-train.mjs 接线）
// ---------------------------------------------------------------------------

/** 恒绿的假门禁命令（列车只在合并成功后跑门禁，冲突路径根本到不了门禁）。 */
const GATE_OK = `${NODE} -e "process.exit(0)"`

/**
 * 恒绿假门禁 + 终评 mock（W6 起列车终评缺省开，全绿路径会经过它）。
 * 不注入的话，无冲突的全绿用例会真调 `claude` —— 合同口径是测试注入、不真调 CC。
 */
const FINAL_REVIEW_OK =
  `${NODE} -e "console.log(JSON.stringify({type:'result',subtype:'success',is_error:false,` +
  `model:'mock-final',duration_ms:1,result:'## findings\\n（无）\\n\\nverdict: approve'}))"`

function gateEnv(): Record<string, string> {
  return {
    SAC_MT_GATE_BUILD: GATE_OK,
    SAC_MT_GATE_TYPECHECK: GATE_OK,
    SAC_MT_GATE_TYPECHECK_APP: GATE_OK,
    SAC_MT_GATE_TYPECHECK_TESTS: GATE_OK,
    SAC_MT_GATE_JEST: GATE_OK,
    SAC_MT_RETRY_DELAY_MS: '1',
    STRATIX_FINAL_REVIEW_CMD: FINAL_REVIEW_OK,
  }
}

/** 建一个临时仓库：基线分支 train 上有 a.txt 与 src/keep.txt。 */
function makeRepo(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'sac-contract-train-'))
  run('git', ['init', '-b', 'train', dir], tmpdir())
  git(dir, ['config', 'user.email', 'sac-test@example.com'])
  git(dir, ['config', 'user.name', 'SAC Test'])
  git(dir, ['config', 'commit.gpgsign', 'false'])
  mkdirSync(path.join(dir, 'src'), { recursive: true })
  writeFileSync(path.join(dir, 'a.txt'), 'base\n')
  writeFileSync(path.join(dir, 'src', 'keep.txt'), 'base\n')
  git(dir, ['add', '.'])
  git(dir, ['commit', '-m', 'base'])
  return dir
}

/** 从基线切分支写文件提交后切回。 */
function makeBranch(repo: string, name: string, files: Record<string, string>): void {
  git(repo, ['checkout', '-b', name, 'train'])
  for (const [file, content] of Object.entries(files)) {
    writeFileSync(path.join(repo, file), content)
  }
  git(repo, ['add', '.'])
  git(repo, ['commit', '-m', name])
  git(repo, ['checkout', 'train'])
}

interface TrainRun {
  result: RunResult
  report: string
  repo: string
  outDir: string
}

function runTrain(repo: string, branches: string[]): TrainRun {
  const outDir = mkdtempSync(path.join(tmpdir(), 'sac-contract-report-'))
  const out = path.join(outDir, 'report.md')
  const result = run(
    NODE,
    [TRAIN, '--repo', repo, '--base', 'train', '--branches', branches.join(','), '--out', out],
    repo,
    gateEnv()
  )
  return { result, report: readFileSync(out, 'utf8'), repo, outDir }
}

describe('sac-merge-train 冲突合同查表接线', () => {
  const repos: string[] = []
  const outDirs: string[] = []

  afterAll(() => {
    for (const repo of repos) rmSync(repo, { recursive: true, force: true })
    for (const dir of outDirs) rmSync(dir, { recursive: true, force: true })
  })

  it('冲突命中合同：输出拥有段/让位规则/核对清单；未命中的同批文件给「无合同，需副驾裁决」；冲突即停语义不变', () => {
    const repo = makeRepo()
    repos.push(repo)
    // 目标检出自带合同表：a.txt 有合同，src/keep.txt 没有
    mkdirSync(path.join(repo, 'docs'), { recursive: true })
    writeFileSync(
      path.join(repo, 'docs', 'sac-conflict-contracts.json'),
      JSON.stringify({
        version: 1,
        generatedAt: '2026-12-11',
        source: '测试夹具',
        contracts: [
          {
            file: 'a.txt',
            ownership: [{ region: '整份 a.txt', owner: '测试切片' }],
            fieldRules: [{ field: '探针字段', rule: '合同命中探针：拥有段让位规则都要出现在列车输出里' }],
            callSiteChecklist: ['核对探针第一条', '核对探针第二条'],
            knownIncidents: [{ date: '2026-12-10', incident: '探针事故', resolution: '探针解法' }],
          },
        ],
      })
    )
    git(repo, ['add', '.'])
    git(repo, ['commit', '-m', 'contract table'])
    makeBranch(repo, 'feat/conflict', { 'a.txt': 'branch\n', 'src/keep.txt': 'branch\n' })
    writeFileSync(path.join(repo, 'a.txt'), 'train-side\n')
    writeFileSync(path.join(repo, 'src', 'keep.txt'), 'train-side\n')
    git(repo, ['add', '.'])
    git(repo, ['commit', '-m', 'train side'])

    const { result, report, outDir } = runTrain(repo, ['feat/conflict'])
    outDirs.push(outDir)

    // 语义不变：退出码 1、冲突状态、工作区被 abort 还干净
    expect(result.rc).toBe(1)
    expect(report).toContain('失败（合并冲突）')
    expect(git(repo, ['status', '--porcelain']).stdout.trim()).toBe('')
    // 命中：合同三件套都进 stdout 与报告
    expect(result.stdout).toContain('冲突合同命中 a.txt')
    expect(result.stdout).toContain('拥有段')
    expect(result.stdout).toContain('让位规则')
    expect(result.stdout).toContain('合并后核对清单')
    expect(result.stdout).toContain('合同命中探针：拥有段让位规则都要出现在列车输出里')
    expect(report).toContain('冲突合同查表')
    expect(report).toContain('命中合同')
    expect(report).toContain('合同命中探针：拥有段让位规则都要出现在列车输出里')
    expect(report).toContain('核对探针第一条')
    expect(report).toContain('探针解法')
    // 未命中：同批另一个文件给「无合同，需副驾裁决」
    expect(result.stdout).toContain('冲突合同 src/keep.txt：无合同，需副驾裁决')
    expect(report).toContain('`src/keep.txt`：无合同，需副驾裁决')
  }, 120_000)

  it('合同表缺失：每个冲突文件都给「无合同，需副驾裁决」+ 表缺失原因；列车照停', () => {
    const repo = makeRepo()
    repos.push(repo)
    makeBranch(repo, 'feat/conflict', { 'a.txt': 'branch\n' })
    writeFileSync(path.join(repo, 'a.txt'), 'train-side\n')
    git(repo, ['add', '.'])
    git(repo, ['commit', '-m', 'train side'])

    const { result, report, outDir } = runTrain(repo, ['feat/conflict'])
    outDirs.push(outDir)

    expect(result.rc).toBe(1)
    expect(report).toContain('失败（合并冲突）')
    expect(report).toContain('冲突合同表缺失')
    expect(result.stdout).toContain('冲突合同 a.txt：无合同，需副驾裁决')
    expect(report).toContain('`a.txt`：无合同，需副驾裁决')
    expect(git(repo, ['status', '--porcelain']).stdout.trim()).toBe('')
  }, 120_000)

  it('无冲突的全绿跑与幂等跳过：不查合同（报告里没有查表段），真表在场也不消费', () => {
    const repo = makeRepo()
    repos.push(repo)
    mkdirSync(path.join(repo, 'docs'), { recursive: true })
    writeFileSync(path.join(repo, 'docs', 'sac-conflict-contracts.json'), readFileSync(JSON_PATH, 'utf8'))
    git(repo, ['add', '.'])
    git(repo, ['commit', '-m', 'contract table'])
    makeBranch(repo, 'feat/ok', { 'b.txt': 'ok\n' })

    const first = runTrain(repo, ['feat/ok'])
    outDirs.push(first.outDir)
    expect(first.result.rc).toBe(0)
    expect(first.report).toContain('已合入（门禁全绿）')
    // 逐条明细里没有查表段（§5 的静态口径行不算 —— 那是说明文字，条目级查表段以「**冲突合同查表」开头）
    expect(first.report).not.toContain('**冲突合同查表')

    const second = runTrain(repo, ['feat/ok'])
    outDirs.push(second.outDir)
    expect(second.result.rc).toBe(0)
    expect(second.report).not.toContain('**冲突合同查表')
  }, 120_000)
})
