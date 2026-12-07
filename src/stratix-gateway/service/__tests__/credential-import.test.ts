/**
 * 文件职责：**systemd 凭据目录 → 进程环境**导入器（src/stratix-gateway/service/credential-import.ts）
 *   的单测 —— 验五类规则：
 *     ① 没配 CREDENTIALS_DIRECTORY ⇒ 不做任何 IO、不记日志（目录为 null）；
 *     ② 目录读不了 ⇒ 告警 + 不抛 + directory 仍有值；
 *     ③ 逐项五种去向（正常导入 / 去行尾换行 / CRLF / 值内部换行保留 /
 *        already-set 不覆盖 / invalid-name / 非普通文件 / 空值）；
 *     ④ 任何日志都不含凭据**值**（哨兵值断言）；
 *     ⑤ service 出口能拿到生产入口 importSystemdCredentials。
 * 输入：临时目录里的**假凭据文件**（真实临时目录 + 真实 fs，不 mock 任何东西）。
 * 输出：断言失败即红。
 * 禁止事项：
 *   1. 引入真实凭据 —— 本文件里的值全是假值（sk-SENTINEL-NOT-IN-LOGS 之类）；
 *   2. mock fs —— 要验的正是「符号链接不被跟随」「子目录被跳过」这些真实 fs 语义；
 *   3. 改既有测试文件 —— 本文件是新增。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  CREDENTIALS_DIRECTORY_ENV_VAR,
  CREDENTIAL_ENV_NAME_PATTERN,
  importCredentialDirectory,
} from '../credential-import';

/** 假凭据值：断言它绝不出现在任何日志行里。 */
const SENTINEL = 'sk-SENTINEL-NOT-IN-LOGS';

describe('systemd 凭据目录导入（credential-import）', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-credentials-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** 写一个假凭据文件（默认 0600，模仿 systemd 凭据目录里的文件）。 */
  function writeCredential(name: string, content: string): void {
    fs.writeFileSync(path.join(dir, name), content, { mode: 0o600 });
  }

  describe('规则 1：没配 CREDENTIALS_DIRECTORY', () => {
    it('不做任何 IO、不记日志，目录为 null', () => {
      const listEntries = jest.fn(() => ['SOME_KEY']);
      const isRegularFile = jest.fn(() => true);
      const readFile = jest.fn(() => SENTINEL);
      const logger = jest.fn();

      const result = importCredentialDirectory({
        env: {},
        listEntries,
        isRegularFile,
        readFile,
        logger,
      });

      expect(result).toEqual({ imported: [], skipped: [], directory: null });
      expect(listEntries).not.toHaveBeenCalled();
      expect(isRegularFile).not.toHaveBeenCalled();
      expect(readFile).not.toHaveBeenCalled();
      expect(logger).not.toHaveBeenCalled();
    });

    it('环境变量是空白串时同样什么都不做', () => {
      const logger = jest.fn();
      const listEntries = jest.fn(() => []);

      const result = importCredentialDirectory({
        env: { [CREDENTIALS_DIRECTORY_ENV_VAR]: '   ' },
        listEntries,
        logger,
      });

      expect(result.directory).toBeNull();
      expect(listEntries).not.toHaveBeenCalled();
      expect(logger).not.toHaveBeenCalled();
    });
  });

  describe('规则 2：目录读不了', () => {
    it('目录不存在时告警、不抛，directory 仍是那个路径', () => {
      const missing = path.join(dir, 'no-such-dir');
      const logger = jest.fn();

      const result = importCredentialDirectory({
        env: { [CREDENTIALS_DIRECTORY_ENV_VAR]: missing },
        logger,
      });

      expect(result.directory).toBe(missing);
      expect(result.imported).toEqual([]);
      expect(result.skipped).toEqual([]);
      expect(logger).toHaveBeenCalledTimes(1);
      expect(logger.mock.calls[0][0]).toContain('[credentials] 凭据目录不可读：');
      expect(logger.mock.calls[0][0]).toContain(missing);
    });
  });

  describe('规则 3：逐项处理', () => {
    it('导入两个凭据，顺序按目录项字典序', () => {
      writeCredential('ZEBRA_KEY', 'zebra-value');
      writeCredential('ALPHA_KEY', 'alpha-value');

      const env: Record<string, string | undefined> = {
        [CREDENTIALS_DIRECTORY_ENV_VAR]: dir,
      };
      const logger = jest.fn();

      const result = importCredentialDirectory({ env, logger });

      expect(result.imported).toEqual(['ALPHA_KEY', 'ZEBRA_KEY']);
      expect(env.ALPHA_KEY).toBe('alpha-value');
      expect(env.ZEBRA_KEY).toBe('zebra-value');
      expect(result.skipped).toEqual([]);
      expect(logger.mock.calls.map((call) => call[0])).toEqual([
        '[credentials] 已导入凭据「ALPHA_KEY」',
        '[credentials] 已导入凭据「ZEBRA_KEY」',
      ]);
    });

    it('去掉末尾恰好一个换行', () => {
      writeCredential('PLAIN_KEY', 'plain-value\n');

      const env: Record<string, string | undefined> = {
        [CREDENTIALS_DIRECTORY_ENV_VAR]: dir,
      };

      const result = importCredentialDirectory({ env });

      expect(result.imported).toEqual(['PLAIN_KEY']);
      expect(env.PLAIN_KEY).toBe('plain-value');
    });

    it('CRLF 行尾的 \r\n 一起去掉', () => {
      writeCredential('CRLF_KEY', 'crlf-value\r\n');

      const env: Record<string, string | undefined> = {
        [CREDENTIALS_DIRECTORY_ENV_VAR]: dir,
      };

      const result = importCredentialDirectory({ env });

      expect(result.imported).toEqual(['CRLF_KEY']);
      expect(env.CRLF_KEY).toBe('crlf-value');
    });

    it('值内部的换行原样保留', () => {
      writeCredential('MULTILINE_KEY', 'line1\nline2\n');

      const env: Record<string, string | undefined> = {
        [CREDENTIALS_DIRECTORY_ENV_VAR]: dir,
      };

      const result = importCredentialDirectory({ env });

      expect(result.imported).toEqual(['MULTILINE_KEY']);
      expect(env.MULTILINE_KEY).toBe('line1\nline2');
    });

    it('环境里已有同名变量时不覆盖', () => {
      writeCredential('EXISTING_KEY', 'from-credential-dir');

      const env: Record<string, string | undefined> = {
        [CREDENTIALS_DIRECTORY_ENV_VAR]: dir,
        EXISTING_KEY: 'from-explicit-env',
      };
      const logger = jest.fn();

      const result = importCredentialDirectory({ env, logger });

      expect(result.imported).toEqual([]);
      expect(result.skipped).toEqual([{ name: 'EXISTING_KEY', reason: 'already-set' }]);
      expect(env.EXISTING_KEY).toBe('from-explicit-env');
      expect(logger.mock.calls[0][0]).toContain('显式环境优先，不覆盖');
      expect(logger.mock.calls[0][0]).not.toContain('from-credential-dir');
    });

    it('非法环境变量名（bad-name / 1abc）被跳过并告警', () => {
      writeCredential('bad-name', 'whatever');
      writeCredential('1abc', 'whatever');

      const env: Record<string, string | undefined> = {
        [CREDENTIALS_DIRECTORY_ENV_VAR]: dir,
      };
      const logger = jest.fn();

      const result = importCredentialDirectory({ env, logger });

      expect(result.imported).toEqual([]);
      expect(result.skipped).toEqual([
        { name: '1abc', reason: 'invalid-name' },
        { name: 'bad-name', reason: 'invalid-name' },
      ]);
      expect(env['bad-name']).toBeUndefined();
      expect(env['1abc']).toBeUndefined();
      expect(logger).toHaveBeenCalledTimes(2);
      for (const call of logger.mock.calls) {
        expect(call[0]).toContain('不是合法环境变量名');
        expect(call[0]).not.toContain('whatever');
      }
    });

    it('子目录不是普通文件，被跳过', () => {
      fs.mkdirSync(path.join(dir, 'SUB_DIR'));

      const env: Record<string, string | undefined> = {
        [CREDENTIALS_DIRECTORY_ENV_VAR]: dir,
      };
      const logger = jest.fn();

      const result = importCredentialDirectory({ env, logger });

      expect(result.imported).toEqual([]);
      expect(result.skipped).toEqual([{ name: 'SUB_DIR', reason: 'not-regular-file' }]);
      expect(logger.mock.calls[0][0]).toContain('不是普通文件');
    });

    it('符号链接不被跟随（当作非普通文件跳过）', () => {
      writeCredential('TARGET_KEY', 'target-value');
      fs.symlinkSync(path.join(dir, 'TARGET_KEY'), path.join(dir, 'LINK_KEY'));

      const env: Record<string, string | undefined> = {
        [CREDENTIALS_DIRECTORY_ENV_VAR]: dir,
      };
      const logger = jest.fn();

      const result = importCredentialDirectory({ env, logger });

      expect(result.imported).toEqual(['TARGET_KEY']);
      expect(result.skipped).toEqual([{ name: 'LINK_KEY', reason: 'not-regular-file' }]);
      expect(env.LINK_KEY).toBeUndefined();
      // 字典序：LINK_KEY < TARGET_KEY ⇒ 链接的告警在前。
      expect(logger.mock.calls[0][0]).toContain('不是普通文件');
      expect(logger.mock.calls[1][0]).toBe('[credentials] 已导入凭据「TARGET_KEY」');
    });

    it('空文件被跳过', () => {
      writeCredential('EMPTY_KEY', '');

      const env: Record<string, string | undefined> = {
        [CREDENTIALS_DIRECTORY_ENV_VAR]: dir,
      };
      const logger = jest.fn();

      const result = importCredentialDirectory({ env, logger });

      expect(result.imported).toEqual([]);
      expect(result.skipped).toEqual([{ name: 'EMPTY_KEY', reason: 'empty' }]);
      expect(env.EMPTY_KEY).toBeUndefined();
      expect(logger.mock.calls[0][0]).toContain('内容为空');
    });

    it('只有一个换行的文件，去掉换行后为空 ⇒ 跳过', () => {
      writeCredential('NEWLINE_ONLY_KEY', '\n');

      const env: Record<string, string | undefined> = {
        [CREDENTIALS_DIRECTORY_ENV_VAR]: dir,
      };

      const result = importCredentialDirectory({ env });

      expect(result.imported).toEqual([]);
      expect(result.skipped).toEqual([{ name: 'NEWLINE_ONLY_KEY', reason: 'empty' }]);
      expect(env.NEWLINE_ONLY_KEY).toBeUndefined();
    });
  });

  describe('规则 4：日志不含值', () => {
    it('哨兵值不出现在任何一行日志里', () => {
      writeCredential('SENTINEL_KEY', SENTINEL);
      writeCredential('SECOND_KEY', `prefix-${SENTINEL}-suffix`);
      writeCredential('EMPTY_KEY', '');
      writeCredential('bad-name', SENTINEL);
      fs.mkdirSync(path.join(dir, 'SUB_DIR'));

      const env: Record<string, string | undefined> = {
        [CREDENTIALS_DIRECTORY_ENV_VAR]: dir,
      };
      const logger = jest.fn();

      importCredentialDirectory({ env, logger });

      expect(logger).toHaveBeenCalled();
      for (const call of logger.mock.calls) {
        expect(call[0]).not.toContain(SENTINEL);
      }
    });
  });

  describe('出口与常量', () => {
    it('凭据名正则只认合法环境变量名', () => {
      expect(CREDENTIAL_ENV_NAME_PATTERN.test('API_KEY')).toBe(true);
      expect(CREDENTIAL_ENV_NAME_PATTERN.test('_private1')).toBe(true);
      expect(CREDENTIAL_ENV_NAME_PATTERN.test('bad-name')).toBe(false);
      expect(CREDENTIAL_ENV_NAME_PATTERN.test('1abc')).toBe(false);
      expect(CREDENTIAL_ENV_NAME_PATTERN.test('')).toBe(false);
    });

    it('经 service 出口能拿到生产入口 importSystemdCredentials，且它是函数', async () => {
      const serviceExports = await import('../index');
      expect(typeof serviceExports.importSystemdCredentials).toBe('function');
    });
  });
});
