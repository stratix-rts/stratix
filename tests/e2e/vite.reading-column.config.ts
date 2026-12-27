import path from 'node:path';
import os from 'node:os';
import { defineConfig, mergeConfig } from 'vite';
import baseConfig from '../../vite.config';

const ROOT = path.resolve(__dirname, '../..');

export default defineConfig(async (env) => {
  const base = await baseConfig(env);
  return {
    ...base,
    cacheDir: path.join(os.tmpdir(), 'reading-column-vite-cache'),
    resolve: mergeConfig(base.resolve ?? {}, {
      alias: {
        '@stratix-rts/task-engine': path.resolve(ROOT, 'packages/task-engine/src/index.ts'),
      },
    }),
    server: {
      ...base.server,
      host: '127.0.0.1',
      port: 7827,
      strictPort: true,
      proxy: {},
    },
  };
});
