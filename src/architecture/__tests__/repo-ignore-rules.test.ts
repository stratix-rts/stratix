/**
 * 文件职责：**仓根 .gitignore 忽略规则的仓规测试**（mission_1796618059913_144，原 LRA task_287）。
 *
 *   断言两件事（`git check-ignore -q --no-index` 的退出码：0 = 被忽略，1 = 不被忽略）：
 *     ① `__fixtures__/` 目录下的 `.log` 样本不被忽略 —— CLI 日志 / stderr 样本是单测夹具，
 *        不需要 `git add -f`（2026-12-07 task_253 的夹具曾因全局 `*.log` 只靠 `-f` 才没丢）；
 *     ② `logs/`、`npm-debug.log*` 与不在夹具目录里的 `*.log` 运行期日志仍被忽略。
 *
 *   why 用真实 git 而不是读 .gitignore 文本：忽略与否由 git 的模式匹配决定（含否定规则、
 *   父目录被排除时无法重新包含），只有 `check-ignore` 的退出码是事实。
 *
 *   禁止事项：在测试里改 .gitignore —— 这里只读、只报告。
 */

import { spawnSync } from 'child_process';
import * as path from 'path';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const FIXTURE_LOG = 'src/app/services/cli-transport/adapters/__fixtures__/sample/x.log';

/**
 * 返回 `git check-ignore -q --no-index <相对仓根的路径>` 的退出码：`-q` 下 0 = 被忽略、1 = 不被忽略。
 * 其它退出码（git 缺失、仓库损坏）直接判失败，不冒充任何一边。
 */
function ignoreExitCode(relativePath: string): number | null {
  const result = spawnSync('git', ['check-ignore', '-q', '--no-index', relativePath], {
    cwd: REPO_ROOT,
  });
  if (result.error) throw result.error;
  expect([0, 1]).toContain(result.status);
  return result.status;
}

describe('仓根 .gitignore 忽略规则（mission_1796618059913_144 / 原 LRA task_287）', () => {
  describe('__fixtures__/ 下的 .log 样本不被忽略（不需要 git add -f）', () => {
    it.each([FIXTURE_LOG])('%s', (relativePath) => {
      expect(ignoreExitCode(relativePath)).toBe(1);
    });
  });

  describe('运行期日志仍被忽略', () => {
    it.each(['logs/x.log', 'npm-debug.log.1', 'tmp/x.log'])('%s', (relativePath) => {
      expect(ignoreExitCode(relativePath)).toBe(0);
    });
  });
});
