/**
 * 文件职责：**未提交实现不得形成 completed 空壳** 的三条路径单测
 *   （@since task_1798636931699_8 · 事故 task_1798591671078_5）。
 *
 * 事故形状（真机）：completed 登记的 head 只含文档，15 个 spike 实现仍躺在工作区
 *   没进任何提交；写范围审计把它们单列成「合同外未跟踪」后**放行** ⇒ writeScope/G2
 *   全绿、unmerged=0 ⇒ 父会话拿到的信号是「干净完成」，实际交付是**空壳**
 *   （货压根没进任何提交 ⇒ 永远并不回基线）。
 *
 * 本单钉的三条路径（互斥、逐条钉死）：
 *   ① **合同内 untracked**（实现没进提交）⇒ 不得 completed 空壳：判失败，失败原因
 *      逐文件点名 + 指引（提交进来 / 改合同）；分类码 `untracked_not_committed`。
 *   ② **越界 untracked**（合同外没进提交）⇒ 必须判失败：写范围违规保留、文件清单
 *      逐条点名；**不自动 git add**、**不吞产物**（文件仍在盘上、仍未入索引）。
 *   ③ **全部已提交且合规** ⇒ 保持 completed 既有语义（passed、无新增留痕键）。
 *
 * 零放宽不变量（逐条断言）：
 *   - scratch 脚手架 / 预置目录 / 已知副产物豁免 的既有排除语义**一字不变**；
 *   - 受保护路径升档（docs/rubric 等）照旧是「升档」不是「违规」；
 *   - 合同内 untracked 判的是**另一码**（不是越界）：写范围审计仍 passed。
 *
 * 禁止事项：不打桩 git —— 差量口径（基点 → 现场、tracked 腿 + untracked 腿）必须真跑；
 *   只在临时仓里造数据，不碰本仓。
 */

import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { taskDeliveryFailureText, taskFailureCode, type TaskDeliveryContract } from '@stratix-rts/task-engine';

import { createNodeTaskDeliveryReviewer } from '../task-delivery-node';

function git(cwd: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', [...args], { cwd, windowsHide: true, encoding: 'utf8' }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });
}

/** 造一个最小任务工作区（独立 git 仓 + 基线提交，顶住交付审计的 base/head 采集）。 */
async function makeWorkspace(): Promise<{ dir: string; baseCommit: string }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'untracked-shell-workspace-'));
  await git(dir, ['init', '-q', '-b', 'master']);
  await git(dir, ['config', 'user.name', 'Stratix']);
  await git(dir, ['config', 'user.email', 'stratix@localhost']);
  await fs.writeFile(path.join(dir, 'base.txt'), 'base\n', 'utf8');
  await fs.writeFile(path.join(dir, '.gitignore'), '/adapters/\n', 'utf8');
  await git(dir, ['add', '-A']);
  await git(dir, ['commit', '-q', '-m', 'base']);
  const baseCommit = (await git(dir, ['rev-parse', 'HEAD'])).trim();
  return { dir, baseCommit };
}

const CONTRACT = {
  allowedPaths: ['reports/weak-model', 'src/app', 'adapters/babylon'],
  forbiddenPaths: [],
  // normalizeTaskDeliveryContract 要求验收命令**非空**（空数组 ⇒ 整场 review 按
  // delivery_evidence_incomplete 短路）—— 用最便宜的真命令占位。
  verificationCommands: ['true'],
} as const;

const AUDIT_PATH = path.join(os.tmpdir(), 'untracked-shell-audit-does-not-matter.json');

const temps: string[] = [];

afterEach(async () => {
  for (const dir of temps.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

/** 跑一遍真 G2 reviewer（真 git、零打桩）。 */
async function review(
  workspaceDir: string,
  baseCommit: string,
  contract: TaskDeliveryContract = CONTRACT,
  taskId = 'task_untracked_shell',
) {
  const reviewer = createNodeTaskDeliveryReviewer({});
  return reviewer({
    taskId,
    cwd: workspaceDir,
    baseCommit,
    contract,
    auditPath: AUDIT_PATH,
  });
}

describe('G2：未提交实现不得形成 completed 空壳（三条路径）', () => {
  it('① 合同内 untracked（实现没进提交）：判失败，逐文件点名，指引提交或修正合同', async () => {
    const workspace = await makeWorkspace();
    temps.push(workspace.dir);
    await fs.mkdir(path.join(workspace.dir, 'reports', 'weak-model'), { recursive: true });
    await fs.mkdir(path.join(workspace.dir, 'src', 'app'), { recursive: true });
    await fs.writeFile(path.join(workspace.dir, 'reports/weak-model/task_x.md'), '战报\n', 'utf8');
    await fs.writeFile(path.join(workspace.dir, 'src/app/impl.ts'), 'export const impl = 1;\n', 'utf8');

    const result = await review(workspace.dir, workspace.baseCommit);

    // 不得 completed 空壳 ⇒ 门禁判失败。
    expect(result.status).toBe('failed');
    expect(result.failureCode).toBe('untracked_not_committed');
    // 写范围**没破**（文件在合同内）⇒ 这一档不是越界。
    expect(result.audit.writeScope).toMatchObject({ status: 'passed', violations: [] });
    // 逐文件点名：两个未提交的实现都在清单里。
    expect(result.audit.untrackedNotCommitted).toEqual([
      'reports/weak-model/task_x.md',
      'src/app/impl.ts',
    ]);
    // 失败原因：人话前缀（分类码靠前缀反推）+ 文件清单 + 两条出路。
    const text = taskDeliveryFailureText(result);
    expect(text).toContain('交付存在未提交实现');
    expect(text).toContain('reports/weak-model/task_x.md');
    expect(text).toContain('src/app/impl.ts');
    expect(text).toContain('提交这些文件');
    // 前缀即判据：任务级分类码必须落 untracked_not_committed（不是泛化的 task_failed）。
    expect(taskFailureCode({ status: 'failed', output: text })).toBe('untracked_not_committed');
  });

  it('World 真机同形：allowed 且 ignored 的四件实现未入提交，普通 status 为空也判失败', async () => {
    const workspace = await makeWorkspace();
    temps.push(workspace.dir);
    const files = ['README.md', 'gem-palette.ts', 'index.ts', 'scene-runtime.ts'] as const;
    await fs.mkdir(path.join(workspace.dir, 'adapters', 'babylon'), { recursive: true });
    for (const file of files) {
      await fs.writeFile(path.join(workspace.dir, 'adapters', 'babylon', file), `${file}\n`, 'utf8');
    }

    // task_1798636927069_4 真机形状：.gitignore:19 /adapters/，普通读面看不见四件货。
    expect(await git(workspace.dir, ['status', '--porcelain'])).toBe('');
    expect(await git(workspace.dir, ['ls-files', '--others', '--exclude-standard', '--', 'adapters/babylon']))
      .toBe('');
    expect(await git(workspace.dir, ['check-ignore', '-v', 'adapters/babylon/index.ts']))
      .toContain('.gitignore:1:/adapters/');

    const result = await review(workspace.dir, workspace.baseCommit);

    expect(result.status).toBe('failed');
    expect(result.failureCode).toBe('untracked_not_committed');
    expect(result.audit.writeScope).toMatchObject({ status: 'passed', violations: [] });
    expect(result.audit.untrackedNotCommitted).toEqual(files.map((file) => `adapters/babylon/${file}`));
    expect(result.audit.changes).toEqual(expect.arrayContaining(
      files.map((file) => `adapters/babylon/${file}`),
    ));
    // 门禁只读：既不自动 add -f，也不吞掉 ignored 实现。
    expect((await git(workspace.dir, ['diff', '--cached', '--name-only'])).trim()).toBe('');
    await expect(fs.readFile(path.join(workspace.dir, 'adapters/babylon/index.ts'), 'utf8'))
      .resolves.toBe('index.ts\n');
  });

  it('② 越界 untracked：判写范围违规，文件清单保留；不自动 git add、不吞产物', async () => {
    const workspace = await makeWorkspace();
    temps.push(workspace.dir);
    await fs.mkdir(path.join(workspace.dir, 'spike'), { recursive: true });
    await fs.writeFile(path.join(workspace.dir, 'spike/scene.ts'), 'export const scene = 1;\n', 'utf8');

    const result = await review(workspace.dir, workspace.baseCommit);

    expect(result.status).toBe('failed');
    expect(result.failureCode).toBe('write_scope_violation');
    // 写范围违规**保留**（不再单列后放行）：文件逐条点名。
    expect(result.audit.writeScope).toMatchObject({
      status: 'failed',
      violations: ['spike/scene.ts'],
    });
    // 单列留痕照旧（父会话复核看得见清单）。
    expect(result.audit.observed_untracked).toEqual(['spike/scene.ts']);
    // 不自动 git add：索引里没有它。
    const staged = await git(workspace.dir, ['diff', '--cached', '--name-only']);
    expect(staged.trim()).toBe('');
    // 不吞产物：文件仍在盘上、内容原样。
    await expect(fs.readFile(path.join(workspace.dir, 'spike/scene.ts'), 'utf8'))
      .resolves.toContain('export const scene = 1;');
  });

  it('历史形状重放 task_1798581425576_11：head=base、只有合同外未跟踪报告 ⇒ G2 不得 passed', async () => {
    const workspace = await makeWorkspace();
    temps.push(workspace.dir);
    const report = 'reports/weak-model/task_task_1798581425576_11.md';
    await fs.mkdir(path.dirname(path.join(workspace.dir, report)), { recursive: true });
    await fs.writeFile(path.join(workspace.dir, report), '# 阻塞报告\n', 'utf8');

    const result = await review(
      workspace.dir,
      workspace.baseCommit,
      { ...CONTRACT, allowedPaths: ['src/hud', 'src/world'] },
      'task_1798581425576_11',
    );

    expect(result.audit.headCommit).toBe(workspace.baseCommit);
    expect(result.status).toBe('failed');
    expect(result.failureCode).toBe('write_scope_violation');
    expect(result.audit.observed_untracked).toEqual([report]);
  });

  it('HEAD 前进但只有空提交，唯一文件仍是合同外未跟踪 ⇒ G2 仍失败', async () => {
    const workspace = await makeWorkspace();
    temps.push(workspace.dir);
    await fs.mkdir(path.join(workspace.dir, 'spike'), { recursive: true });
    await fs.writeFile(path.join(workspace.dir, 'spike/scene.ts'), 'export const scene = 1;\n', 'utf8');
    await git(workspace.dir, ['commit', '--allow-empty', '-q', '-m', 'empty delivery']);

    const result = await review(workspace.dir, workspace.baseCommit);

    expect(result.audit.headCommit).not.toBe(workspace.baseCommit);
    expect(result.status).toBe('failed');
    expect(result.failureCode).toBe('write_scope_violation');
    expect(result.audit.observed_untracked).toEqual(['spike/scene.ts']);
  });

  it('③ 全部已提交且合规：保持 completed 既有语义（passed、无新增留痕键）', async () => {
    const workspace = await makeWorkspace();
    temps.push(workspace.dir);
    await fs.mkdir(path.join(workspace.dir, 'src', 'app'), { recursive: true });
    await fs.writeFile(path.join(workspace.dir, 'src/app/impl.ts'), 'export const impl = 1;\n', 'utf8');
    await git(workspace.dir, ['add', '-A']);
    await git(workspace.dir, ['commit', '-q', '-m', 'worker 交付']);

    const result = await review(workspace.dir, workspace.baseCommit);

    expect(result.status).toBe('passed');
    expect(result.failureCode).toBeNull();
    expect(result.audit.writeScope).toMatchObject({ status: 'passed', violations: [] });
    // 形状不变纪律：没有未提交文件 ⇒ 不写新留痕键（既有全形状断言零回归）。
    expect(result.audit).not.toHaveProperty('untrackedNotCommitted');
    expect(result.audit).not.toHaveProperty('observed_untracked');
  });

  it('零放宽：scratch 脚手架与已知副产物豁免的既有排除语义一字不变', async () => {
    const workspace = await makeWorkspace();
    temps.push(workspace.dir);
    await fs.mkdir(path.join(workspace.dir, '.stratix-scratch', 'probe'), { recursive: true });
    await fs.writeFile(path.join(workspace.dir, '.stratix-scratch/probe/run.log'), '脚手架\n', 'utf8');

    const result = await review(workspace.dir, workspace.baseCommit);

    // scratch 在枚举点即剔除 ⇒ 既不进 changes、也不进未提交判定 ⇒ 仍放行。
    expect(result.status).toBe('passed');
    expect(result.audit).not.toHaveProperty('untrackedNotCommitted');
    expect(result.audit).toMatchObject({ scratchExclusions: ['.stratix-scratch/probe/run.log'] });
  });

  it('零放宽：受保护路径（docs/rubric）升档照旧不是违规（既有口径不动）', async () => {
    const workspace = await makeWorkspace();
    temps.push(workspace.dir);
    await fs.mkdir(path.join(workspace.dir, 'docs', 'rubric'), { recursive: true });
    await fs.writeFile(path.join(workspace.dir, 'docs/rubric/agent_x.md'), '自评\n', 'utf8');

    const result = await review(workspace.dir, workspace.baseCommit);

    // 受保护路径命中 ⇒ 升档留痕、不进 violations（既有口径：守仓内「自评落 docs/rubric」
    // 的惯例不被判死）。
    expect(result.audit.writeScope.violations).toEqual([]);
    expect(result.audit).toMatchObject({ protectedPathHits: ['docs/rubric/agent_x.md'] });
    // 已知边界（写进报告）：受保护路径的未跟踪文件仍走「升档」这一档 ⇒ 不判越界、
    //   也不判「未提交实现」（合同外文件本就不该进交付）。
    expect(result.status).toBe('passed');
    expect(result.failureCode).toBeNull();
  });
});
