/**
 * SAC 发版与回滚（scripts/sac-release.mjs）用例。
 *
 * 两块：
 *   · 纯函数（tag 列表解析 / 冒烟判定 / 回滚选择 / 报告渲染）—— jest 是 CJS、
 *     不收 .mjs，所以经 `node --input-type=module -e` 注入调用真实模块；
 *   · 编排（release / smoke / rollback 三子命令）—— 子进程跑真脚本，systemd/curl
 *     用环境变量注入假 stub（SAC_RELEASE_SYSTEMCTL / SAC_RELEASE_CURL），临时 git
 *     仓库当靶子，不碰真实部署检出、不碰真实 systemd。
 *
 * 冒烟失败重试用计数器假 curl：前 N 次 curl 恒红，之后恒绿 —— 覆盖
 * 「release 冒烟红 ⇒ 自动回滚 ⇒ 回滚冒烟绿」这条主链路。
 */
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const SCRIPT = path.resolve(__dirname, '..', 'scripts', 'sac-release.mjs')
const NODE = process.execPath

interface RunResult {
  rc: number
  stdout: string
  stderr: string
}

function run(exe: string, args: string[], cwd: string, env?: Record<string, string>): RunResult {
  const res = spawnSync(exe, args, { cwd, encoding: 'utf8', env: { ...process.env, ...(env ?? {}) } })
  return { rc: res.status === null ? 1 : res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' }
}

function git(repo: string, args: string[]): RunResult {
  return run('git', ['-C', repo, ...args], repo)
}

// ---------------------------------------------------------------------------
// 纯函数：经 node ESM 子进程调用真模块（jest CJS 不能直接 import .mjs）
// ---------------------------------------------------------------------------

function callPure(fn: string, args: unknown[]): { ok: boolean; value?: unknown; error?: string } {
  const script = `
import * as mod from ${JSON.stringify(SCRIPT)};
const args = JSON.parse(process.argv[1]);
try {
  process.stdout.write(JSON.stringify({ ok: true, value: mod[${JSON.stringify(fn)}](...args) }));
} catch (e) {
  process.stdout.write(JSON.stringify({ ok: false, error: String((e && e.message) || e) }));
}
`
  const res = run(NODE, ['--input-type=module', '-e', script, JSON.stringify(args)], __dirname)
  expect(res.rc).toBe(0)
  return JSON.parse(res.stdout)
}

describe('parseTagList（tag 列表解析）', () => {
  test('解析 annotated + lightweight 混合输出，sha 取被指提交，新的在前', () => {
    const annotatedSha = 'a'.repeat(64)
    const lightSha = 'b'.repeat(64)
    // for-each-ref 原始输出列序：name / creatordate / *objectname（annotated 解引用后的提交）/ objectname（tag 对象本身）
    // v3.2 是 annotated：deref 列 = 提交 sha（取这个），objectname 列 = tag 对象 sha（弃）
    const raw = [
      `v3.2\t1793616257\t${annotatedSha}\t${'c'.repeat(64)}`,
      `v-wave-c\t1794000000\t\t${lightSha}`,
      '',
    ].join('\n')
    const res = callPure('parseTagList', [raw]) as { ok: boolean; value: any }
    expect(res.ok).toBe(true)
    const tags = res.value as Array<{ name: string; createdAt: number; sha: string }>
    expect(tags).toHaveLength(2)
    // 新的在前（v-wave-c 的 creatordate 更大）
    expect(tags[0].name).toBe('v-wave-c')
    expect(tags[0].sha).toBe(lightSha)
    expect(tags[1].name).toBe('v3.2')
    expect(tags[1].sha).toBe(annotatedSha) // annotated 取 deref 后的提交，不是 tag 对象
  })

  test('空输入给空列表，不炸', () => {
    const res = callPure('parseTagList', ['']) as { ok: boolean; value: any }
    expect(res.ok).toBe(true)
    expect(res.value).toEqual([])
  })
})

describe('filterTagsByPrefix（发版前缀过滤）', () => {
  test('排除前缀外的既有 tag（如 v3.2）', () => {
    const res = callPure('filterTagsByPrefix', [
      [
        { name: 'v-new', createdAt: 2, sha: 'x' },
        { name: 'v3.2', createdAt: 1, sha: 'y' },
        { name: 'v-old', createdAt: 0, sha: 'z' },
      ],
      'v-',
    ]) as { ok: boolean; value: any }
    expect(res.ok).toBe(true)
    expect((res.value as Array<{ name: string }>).map((t) => t.name)).toEqual(['v-new', 'v-old'])
  })
})

describe('chooseRollbackTag（回滚选择）', () => {
  const tags = [
    { name: 'v-newest', createdAt: 3, sha: 's3' },
    { name: 'v-mid', createdAt: 2, sha: 's2' },
    { name: 'v-oldest', createdAt: 1, sha: 's1' },
  ]

  test('当前在列表中间 → 取更旧的一个', () => {
    const res = callPure('chooseRollbackTag', [tags, 'v-newest']) as { ok: boolean; value: any }
    expect(res.ok).toBe(true)
    expect(res.value.tag.name).toBe('v-mid')
    expect(res.value.reason).toBe('previous')
  })

  test('当前不在列表里 → 回到最新 tag（回到最近已知发版点）', () => {
    const res = callPure('chooseRollbackTag', [tags, 'v3.2']) as { ok: boolean; value: any }
    expect(res.ok).toBe(true)
    expect(res.value.tag.name).toBe('v-newest')
    expect(res.value.reason).toBe('current-not-tagged')
  })

  test('当前没有 tag（分离头裸提交）→ 同样回到最新 tag', () => {
    const res = callPure('chooseRollbackTag', [tags, null]) as { ok: boolean; value: any }
    expect(res.ok).toBe(true)
    expect(res.value.tag.name).toBe('v-newest')
  })

  test('已是最旧 → 没得回，失败', () => {
    const res = callPure('chooseRollbackTag', [tags, 'v-oldest']) as { ok: boolean; value: any }
    expect(res.value.ok).toBe(false)
    expect(res.value.reason).toBe('oldest')
  })

  test('列表为空 → 失败', () => {
    const res = callPure('chooseRollbackTag', [[], 'v-x']) as { ok: boolean; value: any }
    expect(res.value.ok).toBe(false)
    expect(res.value.reason).toBe('no-tags')
  })
})

describe('parseSmokeResponse（冒烟 API 判定）', () => {
  const GOOD = JSON.stringify({ success: true, data: { tasks: [{ taskId: 't1' }] } })

  test('success=true 且 tasks 是数组 → 绿，带条数', () => {
    const res = callPure('parseSmokeResponse', [{ rc: 0, stdout: GOOD, stderr: '' }]) as { ok: boolean; value: any }
    expect(res.ok).toBe(true)
    expect(res.value.taskCount).toBe(1)
  })

  test('curl 非 0 退出码 → 红，带 stderr', () => {
    const res = callPure('parseSmokeResponse', [{ rc: 7, stdout: '', stderr: 'connection refused\n' }]) as { ok: boolean; value: any }
    expect(res.value.ok).toBe(false)
    expect(res.value.detail).toContain('rc=7')
    expect(res.value.detail).toContain('connection refused')
  })

  test('响应不是 JSON → 红', () => {
    const res = callPure('parseSmokeResponse', [{ rc: 0, stdout: '<html>502</html>', stderr: '' }]) as { ok: boolean; value: any }
    expect(res.value.ok).toBe(false)
    expect(res.value.detail).toContain('不是 JSON')
  })

  test('success=false → 红', () => {
    const res = callPure('parseSmokeResponse', [{ rc: 0, stdout: '{"success":false,"error":"boom"}', stderr: '' }]) as {
      ok: boolean
      value: any
    }
    expect(res.value.ok).toBe(false)
    expect(res.value.detail).toContain('success !== true')
  })

  test('tasks 不是数组（口径不符）→ 红', () => {
    const res = callPure('parseSmokeResponse', [{ rc: 0, stdout: '{"success":true,"data":{"tasks":"nope"}}', stderr: '' }]) as {
      ok: boolean
      value: any
    }
    expect(res.value.ok).toBe(false)
    expect(res.value.detail).toContain('data.tasks')
  })
})

describe('parseServiceProps（systemctl show 解析）', () => {
  test('Key=Value 输出按名解析', () => {
    const res = callPure('parseServiceProps', ['ActiveState=active\nSubState=running\nNRestarts=2\nMainPID=4166078\n']) as {
      ok: boolean
      value: any
    }
    expect(res.value).toEqual({ activeState: 'active', subState: 'running', nRestarts: 2, mainPid: '4166078' })
  })

  test('列序被打乱也按名对号（真机回归：--value 行序会被 systemctl 重排）', () => {
    const res = callPure('parseServiceProps', ['NRestarts=5\nMainPID=59371\nActiveState=active\nSubState=running\n']) as {
      ok: boolean
      value: any
    }
    expect(res.value).toEqual({ activeState: 'active', subState: 'running', nRestarts: 5, mainPid: '59371' })
  })

  test('NRestarts 非数字按 0 口径', () => {
    const res = callPure('parseServiceProps', ['ActiveState=active\nSubState=running\nNRestarts=n/a\nMainPID=1\n']) as {
      ok: boolean
      value: any
    }
    expect(res.value.nRestarts).toBe(0)
  })

  test('空输出（单元不存在）→ null', () => {
    const res = callPure('parseServiceProps', ['']) as { ok: boolean; value: any }
    expect(res.value).toBeNull()
  })
})

describe('judgeSmoke（冒烟门禁三项判定）', () => {
  test('三项全绿 → PASS', () => {
    const res = callPure('judgeSmoke', [
      { api: { ok: true, detail: 'success=true' }, serviceProps: { activeState: 'active', subState: 'running', nRestarts: 0, mainPid: '1' }, nRestartsBefore: 0 },
    ]) as { ok: boolean; value: any }
    expect(res.value.ok).toBe(true)
    expect(res.value.checks).toHaveLength(3)
    expect(res.value.checks.every((c: any) => c.ok)).toBe(true)
  })

  test('NRestarts 增长 → 红', () => {
    const res = callPure('judgeSmoke', [
      { api: { ok: true, detail: 'x' }, serviceProps: { activeState: 'active', subState: 'running', nRestarts: 3, mainPid: '1' }, nRestartsBefore: 0 },
    ]) as { ok: boolean; value: any }
    expect(res.value.ok).toBe(false)
    expect(res.value.checks.find((c: any) => c.key === 'nRestarts').ok).toBe(false)
  })

  test('服务非 active → 红', () => {
    const res = callPure('judgeSmoke', [
      { api: { ok: true, detail: 'x' }, serviceProps: { activeState: 'failed', subState: 'failed', nRestarts: 0, mainPid: '' }, nRestartsBefore: 0 },
    ]) as { ok: boolean; value: any }
    expect(res.value.ok).toBe(false)
    expect(res.value.checks.find((c: any) => c.key === 'active').ok).toBe(false)
  })

  test('读不到服务状态（null）→ active 与 NRestarts 双红', () => {
    const res = callPure('judgeSmoke', [
      { api: { ok: true, detail: 'x' }, serviceProps: null, nRestartsBefore: 0 },
    ]) as { ok: boolean; value: any }
    expect(res.value.ok).toBe(false)
    expect(res.value.checks.find((c: any) => c.key === 'active').ok).toBe(false)
    expect(res.value.checks.find((c: any) => c.key === 'nRestarts').ok).toBe(false)
  })

  test('API 红 → 整体红', () => {
    const res = callPure('judgeSmoke', [
      { api: { ok: false, detail: 'curl 失败' }, serviceProps: { activeState: 'active', subState: 'running', nRestarts: 0, mainPid: '1' }, nRestartsBefore: 0 },
    ]) as { ok: boolean; value: any }
    expect(res.value.ok).toBe(false)
  })
})

describe('parseSmokeFullOutput（--full 门禁子进程输出解析）', () => {
  test('抓「报告已写到」行后面的路径', () => {
    const res = callPure('parseSmokeFullOutput', [
      '[sac-smoke-full] a ✅ tools/list 49 件\n[sac-smoke-full] 报告已写到 reports/sac/runs/smoke-full-1.md\n[sac-smoke-full] 真机四项：4/4 绿｜清理：干净｜判定：PASS（退出码 0）\n',
    ]) as { ok: boolean; value: unknown }
    expect(res.ok).toBe(true)
    expect(res.value).toBe('reports/sac/runs/smoke-full-1.md')
  })

  test('没有「报告已写到」行（脚本崩了）→ null，报告节里就没有指路行', () => {
    const res = callPure('parseSmokeFullOutput', ['什么都没有\n']) as { ok: boolean; value: unknown }
    expect(res.ok).toBe(true)
    expect(res.value).toBeNull()
  })
})

describe('renderReport（报告渲染）', () => {
  test('包含版本 / 提交 / 冒烟三项 / 时间', () => {
    const res = callPure('renderReport', [
      {
        command: 'release',
        tag: 'v-x',
        tagSha: 'abc123',
        ref: 'master',
        refSha: 'def456',
        deploy: '/tmp/deploy',
        service: 'stratix-autopilot.service',
        smokeUrl: 'http://127.0.0.1:7724/api/tasks',
        startedAt: '2026-12-11 00:00:00',
        finishedAt: '2026-12-11 00:01:00',
        exitCode: 0,
        verdict: '发版成功',
        steps: [{ label: '打 tag v-x', cmd: 'git tag -a v-x', rc: 0, durationMs: 5, tail: '' }],
        smoke: {
          tries: 1,
          intervalMs: 2000,
          elapsedMs: 30,
          judge: {
            ok: true,
            checks: [
              { key: 'api', label: 'GET /api/tasks success', ok: true, detail: 'success=true，tasks 3 条' },
              { key: 'active', label: '服务 active', ok: true, detail: 'ActiveState=active' },
              { key: 'nRestarts', label: 'NRestarts 未增', ok: true, detail: 'before=0 after=0' },
            ],
          },
        },
        notes: [],
        footnotes: ['- 口径A'],
      },
    ]) as { ok: boolean; value: string }
    expect(res.ok).toBe(true)
    const md = res.value as string
    expect(md).toContain('# SAC 发版报告（release）')
    expect(md).toContain('`v-x`（`abc123`）')
    expect(md).toContain('API success')
    expect(md).toContain('服务 active')
    expect(md).toContain('NRestarts 未增')
    expect(md).toContain('2026-12-11 00:00:00')
    expect(md).toContain('退出码：0')
    expect(md).toContain('口径A')
  })
})

// ---------------------------------------------------------------------------
// 编排：子进程 + 注入 stub
// ---------------------------------------------------------------------------

/** 假 systemctl：show 打 Key=Value 属性（第 2 次起 NRestarts 可切到 SAC_FAKE_NRESTARTS_AFTER），restart 记日志。 */
function makeFakeSystemctl(dir: string): string {
  const p = path.join(dir, 'fake-systemctl.sh')
  writeFileSync(
    p,
    `#!/bin/bash
echo "$*" >> "$SAC_FAKE_SYSLOG"
if [ "$2" = "show" ]; then
  shows=$(( $(cat "$SAC_FAKE_SHOWCOUNT" 2>/dev/null || echo 0) + 1 ))
  echo "$shows" > "$SAC_FAKE_SHOWCOUNT"
  val="\${SAC_FAKE_NRESTARTS:-0}"
  if [ "$shows" -ge 2 ] && [ -n "\${SAC_FAKE_NRESTARTS_AFTER:-}" ]; then val="$SAC_FAKE_NRESTARTS_AFTER"; fi
  printf 'ActiveState=%s\\nSubState=%s\\nMainPID=%s\\nNRestarts=%s\\n' "\${SAC_FAKE_ACTIVE:-active}" "\${SAC_FAKE_SUB:-running}" "\${SAC_FAKE_PID:-424242}" "$val"
  exit 0
fi
if [ "$2" = "restart" ]; then
  exit "\${SAC_FAKE_RESTART_RC:-0}"
fi
exit 0
`,
  )
  chmodSync(p, 0o755)
  return p
}

/** 假 curl：计数器文件记调用次数，前 N 次（SAC_FAKE_FAIL_FIRST）恒红，之后回预设 JSON。 */
function makeFakeCurl(dir: string): string {
  const p = path.join(dir, 'fake-curl.sh')
  writeFileSync(
    p,
    `#!/bin/bash
count=$(cat "$SAC_FAKE_COUNT" 2>/dev/null || echo 0)
count=$((count+1))
echo "$count" > "$SAC_FAKE_COUNT"
if [ "$count" -le "\${SAC_FAKE_FAIL_FIRST:-0}" ]; then
  echo "fake api down (call $count)" >&2
  exit 7
fi
printf '%s' "\${SAC_FAKE_BODY:-{\\"success\\":true,\\"data\\":{\\"tasks\\":[]}}}"
exit 0
`,
  )
  chmodSync(p, 0o755)
  return p
}

/** 临时 git 仓库：master 上两个提交（base → second），兼作部署检出（同一检出）。 */
function makeRepo(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'sac-release-'))
  run('git', ['init', '-b', 'master', dir], tmpdir())
  git(dir, ['config', 'user.email', 'sac-test@example.com'])
  git(dir, ['config', 'user.name', 'SAC Test'])
  git(dir, ['config', 'commit.gpgsign', 'false'])
  writeFileSync(path.join(dir, 'a.txt'), 'base\n')
  git(dir, ['add', '.'])
  git(dir, ['commit', '-m', 'base'])
  writeFileSync(path.join(dir, 'b.txt'), 'second\n')
  git(dir, ['add', '.'])
  git(dir, ['commit', '-m', 'second'])
  return dir
}

function baseEnv(repo: string, stubs: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    SAC_RELEASE_DEPLOY: repo,
    SAC_RELEASE_SYSTEMCTL: path.join(stubs, 'fake-systemctl.sh'),
    SAC_RELEASE_CURL: path.join(stubs, 'fake-curl.sh'),
    SAC_RELEASE_SMOKE_TRIES: '2',
    SAC_RELEASE_SMOKE_INTERVAL_MS: '1',
    SAC_RELEASE_PREFIX: 'v-',
    SAC_FAKE_SYSLOG: path.join(stubs, 'systemd.log'),
    SAC_FAKE_COUNT: path.join(stubs, 'curl.count'),
    SAC_FAKE_SHOWCOUNT: path.join(stubs, 'systemd-show.count'),
    SAC_FAKE_NRESTARTS: '0',
    ...extra,
  }
}

/**
 * 带固定 tagger 时间的 annotated tag：creatordate 按 unix 秒排序，同秒顺序不稳定，用历史时间钉住先后。
 */
function tagAt(repo: string, name: string, date: string, ref = 'HEAD'): void {
  run('git', ['-C', repo, 'tag', '-a', name, '-m', name, ref], repo, { GIT_COMMITTER_DATE: date })
}

describe('sac-release.mjs 编排（release / smoke / rollback）', () => {
  let repo: string
  let stubs: string

  beforeEach(() => {
    repo = makeRepo()
    // stub / 计数文件 / 报告都放 repo 外：repo 里 `git add .` 不会卷进提交，
    // 回滚 checkout 旧点也不会把被跟踪的 stub 文件从工作区删掉（之前踩过：stub 被提交，
    // checkout 旧 tag 时被删，后续 spawnSync ENOENT）。
    stubs = mkdtempSync(path.join(tmpdir(), 'sac-release-stubs-'))
    makeFakeSystemctl(stubs)
    makeFakeCurl(stubs)
  })

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true })
    rmSync(stubs, { recursive: true, force: true })
  })

  test('release 全绿：tag 打上、部署检出切过去、服务重启、报告 success', () => {
    const out = path.join(stubs, 'report-release.md')
    const env = baseEnv(repo, stubs, { SAC_RELEASE_SMOKE_URL: 'http://fake/api/tasks' })
    const res = run(NODE, [SCRIPT, 'release', '--version', 'v-t1', '--out', out], repo, env)
    expect(res.stderr).toBe('')
    expect(res.rc).toBe(0)

    // tag 真实存在并指向 master 头（annotated tag 要解 ^{commit}，rev-parse 直接给的是 tag 对象）
    const masterSha = git(repo, ['rev-parse', 'master']).stdout.trim()
    const tagSha = git(repo, ['rev-parse', 'refs/tags/v-t1^{commit}']).stdout.trim()
    expect(tagSha).toBe(masterSha)
    // 部署检出（同一检出）HEAD 在 tag 上
    expect(git(repo, ['rev-parse', 'HEAD']).stdout.trim()).toBe(masterSha)
    expect(git(repo, ['describe', '--tags', '--exact-match', 'HEAD']).stdout.trim()).toBe('v-t1')
    // 服务真的被重启了一次
    const syslog = readFileSync(env.SAC_FAKE_SYSLOG, 'utf8')
    expect(syslog).toContain('--user restart stratix-autopilot.service')
    expect(syslog.match(/restart/g) ?? []).toHaveLength(1)
    // 报告内容
    const report = readFileSync(out, 'utf8')
    expect(report).toContain('# SAC 发版报告（release）')
    expect(report).toContain('发版成功')
    expect(report).toContain('PASS')
    expect(report).toContain('退出码：0')
    expect(report).not.toContain('## 3. 自动回滚')
  })

  test('release 冒烟红 → 自动回滚到上一个 tag，退出码 1', () => {
    // 先造一个旧点 tag（tagger 时间钉在过去），再发新版（冒烟红）
    const oldSha = git(repo, ['rev-parse', 'master']).stdout.trim()
    tagAt(repo, 'v-old', '2026-01-01 00:00:00 +0000', oldSha)
    // 新提交让 v-t2 与 v-old 不指同一提交
    writeFileSync(path.join(repo, 'c.txt'), 'third\n')
    git(repo, ['add', '.'])
    git(repo, ['commit', '-m', 'third'])
    // 前两次 curl 红（release 冒烟 2 次重试全红），之后绿（回滚冒烟）
    const out = path.join(stubs, 'report-release-fail.md')
    const env = baseEnv(repo, stubs, { SAC_FAKE_FAIL_FIRST: '2' })
    const res = run(NODE, [SCRIPT, 'release', '--version', 'v-t2', '--out', out], repo, env)
    expect(res.rc).toBe(1)

    const report = readFileSync(out, 'utf8')
    expect(report).toContain('发版失败')
    expect(report).toContain('冒烟门禁红')
    expect(report).toContain('## 3. 自动回滚')
    expect(report).toContain('`v-old`')
    expect(report).toContain('已回滚到')
    // 部署检出确实被切回旧点
    expect(git(repo, ['rev-parse', 'HEAD']).stdout.trim()).toBe(oldSha)
    // 服务被重启了两次（发版一次 + 回滚一次）
    const syslog = readFileSync(env.SAC_FAKE_SYSLOG, 'utf8')
    expect((syslog.match(/restart/g) ?? []).length).toBe(2)
    // v-t2 tag 保留（废弃 tag 留给人工）
    expect(git(repo, ['rev-parse', 'refs/tags/v-t2^{commit}']).stdout.trim()).not.toBe('')
  })

  test('rollback：从新 tag 回到旧 tag，冒烟绿退出码 0', () => {
    const oldSha = git(repo, ['rev-parse', 'master']).stdout.trim()
    tagAt(repo, 'v-old', '2026-01-01 00:00:00 +0000', oldSha)
    writeFileSync(path.join(repo, 'c.txt'), 'third\n')
    git(repo, ['add', '.'])
    git(repo, ['commit', '-m', 'third'])
    const newSha = git(repo, ['rev-parse', 'master']).stdout.trim()
    tagAt(repo, 'v-new', '2026-06-01 00:00:00 +0000', newSha)
    // 部署检出停在新 tag 上
    git(repo, ['checkout', '--detach', 'v-new'])

    const out = path.join(stubs, 'report-rollback.md')
    const env = baseEnv(repo, stubs)
    const res = run(NODE, [SCRIPT, 'rollback', '--out', out], repo, env)
    expect(res.rc).toBe(0)
    expect(git(repo, ['rev-parse', 'HEAD']).stdout.trim()).toBe(oldSha)
    const report = readFileSync(out, 'utf8')
    expect(report).toContain('回滚成功')
    expect(report).toContain('`v-old`')
    // 服务重启一次
    expect((readFileSync(env.SAC_FAKE_SYSLOG, 'utf8').match(/restart/g) ?? []).length).toBe(1)
  })

  test('rollback 已是最旧 tag → 退出码 1 并说明无处可回', () => {
    const sha = git(repo, ['rev-parse', 'master']).stdout.trim()
    tagAt(repo, 'v-only', '2026-01-01 00:00:00 +0000', sha)
    git(repo, ['checkout', '--detach', 'v-only'])
    const out = path.join(stubs, 'report-rollback-oldest.md')
    const res = run(NODE, [SCRIPT, 'rollback', '--out', out], repo, baseEnv(repo, stubs))
    expect(res.rc).toBe(1)
    expect(readFileSync(out, 'utf8')).toContain('没有更旧的')
  })

  test('smoke 子命令：绿 → 0；API 红 → 1；NRestarts 增长 → 1', () => {
    const good = run(NODE, [SCRIPT, 'smoke'], repo, baseEnv(repo, stubs))
    expect(good.rc).toBe(0)
    expect(good.stdout).toContain('冒烟全绿')

    const outBad = path.join(stubs, 'report-smoke-bad.md')
    const bad = run(NODE, [SCRIPT, 'smoke', '--out', outBad], repo, baseEnv(repo, stubs, { SAC_FAKE_FAIL_FIRST: '99999' }))
    expect(bad.rc).toBe(1)
    const report = readFileSync(outBad, 'utf8')
    expect(report).toContain('FAIL')
    expect(report).toContain('curl 失败 rc=7')

    const outRestart = path.join(stubs, 'report-smoke-restart.md')
    // 独立 show 计数：第 1 次读 before=0，第 2 次（冒烟后）读 after=5 ⇒ 冒烟窗口内服务崩过
    const restart = run(
      NODE,
      [SCRIPT, 'smoke', '--out', outRestart],
      repo,
      baseEnv(repo, stubs, {
        SAC_FAKE_NRESTARTS_AFTER: '5',
        SAC_FAKE_SHOWCOUNT: path.join(stubs, 'systemd-show-2.count'),
      }),
    )
    expect(restart.rc).toBe(1)
    expect(readFileSync(outRestart, 'utf8')).toContain('NRestarts 未增')
  })

  test('tag 已存在 → 不覆盖，退出码 1', () => {
    const sha = git(repo, ['rev-parse', 'master']).stdout.trim()
    tagAt(repo, 'v-dup', '2026-01-01 00:00:00 +0000', sha)
    const out = path.join(stubs, 'report-dup.md')
    const env = baseEnv(repo, stubs)
    const res = run(NODE, [SCRIPT, 'release', '--version', 'v-dup', '--out', out], repo, env)
    expect(res.rc).toBe(1)
    expect(readFileSync(out, 'utf8')).toContain('已存在')
    // 服务没被动过（fake systemctl 一次都没被调，日志文件根本不会生成）
    expect(existsSync(env.SAC_FAKE_SYSLOG) ? readFileSync(env.SAC_FAKE_SYSLOG, 'utf8') : '').not.toContain('restart')
  })

  test('tag 名非法 → 用法级失败，退出码 1，不动部署', () => {
    const out = path.join(stubs, 'report-badname.md')
    const res = run(NODE, [SCRIPT, 'release', '--version', 'bad tag name', '--out', out], repo, baseEnv(repo, stubs))
    expect(res.rc).toBe(1)
    expect(readFileSync(out, 'utf8')).toContain('不合法')
  })

  test('release 缺 --version → 退出码 2（用法错误）', () => {
    const res = run(NODE, [SCRIPT, 'release'], repo, baseEnv(repo, stubs))
    expect(res.rc).toBe(2)
    expect(res.stderr).toContain('缺 --version')
  })

  test('未知子命令 → 退出码 2', () => {
    const res = run(NODE, [SCRIPT, 'deploy'], repo, baseEnv(repo, stubs))
    expect(res.rc).toBe(2)
    expect(res.stderr).toContain('未知子命令')
  })

  test('deploy 指向不存在的目录 → 退出码 2', () => {
    const res = run(NODE, [SCRIPT, 'smoke', '--deploy', '/nonexistent/nope'], stubs, {
      SAC_RELEASE_SYSTEMCTL: '/bin/true',
      SAC_RELEASE_CURL: '/bin/true',
    })
    expect(res.rc).toBe(2)
  })
})

// ---------------------------------------------------------------------------
// --full 档接线（W8）：真机四项冒烟门禁
//
// sac-release 内部用 spawnSync 跑冒烟子进程 —— jest 同进程的 http mock 会被
// spawnSync 阻塞饿死，所以绿路径用「独立子进程 mock MCP server」（异步 spawn，
// 打印 PORT= 行）喂真 scripts/sac-smoke-full.mjs；红/跳过/回滚路径用替身探针
// 脚本（打印「报告已写到 …」+ 指定退出码 / 触碰 marker 文件证明跑没跑）。
// ---------------------------------------------------------------------------

/** 独立 mock MCP 端点：全绿四拍链路（同 tests/sac-smoke-full.test.ts 的 greenTools 夹具形状）。 */
const MOCK_MCP_SERVER_SRC = `import http from 'node:http'
const TASK = 'task_mock_full_1'
const REVIEW = 'task_mock_full_1_review'
const REQUIRED = [
  'stratix_task_enqueue', 'stratix_task_claim', 'stratix_task_heartbeat', 'stratix_task_complete',
  'stratix_goal_get', 'stratix_goal_propose', 'stratix_goal_advance',
]
const TOOLS = [...REQUIRED, ...Array.from({ length: 33 }, (_, i) => 'stratix_misc_' + i)]
const server = http.createServer((req, res) => {
  let raw = ''
  req.on('data', (c) => { raw += c })
  req.on('end', () => {
    const frame = JSON.parse(raw)
    let body
    if (frame.method === 'tools/list') {
      body = { jsonrpc: '2.0', id: frame.id, result: { tools: TOOLS.map((name) => ({ name })) } }
    } else {
      const name = frame.params && frame.params.name
      const args = (frame.params && frame.params.arguments) || {}
      let data
      switch (name) {
        case 'stratix_driver_status': data = [{ driver: 'external:xunji', instance_id: 'wsp_sandbox' }]; break
        case 'stratix_task_enqueue': data = { task_id: TASK, status: 'queued' }; break
        case 'stratix_task_claim':
          data = args.claim
            ? {
              identity: 'driver-fallback', task_id: TASK, worker_id: args.worker_id,
              scope_token: 'st_mocktoken_abcdef123456', claim_epoch: 1,
              workspace: { path: '/tmp/mock-wt', branch: 'stratix/' + TASK, baseCommit: 'a'.repeat(40) },
              lease_until: Date.now() + 15 * 60 * 1000,
            }
            : { candidates: [{ task_id: TASK }], freeWorkers: 1 }
          break
        case 'stratix_task_complete': data = { task_id: TASK, status: 'completed', stage: 'delivered', claim_epoch: args.claim_epoch }; break
        case 'stratix_task_list': data = { tasks: [{ taskId: REVIEW, goalTitle: '评审：对任务 ' + TASK }], next_cursor: null }; break
        case 'stratix_task_cancel': data = { task_id: args.task_id, status: 'cancelled' }; break
        case 'stratix_task_status': data = { task_id: args.task_id, status: args.task_id === REVIEW ? 'cancelled' : 'completed' }; break
        default: data = {}
      }
      body = { jsonrpc: '2.0', id: frame.id, result: { structuredContent: { ok: true, data } } }
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body))
  })
})
server.listen(0, '127.0.0.1', () => { process.stdout.write('PORT=' + server.address().port + '\\n') })
`

/** 异步拉起 mock MCP server，等 PORT= 行；用完必须 kill()（spawnSync 会饿死同进程 mock，独立子进程不会）。 */
async function startMockMcp(dir: string): Promise<{ url: string; kill: () => void }> {
  const server = path.join(dir, 'mock-mcp-server.mjs')
  writeFileSync(server, MOCK_MCP_SERVER_SRC)
  const child = spawn(NODE, [server], { stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`mock MCP server 没打印 PORT（stdout=${out}）`)), 5000)
    child.on('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`mock MCP server 提前退出 code=${code}（stdout=${out}）`))
    })
    child.stdout!.on('data', (chunk: Buffer) => {
      out += chunk.toString()
      const m = out.match(/PORT=(\d+)/)
      if (m) {
        clearTimeout(timer)
        resolve(Number(m[1]))
      }
    })
  })
  return { url: `http://127.0.0.1:${port}/mcp`, kill: () => child.kill('SIGTERM') }
}

/** 冒烟脚本替身：打印「报告已写到 …」+ 指定退出码；给 marker 时先触碰它（证明有没有被真的执行）。 */
function makeSmokeFullProbe(dir: string, opts: { rc: number; reportPath: string; marker?: string }): string {
  const p = path.join(dir, `probe-smoke-full-rc${opts.rc}.mjs`)
  writeFileSync(
    p,
    `import { writeFileSync } from 'node:fs'\n`
    + (opts.marker ? `writeFileSync(${JSON.stringify(opts.marker)}, 'ran')\n` : '')
    + `process.stdout.write('报告已写到 ${opts.reportPath}\\n')\n`
    + `process.exit(${opts.rc})\n`,
  )
  chmodSync(p, 0o755)
  return p
}

describe('sac-release.mjs --full 档接线（真机四项冒烟门禁）', () => {
  let repo: string
  let stubs: string

  beforeEach(() => {
    repo = makeRepo()
    stubs = mkdtempSync(path.join(tmpdir(), 'sac-release-full-'))
    makeFakeSystemctl(stubs)
    makeFakeCurl(stubs)
  })

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true })
    rmSync(stubs, { recursive: true, force: true })
  })

  test('smoke --full 绿：真机四项真跑（独立子进程 mock MCP 端点），报告含 --full 节且指路明细报告', async () => {
    const mock = await startMockMcp(stubs)
    try {
      const out = path.join(stubs, 'report-smoke-full-green.md')
      const env = baseEnv(repo, stubs, { STRATIX_MCP_URL: mock.url })
      const res = run(NODE, [SCRIPT, 'smoke', '--full', '--out', out], repo, env)
      expect(res.stderr).toBe('')
      expect(res.rc).toBe(0)
      const report = readFileSync(out, 'utf8')
      expect(report).toContain('冒烟全绿（含真机四项）')
      expect(report).toContain('## 3. 真机四项冒烟（--full）')
      expect(report).toContain('判定：**PASS**（子进程退出码 0')
      // 冒烟子进程自己的报告路径被解析出来并指路
      expect(report).toMatch(/四项明细报告：`.*smoke-full-\d+\.md`/)
      // --full 红时不该有的回滚节不存在；节号顺延正确
      expect(report).not.toContain('## 4. 自动回滚')
      expect(report).toContain('## 4. 留给人的提示')
      expect(report).toContain('## 5. 口径与说明')
      // 子进程真跑到交付：stdout 尾部（报告引用的代码块）含四项汇总
      expect(report).toContain('真机四项：4/4 绿')
    } finally {
      mock.kill()
    }
  })

  test('smoke --full 红：MCP 端点连不上 → 轻量三项绿但四项红，退出码 1', () => {
    const out = path.join(stubs, 'report-smoke-full-dead.md')
    const env = baseEnv(repo, stubs, { STRATIX_MCP_URL: 'http://127.0.0.1:1/mcp' })
    const res = run(NODE, [SCRIPT, 'smoke', '--full', '--out', out], repo, env)
    expect(res.rc).toBe(1)
    const report = readFileSync(out, 'utf8')
    expect(report).toContain('轻量冒烟绿，但真机四项冒烟红（--full）')
    expect(report).toContain('## 3. 真机四项冒烟（--full）')
    expect(report).toContain('判定：**FAIL**（子进程退出码 1')
    // 轻量三项仍是绿的：红来自四项门禁，不是服务不可用
    expect(report).toContain('NRestarts 未增')
  })

  test('smoke --full 轻量红 → 四项门禁整体跳过（冒烟子进程根本不跑），退出码 1', () => {
    const marker = path.join(stubs, 'full-ran.marker')
    const probe = makeSmokeFullProbe(stubs, { rc: 1, reportPath: '/tmp/should-not-appear.md', marker })
    const out = path.join(stubs, 'report-smoke-full-skip.md')
    const env = baseEnv(repo, stubs, {
      SAC_FAKE_FAIL_FIRST: '99999',
      SAC_RELEASE_SMOKE_FULL_SCRIPT: probe,
    })
    const res = run(NODE, [SCRIPT, 'smoke', '--full', '--out', out], repo, env)
    expect(res.rc).toBe(1)
    expect(existsSync(marker)).toBe(false)
    const report = readFileSync(out, 'utf8')
    expect(report).toContain('冒烟门禁红了')
    expect(report).toContain('（跳过：轻量冒烟红 —— 服务不可用，真机四项没有可测的端点）')
  })

  test('release --full 四项红 → 发版失败并自动回滚到上一个 tag', () => {
    const oldSha = git(repo, ['rev-parse', 'master']).stdout.trim()
    tagAt(repo, 'v-old', '2026-01-01 00:00:00 +0000', oldSha)
    writeFileSync(path.join(repo, 'c.txt'), 'third\n')
    git(repo, ['add', '.'])
    git(repo, ['commit', '-m', 'third'])
    const probe = makeSmokeFullProbe(stubs, { rc: 1, reportPath: '/tmp/sac-smoke-full-failed.md' })
    const out = path.join(stubs, 'report-release-full-red.md')
    const env = baseEnv(repo, stubs, { SAC_RELEASE_SMOKE_FULL_SCRIPT: probe })
    const res = run(NODE, [SCRIPT, 'release', '--version', 'v-t3', '--full', '--out', out], repo, env)
    expect(res.rc).toBe(1)
    const report = readFileSync(out, 'utf8')
    expect(report).toContain('发版失败')
    expect(report).toContain('真机四项冒烟红（--full，明细见 sac-smoke-full 的报告）')
    expect(report).toContain('## 3. 真机四项冒烟（--full）')
    expect(report).toContain('## 4. 自动回滚')
    expect(report).toContain('已回滚到')
    // 部署检出切回旧点；服务重启两次（发版 + 回滚）
    expect(git(repo, ['rev-parse', 'HEAD']).stdout.trim()).toBe(oldSha)
    const syslog = readFileSync(env.SAC_FAKE_SYSLOG, 'utf8')
    expect((syslog.match(/restart/g) ?? []).length).toBe(2)
  })

  test('release --full 四项绿 → 发版成功，报告含明细报告指路且不回滚', () => {
    const probe = makeSmokeFullProbe(stubs, { rc: 0, reportPath: '/tmp/sac-smoke-full-fake-report.md' })
    const out = path.join(stubs, 'report-release-full-green.md')
    const env = baseEnv(repo, stubs, { SAC_RELEASE_SMOKE_FULL_SCRIPT: probe })
    const res = run(NODE, [SCRIPT, 'release', '--version', 'v-t4', '--full', '--out', out], repo, env)
    expect(res.stderr).toBe('')
    expect(res.rc).toBe(0)
    const report = readFileSync(out, 'utf8')
    expect(report).toContain('发版成功')
    expect(report).toContain('冒烟全绿（含真机四项）')
    expect(report).toContain('## 3. 真机四项冒烟（--full）')
    expect(report).toContain('判定：**PASS**（子进程退出码 0')
    expect(report).toContain('四项明细报告：`/tmp/sac-smoke-full-fake-report.md`')
    expect(report).not.toContain('## 4. 自动回滚')
    expect(report).toContain('## 4. 留给人的提示')
    // 服务只重启一次（没有回滚）
    expect((readFileSync(env.SAC_FAKE_SYSLOG, 'utf8').match(/restart/g) ?? []).length).toBe(1)
  })
})
