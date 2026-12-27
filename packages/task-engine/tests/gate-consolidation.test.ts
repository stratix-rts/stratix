/**
 * 文件职责：**门禁收编钉子用例**（task_1797095573995_23）—— 钉住「引擎用例已进常规验收门禁」
 * 这三件事实，任何一件被改回去（引擎用例静默退出常规门禁）本用例即红：
 *   1. 根 jest 的 roots 收编了 `packages/task-engine/tests`（全量 `npx jest` 会跑到引擎用例）；
 *   2. 根 jest 把 `@stratix-rts/task-engine` 映射到**源码位**（根配置下引擎用例编的是真源码，不是 dist）；
 *   3. CI 真跑引擎用例（根配置一条 + 引擎自带 runner 一条 —— 后者正是派单合同要追加的验收命令）。
 * 输入：仓根 jest.config.js、仓根 .github/workflows/ci.yml、仓根 packages/task-engine/package.json。
 * 输出：三条断言的通过/失败（失败即门禁收编被回退）。
 * 禁止事项：不改任何配置（只读 + 断言）；不 spawn jest（读数在报告里，不在用例里）。
 *
 * 读文件的方式（`jest.requireActual` + `expect.getState().testPath`）：本目录的 tsconfig.test.json
 * 的 `types` 只有 `jest`（无 node 类型），故不能用 `import fs` / `__dirname` / `console`。
 * 路径以用例文件自身位置反推仓根，故两个 runner（引擎自带 / 根 jest）下都成立。
 */
const fs = jest.requireActual<any>('fs');
const path = jest.requireActual<any>('path');

/** 仓根：用例文件在 `<repo>/packages/task-engine/tests/` 下，往上三层。 */
function repoRoot(): string {
  const testPath = String(expect.getState().testPath);
  return path.resolve(path.dirname(testPath), '../../..');
}

/** 读仓内一个相对路径的文件（UTF-8）。 */
function readRepoFile(relativePath: string): string {
  return fs.readFileSync(path.join(repoRoot(), relativePath), 'utf8');
}

/** 读仓内一个 JSON 文件。 */
function readRepoJson(relativePath: string): any {
  return JSON.parse(readRepoFile(relativePath));
}

describe('门禁收编：引擎用例已进常规验收门禁', () => {
  it('根 jest 的 roots 收编了引擎用例目录（全量 npx jest 会跑到引擎用例）', () => {
    // 加载仓根 jest.config.js 本体（不是抄一份字符串），断言配置真身。
    const rootConfig = jest.requireActual<any>(path.join(repoRoot(), 'jest.config.js'));
    expect(rootConfig.roots).toContain('<rootDir>/packages/task-engine/tests');
    // testMatch 必须覆盖引擎用例的文件名形状（`*.test.ts`），否则 roots 收编了也跑不到。
    expect(rootConfig.testMatch).toContain('**/*.test.ts');
  });

  it('根 jest 把 @stratix-rts/task-engine 映射到源码位（根配置下引擎用例编真源码，不是 dist）', () => {
    const rootConfig = jest.requireActual<any>(path.join(repoRoot(), 'jest.config.js'));
    expect(rootConfig.moduleNameMapper['^@stratix-rts/task-engine$']).toBe(
      '<rootDir>/packages/task-engine/src/index.ts',
    );
  });

  it('CI 真跑引擎用例：根配置一条 + 引擎自带 runner 一条（后者即派单合同追加的验收命令）', () => {
    const ci = readRepoFile('.github/workflows/ci.yml');
    // 根配置下跑引擎用例 —— 证明 roots 收编在 CI 环境里被真跑一次。
    expect(ci).toContain('npx jest packages/task-engine');
    // 引擎自带 runner —— 派单合同要追加的验收命令就是它，CI 里先验一次。
    expect(ci).toContain('npm --prefix packages/task-engine run test');
  });

  it('引擎包自带 test 脚本（派单合同追加的验收命令有落点）', () => {
    const enginePackage = readRepoJson('packages/task-engine/package.json');
    expect(typeof enginePackage.scripts.test).toBe('string');
    expect(enginePackage.scripts.test).toContain('jest');
  });
});
