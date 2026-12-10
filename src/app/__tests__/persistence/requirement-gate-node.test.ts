import fs from 'fs';
import os from 'os';
import path from 'path';

import { RequirementGateReadError, type RequirementGateEvent } from '../../services/requirement-gate';
import {
  REQUIREMENT_GATE_FILE_NAME,
  createNodeRequirementGateLedger,
} from '../../services/persistence/requirement-gate-node';

const NOW = 1_700_000_000_000;

const CLARIFY_TEXT = [
  '```requirement-clarify',
  JSON.stringify({
    version: 1,
    gate: 'requirement-clarify',
    restatement: '把缺口账本接进 MCP 拒绝口',
    checklist: [{ id: 'c1', question: '拒绝口在哪', evidence: 'server.ts' }],
    questions: [{ id: 'a1', ask: '交付到哪个分支？', to: 'owner' }],
  }),
  '```',
].join('\n');

function makeDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function readLines(file: string): string[] {
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.length > 0);
}

describe('需求门账本 Node 落盘', () => {
  it('文件不存在时是空账本（这是事实，不是错误），也不为此建文件', () => {
    const dir = makeDir('requirement-gate-node-');
    const file = path.join(dir, REQUIREMENT_GATE_FILE_NAME);
    try {
      const ledger = createNodeRequirementGateLedger({ dataDir: dir });

      expect(REQUIREMENT_GATE_FILE_NAME).toBe('requirement-gates.jsonl');
      expect(ledger.get('mission_1')).toBeNull();
      expect(ledger.listOpen()).toEqual([]);
      expect(ledger.lastWriteError()).toBeNull();
      expect(fs.existsSync(file)).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('登记 + 裁定后重新打开能读回：现状逐字段相同，门没过就还开着', () => {
    const dir = makeDir('requirement-gate-node-');
    try {
      const first = createNodeRequirementGateLedger({ dataDir: dir, now: () => NOW });
      first.register({ missionId: 'mission_1', kind: 'requirement-clarify', parentMissionId: 'parent_1', instanceId: 'wsp_x' });
      first.register({ missionId: 'mission_2', kind: 'requirement-match' });
      first.recordVerdict({ missionId: 'mission_1', taskId: 'task_1', resultText: CLARIFY_TEXT });
      first.recordVerdict({ missionId: 'mission_2', taskId: 'task_2', resultText: '没写对照单' });
      expect(first.lastWriteError()).toBeNull();

      const restarted = createNodeRequirementGateLedger({ dataDir: dir, now: () => NOW });
      expect(restarted.get('mission_1')).toEqual(first.get('mission_1'));
      expect(restarted.get('mission_2')).toEqual(first.get('mission_2'));
      expect(restarted.listOpen()).toEqual(first.listOpen());
      expect(restarted.listOpen().map((state) => [state.missionId, state.status])).toEqual([
        ['mission_1', 'awaiting_answers'],
        ['mission_2', 'malformed'],
      ]);
      expect(restarted.lastWriteError()).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('只追加：原有行一个字符不变，新事件接在后面（一行一条）', () => {
    const dir = makeDir('requirement-gate-node-');
    const file = path.join(dir, REQUIREMENT_GATE_FILE_NAME);
    try {
      const first = createNodeRequirementGateLedger({ dataDir: dir, now: () => NOW });
      first.register({ missionId: 'mission_1', kind: 'requirement-clarify' });
      first.recordVerdict({ missionId: 'mission_1', taskId: 'task_1', resultText: CLARIFY_TEXT });
      const before = fs.readFileSync(file, 'utf8');
      const beforeLines = readLines(file);
      expect(beforeLines).toHaveLength(2);
      expect(before.endsWith('\n')).toBe(true);

      const restarted = createNodeRequirementGateLedger({ dataDir: dir, now: () => NOW + 60_000 });
      restarted.recordVerdict({ missionId: 'mission_1', taskId: 'task_2', resultText: '没写澄清单' });

      const after = fs.readFileSync(file, 'utf8');
      expect(after.startsWith(before)).toBe(true);
      expect(readLines(file).slice(0, 2)).toEqual(beforeLines);
      const appended = JSON.parse(readLines(file)[2]) as RequirementGateEvent;
      expect(appended).toEqual({
        type: 'verdict',
        at: NOW + 60_000,
        missionId: 'mission_1',
        status: 'malformed',
        questions: [],
        gaps: [],
        taskId: 'task_2',
      });
      expect(restarted.get('mission_1')).toMatchObject({ status: 'malformed', verdictCount: 2 });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('坏行跳过：不是 JSON / 形状不合法的行不挡住后面的好行，文件不被改写', () => {
    const dir = makeDir('requirement-gate-node-');
    const file = path.join(dir, REQUIREMENT_GATE_FILE_NAME);
    try {
      const good = `${JSON.stringify({
        type: 'register',
        at: NOW,
        missionId: 'mission_1',
        kind: 'requirement-clarify',
        parentMissionId: null,
        instanceId: null,
      })}\n`;
      const content = [
        'not json',
        '',
        JSON.stringify({ type: 'verdict', at: NOW, missionId: 'mission_1', status: 'done', questions: [], gaps: [], taskId: null }),
        JSON.stringify({ type: 'register', at: NOW, missionId: '', kind: 'requirement-clarify', parentMissionId: null, instanceId: null }),
        good.trimEnd(),
        JSON.stringify({ type: 'verdict', at: NOW + 1, missionId: 'mission_1', status: 'rejected', questions: [], gaps: ['[i1] 期望「有」实际「没有」'], taskId: 'task_1' }),
        '',
      ].join('\n');
      fs.writeFileSync(file, content, 'utf8');

      const ledger = createNodeRequirementGateLedger({ dataDir: dir });
      expect(ledger.get('mission_1')).toEqual({
        missionId: 'mission_1',
        kind: 'requirement-clarify',
        parentMissionId: null,
        instanceId: null,
        status: 'rejected',
        questions: [],
        gaps: ['[i1] 期望「有」实际「没有」'],
        verdictCount: 1,
        lastTaskId: 'task_1',
        registeredAt: NOW,
        updatedAt: NOW + 1,
      });
      expect(fs.readFileSync(file, 'utf8')).toBe(content);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('目录不可读时抛 RequirementGateReadError，消息带路径（不吞成「没有需求门」）', () => {
    const dir = makeDir('requirement-gate-node-');
    try {
      const file = path.join(dir, REQUIREMENT_GATE_FILE_NAME);
      fs.writeFileSync(file, '', 'utf8');
      fs.chmodSync(dir, 0o000);
      if (process.getuid?.() === 0) {
        // root 不受目录权限限制，这条断言在 root 下无意义 —— 如实跳过。
        return;
      }

      let caught: unknown;
      try {
        createNodeRequirementGateLedger({ dataDir: dir });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(RequirementGateReadError);
      expect((caught as RequirementGateReadError).message).toContain(file);
      expect((caught as RequirementGateReadError).name).toBe('RequirementGateReadError');
    } finally {
      fs.chmodSync(dir, 0o755);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('写失败不抛：账本文件只读时内存状态照常更新、lastWriteError 带路径、告警一次', () => {
    const dir = makeDir('requirement-gate-node-');
    const file = path.join(dir, REQUIREMENT_GATE_FILE_NAME);
    try {
      const ledger = createNodeRequirementGateLedger({ dataDir: dir, now: () => NOW });
      ledger.register({ missionId: 'mission_1', kind: 'requirement-clarify' });
      fs.chmodSync(file, 0o444);
      if (process.getuid?.() === 0) {
        // root 不受文件权限限制，这条断言在 root 下无意义 —— 如实跳过。
        return;
      }

      const warnings: string[] = [];
      const restarted = createNodeRequirementGateLedger({
        dataDir: dir,
        now: () => NOW + 1000,
        warn: (message) => warnings.push(message),
      });
      const state = restarted.recordVerdict({ missionId: 'mission_1', taskId: 'task_1', resultText: CLARIFY_TEXT });
      expect(state).toMatchObject({ status: 'awaiting_answers', verdictCount: 1 });
      expect(restarted.get('mission_1')).toEqual(state);
      expect(restarted.lastWriteError()).toContain(file);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(file);

      // 权限恢复后下一次写成功 ⇒ 错误清空
      fs.chmodSync(file, 0o644);
      restarted.recordVerdict({ missionId: 'mission_1', taskId: 'task_2', resultText: '没写澄清单' });
      expect(restarted.lastWriteError()).toBeNull();
      expect(readLines(file)).toHaveLength(2);
    } finally {
      fs.chmodSync(file, 0o644);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
