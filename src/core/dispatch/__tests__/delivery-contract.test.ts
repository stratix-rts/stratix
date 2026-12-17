/**
 * 文件职责：交付合同的写范围缺省派生（core/dispatch/delivery-contract.ts）单测。
 *
 * 钉住「组合根接线缺省写域」（@since task_1797513034002_65）的三条口径：
 *   ① 幂等：显式清单已盖住某条缺省条目 ⇒ 不重复追加；派生两次结果相同；
 *   ② forbidden 压制优先：forbidden 盖住缺省条目、或落在缺省条目之内 ⇒ 不追加；
 *   ③ 缺省条目是普通路径前缀 —— 派生结果与「显式列了这一条」在门禁侧逐字同形。
 *
 * 纯函数测试（不起 store、不碰总线、不读 fs）。
 */

import {
  DEFAULT_WIRING_SCOPE_PATHS,
  deriveDefaultWiringScopePaths,
} from '../delivery-contract';

describe('组合根接线缺省写域：派生（core/dispatch/delivery-contract.ts）', () => {
  it('① 显式清单没盖住 ⇒ 全部缺省条目被派生出来（缺省即授权接线常客）', () => {
    const derived = deriveDefaultWiringScopePaths(['src/app/services'], []);
    expect(derived).toEqual([...DEFAULT_WIRING_SCOPE_PATHS]);
    // 缺省条目都是精确文件（不是目录）—— 目录级缺省等于撤掉一半写范围门禁。
    expect(derived.every((entry) => !entry.endsWith('/'))).toBe(true);
  });

  it('② 幂等：显式清单已盖住某条 ⇒ 不重复追加；派生两次结果相同', () => {
    const derived = deriveDefaultWiringScopePaths(['src/app/main/main-entry.ts'], []);
    expect(derived).not.toContain('src/app/main/main-entry.ts');
    expect(derived).toContain('src/stratix-gateway/index.ts');

    // 同一份清单派生两次 ⇒ 同一结果（无副作用的纯函数）。
    expect(deriveDefaultWiringScopePaths(['src/app/main/main-entry.ts'], []))
      .toEqual(derived);
    // 把派生结果并回显式清单后再派生 ⇒ 空（不会自我追加第二轮）。
    expect(deriveDefaultWiringScopePaths(['src/app/main/main-entry.ts', ...derived], [])).toEqual([]);
  });

  it('③ 显式清单用目录前缀盖住缺省条目 ⇒ 该条不重复追加（路径段前缀口径）', () => {
    const derived = deriveDefaultWiringScopePaths(['src/app/main'], []);
    expect(derived).not.toContain('src/app/main/main-entry.ts');
    // 路径段前缀不误伤同前缀的兄弟目录（`src/app/maintenance` 盖不住 `src/app/main/main-entry.ts`）。
    expect(deriveDefaultWiringScopePaths(['src/app/maintenance'], []))
      .toContain('src/app/main/main-entry.ts');
  });

  it('④ forbidden 盖住缺省条目 ⇒ 不追加（forbidden 压制优先）', () => {
    const derived = deriveDefaultWiringScopePaths(['src/app/services'], ['src/app/main']);
    expect(derived).not.toContain('src/app/main/main-entry.ts');
    // 被压住的只是那一条，其余缺省条目照旧派生。
    expect(derived).toContain('src/stratix-gateway/index.ts');
    expect(derived).toHaveLength(DEFAULT_WIRING_SCOPE_PATHS.length - 1);
  });

  it('⑤ forbidden 落在缺省条目之内（禁写的正是这条文件）⇒ 不追加', () => {
    const derived = deriveDefaultWiringScopePaths(
      ['src/app/services'],
      ['src/stratix-gateway/mcp/types.ts'],
    );
    expect(derived).not.toContain('src/stratix-gateway/mcp/types.ts');
    expect(derived).toContain('src/stratix-gateway/mcp/copilot.ts');
  });

  it('⑥ forbidden 盖住一整个目录 ⇒ 该目录下的缺省条目全部不追加', () => {
    const derived = deriveDefaultWiringScopePaths(['src/app/services'], ['src/stratix-gateway/mcp']);
    expect(derived.filter((entry) => entry.startsWith('src/stratix-gateway/mcp/'))).toEqual([]);
    expect(derived).toContain('src/stratix-gateway/index.ts');
    expect(derived).toContain('src/stratix-gateway/service/boot.ts');
  });

  it('⑦ 归一口径：显式条目写成 `dir/**` 与写成 `dir` 同效（合同归一同一把尺）', () => {
    expect(deriveDefaultWiringScopePaths(['src/app/main/**'], []))
      .not.toContain('src/app/main/main-entry.ts');
  });

  it('⑧ 非法条目（绝对路径 / .. / 反斜杠）不影响派生 —— 它的裁决权在路径合法性门', () => {
    const derived = deriveDefaultWiringScopePaths(
      ['/abs/path', '../escape', 'src\\win', 'src/app/services'],
      [],
    );
    expect(derived).toEqual([...DEFAULT_WIRING_SCOPE_PATHS]);
  });
});
