/**
 * 守卫测试：**输出块的信息量判据**（@since task_1798406627999_3）。
 *
 * ============ 钉住的（验收 §1 / §2）============
 *   ① **只有进度点 / 纯标点的输出块 ⇒ 没有信息量**（信息量 = 0）：
 *      事故形态（task_1798396193931_7 · dsh 车道）就是每 3 分钟吐一个 `.` / `…`，
 *      98 分钟累计 348 字符、零文件写入 —— 这类字节**不许**推进活动时间戳；
 *   ② **含字母 / 数字 / CJK 的输出块 ⇒ 有信息量**（行为逐字不变）；
 *   ③ **ANSI 控制序列不算内容**：剥掉控制序列后为空 ⇒ 仍然没有信息量；
 *   ④ 计数口径：按**码点**计数（CJK 记 1 个），空格 / 换行 / 回车不计入。
 *
 * 手法：纯函数直测（零 IO、零时钟、零 mock）—— 被测对象就是判据本身的公开面。
 */

import {
  hasInformativeOutput,
  informativeOutputChars,
  OUTPUT_PROGRESS_PUNCTUATION,
} from '../output-informative';

describe('输出块信息量判据 · output-informative（task_1798406627999_3）', () => {
  test('① 只有进度点 / 纯标点的输出块 ⇒ 信息量为 0（不算活动）', () => {
    // —— 事故形态：单点进度符、省略号、进度条、表格线、分隔线、项目符号。
    for (const point of ['.', '…', '...', '……', '-', '--', '|', '/', '\\', '*', '=', '•', '. . .']) {
      expect(informativeOutputChars(point)).toBe(0);
      expect(hasInformativeOutput(point)).toBe(false);
    }
    // —— SPEC 点名的进度符集合逐字都在（口径不许悄悄改）。
    for (const symbol of OUTPUT_PROGRESS_PUNCTUATION) {
      expect(informativeOutputChars(symbol)).toBe(0);
    }
    // —— 纯空白（含单独的换行 / 回车 / 制表）⇒ 零信息量。
    for (const blank of ['', '   ', '\n', '\r\n', '\t', ' \n\t ']) {
      expect(informativeOutputChars(blank)).toBe(0);
    }
    // —— 空值（null / undefined）⇒ 零信息量，不抛错。
    expect(informativeOutputChars(null)).toBe(0);
    expect(informativeOutputChars(undefined)).toBe(0);
  });

  test('② 含字母 / 数字 / CJK 的输出块 ⇒ 有信息量（行为逐字不变）', () => {
    expect(informativeOutputChars('开工了')).toBe(3);
    expect(informativeOutputChars('hello')).toBe(5);
    expect(informativeOutputChars('2026')).toBe(4);
    expect(hasInformativeOutput('第 1 步：正在干活')).toBe(true);
    // —— 标点混着内容 ⇒ 只算内容字符（标点不进账）。
    expect(informativeOutputChars('ok.')).toBe(2);
  });

  test('③ ANSI 控制序列不算内容：剥掉后为空 ⇒ 仍然零信息量', () => {
    expect(informativeOutputChars('\u001b[2K\u001b[1G')).toBe(0);
    expect(informativeOutputChars('\u001b[32m.\u001b[0m')).toBe(0);
    expect(informativeOutputChars('\u001b[32mok\u001b[0m')).toBe(2);
  });

  test('④ 计数按码点：CJK 记 1 个；空白 / 换行 / 回车不计入', () => {
    expect(informativeOutputChars('正在干活\n')).toBe(4);
    expect(informativeOutputChars(' a b ')).toBe(2);
    expect(informativeOutputChars('。')).toBe(0);
  });
});
