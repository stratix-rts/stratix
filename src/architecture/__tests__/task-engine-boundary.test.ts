import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';

import * as engine from '@stratix-rts/task-engine';
import * as taskDelivery from '../../app/services/task-delivery';
import * as taskResult from '../../app/services/task-result';
import * as missionMachine from '../../core/mission/machine';
import * as missionQueue from '../../core/mission/queue';
import * as taskMachine from '../../core/task/machine';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const PACKAGE_SRC = path.join(REPO_ROOT, 'packages', 'task-engine', 'src');

function sourceFiles(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(absolute);
    return entry.isFile() && entry.name.endsWith('.ts') ? [absolute] : [];
  });
}

function moduleSpecifiers(file: string): string[] {
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const specs: string[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      if (ts.isStringLiteral(node.moduleSpecifier)) specs.push(node.moduleSpecifier.text);
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(source, visit);
  return specs;
}

describe('@stratix-rts/task-engine architecture boundary', () => {
  it('contains no platform, DOM, IO or other Stratix layer dependency', () => {
    const bannedModules = /^(?:electron|phaser|fs|node:fs|path|node:path|http|node:http|https|node:https)(?:\/|$)/;
    for (const file of sourceFiles(PACKAGE_SRC)) {
      for (const specifier of moduleSpecifiers(file)) {
        expect(specifier).not.toMatch(bannedModules);
        expect(specifier).not.toMatch(/^(?:@\/|@stratix-core\/|.*(?:^|\/)(?:src|app|hud|world|electron)\/)/);
        if (specifier.startsWith('.')) {
          const resolved = path.resolve(path.dirname(file), specifier);
          expect(resolved.startsWith(`${PACKAGE_SRC}${path.sep}`) || resolved === PACKAGE_SRC).toBe(true);
        }
      }
      expect(fs.readFileSync(file, 'utf8')).not.toMatch(/\b(?:document|window|localStorage|navigator)\b/);
    }
  });

  it('re-exports the same task and mission machine implementations', () => {
    expect(taskMachine.applyTaskAction).toBe(engine.applyTaskAction);
    expect(taskMachine.createQueuedTask).toBe(engine.createQueuedTask);
    expect(missionMachine.applyMissionAction).toBe(engine.applyMissionAction);
    expect(missionMachine.resolveMissionDependencies).toBe(engine.resolveMissionDependencies);
    expect(missionQueue.buildMissionQueue).toBe(engine.buildMissionQueue);
  });

  it('reuses package delivery gates and result parsing in app compatibility exports', () => {
    expect(taskDelivery.normalizeTaskDeliveryContract).toBe(engine.normalizeTaskDeliveryContract);
    expect(taskDelivery.auditTaskWriteScope).toBe(engine.auditTaskWriteScope);
    expect(taskResult.taskVerificationCounts).toBe(engine.taskVerificationCounts);
    expect(taskResult.taskFailureCode).toBe(engine.taskFailureCode);
  });
});
