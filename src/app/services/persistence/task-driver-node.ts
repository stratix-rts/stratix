/** dataDir 驱动者注册表：小文件启动读取、显式切换时原子替换；不是浏览器偏好。 */

import fs from 'fs';
import path from 'path';

import type { ProjectDriverState, TaskDriverStateStore } from '../task-driver';

export const TASK_DRIVERS_FILENAME = 'drivers.json';

interface DriverFile {
  readonly version: 1;
  readonly drivers: readonly ProjectDriverState[];
}

function isState(value: unknown): value is ProjectDriverState {
  if (!value || typeof value !== 'object') return false;
  const state = value as Partial<ProjectDriverState>;
  return typeof state.instanceId === 'string'
    && typeof state.driver === 'string'
    && (state.updatedAt === null || typeof state.updatedAt === 'number');
}

export function createNodeTaskDriverStateStore(dataDir: string): TaskDriverStateStore {
  const filePath = path.join(dataDir, TASK_DRIVERS_FILENAME);
  return {
    load(): readonly ProjectDriverState[] {
      if (!fs.existsSync(filePath)) return [];
      const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (!parsed || typeof parsed !== 'object') throw new Error(`驱动者注册表损坏：${filePath}`);
      const file = parsed as Partial<DriverFile>;
      if (file.version !== 1 || !Array.isArray(file.drivers) || !file.drivers.every(isState)) {
        throw new Error(`驱动者注册表形状不合法：${filePath}`);
      }
      return file.drivers.map((state) => ({ ...state }));
    },

    save(states): void {
      fs.mkdirSync(dataDir, { recursive: true });
      const file: DriverFile = { version: 1, drivers: states.map((state) => ({ ...state })) };
      const temporary = `${filePath}.${process.pid}.tmp`;
      try {
        fs.writeFileSync(temporary, `${JSON.stringify(file, null, 2)}\n`, 'utf8');
        fs.renameSync(temporary, filePath);
      } finally {
        if (fs.existsSync(temporary)) fs.rmSync(temporary, { force: true });
      }
    },
  };
}
