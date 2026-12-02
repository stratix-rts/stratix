/**
 * 集成测试：**组合根的站任务标记写口**（@since task_160）。
 *
 * 依据：站任务标记（pipeline_id）此前挂在 preload 的 game:saveTask 面上，而那条通道 A3 已退役
 *   ⇒ 每次站任务相位迁移都记一行「[PipelineRecord] 站任务标记 pipeline_id 被拒」，
 *   character_tasks.pipeline_id 永远是空的。本单把写口改指 service 的写 API（与 persistTask 同源）。
 *
 * ============ 为什么读文件而不是渲染断言 ============
 *   组合根（main-entry.ts）是 vite build 的唯一装配脚本 —— 它把哪个口挂到 pipeline-service 上，
 *   错了会在打包产物里静默复现（仓库里已有同类先例：v34-main-entry-buttons.test.ts /
 *   main-layout.test.ts 读装配脚本守骨架契约）。这里守的是同一类契约：
 *   **站任务标记挂的是 service 客户端，不是 preload 面**。
 *
 * 输入：main-entry.ts 的源码文本。
 * 输出：jest 断言。
 */

import * as fs from 'fs';
import * as path from 'path';

const MAIN_ENTRY = path.join(__dirname, '..', 'main', 'main-entry.ts');
const mainEntry = fs.readFileSync(MAIN_ENTRY, 'utf-8');

describe('组合根 · 站任务标记的写口（task_160）', () => {
  it('站任务标记挂在 **service 的任务客户端** 上（不是 preload 面）', () => {
    expect(mainEntry).toContain('stampTask: makePipelineStampPersister(serviceTaskClient)');
    // 旧写法（preload 面）必须消失：taskRecordApi() 取的是 window.electronAPI.gameSave，
    //   那张面的 saveTask 自 task_158 起不再 invoke（直接回「写侧已迁 service」）。
    expect(mainEntry).not.toContain('makePipelineStampPersister(taskApi)');
    expect(mainEntry).not.toContain('makePipelineStampPersister(taskRecordApi()');
  });

  it('service 任务客户端**只建一个实例**（流水线标记 / 任务快照 / 读口共用同一台 service）', () => {
    const creations = mainEntry.match(/createServiceTaskClient\(/g) ?? [];
    expect(creations).toHaveLength(1);
    // 建在 serviceBaseUrl 之后 —— 基址只算一次（歪了 = 两份真相）。
    expect(mainEntry.indexOf('const serviceTaskClient')).toBeGreaterThan(
      mainEntry.indexOf('const serviceBaseUrl')
    );
  });

  it('任务快照的写口与站任务标记**同源**（都是 serviceTaskClient ⇒ 写者只有一个）', () => {
    expect(mainEntry).toContain('persistTask: makeTaskRecordPersister(serviceTaskClient)');
  });
});
