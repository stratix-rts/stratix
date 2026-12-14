// 合并 A / B 两份采集 → ab-capture.json（父会话评审的入口）+ 拼图。
//
// 用法：node ab-merge.mjs
//   读 capture/a-capture.json 与 capture/b-capture.json，写 ab-capture.json + 拼图 PNG。

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const DIR = path.dirname(new URL(import.meta.url).pathname);
const CAP = path.join(DIR, 'capture');
const read = (name) => JSON.parse(fs.readFileSync(path.join(CAP, name), 'utf8'));

const a = read('a-capture.json');
const b = read('b-capture.json');

const evidence = {
  startedAt: Math.min(a.startedAt, b.startedAt),
  finishedAt: Date.now(),
  labels: ['a-baseline', 'b-candidate'],
  notes: [
    'A = 基线（129173b1，历史抽屉纯文本行）；B = 候选（本单提交，阅读列渲染）。',
    '数据面：两版连**同一台真服务**（world-sync + 会话事件 REST，127.0.0.1:7724），',
    '  同一台 vite dev（127.0.0.1:7743，非默认端口 —— 另有车道在抓帧）。',
    '长会话样本（220 条事件，含 markdown 代码块与表格）由页内 fetch 拦截供给：',
    '  只拦会话事件这一条 REST 路径，其余请求一律放行 —— 面板仍走自己的 SessionHistoryPort（真读口）。',
    '  代码块 / 表格样本在**两头各放一份**（开头 7/8 与末尾 216/217）：',
    '  基线首绘在顶部（看到开头那份），候选首绘贴底（看到末尾那份）—— 两份内容相同。',
    '会话：两版同一条（' + (a.sessionId ?? '?') + '）。',
    '语义 verdict（好不好看、读着顺不顺）留给父会话看拼图评审；本文件只留机器事实。',
  ],
  frames: {
    wide: { a: a.frames.wide, b: b.frames.wide },
    narrow: { a: a.frames.narrow, b: b.frames.narrow },
  },
  failures: [],
};

const check = (cond, msg) => { if (!cond) evidence.failures.push(msg); };

// —— 机器判定 ——
check(a.sessionId === b.sessionId, `两版不是同一条会话（A=${a.sessionId} / B=${b.sessionId}）`);
for (const frame of ['wide', 'narrow']) {
  const fa = a.frames[frame].facts;
  const fb = b.frames[frame].facts;
  check(!!fa && !!fb, `${frame}：缺一版的机器事实`);
  if (!fa || !fb) continue;
  // 横向溢出：面板 / 抽屉都不许溢出到容器外（内容自己滚不算溢出）。
  check(fa.panelOverflowX === false, `${frame} A：面板横向溢出`);
  check(fb.panelOverflowX === false, `${frame} B：面板横向溢出`);
  check(fa.drawerOverflowX === false, `${frame} A：抽屉横向溢出`);
  check(fb.drawerOverflowX === false, `${frame} B：抽屉横向溢出`);
  // 读面：候选必须是 markdown（真 DOM），基线必须是纯文本行。
  check(fa.legacyEntryText > 0, `${frame} A：基线没画出纯文本行（基线不是纯文本行？）`);
  check(fb.readingHost === true, `${frame} B：没有阅读列宿主`);
  check(fb.mdClass > 0, `${frame} B：没有 markdown 渲染的正文`);
  check(fb.codeBlocks > 0, `${frame} B：没有代码块 DOM`);
  check(fb.tables > 0, `${frame} B：没有表格 DOM`);
  // 长会话：候选窗口化（DOM 条数远小于数据条数），基线全铺（这正是要修的那点）。
  check(fb.entriesInDom < 40, `${frame} B：DOM 条数 ${fb.entriesInDom}（窗口化没生效？）`);
  check(fa.entriesInDom >= 200, `${frame} A：基线 DOM 条数 ${fa.entriesInDom}（不是长会话量级？）`);
  // 滚动容器自己滚（内容高 >> 视口高）⇒ 滚动记忆与翻页有地方落脚。
  if (fb.readingList) {
    check(
      fb.readingList.scrollHeight > fb.readingList.clientHeight,
      `${frame} B：阅读列列表没有可滚的高度（${fb.readingList.scrollHeight} / ${fb.readingList.clientHeight}）`,
    );
    check(
      fb.readingList.scrollWidth === fb.readingList.clientWidth,
      `${frame} B：阅读列列表横向溢出（${fb.readingList.scrollWidth} / ${fb.readingList.clientWidth}）`,
    );
  }
  // 页面错误：两版都不该有（404 的纹理资源除外 —— 那是环境噪声，两版一致）。
  for (const [label, frameData] of [['A', a.frames[frame]], ['B', b.frames[frame]]]) {
    const bad = (frameData.errors ?? []).filter((e) => !/404/.test(e));
    check(bad.length === 0, `${frame} ${label}：页面报错 ${bad.join(' | ')}`);
  }
}

// —— 拼图（左右对照）——
function montage(out, aFile, bFile, aLabel, bLabel) {
  const cmd = [
    'montage',
    '-label', aLabel, path.join(CAP, aFile),
    '-label', bLabel, path.join(CAP, bFile),
    '-tile', '2x1', '-geometry', '+10+10', '-background', '#0d0d12', '-fill', '#e8e8f0',
    path.join(DIR, out),
  ];
  execFileSync('montage', cmd.slice(1), { stdio: 'inherit' });
}

montage(
  'ab-wide-drawer.png',
  'a-wide-panel.png', 'b-wide-panel.png',
  'A 基线 · 历史抽屉纯文本行（220 条全铺）',
  'B 候选 · 阅读列渲染（markdown，窗口化）',
);
montage(
  'ab-narrow-drawer.png',
  'a-narrow-panel.png', 'b-narrow-panel.png',
  'A 基线 · 640px 窄屏',
  'B 候选 · 640px 窄屏',
);
montage(
  'ab-wide-full.png',
  'a-wide-full.png', 'b-wide-full.png',
  'A 基线 · 1440px 全屏',
  'B 候选 · 1440px 全屏',
);
montage(
  'ab-narrow-full.png',
  'a-narrow-full.png', 'b-narrow-full.png',
  'A 基线 · 640px 全屏',
  'B 候选 · 640px 全屏',
);

fs.writeFileSync(path.join(DIR, 'ab-capture.json'), JSON.stringify(evidence, null, 1));
console.log('DONE ab-capture.json failures:', evidence.failures.length);
for (const f of evidence.failures) console.log('  FAIL', f);
process.exitCode = evidence.failures.length > 0 ? 1 : 0;
