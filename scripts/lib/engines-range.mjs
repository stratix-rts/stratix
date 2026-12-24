/**
 * 文件职责：engines 范围判定（node / npm 版本对账的**唯一事实源**）。
 *
 * why 独立成文件（@since task_1798115759948_49）：两处判同一件事，规则必须只有一份 ——
 *   ① `scripts/doctor.mjs`（用户侧自检：当前 node / npm 满不满足 engines 声明）；
 *   ② `scripts/start-gateway-verified.mjs` 门⓪（起服务前的 node 版本对账）。
 *   两边各抄一份比较器 ⇒ 改 engines 时必有一边漂移 ⇒ 自检说「绿」而启动门说「红」。
 *
 * 零依赖实现：只支持 and 连接的比较子（>= > = == != <= <），不支持 OR / 通配 ——
 *   本仓 engines 就一条表达式，够用；将来要 OR 再换 semver 库（不为过关先引依赖）。
 * 先按非数字切主前缀，段数不齐右侧补 0（1.2 == 1.2.0），逐段数值比较。
 */
import fs from 'node:fs';
import path from 'node:path';

/**
 * 判一个版本号（如 v23.11.1 / 10.9.2）是否满足 engines 范围表达式（如 ">=22"）。
 *
 * @param {string} version 版本号
 * @param {string} range 范围表达式（空格连接的比较子，语义 AND）
 * @returns {boolean} 满足即 true；认不出的子句按**不满足**处理（宁拒启不放过）
 */
export function versionSatisfies(version, range) {
  /** 'v23.11.1' → [23,11,1]；含非数字段（无法解析）返回 null —— 宁拒启不放过。 */
  const toParts = (text) => {
    const parts = String(text).trim().replace(/^v/, '').split('.').map(Number);
    return parts.length > 0 && parts.every((n) => Number.isFinite(n)) ? parts : null;
  };
  const actual = toParts(version);
  if (!actual) return false;
  // npm engines 口径：多个比较子用空格（或 and）连接，语义都是 AND —— 必须都满足。
  const clauses = String(range).split(/\s+and\s+|\s+/i).filter(Boolean);
  return clauses.every((clause) => {
    const match = /^(>=|<=|==|!=|=|>|<)\s*(.+)$/.exec(clause);
    if (!match) return false; // 认不出的子句按不满足处理（宁拒启不放过）
    const expected = toParts(match[2]);
    if (!expected) return false;
    const rank = (() => {
      const width = Math.max(actual.length, expected.length, 3);
      for (let i = 0; i < width; i += 1) {
        const a = actual[i] ?? 0;
        const b = expected[i] ?? 0;
        if (a !== b) return a > b ? 1 : -1;
      }
      return 0;
    })();
    switch (match[1]) {
      case '>=': return rank >= 0;
      case '<=': return rank <= 0;
      case '>': return rank > 0;
      case '<': return rank < 0;
      case '=':
      case '==': return rank === 0;
      case '!=': return rank !== 0;
      default: return false;
    }
  });
}

/**
 * 读根 package.json 的 engines 某个字段（node / npm）。
 *
 * @param {string} root 仓库根（package.json 所在目录）
 * @param {'node'|'npm'} field engines 下的字段名
 * @returns {string|null} 范围表达式；读不动 / 没写 / 不是字符串 ⇒ null（调用方按「无法对账」处理）
 */
export function readEnginesRange(root, field) {
  try {
    const engines = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).engines;
    const value = engines?.[field];
    return typeof value === 'string' && value.trim() !== '' ? value : null;
  } catch {
    return null;
  }
}
