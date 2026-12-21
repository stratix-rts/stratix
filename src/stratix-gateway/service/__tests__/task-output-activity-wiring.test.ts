/**
 * 文件职责：**输出活动台账的组合根接线**守卫（@since task_1797857393388_25 · mission_1797857356161_36）
 *   —— 上一轮（task_1797854261305_14）就是在这一层翻的车：台账文件造好了，但
 *   ① 存储件的包装对象标注了 `ServiceStorage` 类型却**没导入**（typecheck 直接红）；
 *   ② 台账**没有任何读面**（派单方读不到「这条任务多久没产出」）。
 *   ⇒ 这里用**源码级**守卫把两件事钉住（与 retained-workspace-reclaim-config.test.ts 同款做法）：
 *   - 观测点真挂在**存储件写口**上（`serviceStorage.persistTask` 包住 `baseStorage.persistTask`）；
 *   - 读口真挂进了**两个** MCP host（公共端点 + 副驾端点，同一把尺子）。
 *
 * 夹具：只读 index.ts 源码（零 IO、零启动）—— 钉的是「接线在不在」，不是「跑起来对不对」
 *   （跑起来的那半由 service/__tests__/task-output-activity.test.ts 与
 *   mcp/tools/__tests__/task-status-output-activity.test.ts 钉）。
 */

import * as fs from 'fs';
import * as path from 'path';

import * as ts from 'typescript';

const INDEX_TS = path.join(__dirname, '..', '..', 'index.ts');

interface HostWiring {
  /** 该 createCoreMcpHost 调用传了哪些键。 */
  readonly keys: readonly string[];
}

interface StorageWiring {
  /** serviceStorage 的类型标注文本（空串 = 没标注）。 */
  readonly typeText: string;
  /** serviceStorage 的初始化器里有没有 persistTask 属性。 */
  readonly hasPersistTask: boolean;
  /** 初始化器里 persistTask 的函数体文本。 */
  readonly persistTaskBody: string;
}

function parseIndex(): ts.SourceFile {
  const text = fs.readFileSync(INDEX_TS, 'utf8');
  return ts.createSourceFile('index.ts', text, ts.ScriptTarget.Latest, true);
}

/** 收集所有 createCoreMcpHost({...}) 调用传下去的键。 */
function collectHostWiring(source: ts.SourceFile): HostWiring[] {
  const hosts: HostWiring[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'createCoreMcpHost'
    ) {
      const arg = node.arguments[0];
      const keys: string[] = [];
      if (arg && ts.isObjectLiteralExpression(arg)) {
        for (const prop of arg.properties) {
          if (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) {
            keys.push(prop.name.getText(source));
          } else if (ts.isSpreadAssignment(prop)) {
            keys.push(prop.expression.getText(source));
          }
        }
      }
      hosts.push({ keys });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return hosts;
}

/** 收集 serviceStorage 这个变量声明的形状（类型标注 + 初始化器）。 */
function collectStorageWiring(source: ts.SourceFile): StorageWiring | null {
  let result: StorageWiring | null = null;
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'serviceStorage') {
      const typeText = node.type?.getText(source) ?? '';
      let hasPersistTask = false;
      let persistTaskBody = '';
      const initializer = node.initializer;
      if (initializer && ts.isObjectLiteralExpression(initializer)) {
        for (const prop of initializer.properties) {
          if (!ts.isPropertyAssignment(prop)) continue;
          if (prop.name.getText(source) !== 'persistTask') continue;
          hasPersistTask = true;
          if (ts.isArrowFunction(prop.initializer) || ts.isFunctionExpression(prop.initializer)) {
            persistTaskBody = prop.initializer.getText(source);
          }
        }
      }
      result = { typeText, hasPersistTask, persistTaskBody };
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return result;
}

describe('输出活动台账 · 组合根接线（源码级守卫 · task_1797857393388_25）', () => {
  it('① 观测点挂在存储件写口上：serviceStorage.persistTask 包住 baseStorage.persistTask', () => {
    const source = parseIndex();
    const storage = collectStorageWiring(source);
    expect(storage).not.toBeNull();

    // 类型标注必须是 ServiceStorage（上一轮漏了导入 ⇒ typecheck 红）且真的导入了这个类型。
    expect(storage?.typeText).toBe('ServiceStorage');
    expect(storage?.hasPersistTask).toBe(true);
    // 包装层：先观测、再转发（原写口一个字节都不能少）。
    expect(storage?.persistTaskBody).toContain('outputActivity.observe(record)');
    expect(storage?.persistTaskBody).toContain('baseStorage.persistTask(record)');
  });

  it('② 读口挂进了两个 MCP host（公共端点 + 副驾端点，同一把尺子）', () => {
    const source = parseIndex();
    const hosts = collectHostWiring(source);
    expect(hosts.length).toBeGreaterThanOrEqual(2);
    for (const host of hosts) {
      expect(host.keys).toContain('taskOutputActivity');
    }
  });

  it('③ 台账在组合根里造出来（不是每处各造一台）', () => {
    const text = fs.readFileSync(INDEX_TS, 'utf8');
    const creations = text.match(/createTaskOutputActivityLedger\(/g) ?? [];
    // 一次构造 + 一次类型标注引用；不许出现「每个 host 各造一台」的第二份台账。
    expect(creations.length).toBe(1);
    expect(text).toContain('createTaskOutputActivityLedger');
  });
});
