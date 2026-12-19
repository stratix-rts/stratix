/**
 * 文件职责：**brief.deliverables × .gitignore 冲突警告**的守卫测试（@since task_1797613062251_3）。
 *
 * 背景（实证 task_1797591970648_7）：ply2d 的 dist 产物 48 个文件被根 .gitignore 的全局
 *   `dist/` 规则整目录拦截 —— worker 交付门禁照收，但产物永远进不了版本库，且派单时零提示。
 *   现在带 mission_id 派单时，brief.deliverables 的**写语义**落点命中仓库忽略规则 ⇒
 *   回执带**非阻断**警告键 `deliverable_ignore_conflict`（status=warned / findings / warning）
 *   + console.warn 留痕；零命中（或判不了）⇒ 不带键、零告警（回执形状与旧版逐字一致）。
 *
 * 输入：真实 core 运行时（createCoreRuntime + createStore）+ core 总线（emitCommand）
 *   + 真 mission_create（brief 经编组任务落库，task_assign 挂 mission_id 读到的就是它）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 派单必须真的建单（警告与放行都要在真链路上验证）；
 *   2. 不复用全局 worldStore —— 每个用例一份隔离的 store，跑完即弃；
 *   3. 不复制 gitignore 语义 —— 断言里的规则出处就是 `git check-ignore -v` 的原文
 *      （本仓真实规则：根 .gitignore 的 `dist/` 全局规则压住 reports/dist/**）。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import { emitCommand } from '../../../core/bus';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import type { HudCommand, WorldState } from '../../../core/types';
import { createCoreMcpHost } from '../context';
import type { McpHost, ToolCallResult } from '../types';
import { missionCreateTool } from '../tools/mission';
import { taskAssignTool } from '../tools/task';

function makeStore(): CoreStore {
  return createStore({
    characters: [
      { id: 'ch_kimi', name: 'Kimi', persona: '按合同执行', level: 7, experience: 120, agentKind: 'kimi' },
      { id: 'ch_codex', name: 'Codex', persona: '你是 Codex', level: 5, experience: 40, agentKind: 'codex' },
    ],
    detectedAgents: [
      { kind: 'kimi', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/usr/local/bin/kimi' },
    ],
    units: [
      { id: 'unit_kimi', name: 'Kimi', status: 'idle', missionId: null, power: 0, characterId: 'ch_kimi', online: true },
      { id: 'unit_codex', name: 'Codex', status: 'idle', missionId: null, power: 0, characterId: 'ch_codex', online: true },
    ],
    tasks: [],
    missions: [],
  } satisfies Partial<WorldState>);
}

/** 不属于快速档的验收命令 —— 不进基线实跑（基线 worktree 里没有 node_modules，跑 typecheck 必红）。 */
const NEUTRAL_COMMAND = 'node -e "process.exit(0)"';

/** 直接调 handler（绕过注册表的 schema 门），拿编组任务的 mission_id。 */
async function createMission(host: McpHost, args: Record<string, unknown>): Promise<string> {
  const result = await missionCreateTool.handler(args, host);
  return ((result.structuredContent as { data: { mission_id: string } }).data).mission_id;
}

describe('brief.deliverables × .gitignore 冲突警告（非阻断）', () => {
  let store: CoreStore;
  let stopRuntime: () => void;
  let dispatch: jest.Mock<void, [HudCommand]>;
  let host: McpHost;
  let dataDir: string;

  beforeEach(() => {
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
    dispatch = jest.fn((command: HudCommand) => emitCommand(command));
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-deliverable-gitignore-'));
    host = createCoreMcpHost({ store, dispatch, dataDir });
  });

  afterEach(() => {
    stopRuntime();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  /** 建一条带 deliverables 的编组任务（auto_confirm ⇒ running，可挂任务）。 */
  async function makeMissionWithDeliverables(deliverables: string): Promise<string> {
    return createMission(host, {
      title: '交付警告钉',
      units: ['unit_codex'],
      auto_confirm: true,
      brief: {
        requirements: '产出一份二进制产物',
        acceptance: '产物存在且可校验',
        deliverables,
        constraints: '',
      },
    });
  }

  async function assign(missionId: string, allowedPaths: string[]): Promise<ToolCallResult> {
    return taskAssignTool.handler({
      character: 'ch_kimi',
      prompt: '交付物 × .gitignore 冲突守卫',
      workspace: {},
      allowedPaths,
      verificationCommands: [NEUTRAL_COMMAND],
      mission_id: missionId,
    }, host);
  }

  it('交付物命中忽略规则：回执带 deliverable_ignore_conflict 警告键，派单照旧成立', async () => {
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    // 合同目录（docs）本身不被忽略 ⇒ allowedPaths 面零冲突；但交付物**具体文件**
    //   被根 .gitignore 的 `**/init.md` 压住 —— 这层风险只有 brief 的 deliverables 能看见。
    const missionId = await makeMissionWithDeliverables('交付 docs/init.md');
    const result = await assign(missionId, ['src/app', 'docs']);
    const data = (result.structuredContent as { data: Record<string, unknown> }).data;

    const conflict = data.deliverable_ignore_conflict as {
      status: string;
      findings: Array<{ path: string; kind: string; rule_source: string; rule_pattern: string; probe: string | null }>;
      warning: string;
    };
    expect(data.gitignore_conflict).toBeUndefined();
    expect(conflict).toBeDefined();
    expect(conflict.status).toBe('warned');
    expect(conflict.findings).toHaveLength(1);
    expect(conflict.findings[0].path).toBe('docs/init.md');
    expect(conflict.findings[0].kind).toBe('entry_ignored');
    expect(conflict.findings[0].probe).toBeNull();
    // 规则出处是**仓库真实规则**（git check-ignore -v 的原文：根 .gitignore 的 **/init.md），
    //   不是复制的语义 —— 行号不钉死（.gitignore 会长），规则原文钉死。
    expect(conflict.findings[0].rule_source).toMatch(/^\.gitignore:\d+$/);
    expect(conflict.findings[0].rule_pattern).toBe('**/init.md');
    // 警告文案点名实证单号与路径（排障时能一眼对上事故）。
    expect(conflict.warning).toContain('docs/init.md');
    expect(conflict.warning).toContain('task_1797591970648_7');
    // console.warn 留痕带既有前缀（与 allowedPaths 的 gitignore_conflict 同款）。
    expect(warning.mock.calls.some((call) => String(call[0]).includes('[Stratix][gateway]'))).toBe(true);
    // 非阻断：单照样建。
    expect(store.getState().tasks ?? []).toHaveLength(1);
    warning.mockRestore();
  });

  it('交付物不被忽略：回执不带该键（零命中时形状不变）', async () => {
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const missionId = await makeMissionWithDeliverables('交付 src/app/notes.md');
    const result = await assign(missionId, ['src/app']);
    const data = (result.structuredContent as { data: Record<string, unknown> }).data;

    expect(data.deliverable_ignore_conflict).toBeUndefined();
    expect(store.getState().tasks ?? []).toHaveLength(1);
    warning.mockRestore();
  });

  it('同一落点 allowedPaths 已报过 gitignore_conflict ⇒ 不叠第二层警告（去重）', async () => {
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const missionId = await makeMissionWithDeliverables('交付 reports/dist/out.bin');
    const result = await assign(missionId, ['src/app', 'reports/dist']);
    const data = (result.structuredContent as { data: Record<string, unknown> }).data;

    // allowedPaths 的既有警告键还在；交付物键被同处去重（路径已落在已报条目之下）。
    expect(data.gitignore_conflict).toBeDefined();
    expect(data.deliverable_ignore_conflict).toBeUndefined();
    expect(store.getState().tasks ?? []).toHaveLength(1);
    warning.mockRestore();
  });

  it('不带 mission_id：brief 没有入口 ⇒ 行为与旧版逐字一致（零新键零告警）', async () => {
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const result = await taskAssignTool.handler({
      character: 'ch_kimi',
      prompt: '普通派单（无编组）',
      workspace: {},
      allowedPaths: ['src/app'],
      verificationCommands: [NEUTRAL_COMMAND],
    }, host);
    const data = (result.structuredContent as { data: Record<string, unknown> }).data;

    expect(data.deliverable_ignore_conflict).toBeUndefined();
    expect(store.getState().tasks ?? []).toHaveLength(1);
    warning.mockRestore();
  });
});
