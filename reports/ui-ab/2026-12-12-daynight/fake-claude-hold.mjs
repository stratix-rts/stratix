#!/usr/bin/env node
/**
 * 「按住不放」的假 claude —— 给昼夜 A/B 证据补第四种窗光态（推进 / 待批 = 琥珀）。
 *
 * what：真 spawn 子进程、真走 core 状态机，但这一轮**迟迟不收尾** ⇒ 任务停在 running
 *   ⇒ 战场那栋楼亮琥珀窗光。四态（琥珀推进 / 翠绿完成 / 绯红失败 / 灰取消）就都齐了。
 * how：先按 stream-json 的形状吐 system + assistant 两行（让上层看到"已经在干活"），
 *   之后每 15s 补一行 assistant 当心跳（免得触发 idle 超时），睡满 HOLD_MS 再照常收尾。
 * why 要单独写它：仓内 fake-claude 干完就退出 —— 截图那一刻「推进」那一态压根不存在。
 *
 * 边界：只替掉最末端那一跳（CLI 二进制），core 的裁决 / 队列 / 相位 / 回报一条都不省。
 *   HOLD_MS 取 480s：小于 core 的 DEFAULT_TASK_TIMEOUT_MS（600s），也够覆盖整轮捕获。
 */

import { writeSync } from 'node:fs';

const MARKER = 'e2e-fake-cli-hold';
const FAKE_VERSION = '2.1.270';
/** 按住多久（ms）：够跑完两轮捕获，又不撞上 core 的任务超时。 */
const HOLD_MS = 480_000;
/** 心跳间隔（ms）：保持流活着，别触发 idle 超时。 */
const HEARTBEAT_MS = 15_000;

function sleepSync(ms) {
  const buffer = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(buffer, 0, 0, ms);
}

function emit(payload) {
  writeSync(1, `${JSON.stringify(payload)}\n`);
}

const args = process.argv.slice(2);

if (args.includes('--version')) {
  writeSync(1, `${FAKE_VERSION} (${MARKER})\n`);
  process.exit(0);
}

const promptIndex = args.indexOf('-p');
const prompt = promptIndex >= 0 ? args[promptIndex + 1] ?? '' : args.join(' ');
const sessionId = `${MARKER}-session`;

emit({ type: 'system', subtype: 'init', session_id: sessionId });
emit({
  type: 'assistant',
  message: { content: [{ type: 'text', text: `${MARKER}: 开工（按住中）` }] },
});

let waited = 0;
while (waited < HOLD_MS) {
  sleepSync(Math.min(HEARTBEAT_MS, HOLD_MS - waited));
  waited += HEARTBEAT_MS;
  emit({
    type: 'assistant',
    message: { content: [{ type: 'text', text: `${MARKER}: 进行中 ${Math.round(waited / 1000)}s` }] },
  });
}

emit({
  type: 'result',
  subtype: 'success',
  is_error: false,
  result: `${MARKER}:done`,
  session_id: sessionId,
});
process.exit(0);
