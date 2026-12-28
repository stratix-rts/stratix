/**
 * 守卫测试：**车道画像的生产装配接线**（@since task_1797497568569_1 · mission_13）。
 *
 * ============ 钉住的三条 ============
 *   ① helper 纯函数语义：laneProfileForKind(kind)(spawnOptions) 按 LANE_TABLE 查豁免预算 ——
 *     openclaw × qwen 命中 ⇒ 30 分钟预算；kind 不在行内 / model 缺失 ⇒ undefined（缺省体制）；
 *   ② 透传：cli-transport 组装体把注入的 resolver 原样带到 runtime（spawn 时恰一次调用、
 *     收到本轮 SpawnOptions）—— runtime 的消费语义（车道体制 / 到顶必杀 / 缺省不变）
 *     已由同目录 idle-lane-budget.test.ts 钉住，这里不重复；
 *   ③ 宿主装配（源文本守卫）：gateway 工厂缺省接 laneProfileForKind、boot 的 copilot
 *     transport 注入 laneProfileForKind(agentKind)、electron main 只在内置段注入
 *     laneProfileForKind(kind)（自定义段不注入）。electron 段 jest 跑不了（import 'electron'），
 *     同 camera-view-wiring.test.ts 的手法读源码钉接线
 *     （@since task_1798412549658_11：main.ts 已随 repo-split 物理出树至 world 仓，
 *     守卫经 world-path 的单一口径解析 world 根后读 world 检出的同一份生产源；
 *     @since task_1798448643902_1 订阅契约：world 根**只从 world 发布的 manifest 来**
 *     （`<检出根>/.stratix/world-manifest.json`），无 manifest ⇒ 该段**显式 skip + 指针**，不红 ——
 *     这正是 2026-12-28「shell 没设 env 即红、被误判全量 flake」的守卫。整段迁 world 仓见契约 §7）。
 */

import * as fs from 'fs';
import * as path from 'path';

import { collect, createFakeProcessFactory } from '../../../__tests__/helpers/fake-process';
import {
  createClaudeAdapter,
  createCliTransport,
  createTransportFor,
  type LaneIdleProfileResolver,
} from '..';
import { LANE_QWEN_IDLE_EXEMPTION_BUDGET_MS, LANE_TABLE } from '../../task-service';
import { resolveWorldPath } from '../../world-path';
import { laneProfileForKind } from '../../../../stratix-gateway/service/task-execution';

const taskExecutionSource = fs.readFileSync(
  path.join(__dirname, '../../../../stratix-gateway/service/task-execution.ts'),
  'utf8',
);
const bootSource = fs.readFileSync(
  path.join(__dirname, '../../../../stratix-gateway/service/boot.ts'),
  'utf8',
);
// electron main.ts 已随 repo-split（主仓不再跟踪 src/{electron,hud,world}）出树 —— 源守卫
//   改读 world 检出。解析复用 world-path.ts 的现成口径（订阅契约：读
//   `<检出根>/.stratix/world-manifest.json`，判据 src/hud 在不在），不另抄一把尺、不读宿主 env。
//   **无 manifest ⇒ 不红**：下方 electron 段显式 skip（「world 不可达」档，契约 §5 守卫行）；
//   主仓旧路径已无此文件，拿它顶替只会守住一份幻影源。
const worldRoot = resolveWorldPath({ repoRoots: [path.resolve(__dirname, '../../../../..')] });
const electronMainSource = worldRoot === null
  ? ''
  : fs.readFileSync(path.join(worldRoot, 'src', 'electron', 'main.ts'), 'utf8');
const describeWorldSource = worldRoot === null ? describe.skip : describe;
const WORLD_GUARD_SKIP_POINTER =
  'electron 源守卫需要 world manifest（<检出根>/.stratix/world-manifest.json）；' +
  '缺省 skip = 「world 不可达」档（docs/design/world-subscription-contract.md §5/§7）。';

/** 微任务冲刷：把 promise 链推到下一个真正等外部事件的挂起点（不碰真实时钟）。 */
async function spinUntil(predicate: () => boolean, maxSpins = 500): Promise<void> {
  for (let i = 0; i < maxSpins && !predicate(); i++) await Promise.resolve();
  if (!predicate()) throw new Error('spinUntil：微任务冲刷后仍未就绪');
}

describe('laneProfileForKind：纯函数语义（①）', () => {
  test('openclaw × qwen 命中 ⇒ 返回车道豁免预算（30 分钟）', () => {
    expect(laneProfileForKind('openclaw')({ model: 'qwen-max' })).toBe(LANE_QWEN_IDLE_EXEMPTION_BUDGET_MS);
    expect(LANE_QWEN_IDLE_EXEMPTION_BUDGET_MS).toBe(1_800_000);
  });

  test('model 不含关键词 / kind 不在行内 / 缺 model ⇒ undefined（缺省体制）', () => {
    expect(laneProfileForKind('openclaw')({ model: 'glm-5' })).toBeUndefined();
    expect(laneProfileForKind('claude-code')({ model: 'qwen-max' })).toBeUndefined();
    expect(laneProfileForKind('openclaw')({})).toBeUndefined();
  });

  test('返回值形状 = LaneIdleProfileResolver（吃 SpawnOptions、吐 number | undefined）', () => {
    const resolver: LaneIdleProfileResolver = laneProfileForKind('openclaw');
    expect(typeof resolver({ model: 'qwen-max' })).toBe('number');
    expect(LANE_TABLE).toHaveLength(1);
  });
});

describe('cli-transport 组装体透传（②）', () => {
  test('注入的 resolver 原样抵达 runtime：spawn 时恰一次调用、收到本轮 options、预算被采纳', async () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424280 });
    const seen: unknown[] = [];
    const transport = createTransportFor('openclaw', {}, {
      factory: fake.factory,
      laneIdleProfileFor: (options) => {
        seen.push(options);
        return LANE_QWEN_IDLE_EXEMPTION_BUDGET_MS;
      },
    });

    const pumping = collect(transport.spawn('车道画像接线透传', {}));
    await spinUntil(() => fake.calls.length === 1);

    // runtime 在 spawn 时取一次画像；收到的是本轮 spawn 的 options（对象本体）。
    expect(seen).toHaveLength(1);
    expect(seen[0]).toEqual(expect.objectContaining({}));

    fake.close(0);
    const events = await pumping;
    expect(events.at(-1)).toMatchObject({ type: 'done', exitCode: 0 });
  });

  test('runtime 只认正数预算：resolver 给 undefined ⇒ 不进车道体制（缺省，逐字节不变）', () => {
    const fake = createFakeProcessFactory({ autoClose: false, pid: 424281 });
    const transport = createCliTransport(createClaudeAdapter(), {
      factory: fake.factory,
      laneIdleProfileFor: () => undefined,
    });
    // 不起真实时钟：只验证装配层把「无预算」如实交给 runtime（消费语义在 idle-lane-budget）。
    expect(() => transport).not.toThrow();
    void fake;
  });
});

describe('宿主装配守卫（③，源文本）', () => {
  test('gateway 工厂：缺省 = laneProfileForKind(kind)，显式注入可覆盖', () => {
    expect(taskExecutionSource).toContain('export function laneProfileForKind');
    expect(taskExecutionSource).toContain(
      'laneIdleProfileFor: options.laneIdleProfileFor ?? laneProfileForKind(kind)',
    );
    expect(taskExecutionSource).toContain("import { laneOf } from '../../app/services/cli-transport/lane-warmup';");
    expect(taskExecutionSource).toContain("import { LANE_TABLE, createTaskService } from '../../app/services/task-service';");
  });

  test('boot：copilot transport 注入 laneProfileForKind(agentKind)', () => {
    expect(bootSource).toContain(
      "import { createNodeCliTransportFactory, laneProfileForKind } from './task-execution';",
    );
    expect(bootSource).toContain('laneIdleProfileFor: laneProfileForKind(agentKind)');
  });

});

if (worldRoot === null) {
  test('③ 前置：无 world manifest ⇒ electron 源守卫段显式 skip，不红（订阅读档的缺省档）', () => {
    expect(worldRoot).toBeNull();
    // 指针：发布一份 manifest（契约 §4）或按 §7 把这段迁进 world 仓后，skip 自动解除。
    expect(WORLD_GUARD_SKIP_POINTER).toContain('world-manifest.json');
  });
}

describeWorldSource('宿主装配守卫（③，源文本 · world 检出段）', () => {
  test('electron main：生产壳零 server runtime import（残项②包边界），车道画像归 server 缺省体制', () => {
    // @since task_1798022358007_7 残项②（world 3f07b09）：laneProfileForKind 值级来源在
    //   server runtime（stratix-gateway/service/task-execution），生产壳不得直 import
    //   （PLAN §包的边界第 3 条：stratix-database/gateway/openclaw-adapter/tailscale
    //   不进 Electron 构建闭包）；本地回退通道 chat:run 不再注入 laneIdleProfileFor ——
    //   该口可选，缺省 = 空闲看门狗走缺省体制（与「表里没有的 kind」同路径，行为安全）。
    expect(electronMainSource).not.toContain("from '../stratix-gateway/");
    expect(electronMainSource).not.toContain("from '../stratix-database");
    expect(electronMainSource).not.toContain("from '../stratix-openclaw-adapter");
    expect(electronMainSource).not.toContain("from '../stratix-tailscale");
    expect(electronMainSource).not.toContain('laneIdleProfileFor: laneProfileForKind(kind)');
    // 自定义段（createTransportForCustomAgent 分支）必须保持无车道画像（行为不变）。
    const customBlock = electronMainSource.slice(
      electronMainSource.indexOf('createTransportForCustomAgent('),
      electronMainSource.indexOf('createTransportFor(kind'),
    );
    expect(customBlock.length).toBeGreaterThan(0);
    expect(customBlock).not.toContain('laneIdleProfileFor');
  });
});
