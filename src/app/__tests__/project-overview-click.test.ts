import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';
import * as vm from 'vm';

import { emitCommand, onCommand, onWorldEvent, resetBus } from '../../core/bus';
import type { HudCommand, WorldEvent } from '../../core/types';
import { createWorldBridge } from '../../world/bridge/bus-adapter';

const MAIN_ENTRY = path.join(__dirname, '..', 'main', 'main-entry.ts');
const SOURCE = fs.readFileSync(MAIN_ENTRY, 'utf8');

type ProjectEnterHelper = (event: WorldEvent) => Extract<HudCommand, { type: 'project.enter' }> | null;

function loadHelper(): ProjectEnterHelper {
  const { outputText } = ts.transpileModule(SOURCE, {
    fileName: MAIN_ENTRY,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  });
  const sandboxModule = { exports: {} as Record<string, unknown> };
  vm.runInNewContext(outputText, {
    require: () => ({}),
    module: sandboxModule,
    exports: sandboxModule.exports,
    document: { readyState: 'loading', addEventListener: () => undefined },
  });
  const helper = sandboxModule.exports.projectEnterCommandForWorldEvent;
  if (typeof helper !== 'function') throw new Error('projectEnterCommandForWorldEvent 未导出');
  return helper as ProjectEnterHelper;
}

afterEach(() => resetBus());

test('真实 bridge project.click 经组合根翻译为一次 project.enter', () => {
  const helper = loadHelper();
  const commands: HudCommand[] = [];
  const bridge = createWorldBridge({
    syncUnits: () => undefined,
    syncSelection: () => undefined,
  });
  const offCommand = onCommand((command) => commands.push(command));
  const offWorld = onWorldEvent((event) => {
    const command = helper(event);
    if (command) emitCommand(command);
  });

  bridge.projectClick('wsp_real');

  expect(commands).toEqual([{ type: 'project.enter', instanceId: 'wsp_real' }]);
  bridge.destroy();
  offWorld();
  offCommand();
});

test('非项目点击不派命令；生产组合根使用同一个 adapter', () => {
  const helper = loadHelper();
  expect(helper({
    type: 'unit.click',
    unitId: 'u1',
    mods: { shift: false, ctrl: false, meta: false, alt: false },
  })).toBeNull();

  const start = SOURCE.indexOf('const stopProjectOverviewClick = onWorldEvent');
  const end = SOURCE.indexOf('// ===== dev-only', start);
  const block = SOURCE.slice(start, end);
  expect(block).toContain('projectEnterCommandForWorldEvent(event)');
  expect(block).toContain('adapter.dispatch(command)');
  expect(block).not.toContain('activeInstanceId');
  expect(SOURCE).toContain('stopProjectOverviewClick();');
});
