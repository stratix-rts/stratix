/**
 * A/B 捕获专用 vite 启动器（mission_1796651148230_5）。
 *
 * 与仓内 e2e-tests/qa-full-flow/vite-server.ts 同款（同一份仓库 vite.config.ts + 代理到本次的 service），
 * 只多一件事：把 node 内置模块别名到一份**浏览器桩**。
 *
 * why 需要桩：应用层的 dispatch 服务静态 import 了 fs/path/os（task_244_02 引入），
 *   vite 把它们 externalize 成浏览器不可用的桩 ⇒ 渲染层在模块求值阶段就抛，**整个页面起不来**。
 *   这是**基线既有缺陷**（与昼夜这一单无关，且相关文件不在本单的写范围内），
 *   所以捕获侧用一份只给捕获用的桩把它绕开 —— 不改产品码。
 *
 * 纪律：端口动态挑、绝不碰 7523/7524/7525/9222；service 与 vite 都由本脚本的驱动方拉起与回收。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createServer, mergeConfig, type UserConfig } from 'vite';

import baseConfig from '../../../vite.config';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VITE_PORT = Number(process.env.SX_QA_VITE_PORT ?? '7623');
const SERVICE_PORT = Number(process.env.SX_QA_SERVICE_PORT ?? '7831');
const STUB = path.join(HERE, 'node-builtin-stub.mjs');

/** 需要被桩掉的 node 内置模块（渲染层用得到的那几个）。 */
const STUBBED = ['fs', 'fs/promises', 'path', 'os', 'child_process', 'crypto', 'url', 'util', 'stream'];

async function resolveBaseConfig(): Promise<UserConfig> {
  if (typeof baseConfig === 'function') {
    return (await (baseConfig as (env: unknown) => UserConfig | Promise<UserConfig>)({
      command: 'serve',
      mode: 'development',
      isSsrBuild: false,
      isPreview: false,
    })) as UserConfig;
  }
  return baseConfig as UserConfig;
}

async function main(): Promise<void> {
  const base = await resolveBaseConfig();
  const alias = STUBBED.flatMap((name) => [
    { find: new RegExp(`^${name.replace('/', '\\/')}$`), replacement: STUB },
    { find: new RegExp(`^node:${name.replace('/', '\\/')}$`), replacement: STUB },
  ]);
  const overrides: UserConfig = {
    server: {
      port: VITE_PORT,
      strictPort: true,
      host: '127.0.0.1',
      proxy: {
        '/api': {
          target: `http://127.0.0.1:${SERVICE_PORT}`,
          changeOrigin: true,
          ws: true,
        },
        '/textures': {
          target: `http://127.0.0.1:${SERVICE_PORT}`,
          changeOrigin: true,
        },
        '/ws': {
          target: `ws://127.0.0.1:${SERVICE_PORT}`,
          changeOrigin: true,
          ws: true,
        },
      },
    },
    resolve: { alias: alias as UserConfig['resolve'] extends { alias?: infer A } ? A : never },
  };
  const server = await createServer({
    ...mergeConfig(base, overrides),
    configFile: false,
  });
  await server.listen();
  console.log('SX_QA_VITE_READY ' + JSON.stringify({ port: VITE_PORT, servicePort: SERVICE_PORT }));
}

main().catch((error) => {
  console.error('[capture-vite] 启动失败：', error);
  process.exit(1);
});
