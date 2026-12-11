/**
 * SAC 合并列车（scripts/sac-merge-train.mjs）端到端用例。
 *
 * 用临时 git 仓库当靶子，不依赖真实 stratix 仓库：
 *   · 三条分支 —— 一条正常、一条冲突、一条排在冲突之后；
 *   · 断言报告内容与退出码；
 *   · 断言幂等（重跑跳过已合入的分支）；
 *   · 断言门禁红会停下后面的分支；
 *   · 断言波级终评（W6）：缺省触发 / --skip-final-review 跳过 / request_changes 拦截。
 *
 * 门禁命令用环境变量换成恒绿的假命令（脚本读 SAC_MT_GATE_*），
 * 这样用例只测脚本自身的编排，不把 jest/tsc 拖进来。
 * 终评的 CC 调用同理用 STRATIX_FINAL_REVIEW_CMD 注入一个 mock（不真调 CC）。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const SCRIPT = path.resolve(__dirname, '..', 'scripts', 'sac-merge-train.mjs')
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

/** 恒绿 / 恒红的假门禁命令。 */
const GATE_OK = `${NODE} -e "process.exit(0)"`
const GATE_BAD = `${NODE} -e "process.exit(3)"`

/**
 * 终评 CC 的 mock：按 MOCK_VERDICT 出一份 CC --output-format json 信封。
 * · MOCK_BRIEF_OUT 有值就把 brief（环境变量 STRATIX_FINAL_REVIEW_BRIEF 指的文件）复制过来，供断言；
 * · MOCK_TOUCH 有值就写个标记文件，供「mock 有没有被调用」断言；
 * · MOCK_VERDICT=garbage 时输出没有合法 verdict 行的文本（verdict 读不出 → 按拦截处理）。
 */
const MOCK_CC_SCRIPT = [
  "import { writeFileSync, copyFileSync } from 'node:fs'",
  'const brief = process.env.STRATIX_FINAL_REVIEW_BRIEF',
  'if (process.env.MOCK_BRIEF_OUT && brief) copyFileSync(brief, process.env.MOCK_BRIEF_OUT)',
  "if (process.env.MOCK_TOUCH) writeFileSync(process.env.MOCK_TOUCH, 'called')",
  "const verdict = process.env.MOCK_VERDICT ?? 'approve'",
  "const findingLines = (process.env.MOCK_FINDINGS ?? '').split('\\n').filter(Boolean)",
  "const parts = ['## findings', ...findingLines, '', '结论：逐切片都过了一遍。']",
  "if (verdict !== 'garbage') parts.push('', 'verdict: ' + verdict)",
  "console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, model: 'mock-final', duration_ms: 7, result: parts.join('\\n') }))",
].join('\n')

let MOCK_CC_PATH = ''

function gateEnv(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    SAC_MT_GATE_BUILD: GATE_OK,
    SAC_MT_GATE_TYPECHECK: GATE_OK,
    SAC_MT_GATE_TYPECHECK_APP: GATE_OK,
    SAC_MT_GATE_TYPECHECK_TESTS: GATE_OK,
    SAC_MT_GATE_JEST: GATE_OK,
    SAC_MT_RETRY_DELAY_MS: '1',
    // 终评缺省开：既有用例全绿走到 push/收尾时会经过终评步骤，注入 approving mock，
    // 证明「只加步骤」不改变既有语义（approve 放行 = 原来的全绿路径）。
    STRATIX_FINAL_REVIEW_CMD: `${NODE} ${MOCK_CC_PATH}`,
    MOCK_VERDICT: 'approve',
    ...overrides,
  }
}

/** 建一个临时仓库：指定基线分支上有 a.txt。 */
function makeRepo(baseBranch = 'train'): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'sac-merge-train-'))
  run('git', ['init', '-b', baseBranch, dir], tmpdir())
  git(dir, ['config', 'user.email', 'sac-test@example.com'])
  git(dir, ['config', 'user.name', 'SAC Test'])
  git(dir, ['config', 'commit.gpgsign', 'false'])
  writeFileSync(path.join(dir, 'a.txt'), 'base\n')
  git(dir, ['add', '.'])
  git(dir, ['commit', '-m', 'base'])
  return dir
}

/** 从基线分支切一条分支，写入若干文件后提交，再回到基线分支。 */
function makeBranch(repo: string, name: string, files: Record<string, string>, baseBranch = 'train'): void {
  git(repo, ['checkout', '-b', name, baseBranch])
  for (const [file, content] of Object.entries(files)) {
    writeFileSync(path.join(repo, file), content)
  }
  git(repo, ['add', '.'])
  git(repo, ['commit', '-m', name])
  git(repo, ['checkout', baseBranch])
}

interface TrainOptions {
  repo: string
  branches: string[]
  out: string
  base?: string
  push?: boolean
  skipFinalReview?: boolean
  env?: Record<string, string>
}

function runTrain(options: TrainOptions): RunResult {
  const args = [
    SCRIPT,
    '--repo',
    options.repo,
    '--base',
    options.base ?? 'train',
    '--branches',
    options.branches.join(','),
    '--out',
    options.out,
  ]
  if (options.push) args.push('--push')
  if (options.skipFinalReview) args.push('--skip-final-review')
  return run(NODE, args, options.repo, gateEnv(options.env))
}

describe('sac-merge-train', () => {
  const repos: string[] = []
  const outDirs: string[] = []
  let mockDir = ''

  beforeAll(() => {
    mockDir = mkdtempSync(path.join(tmpdir(), 'sac-final-review-mock-'))
    MOCK_CC_PATH = path.join(mockDir, 'mock-final-review-cc.mjs')
    writeFileSync(MOCK_CC_PATH, MOCK_CC_SCRIPT, 'utf8')
  })

  afterAll(() => {
    for (const repo of repos) rmSync(repo, { recursive: true, force: true })
    for (const dir of outDirs) rmSync(dir, { recursive: true, force: true })
    if (mockDir) rmSync(mockDir, { recursive: true, force: true })
  })

  it('三分支（一冲突一正常）：正常那条合入，冲突那条停下并记录冲突文件，后面的不再处理', () => {
    const repo = makeRepo()
    repos.push(repo)
    const outDir = mkdtempSync(path.join(tmpdir(), 'sac-merge-report-'))
    outDirs.push(outDir)
    makeBranch(repo, 'feat/ok', { 'b.txt': 'ok\n' })
    makeBranch(repo, 'feat/conflict', { 'a.txt': 'conflict\n' })
    makeBranch(repo, 'feat/later', { 'c.txt': 'later\n' })
    // 目标分支也改 a.txt 的同一行 —— 两边各改各的，才会真冲突
    writeFileSync(path.join(repo, 'a.txt'), 'train-side\n')
    git(repo, ['add', '.'])
    git(repo, ['commit', '-m', 'train side'])
    const out = path.join(outDir, 'report.md')

    const result = runTrain({ repo, branches: ['feat/ok', 'feat/conflict', 'feat/later'], out })
    const report = readFileSync(out, 'utf8')

    expect(result.rc).toBe(1)
    // 正常那条合进去了，合并提交有两个父，第二父就是 feat/ok 的头
    const parents = git(repo, ['rev-list', '--parents', '-n', '1', 'HEAD']).stdout.trim().split(/\s+/)
    expect(parents).toHaveLength(3)
    expect(parents[2]).toBe(git(repo, ['rev-parse', 'feat/ok']).stdout.trim())
    expect(report).toContain('已合入（门禁全绿）')
    // 冲突那条：状态、冲突文件清单、没自动解
    expect(report).toContain('失败（合并冲突）')
    expect(report).toContain('a.txt')
    expect(report).toContain('冲突文件清单（未自动解）')
    // 后面的分支不再处理
    expect(report).toContain('未处理（前面的失败让它停了）')
    expect(report).toContain('feat/later')
    // 冲突后工作区是干净的（脚本 abort 过）
    expect(git(repo, ['status', '--porcelain']).stdout.trim()).toBe('')
    expect(git(repo, ['rev-parse', '--verify', 'MERGE_HEAD']).rc).not.toBe(0)
    // 后面的分支确实没合进来
    expect(existsSync(path.join(repo, 'c.txt'))).toBe(false)
  }, 120_000)

  it('全绿的分支：退出码 0，报告写明最终头与 diff --check，没有 push', () => {
    const repo = makeRepo()
    repos.push(repo)
    const outDir = mkdtempSync(path.join(tmpdir(), 'sac-merge-report-'))
    outDirs.push(outDir)
    makeBranch(repo, 'feat/ok', { 'b.txt': 'ok\n' })
    const out = path.join(outDir, 'report.md')

    const result = runTrain({ repo, branches: ['feat/ok'], out })
    const report = readFileSync(out, 'utf8')

    expect(result.rc).toBe(0)
    expect(report).toContain('已合入（门禁全绿）')
    expect(report).toContain('git diff --check train..HEAD')
    expect(report).toContain('没有 `--push`')
    expect(report).toContain('退出码：0')
    // 门禁命令确实按顺序跑了
    expect(report).toContain('构建 task-engine')
    expect(report).toContain('typecheck:app')
    expect(report).toContain('全量 jest')
  }, 120_000)

  it('幂等：重跑时已合入的分支自动跳过，头不动，退出码仍是 0', () => {
    const repo = makeRepo()
    repos.push(repo)
    const outDir = mkdtempSync(path.join(tmpdir(), 'sac-merge-report-'))
    outDirs.push(outDir)
    makeBranch(repo, 'feat/ok', { 'b.txt': 'ok\n' })
    const out = path.join(outDir, 'report.md')

    expect(runTrain({ repo, branches: ['feat/ok'], out }).rc).toBe(0)
    const headAfterFirst = git(repo, ['rev-parse', 'HEAD']).stdout.trim()

    const second = runTrain({ repo, branches: ['feat/ok'], out })
    const report = readFileSync(out, 'utf8')

    expect(second.rc).toBe(0)
    expect(git(repo, ['rev-parse', 'HEAD']).stdout.trim()).toBe(headAfterFirst)
    expect(report).toContain('已跳过（已合入，幂等）')
    expect(report).toContain('幂等跳过')
    expect(report).not.toContain('已合入（门禁全绿）')
  }, 120_000)

  it('门禁红：立刻停下，报告记录红的那条门禁，后面的分支不再处理', () => {
    const repo = makeRepo()
    repos.push(repo)
    const outDir = mkdtempSync(path.join(tmpdir(), 'sac-merge-report-'))
    outDirs.push(outDir)
    makeBranch(repo, 'feat/ok', { 'b.txt': 'ok\n' })
    makeBranch(repo, 'feat/later', { 'c.txt': 'later\n' })
    const out = path.join(outDir, 'report.md')

    const result = runTrain({
      repo,
      branches: ['feat/ok', 'feat/later'],
      out,
      env: { SAC_MT_GATE_JEST: GATE_BAD },
    })
    const report = readFileSync(out, 'utf8')

    expect(result.rc).toBe(1)
    expect(report).toContain('失败（门禁红）')
    expect(report).toContain('全量 jest')
    expect(report).toContain('未处理（前面的失败让它停了）')
    // 合并提交留下了，但后面的分支没合进来
    expect(git(repo, ['rev-list', '--parents', '-n', '1', 'HEAD']).stdout.trim().split(/\s+/)).toHaveLength(3)
    expect(git(repo, ['status', '--porcelain']).stdout.trim()).toBe('')
  }, 120_000)

  it('分支不存在：报告写明，退出码 1', () => {
    const repo = makeRepo()
    repos.push(repo)
    const outDir = mkdtempSync(path.join(tmpdir(), 'sac-merge-report-'))
    outDirs.push(outDir)
    const out = path.join(outDir, 'report.md')

    const result = runTrain({ repo, branches: ['feat/nope'], out })
    const report = readFileSync(out, 'utf8')

    expect(result.rc).toBe(1)
    expect(report).toContain('失败（分支不存在）')
    expect(report).toContain('分支解析不到提交')
  }, 120_000)

  it('--push 但远端不可用：报告记录推送失败，退出码记 1', () => {
    const repo = makeRepo()
    repos.push(repo)
    const outDir = mkdtempSync(path.join(tmpdir(), 'sac-merge-report-'))
    outDirs.push(outDir)
    makeBranch(repo, 'feat/ok', { 'b.txt': 'ok\n' })
    const out = path.join(outDir, 'report.md')

    const result = runTrain({ repo, branches: ['feat/ok'], out, push: true })
    const report = readFileSync(out, 'utf8')

    expect(result.rc).toBe(1)
    expect(report).toContain('推送失败')
    expect(report).toContain('push 未完成')
  }, 120_000)

  it('--push 撞上 master：按铁律拒绝推送，报告写明', () => {
    const repo = makeRepo('master')
    repos.push(repo)
    const outDir = mkdtempSync(path.join(tmpdir(), 'sac-merge-report-'))
    outDirs.push(outDir)
    makeBranch(repo, 'feat/ok', { 'b.txt': 'ok\n' }, 'master')
    const out = path.join(outDir, 'report.md')

    const result = runTrain({ repo, branches: ['feat/ok'], out, base: 'master', push: true })
    const report = readFileSync(out, 'utf8')

    expect(result.rc).toBe(1)
    expect(report).toContain('已拒绝')
    expect(report).toContain('按铁律不推 master/main')
  }, 120_000)

  // ---------------------------------------------------------------------------
  // 波级终评（W6）：触发 / 跳过 / 拦截三路（CC 调用全程用注入的 mock，不真调）。
  // ---------------------------------------------------------------------------

  /** 目标检出 reports/sac/ 下的终评报告清单（排除 .brief.md）。 */
  function finalReviewReports(repo: string): string[] {
    const dir = path.join(repo, 'reports', 'sac')
    if (!existsSync(dir)) return []
    return readdirSync(dir).filter((name) => name.startsWith('REVIEW-final-') && name.endsWith('.md') && !name.includes('.brief.'))
  }

  it('终评缺省开：切片全合入后触发 mock CC，approve 放行，REVIEW-final 报告落地，既有全绿语义不变', () => {
    const repo = makeRepo()
    repos.push(repo)
    const outDir = mkdtempSync(path.join(tmpdir(), 'sac-merge-report-'))
    outDirs.push(outDir)
    makeBranch(repo, 'feat/fr-ok', { 'b.txt': 'fr ok\n' })
    const out = path.join(outDir, 'report.md')
    const briefCopy = path.join(outDir, 'brief-copy.md')
    const touch = path.join(outDir, 'touch')

    const result = runTrain({ repo, branches: ['feat/fr-ok'], out, env: { MOCK_BRIEF_OUT: briefCopy, MOCK_TOUCH: touch } })
    const report = readFileSync(out, 'utf8')

    expect(result.rc).toBe(0)
    // mock CC 恰好被调用（触发），且拿到的是渲染好的 brief
    expect(existsSync(touch)).toBe(true)
    expect(existsSync(briefCopy)).toBe(true)
    const brief = readFileSync(briefCopy, 'utf8')
    expect(brief).toContain('feat/fr-ok')
    expect(brief).toContain('git diff train..HEAD')
    expect(brief).toContain('verdict: approve')
    expect(brief).toContain('逐切片验收点')
    // 列车报告：§4 终评节 + §0 结论行 + 口径节里的 W6 条目
    expect(report).toContain('## 4. 跨模型终评')
    expect(report).toContain('跨模型终评：approve（放行）')
    expect(report).toContain('verdict 原始行：`verdict: approve`')
    expect(report).toContain('波级跨模型终评（W6）')
    // 既有全绿语义不变：退出码 0、门禁表、diff --check 收尾都还在
    expect(report).toContain('退出码：0')
    expect(report).toContain('全量 jest')
    expect(report).toContain('git diff --check train..HEAD')
    // REVIEW-final 报告落在目标检出的 reports/sac/ 下，含 verdict 与切片
    const reports = finalReviewReports(repo)
    expect(reports).toHaveLength(1)
    const finalReport = readFileSync(path.join(repo, 'reports', 'sac', reports[0]), 'utf8')
    expect(finalReport).toContain('**approve**')
    expect(finalReport).toContain('feat/fr-ok')
    expect(finalReport).toContain('## 3. 终评员原始输出')
  }, 120_000)

  it('--skip-final-review：终评整步不跑（mock CC 没被调用），其余照旧放行', () => {
    const repo = makeRepo()
    repos.push(repo)
    const outDir = mkdtempSync(path.join(tmpdir(), 'sac-merge-report-'))
    outDirs.push(outDir)
    makeBranch(repo, 'feat/skip-fr', { 'b.txt': 'skip fr\n' })
    const out = path.join(outDir, 'report.md')
    const touch = path.join(outDir, 'touch')

    const result = runTrain({ repo, branches: ['feat/skip-fr'], out, skipFinalReview: true, env: { MOCK_TOUCH: touch } })
    const report = readFileSync(out, 'utf8')

    expect(result.rc).toBe(0)
    // 注入的 mock 没被调用：终评整步跳过，而不是「跑了失败」
    expect(existsSync(touch)).toBe(false)
    expect(report).toContain('跳过（--skip-final-review）')
    expect(report).toContain('这一轮没有跨模型终评背书')
    expect(finalReviewReports(repo)).toHaveLength(0)
  }, 120_000)

  it('终评 request_changes：停车、findings 摘要进报告与 stdout，--push 也不推', () => {
    const repo = makeRepo()
    repos.push(repo)
    const outDir = mkdtempSync(path.join(tmpdir(), 'sac-merge-report-'))
    outDirs.push(outDir)
    makeBranch(repo, 'feat/fr-bad', { 'b.txt': 'fr bad\n' })
    const out = path.join(outDir, 'report.md')

    const result = runTrain({
      repo,
      branches: ['feat/fr-bad'],
      out,
      push: true,
      env: {
        MOCK_VERDICT: 'request_changes',
        MOCK_FINDINGS: '- [blocker] src/x.ts: 交付物没闭环\n- [minor] docs/y.md: 错别字',
      },
    })
    const report = readFileSync(out, 'utf8')

    expect(result.rc).toBe(1)
    expect(report).toContain('request_changes（停车）')
    // findings 摘要逐条进报告
    expect(report).toContain('`[blocker]` src/x.ts: 交付物没闭环')
    expect(report).toContain('`[minor]` docs/y.md: 错别字')
    expect(result.stdout).toContain('verdict：request_changes')
    expect(result.stdout).toContain('[blocker] src/x.ts: 交付物没闭环')
    // --push 请求了但被终评拦下：没有 push 动作（远端不可用的「推送失败」不出现）
    expect(report).toContain('按「approve 才放行」不 push')
    expect(report).not.toContain('推送失败')
    expect(report).not.toContain('已推送')
    // 终评报告里也有 findings
    const reports = finalReviewReports(repo)
    expect(reports).toHaveLength(1)
    const finalReport = readFileSync(path.join(repo, 'reports', 'sac', reports[0]), 'utf8')
    expect(finalReport).toContain('**request_changes**')
    expect(finalReport).toContain('`[blocker]` src/x.ts: 交付物没闭环')
  }, 120_000)

  it('终评 verdict 读不出：按拦截处理，退出码 1，不 push', () => {
    const repo = makeRepo()
    repos.push(repo)
    const outDir = mkdtempSync(path.join(tmpdir(), 'sac-merge-report-'))
    outDirs.push(outDir)
    makeBranch(repo, 'feat/fr-mute', { 'b.txt': 'fr mute\n' })
    const out = path.join(outDir, 'report.md')

    const result = runTrain({ repo, branches: ['feat/fr-mute'], out, env: { MOCK_VERDICT: 'garbage' } })
    const report = readFileSync(out, 'utf8')

    expect(result.rc).toBe(1)
    expect(report).toContain('verdict 读不出（按拦截处理）')
    expect(report).toContain('（没解析到合法 verdict 行）')
    const reports = finalReviewReports(repo)
    expect(reports).toHaveLength(1)
    const finalReport = readFileSync(path.join(repo, 'reports', 'sac', reports[0]), 'utf8')
    expect(finalReport).toContain('**读不出**')
  }, 120_000)
})
