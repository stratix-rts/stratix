/**
 * SAC 合并列车（scripts/sac-merge-train.mjs）端到端用例。
 *
 * 用临时 git 仓库当靶子，不依赖真实 stratix 仓库：
 *   · 三条分支 —— 一条正常、一条冲突、一条排在冲突之后；
 *   · 断言报告内容与退出码；
 *   · 断言幂等（重跑跳过已合入的分支）；
 *   · 断言门禁红会停下后面的分支。
 *
 * 门禁命令用环境变量换成恒绿的假命令（脚本读 SAC_MT_GATE_*），
 * 这样用例只测脚本自身的编排，不把 jest/tsc 拖进来。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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

function gateEnv(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    SAC_MT_GATE_BUILD: GATE_OK,
    SAC_MT_GATE_TYPECHECK: GATE_OK,
    SAC_MT_GATE_TYPECHECK_APP: GATE_OK,
    SAC_MT_GATE_TYPECHECK_TESTS: GATE_OK,
    SAC_MT_GATE_JEST: GATE_OK,
    SAC_MT_RETRY_DELAY_MS: '1',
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
  return run(NODE, args, options.repo, gateEnv(options.env))
}

describe('sac-merge-train', () => {
  const repos: string[] = []
  const outDirs: string[] = []

  afterAll(() => {
    for (const repo of repos) rmSync(repo, { recursive: true, force: true })
    for (const dir of outDirs) rmSync(dir, { recursive: true, force: true })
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
})
