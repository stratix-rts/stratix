/**
 * 文件职责：**界面命令 ↔ MCP 工具对等矩阵的取数器**（mission_1796653799586_19 K1）。
 *
 *   铁律（口径出处：docs/COMMAND-PARITY.md；依据 Every《Agent-native Architectures》、owner 2026-12-07 拍板）：
 *     界面（HUD）能发的每条命令（`src/core/types.ts` 的 `HudCommand`）只有三种归宿 ——
 *     COVERED（MCP 有对应派发）/ UI_ONLY（写明为什么只给界面用）/ GAP（挂后续单补齐）。
 *   本模块**只取数、不裁决**，职责两件：
 *     ① 枚举 `HudCommand` 联合类型的每个 `type` 字面量（按源码顺序）——「界面能发的全部命令」的事实源；
 *     ② 扫 `src/stratix-gateway/mcp` 下的非测试源码，收集对象字面量里落在 HudCommand 名单上的
 *        `{ type: '…' }` ——「agent 经 MCP 能派发」的证据。
 *   裁决写在人维护的账本 `src/architecture/command-parity-ledger.ts`；
 *   对账在测试 `src/architecture/__tests__/command-parity.test.ts`（每条任务的验收都跑）。
 *
 *   输入：仓库根目录。
 *   输出：
 *     listHudCommandTypes(repoRoot)               —— HudCommand 的 type 字面量清单（源码顺序）；
 *     collectMcpCommandLiterals(repoRoot, 名单)   —— Map<命令, 出现它的仓库相对路径[]>（同一文件多次出现重复记）。
 *   禁止事项：
 *     1. 用正则硬啃源码 —— 解析一律走 TypeScript AST：注释、普通字符串里的 `type:` 都不算数
 *        （同目录的 JSON Schema 也写 `{ type: 'object' }` / `{ type: 'string' }`，不在 HudCommand 名单上就不收）；
 *     2. 把测试目录算进 MCP 工具面 —— `__tests__/`、`*.test.ts`、`*.spec.ts` 一律跳过；
 *     3. 解析不到就静默返回空 —— 找不到 HudCommand 联合类型、或它的成员不是
 *        `{ type: '<字符串字面量>', … }` 的形状，一律抛错（消息带文件路径），绝不交出残缺名单；
 *     4. 在这里做裁决或放豁免 —— 本模块不 import 仓内其它模块，只认磁盘上的源码。
 *
 *   M1-a 变更（@since task_1797562177964_12）：契约声明搬进了 `@stratix/contracts`，
 *   `src/core/types.ts` 现在是再导出 shim —— 取数器**沿 re-export 链**找到 HudCommand 的
 *   真实声明文件（`packages/contracts/src/core/types.ts`），再在那个文件里取联合成员。
 *   链的解析走 `src/architecture/contract-source.ts`（仓内模块解析 + re-export 追踪）。
 */
import * as fs from 'fs';
import * as path from 'path';

import * as ts from 'typescript';

import { declarationSite, SourceIndex } from './contract-source';

export const CONTRACT_FILE = 'src/core/types.ts';
export const MCP_DIR = 'src/stratix-gateway/mcp';

/** 仓库相对路径，统一成 posix 分隔（Windows 上 path.sep 是反斜杠）。 */
function toRepoRelative(repoRoot: string, absolute: string): string {
  return path.relative(repoRoot, absolute).split(path.sep).join('/');
}

/** `文件:行`（行号 1 起算）—— 报错时指到出问题的节点。 */
function positionOf(file: string, node: ts.Node, sourceFile: ts.SourceFile): string {
  const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  return `${file}:${line + 1}`;
}

/** 属性名是不是 `type`（标识符与字符串字面量两种写法都认）。 */
function isTypeProperty(name: ts.PropertyName): boolean {
  return (ts.isIdentifier(name) || ts.isStringLiteral(name)) && name.text === 'type';
}

/** HudCommand 的一个对象字面量成员 → 它的 `type` 字面量；不是这个形状就抛错（拒绝静默跳过）。 */
function hudCommandTypeOf(member: ts.TypeLiteralNode, file: string, sourceFile: ts.SourceFile): string {
  for (const property of member.members) {
    if (!ts.isPropertySignature(property) || property.type === undefined) continue;
    if (!isTypeProperty(property.name)) continue;
    if (ts.isLiteralTypeNode(property.type) && ts.isStringLiteral(property.type.literal)) {
      return property.type.literal.text;
    }
    break;
  }
  throw new Error(
    `${positionOf(file, member, sourceFile)}：HudCommand 的这个成员不是 \`{ type: '<字符串字面量>', … }\` 的形状，` +
      '取数器叫不出它的命令名（拒绝静默跳过；要支持新形状请先扩展 src/architecture/command-parity.ts）'
  );
}

/** MCP 工具面的源码文件：后缀 `.ts` 且不是测试（文件名不含 `.test.` / `.spec.`）。 */
function isMcpSourceFile(fileName: string): boolean {
  return fileName.endsWith('.ts') && !fileName.includes('.test.') && !fileName.includes('.spec.');
}

export function listHudCommandTypes(repoRoot: string): string[] {
  const index = new SourceIndex(repoRoot);
  // M1-a：契约声明搬进了 @stratix/contracts，src/core/types.ts 现在是再导出 shim ——
  //   所以要**沿 re-export 链**找到 HudCommand 的真实声明文件，再在那个文件里取联合成员。
  const home = declarationSite(index, CONTRACT_FILE, 'HudCommand');
  if (home === null) {
    throw new Error(
      `${path.join(repoRoot, CONTRACT_FILE)}：没解析到 HudCommand 联合类型（契约文件改名，或别名被拆走了）—— 对等矩阵拒绝在空名单上通过`
    );
  }
  const file = path.join(repoRoot, home);
  const sourceFile = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const types: string[] = [];
  let sawAlias = false;
  const visit = (node: ts.Node): void => {
    if (ts.isTypeAliasDeclaration(node) && node.name.text === 'HudCommand') {
      sawAlias = true;
      if (ts.isUnionTypeNode(node.type)) {
        for (const member of node.type.types) {
          if (!ts.isTypeLiteralNode(member)) {
            throw new Error(
              `${positionOf(file, member, sourceFile)}：HudCommand 的这个成员不是对象字面量类型，` +
                '取数器不认（拒绝静默跳过；要支持新形状请先扩展 src/architecture/command-parity.ts）'
            );
          }
          types.push(hudCommandTypeOf(member, file, sourceFile));
        }
      }
      return;
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(sourceFile, visit);
  if (types.length === 0) {
    throw new Error(
      sawAlias
        ? `${file}：HudCommand 在，但已不是联合类型 —— 对等矩阵拒绝在空名单上通过`
        : `${file}：没解析到 HudCommand 联合类型（契约文件改名，或别名被拆走了）—— 对等矩阵拒绝在空名单上通过`
    );
  }
  return types;
}

export function collectMcpCommandLiterals(repoRoot: string, hudCommandTypes: readonly string[]): ReadonlyMap<string, readonly string[]> {
  const known = new Set(hudCommandTypes);
  const literals = new Map<string, string[]>();

  const collectFile = (file: string): void => {
    const relative = toRepoRelative(repoRoot, file);
    const sourceFile = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node): void => {
      if (
        ts.isPropertyAssignment(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === 'type' &&
        ts.isStringLiteral(node.initializer) &&
        known.has(node.initializer.text)
      ) {
        const command = node.initializer.text;
        const files = literals.get(command);
        if (files === undefined) literals.set(command, [relative]);
        else files.push(relative);
      }
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(sourceFile, visit);
  };

  const walk = (directory: string): void => {
    // 目录项按名排序：同一份源码每次取数的结果顺序一致（readdirSync 不保证顺序）。
    const entries = fs.readdirSync(directory, { withFileTypes: true });
    entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== '__tests__') walk(absolute);
      } else if (entry.isFile() && isMcpSourceFile(entry.name)) {
        collectFile(absolute);
      }
    }
  };

  walk(path.join(repoRoot, MCP_DIR));
  return literals;
}
