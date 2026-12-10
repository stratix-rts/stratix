/**
 * 组合根契约：角色任务读口每次现取活跃副本（task_199）。
 * 静态读取真实装配点，避免 fake port 单测通过但 main-entry 漏接线。
 */

import * as fs from 'fs';
import * as path from 'path';

const MAIN_ENTRY = path.join(__dirname, '..', '..', 'main', 'main-entry.ts');
const mainEntry = fs.readFileSync(MAIN_ENTRY, 'utf-8');

describe('组合根 · 角色任务读口的当前副本（task_199）', () => {
  it('复用实体层的 scopeOf 缺省副本口径', () => {
    expect(mainEntry).toContain("import { scopeOf } from '../../core/project/entity-scope';");
  });

  it('createTaskRecordPort 每次从 worldStore 现取 activeInstanceId', () => {
    expect(mainEntry).toContain(
      'getInstanceId: () => scopeOf(worldStore.getState().activeInstanceId)'
    );
  });
});
