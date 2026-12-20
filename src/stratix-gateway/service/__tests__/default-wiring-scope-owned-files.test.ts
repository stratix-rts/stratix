/**
 * 文件职责：**组合根接线缺省写域清单的「本仓拥有」守卫**（@since task_1797781905615_36）。
 *
 * 背景（拆仓后的存量红，task_1797781905615_36 实测）：
 *   `src/electron/**` 已物理迁到 `stratix-world` 仓 —— 主仓 `git ls-files src/electron` = 0 命中，
 *   且主仓 `.gitignore` 把 `/src/electron/` **整目录豁免**（防 dev 回退物化副本被 WIP 快照收进提交）。
 *   可缺省写域清单却仍点名 `src/electron/main.ts` ⇒ 派单面「写范围 × .gitignore 冲突」非阻断预检
 *   把**每一次派单**都判成 `entry_ignored` ⇒ 回执恒带一条与派单方无关的假冲突警告
 *   （实证：`src/stratix-gateway/mcp/__tests__/task-precheck-shell-gitignore.test.ts` 与
 *   `task-deliverable-gitignore-preflight.test.ts` 的「零冲突」用例恒红 —— 基线 origin/master 同红）。
 *   那条警告的存在意义是让**真风险**看得见（事故 task_1797561107765_5：交付落点落在整目录忽略内
 *   ⇒ worker 写完无法提交 ⇒ 任务 idle 判死、连坐编组取消）；天天误报 ⇒ 警告等于没有。
 *
 * 口径：**缺省写域只列本仓拥有的接线文件** ——
 *   ① 每条都被本仓 git **跟踪**（不在本仓的文件 ⇒ 授权它没有意义，worker 也交不上去）；
 *   ② 每条都**不被本仓 .gitignore 忽略**（被忽略 ⇒ worker 写完无法入 git ⇒ 同上）。
 *
 * why 用真实 git 而不是读 .gitignore 文本：忽略与否由 git 的模式匹配决定（含否定规则、
 *   父目录被排除时无法重新包含），只有 `check-ignore` / `ls-files` 的退出码是事实。
 *
 * 禁止事项：在测试里改清单或改 .gitignore —— 这里只读、只报告。
 */

import { spawnSync } from 'child_process';
import * as path from 'path';

import { DEFAULT_WIRING_SCOPE_PATHS } from '../../../core/dispatch';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');

/** `git ls-files --error-unmatch -- <path>` 的退出码：0 = 本仓跟踪，1 = 不跟踪。 */
function trackedExitCode(relativePath: string): number | null {
  const result = spawnSync('git', ['ls-files', '--error-unmatch', '--', relativePath], {
    cwd: REPO_ROOT,
  });
  if (result.error) throw result.error;
  expect([0, 1]).toContain(result.status);
  return result.status;
}

/** `git check-ignore -q --no-index -- <path>` 的退出码：0 = 被忽略，1 = 不被忽略。 */
function ignoreExitCode(relativePath: string): number | null {
  const result = spawnSync('git', ['check-ignore', '-q', '--no-index', '--', relativePath], {
    cwd: REPO_ROOT,
  });
  if (result.error) throw result.error;
  expect([0, 1]).toContain(result.status);
  return result.status;
}

describe('组合根接线缺省写域清单的「本仓拥有」守卫（task_1797781905615_36）', () => {
  it('每条缺省接线文件都被本仓 git 跟踪（不在本仓的路径不授权）', () => {
    const untracked = DEFAULT_WIRING_SCOPE_PATHS.filter((entry) => trackedExitCode(entry) !== 0);
    expect(untracked).toEqual([]);
  });

  it('每条缺省接线文件都不被本仓 .gitignore 忽略（被忽略 ⇒ worker 写完无法入 git）', () => {
    const ignored = DEFAULT_WIRING_SCOPE_PATHS.filter((entry) => ignoreExitCode(entry) !== 1);
    expect(ignored).toEqual([]);
  });

  it('拆仓遗留的那条已不在清单里（`src/electron/main.ts` 归 stratix-world 仓所有）', () => {
    expect(DEFAULT_WIRING_SCOPE_PATHS).not.toContain('src/electron/main.ts');
  });
});
