import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { collectMcpCommandLiterals, listHudCommandTypes } from '../command-parity';
import { COMMAND_PARITY_LEDGER } from '../command-parity-ledger';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const DOC = path.join(REPO_ROOT, 'docs', 'COMMAND-PARITY.md');

/** MCP 工具面的全部非测试源码文本（查工具名用）。 */
function readMcpSource(): string {
  const files: string[] = [];
  const walk = (directory: string): void => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== '__tests__') walk(absolute);
      } else if (entry.isFile() && entry.name.endsWith('.ts') && !/\.test\.|\.spec\./.test(entry.name)) {
        files.push(absolute);
      }
    }
  };
  walk(path.join(REPO_ROOT, 'src', 'stratix-gateway', 'mcp'));
  return files.map((file) => fs.readFileSync(file, 'utf8')).join('\n');
}

/** 文档里矩阵表的数据行（命令列以反引号开头）。 */
function docMatrixRows(doc: string): string[] {
  return doc
    .split('\n')
    .filter((line) => /^\| `[a-z]/.test(line) && / \| (?:COVERED|UI_ONLY|GAP) \| /.test(line));
}

function ledgerRow(entry: (typeof COMMAND_PARITY_LEDGER)[number]): string {
  return `| \`${entry.command}\` | ${entry.status} | ${entry.tool ? `\`${entry.tool}\`` : '—'} | ${entry.followUp ?? '—'} | ${entry.reason ?? '—'} |`;
}

function expectHudCommandFailure(source: string, message: RegExp): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'command-parity-invalid-'));
  try {
    const contract = path.join(root, 'src', 'core', 'types.ts');
    fs.mkdirSync(path.dirname(contract), { recursive: true });
    fs.writeFileSync(contract, source);
    expect(() => listHudCommandTypes(root)).toThrow(message);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

describe('架构铁律：界面命令与 MCP 工具对等矩阵（mission_1796653799586_19）', () => {
  const commands = listHudCommandTypes(REPO_ROOT);
  const literals = collectMcpCommandLiterals(REPO_ROOT, commands);

  it('HudCommand 的每个 type 在账本里恰好登记一次（新增命令不登记就红）', () => {
    expect(new Set(commands).size).toBe(commands.length);
    expect([...commands].sort()).toEqual(COMMAND_PARITY_LEDGER.map((entry) => entry.command).sort());
  });

  it('MCP 源码里派发了的命令必须登记为 COVERED（补了工具不改账本就红）', () => {
    expect(literals.size).toBeGreaterThan(0);
    for (const [command, files] of literals) {
      const entry = COMMAND_PARITY_LEDGER.find((candidate) => candidate.command === command);
      if (entry?.status !== 'COVERED') {
        throw new Error(`${command} 在 ${files.join('、')} 被派发，账本却写 ${entry?.status ?? '（未登记）'}`);
      }
    }
  });

  it('登记为 COVERED 的命令必须有 MCP 对应：源码里的 type 字面量，或账本点名的工具真实存在', () => {
    const source = readMcpSource();
    for (const entry of COMMAND_PARITY_LEDGER.filter((candidate) => candidate.status === 'COVERED')) {
      if (entry.tool !== undefined && !source.includes(`name: '${entry.tool}'`)) {
        throw new Error(`${entry.command} 点名的 MCP 工具 ${entry.tool} 不在 MCP 源码里`);
      }
      if (!literals.has(entry.command) && entry.tool === undefined) {
        throw new Error(`${entry.command} 既没有 type 字面量，也没点名 MCP 工具`);
      }
    }
  });

  it('UI_ONLY 与 GAP 都必须写原因；GAP 必须挂后续编组任务', () => {
    for (const entry of COMMAND_PARITY_LEDGER) {
      if (entry.status === 'COVERED') continue;
      if ((entry.reason?.trim().length ?? 0) < 8) throw new Error(`${entry.command}（${entry.status}）没写原因`);
      if (entry.status === 'GAP' && !/^mission_\d+_\d+$/.test(entry.followUp ?? '')) {
        throw new Error(`${entry.command} 是 GAP 却没挂后续编组任务`);
      }
      if (entry.status === 'UI_ONLY' && entry.followUp !== undefined) {
        throw new Error(`${entry.command} 是 UI_ONLY 却挂了后续单`);
      }
    }
  });

  it('docs/COMMAND-PARITY.md 的矩阵表与账本逐行一致，统计行不过期', () => {
    const doc = fs.readFileSync(DOC, 'utf8');
    expect(docMatrixRows(doc)).toEqual(COMMAND_PARITY_LEDGER.map(ledgerRow));
    const count = (status: string): number => COMMAND_PARITY_LEDGER.filter((entry) => entry.status === status).length;
    expect(doc).toContain(`COVERED ${count('COVERED')} / UI_ONLY ${count('UI_ONLY')} / GAP ${count('GAP')}`);
  });

  it('取数器只认真源码：注释与普通字符串里的 type: 不算，__tests__ 不算，找不到 HudCommand 就抛错', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'command-parity-'));
    try {
      const write = (relative: string, text: string): void => {
        const target = path.join(root, relative);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, text);
      };
      write(
        'src/core/types.ts',
        [
          '/** 注释 */',
          'export type HudCommand =',
          '  | { type: "a.one"; n: number }',
          '  // | { type: \'a.fake\' }',
          '  | { type: \'a.two\' };',
        ].join('\n'),
      );
      write(
        'src/stratix-gateway/mcp/tools/a.ts',
        [
          'const cmd = { type: \'a.one\' };',
          '// const nope = { type: \'a.two\' };',
          'const text = "{ type: \'a.two\' }";',
          'const schema = { type: \'object\' };',
        ].join('\n'),
      );
      write('src/stratix-gateway/mcp/__tests__/a.test.ts', 'const t = { type: \'a.two\' };');
      write('src/stratix-gateway/mcp/__tests__/b.ts', 'const t = { type: \'a.two\' };');
      write('src/stratix-gateway/mcp/tools/c.test.ts', 'const t = { type: \'a.two\' };');
      const types = listHudCommandTypes(root);
      expect(types).toEqual(['a.one', 'a.two']);
      const found = collectMcpCommandLiterals(root, types);
      expect([...found.keys()]).toEqual(['a.one']);
      expect(found.get('a.one')).toEqual(['src/stratix-gateway/mcp/tools/a.ts']);
      write('src/core/empty.ts', 'export const x = 1;');
      fs.rmSync(path.join(root, 'src', 'core', 'types.ts'));
      write('src/core/types.ts', 'export type Nothing = { type: \'a.one\' };');
      expect(() => listHudCommandTypes(root)).toThrow(/HudCommand/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('HudCommand 联合成员不是对象字面量类型时拒绝静默跳过', () => {
    expectHudCommandFailure(
      ['interface Extra { type: \'a.two\' }', 'export type HudCommand = { type: \'a.one\' } | Extra;'].join('\n'),
      /src\/core\/types\.ts:2：HudCommand 的这个成员不是对象字面量类型/,
    );
  });

  it('HudCommand 成员的 type 不是字符串字面量时拒绝静默跳过', () => {
    expectHudCommandFailure(
      'export type HudCommand = { type: \'a.one\' } | { type: string };',
      /src\/core\/types\.ts:1：HudCommand 的这个成员不是 `\{ type: '<字符串字面量>', … \}` 的形状/,
    );
  });

  it('HudCommand 在但不是联合类型时拒绝在空名单上通过', () => {
    expectHudCommandFailure(
      'export type HudCommand = { type: \'a.one\' };',
      /HudCommand 在，但已不是联合类型/,
    );
  });
});
