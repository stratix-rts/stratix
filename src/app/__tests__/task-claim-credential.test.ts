/**
 * 文件职责：任务作用域凭据（SAC A3）的单测 —— 签发 / 校验 / 吊销、只存哈希、坏文件降级为空、
 *   epoch 换代吊销、上限与裁剪、原子落盘。
 * 输入：临时数据目录里的**真实落盘** + 可拨动的时钟（少数几条用内存登记表或抛错的读口）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 用内存桩替代落盘来验「只存哈希」「坏文件降级为空」—— 这两条验的就是真文件；
 *   2. 只测"不抛" —— 每一类拒绝都要断言具体 reason（中央 scope guard 据此写文案）。
 */

import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  compactTaskClaimCredentials,
  createMemoryTaskClaimCredentialStore,
  createNodeTaskClaimCredentialService,
  createNodeTaskClaimCredentialStore,
  createTaskClaimCredentialService,
  hashTaskScopeToken,
  parseTaskClaimCredentialFile,
  parseTaskScopeToken,
  serializeTaskClaimCredentialFile,
  TASK_CLAIM_CREDENTIALS_FILENAME,
  TASK_CLAIM_CREDENTIAL_DEAD_RETENTION_MS,
  TASK_CLAIM_CREDENTIAL_MAX_DEAD,
  TASK_CLAIM_CREDENTIAL_MAX_LIVE,
  TASK_CLAIM_CREDENTIAL_MAX_TTL_MS,
  type TaskClaimCredentialRecord,
  type TaskClaimCredentialService,
  type TaskClaimCredentialStore,
} from '../services/task-claim-credential';

/** 固定起点：2026-12-09T09:00:00Z。 */
const T0 = Date.UTC(2026, 11, 9, 9, 0, 0);
/** 缺省有效期 15 分钟（与租约同口径）。 */
const TTL = 15 * 60 * 1000;
const TASK = 'task_1796805208378_4';
const OTHER_TASK = 'task_1796805208378_9';
const WORKER = 'openclaw:glm-worker';

const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-task-claim-credential-'));
  temps.push(dir);
  return dir;
}

interface Harness {
  readonly dataDir: string;
  readonly file: string;
  readonly logs: string[];
  readonly clock: { now: number };
  readonly service: TaskClaimCredentialService;
  /** 同一数据目录上再起一个服务实例（模拟进程重建 / 另一个宿主对象）。 */
  rebuild(): TaskClaimCredentialService;
}

function harness(): Harness {
  const dataDir = tempDir();
  const file = path.join(dataDir, TASK_CLAIM_CREDENTIALS_FILENAME);
  const logs: string[] = [];
  const clock = { now: T0 };
  const build = (): TaskClaimCredentialService =>
    createNodeTaskClaimCredentialService({ dataDir, now: () => clock.now, logger: (line) => logs.push(line) });
  return { dataDir, file, logs, clock, service: build(), rebuild: build };
}

function readRecords(file: string): TaskClaimCredentialRecord[] {
  return (JSON.parse(fs.readFileSync(file, 'utf8')) as { credentials: TaskClaimCredentialRecord[] }).credentials;
}

function secretOf(token: string): string {
  return token.slice(token.indexOf('.') + 1);
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** 形状合法的凭据记录（上限 / 裁剪用例的夹具）。 */
function record(index: number, overrides: Partial<TaskClaimCredentialRecord> = {}): TaskClaimCredentialRecord {
  const id = index.toString(16).padStart(8, '0').repeat(2);
  return {
    id,
    taskId: `task_${index}`,
    workerId: WORKER,
    characterId: null,
    epoch: 1,
    tokenHash: sha256(id),
    issuedAt: T0 - 1000,
    expiresAt: T0 + 100_000,
    revokedAt: null,
    ...overrides,
  };
}

describe('任务作用域凭据 · 签发', () => {
  it('令牌形如 st_<id>.<secret>；返回值带齐全的签发事实', () => {
    const h = harness();
    const issued = h.service.issueTaskClaimCredential({
      taskId: TASK, workerId: WORKER, characterId: 'ch_kimi', epoch: 3, ttlMs: TTL,
    });

    expect(issued.token).toMatch(/^st_[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{43}$/);
    expect(parseTaskScopeToken(issued.token)).toEqual({ id: issued.credentialId });
    expect(issued.token.startsWith(`st_${issued.credentialId}.`)).toBe(true);
    expect(issued).toMatchObject({
      taskId: TASK,
      workerId: WORKER,
      characterId: 'ch_kimi',
      epoch: 3,
      issuedAt: T0,
      expiresAt: T0 + TTL,
    });
  });

  it('每次签发的令牌都不同（id 与 secret 都是随机数）', () => {
    const service = createTaskClaimCredentialService({
      store: createMemoryTaskClaimCredentialStore(),
      now: () => T0,
    });
    const input = { taskId: TASK, workerId: WORKER, epoch: 1, ttlMs: TTL };
    const first = service.issueTaskClaimCredential(input);
    const second = service.issueTaskClaimCredential(input);
    expect(first.token).not.toBe(second.token);
    expect(first.credentialId).not.toBe(second.credentialId);
  });

  it('入参不合法一律拒绝签发（标识形状 / epoch / ttlMs）', () => {
    const service = createTaskClaimCredentialService({
      store: createMemoryTaskClaimCredentialStore(),
      now: () => T0,
    });
    const base = { taskId: TASK, workerId: WORKER, epoch: 1, ttlMs: TTL };
    const issue = (patch: Record<string, unknown>): void => {
      service.issueTaskClaimCredential({ ...base, ...patch } as typeof base);
    };

    for (const badTaskId of ['', '  ', ' task_1', 'task_1\n', 'x'.repeat(201), 42]) {
      expect(() => issue({ taskId: badTaskId })).toThrow(/taskId/);
    }
    expect(() => issue({ workerId: '' })).toThrow(/workerId/);
    expect(() => issue({ characterId: 'ch\t' })).toThrow(/characterId/);
    expect(() => issue({ epoch: -1 })).toThrow(/epoch/);
    expect(() => issue({ epoch: 1.5 })).toThrow(/epoch/);
    expect(() => issue({ ttlMs: 0 })).toThrow(/ttlMs/);
    expect(() => issue({ ttlMs: -1000 })).toThrow(/ttlMs/);
    expect(() => issue({ ttlMs: 1.5 })).toThrow(/ttlMs/);
    expect(() => issue({ ttlMs: TASK_CLAIM_CREDENTIAL_MAX_TTL_MS + 1 })).toThrow(/ttlMs/);
    // 恰到上限是允许的。
    expect(() => issue({ ttlMs: TASK_CLAIM_CREDENTIAL_MAX_TTL_MS })).not.toThrow();
    // characterId 不传 / 传 null = 没有角色（pull 任务在认领时才写入）。
    expect(service.issueTaskClaimCredential({ ...base, characterId: null }).characterId).toBeNull();
    expect(service.issueTaskClaimCredential(base).characterId).toBeNull();
  });
});

describe('任务作用域凭据 · 凭据只返回一次，落盘只存哈希', () => {
  it('登记表落在 <dataDir>/task-claim-credentials.json，里面没有明文 secret，只有 sha256(token)', () => {
    const h = harness();
    const issued = h.service.issueTaskClaimCredential({
      taskId: TASK, workerId: WORKER, characterId: 'ch_kimi', epoch: 2, ttlMs: TTL,
    });

    expect(path.basename(h.file)).toBe(TASK_CLAIM_CREDENTIALS_FILENAME);
    const text = fs.readFileSync(h.file, 'utf8');
    expect(text).not.toContain(secretOf(issued.token));
    expect(text).not.toContain(issued.token);

    const file = JSON.parse(text) as { version: unknown; credentials: TaskClaimCredentialRecord[] };
    expect(file.version).toBe(1);
    expect(file.credentials).toHaveLength(1);
    expect(file.credentials[0]).toEqual({
      id: issued.credentialId,
      taskId: TASK,
      workerId: WORKER,
      characterId: 'ch_kimi',
      epoch: 2,
      tokenHash: sha256(issued.token),
      issuedAt: T0,
      expiresAt: T0 + TTL,
      revokedAt: null,
    });
    // 记录里没有任何「令牌」字段 —— 存的是哈希，从登记表反推不出令牌。
    expect(Object.keys(file.credentials[0]).filter((key) => /token/i.test(key))).toEqual(['tokenHash']);
    expect(hashTaskScopeToken(issued.token)).toBe(file.credentials[0].tokenHash);
  });

  it('没有任何口子能把令牌再取出来：校验 / 吊销的返回值里都没有明文', () => {
    const h = harness();
    const issued = h.service.issueTaskClaimCredential({ taskId: TASK, workerId: WORKER, epoch: 1, ttlMs: TTL });
    const secret = secretOf(issued.token);

    // 端口只有这四个方法（没有 get / list / peek 一类能读回令牌的口；续期口回的是条数）。
    expect(Object.keys(h.service).sort()).toEqual([
      'extendTaskClaimCredential',
      'issueTaskClaimCredential',
      'revokeTaskClaimCredential',
      'verifyTaskClaimCredential',
    ]);
    expect(JSON.stringify(h.service.extendTaskClaimCredential({ taskId: TASK, epoch: 1, ttlMs: TTL }))).not.toContain(secret);
    const verified = h.service.verifyTaskClaimCredential(issued.token);
    expect(verified.ok).toBe(true);
    expect(JSON.stringify(verified)).not.toContain(secret);
    expect(JSON.stringify(verified)).not.toContain(issued.token);
    expect(JSON.stringify(h.service.revokeTaskClaimCredential(TASK))).not.toContain(secret);

    // 整个数据目录里只有登记表一个文件（没有临时文件、没有别的副本），且其中没有明文。
    expect(fs.readdirSync(h.dataDir)).toEqual([TASK_CLAIM_CREDENTIALS_FILENAME]);
    expect(fs.readFileSync(h.file, 'utf8')).not.toContain(secret);
  });

  it('原子替换：写临时文件再 rename，目录里不留残骸；文件权限 0600', () => {
    const h = harness();
    h.service.issueTaskClaimCredential({ taskId: TASK, workerId: WORKER, epoch: 1, ttlMs: TTL });
    h.service.issueTaskClaimCredential({ taskId: OTHER_TASK, workerId: WORKER, epoch: 1, ttlMs: TTL });
    h.service.revokeTaskClaimCredential(TASK);

    expect(fs.readdirSync(h.dataDir)).toEqual([TASK_CLAIM_CREDENTIALS_FILENAME]);
    expect(fs.statSync(h.file).mode & 0o777).toBe(0o600);
  });
});

describe('任务作用域凭据 · 校验', () => {
  it('校验通过 ⇒ 回作用域（taskId / workerId / characterId / epoch / credentialId / expiresAt）', () => {
    const h = harness();
    const issued = h.service.issueTaskClaimCredential({
      taskId: TASK, workerId: WORKER, characterId: 'ch_kimi', epoch: 7, ttlMs: TTL,
    });

    expect(h.service.verifyTaskClaimCredential(issued.token)).toEqual({
      ok: true,
      scope: {
        taskId: TASK,
        workerId: WORKER,
        characterId: 'ch_kimi',
        epoch: 7,
        credentialId: issued.credentialId,
        expiresAt: T0 + TTL,
      },
    });
    // 过期前最后一毫秒仍有效。
    h.clock.now = T0 + TTL - 1;
    expect(h.service.verifyTaskClaimCredential(issued.token).ok).toBe(true);
  });

  it('过期即无效：到 expiresAt 那一毫秒起判 expired，文案带任务与过期时刻', () => {
    const h = harness();
    const issued = h.service.issueTaskClaimCredential({ taskId: TASK, workerId: WORKER, epoch: 1, ttlMs: TTL });

    h.clock.now = T0 + TTL;
    const verification = h.service.verifyTaskClaimCredential(issued.token);
    expect(verification).toMatchObject({ ok: false, reason: 'expired' });
    if (verification.ok) throw new Error('过期令牌不该校验通过');
    expect(verification.message).toContain('已过期');
    expect(verification.message).toContain(TASK);
    expect(verification.message).toContain(new Date(T0 + TTL).toISOString());
  });

  it('吊销即无效：revoke 回吊销条数，之后判 revoked；重复吊销回 0 且不写盘', () => {
    const h = harness();
    const first = h.service.issueTaskClaimCredential({ taskId: TASK, workerId: WORKER, epoch: 1, ttlMs: TTL });
    const second = h.service.issueTaskClaimCredential({ taskId: TASK, workerId: WORKER, epoch: 1, ttlMs: TTL });
    const bystander = h.service.issueTaskClaimCredential({
      taskId: OTHER_TASK, workerId: WORKER, epoch: 1, ttlMs: TTL,
    });

    h.clock.now = T0 + 1000;
    expect(h.service.revokeTaskClaimCredential(TASK)).toBe(2);
    for (const token of [first.token, second.token]) {
      const verification = h.service.verifyTaskClaimCredential(token);
      expect(verification).toMatchObject({ ok: false, reason: 'revoked' });
      if (!verification.ok) expect(verification.message).toContain('已吊销');
    }
    // 别的任务的令牌不受影响。
    expect(h.service.verifyTaskClaimCredential(bystander.token).ok).toBe(true);
    expect(readRecords(h.file).find((item) => item.id === first.credentialId)?.revokedAt).toBe(T0 + 1000);

    // 幂等：没有在期的可吊销 ⇒ 回 0、文件一个字节不变。
    const before = fs.readFileSync(h.file, 'utf8');
    h.clock.now = T0 + 2000;
    expect(h.service.revokeTaskClaimCredential(TASK)).toBe(0);
    expect(h.service.revokeTaskClaimCredential('task_never_issued')).toBe(0);
    expect(fs.readFileSync(h.file, 'utf8')).toBe(before);
    expect(() => h.service.revokeTaskClaimCredential('')).toThrow(/taskId/);
  });

  it('没签发过 / secret 改了一位 / id 不存在 ⇒ 都是 unknown，且说法完全相同（不透露哪个 id 签发过）', () => {
    const h = harness();
    const issued = h.service.issueTaskClaimCredential({ taskId: TASK, workerId: WORKER, epoch: 1, ttlMs: TTL });
    const secret = secretOf(issued.token);
    const forged = `st_${issued.credentialId}.${secret.slice(0, -1)}${secret.endsWith('A') ? 'B' : 'A'}`;
    const stranger = `st_${'Z'.repeat(16)}.${'y'.repeat(43)}`;

    const messages = new Set<string>();
    for (const token of [forged, stranger]) {
      const verification = h.service.verifyTaskClaimCredential(token);
      expect(verification).toMatchObject({ ok: false, reason: 'unknown' });
      if (!verification.ok) messages.add(verification.message);
    }
    expect(messages.size).toBe(1);
    // 真令牌不受伪造尝试影响。
    expect(h.service.verifyTaskClaimCredential(issued.token).ok).toBe(true);
  });

  it('形状不对 ⇒ malformed（不是 st_<id>.<secret> 的一律不认）', () => {
    const h = harness();
    const malformed = [
      '',
      'st_',
      'st_abc',
      'st_abcdefghijklmnop',
      'st_abcdefghijklmnop.secret-is-way-too-short',
      `st_${'a'.repeat(16)}.${'b'.repeat(43)}.extra`,
      'Bearer st_x',
      'st_.',
      ' ST_abcdefghijklmnop.ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijk',
      `st_${'a'.repeat(16)}.${'b'.repeat(43)} `,
    ];
    for (const token of malformed) {
      expect(h.service.verifyTaskClaimCredential(token)).toMatchObject({ ok: false, reason: 'malformed' });
    }
    // 纯函数口径一致。
    expect(parseTaskScopeToken('st_abcdefghijklmnop.ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijk')).toEqual({
      id: 'abcdefghijklmnop',
    });
    for (const token of malformed) expect(parseTaskScopeToken(token)).toBeNull();
  });
});

describe('任务作用域凭据 · 落盘生效', () => {
  it('进程重建后令牌仍有效；吊销同样落盘', () => {
    const h = harness();
    const issued = h.service.issueTaskClaimCredential({ taskId: TASK, workerId: WORKER, epoch: 4, ttlMs: TTL });

    const reborn = h.rebuild();
    expect(reborn.verifyTaskClaimCredential(issued.token)).toMatchObject({
      ok: true,
      scope: { taskId: TASK, workerId: WORKER, epoch: 4 },
    });

    expect(reborn.revokeTaskClaimCredential(TASK)).toBe(1);
    expect(h.rebuild().verifyTaskClaimCredential(issued.token)).toMatchObject({ ok: false, reason: 'revoked' });
  });

  it('同一数据目录上的两个服务实例看到同一份登记表（A 签发，B 立刻认；B 吊销，A 立刻不认）', () => {
    const h = harness();
    const other = h.rebuild();
    const issued = h.service.issueTaskClaimCredential({ taskId: TASK, workerId: WORKER, epoch: 1, ttlMs: TTL });
    expect(other.verifyTaskClaimCredential(issued.token).ok).toBe(true);
    expect(other.revokeTaskClaimCredential(TASK)).toBe(1);
    expect(h.service.verifyTaskClaimCredential(issued.token)).toMatchObject({ ok: false, reason: 'revoked' });
  });
});

describe('任务作用域凭据 · epoch 换代', () => {
  it('给同一任务签发新 epoch 的令牌时，旧 epoch 的在期令牌一并吊销；同 epoch 的与别的任务的不动', () => {
    const h = harness();
    const input = { taskId: TASK, workerId: WORKER, ttlMs: TTL };
    const oldA = h.service.issueTaskClaimCredential({ ...input, epoch: 1 });
    const oldB = h.service.issueTaskClaimCredential({ ...input, epoch: 1 });
    const sameEpochLater = h.service.issueTaskClaimCredential({ ...input, epoch: 2 });
    const bystander = h.service.issueTaskClaimCredential({ ...input, taskId: OTHER_TASK, epoch: 1 });

    h.clock.now = T0 + 500;
    const fresh = h.service.issueTaskClaimCredential({ ...input, epoch: 3 });

    for (const token of [oldA.token, oldB.token, sameEpochLater.token]) {
      const verification = h.service.verifyTaskClaimCredential(token);
      expect(verification).toMatchObject({ ok: false, reason: 'revoked' });
    }
    expect(h.service.verifyTaskClaimCredential(fresh.token)).toMatchObject({ ok: true, scope: { epoch: 3 } });
    expect(h.service.verifyTaskClaimCredential(bystander.token).ok).toBe(true);
    // 吊销时刻 = 挤掉它的那枚新 epoch 令牌的签发时刻：epoch 1 的两枚在 epoch 2 签发时（T0）就没了，
    // epoch 2 那枚在 epoch 3 签发时（T0 + 500）才没。
    const byId = new Map(readRecords(h.file).map((item) => [item.id, item]));
    expect(byId.get(oldA.credentialId)?.revokedAt).toBe(T0);
    expect(byId.get(oldB.credentialId)?.revokedAt).toBe(T0);
    expect(byId.get(sameEpochLater.credentialId)?.revokedAt).toBe(T0 + 500);
    expect(byId.get(bystander.credentialId)?.revokedAt).toBeNull();
    expect(byId.get(fresh.credentialId)?.revokedAt).toBeNull();
  });
});

describe('任务作用域凭据 · 续期（SAC FIX2 · F-02：令牌与租约同寿）', () => {
  it('续期 ⇒ 同一枚令牌（明文不变）的 expiresAt 推到 now + ttlMs；落盘生效（进程重建后仍认新的期限）', () => {
    const h = harness();
    const issued = h.service.issueTaskClaimCredential({ taskId: TASK, workerId: WORKER, epoch: 1, ttlMs: TTL });
    h.clock.now = T0 + 10 * 60_000;

    expect(h.service.extendTaskClaimCredential({ taskId: TASK, epoch: 1, ttlMs: 20 * 60_000 })).toBe(1);
    const expected = T0 + 10 * 60_000 + 20 * 60_000;
    expect(h.service.verifyTaskClaimCredential(issued.token)).toMatchObject({ ok: true, scope: { expiresAt: expected } });
    expect(readRecords(h.file)[0].expiresAt).toBe(expected);
    expect(h.rebuild().verifyTaskClaimCredential(issued.token)).toMatchObject({ ok: true, scope: { expiresAt: expected } });
    // 登记表里仍然只有一条、只有哈希：续期不新签、不落明文。
    expect(readRecords(h.file)).toHaveLength(1);
    expect(fs.readFileSync(h.file, 'utf8')).not.toContain(secretOf(issued.token));
  });

  it('只延不缩：要续到的期限不晚于现有的 ⇒ 回 0 且不写盘', () => {
    const h = harness();
    h.service.issueTaskClaimCredential({ taskId: TASK, workerId: WORKER, epoch: 1, ttlMs: 60 * 60_000 });
    const before = fs.readFileSync(h.file, 'utf8');
    h.clock.now = T0 + 1_000;

    expect(h.service.extendTaskClaimCredential({ taskId: TASK, epoch: 1, ttlMs: 60 * 60_000 })).toBe(1); // 1 小时 + 1 秒：更晚，续
    const extended = fs.readFileSync(h.file, 'utf8');
    expect(extended).not.toBe(before);
    expect(h.service.extendTaskClaimCredential({ taskId: TASK, epoch: 1, ttlMs: 60 * 60_000 - 1 })).toBe(0); // 更早，不动
    expect(fs.readFileSync(h.file, 'utf8')).toBe(extended);
    expect(h.service.extendTaskClaimCredential({ taskId: TASK, epoch: 1, ttlMs: 60 * 60_000 })).toBe(0); // 一样晚，不动
  });

  it('没有可续的在期令牌 ⇒ 回 0：没签发过 / 已过期 / 已吊销 / epoch 不符 / 别的任务的令牌', () => {
    const h = harness();
    const expired = h.service.issueTaskClaimCredential({ taskId: TASK, workerId: WORKER, epoch: 1, ttlMs: 1_000 });
    const otherEpoch = h.service.issueTaskClaimCredential({ taskId: OTHER_TASK, workerId: WORKER, epoch: 1, ttlMs: TTL });
    h.clock.now = T0 + 2_000;

    expect(h.service.extendTaskClaimCredential({ taskId: 'task_never_issued', epoch: 1, ttlMs: TTL })).toBe(0);
    expect(h.service.extendTaskClaimCredential({ taskId: TASK, epoch: 1, ttlMs: TTL })).toBe(0); // 已过期的不续（续租也续不上过期的租约）
    expect(h.service.extendTaskClaimCredential({ taskId: OTHER_TASK, epoch: 2, ttlMs: TTL })).toBe(0); // epoch 不符
    expect(h.service.verifyTaskClaimCredential(expired.token)).toMatchObject({ ok: false, reason: 'expired' });
    expect(h.service.verifyTaskClaimCredential(otherEpoch.token)).toMatchObject({ ok: true, scope: { expiresAt: T0 + TTL } });

    h.service.revokeTaskClaimCredential(OTHER_TASK);
    expect(h.service.extendTaskClaimCredential({ taskId: OTHER_TASK, epoch: 1, ttlMs: TTL })).toBe(0); // 已吊销的不复活
    expect(h.service.verifyTaskClaimCredential(otherEpoch.token)).toMatchObject({ ok: false, reason: 'revoked' });
  });

  it('同一任务、同一 epoch 有多枚在期令牌 ⇒ 一并续，回条数', () => {
    const service = createTaskClaimCredentialService({ store: createMemoryTaskClaimCredentialStore(), now: () => T0 });
    const first = service.issueTaskClaimCredential({ taskId: TASK, workerId: WORKER, epoch: 1, ttlMs: TTL });
    const second = service.issueTaskClaimCredential({ taskId: TASK, workerId: WORKER, epoch: 1, ttlMs: TTL });

    expect(service.extendTaskClaimCredential({ taskId: TASK, epoch: 1, ttlMs: 2 * TTL })).toBe(2);
    expect(service.verifyTaskClaimCredential(first.token)).toMatchObject({ ok: true, scope: { expiresAt: T0 + 2 * TTL } });
    expect(service.verifyTaskClaimCredential(second.token)).toMatchObject({ ok: true, scope: { expiresAt: T0 + 2 * TTL } });
  });

  it('入参不合法一律拒绝（标识形状 / epoch / ttlMs / 超上限）；登记表读不出来 ⇒ 原样抛，不写盘', () => {
    const h = harness();
    h.service.issueTaskClaimCredential({ taskId: TASK, workerId: WORKER, epoch: 1, ttlMs: TTL });
    expect(() => h.service.extendTaskClaimCredential({ taskId: '', epoch: 1, ttlMs: TTL })).toThrow(/taskId/);
    expect(() => h.service.extendTaskClaimCredential({ taskId: TASK, epoch: -1, ttlMs: TTL })).toThrow(/epoch/);
    expect(() => h.service.extendTaskClaimCredential({ taskId: TASK, epoch: 1, ttlMs: 0 })).toThrow(/ttlMs/);
    expect(() => h.service.extendTaskClaimCredential({ taskId: TASK, epoch: 1, ttlMs: TASK_CLAIM_CREDENTIAL_MAX_TTL_MS + 1 })).toThrow(
      /不能超过/
    );

    const broken = createTaskClaimCredentialService({
      store: { load: () => { throw new Error('disk on fire'); }, save: () => { throw new Error('不该写盘'); } },
      now: () => T0,
    });
    expect(() => broken.extendTaskClaimCredential({ taskId: TASK, epoch: 1, ttlMs: TTL })).toThrow(/disk on fire/);
  });
});

describe('任务作用域凭据 · 坏文件降级为空', () => {
  const badFiles: Array<{ readonly label: string; readonly text: string; readonly reason: RegExp }> = [
    { label: '不是 JSON', text: 'not json at all', reason: /合法 JSON/ },
    { label: '空文件', text: '', reason: /合法 JSON/ },
    { label: '顶层是数组', text: '[]', reason: /顶层形状/ },
    { label: '版本不对', text: '{"version":2,"credentials":[]}', reason: /顶层形状/ },
    { label: 'credentials 不是数组', text: '{"version":1,"credentials":{}}', reason: /顶层形状/ },
    {
      label: '记录缺字段',
      text: '{"version":1,"credentials":[{"id":"abcdefghijklmnop"}]}',
      reason: /凭据记录/,
    },
    {
      label: '记录的哈希不是 sha256',
      text: JSON.stringify({
        version: 1,
        credentials: [{ ...record(1), tokenHash: 'zz' }],
      }),
      reason: /凭据记录/,
    },
    {
      label: '记录的过期时刻不是整数',
      text: JSON.stringify({ version: 1, credentials: [{ ...record(1), expiresAt: 'soon' }] }),
      reason: /凭据记录/,
    },
    {
      label: '记录的 id 不是字符串',
      text: JSON.stringify({ version: 1, credentials: [{ ...record(1), id: undefined }] }),
      reason: /凭据记录/,
    },
    {
      label: '两条记录同一个 id',
      text: serializeTaskClaimCredentialFile([record(7), record(7)]),
      reason: /重复/,
    },
    // 半份可读也不留：坏了一条就整份不认。
    {
      label: '好记录里混了一条坏的',
      text: JSON.stringify({ version: 1, credentials: [record(1), { id: 'abcdefghijklmnop' }] }),
      reason: /凭据记录/,
    },
  ];

  it.each(badFiles)('「$label」⇒ 读成空登记表并留痕（$reason）', ({ text, reason }) => {
    const dataDir = tempDir();
    fs.writeFileSync(path.join(dataDir, TASK_CLAIM_CREDENTIALS_FILENAME), text);
    const logs: string[] = [];

    const store = createNodeTaskClaimCredentialStore({ dataDir, logger: (line) => logs.push(line) });
    expect(store.load()).toEqual([]);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('按空处理');
    expect(logs[0]).toMatch(reason);
    // 纯函数口径一致。
    expect(parseTaskClaimCredentialFile(text)).toMatchObject({ degraded: true, records: [] });
  });

  it('登记表坏了 ⇒ 此前签发的令牌全部失效（不放行），日志留痕', () => {
    const h = harness();
    const issued = h.service.issueTaskClaimCredential({ taskId: TASK, workerId: WORKER, epoch: 1, ttlMs: TTL });
    expect(h.service.verifyTaskClaimCredential(issued.token).ok).toBe(true);

    fs.writeFileSync(h.file, '{"version":1,"credentials":[{"id":"abcdefghijklmnop"}]}');
    expect(h.logs).toHaveLength(0);
    const verification = h.rebuild().verifyTaskClaimCredential(issued.token);
    expect(verification).toMatchObject({ ok: false, reason: 'unknown' });
    expect(h.logs).toHaveLength(1);
    expect(h.logs[0]).toContain('凭据登记表坏了');
  });

  it('坏文件之后重新签发 ⇒ 登记表被写成一份合法的新文件，新令牌有效', () => {
    const h = harness();
    fs.writeFileSync(h.file, 'garbage');

    const issued = h.service.issueTaskClaimCredential({ taskId: TASK, workerId: WORKER, epoch: 1, ttlMs: TTL });
    expect(h.logs).toHaveLength(1);
    expect(h.service.verifyTaskClaimCredential(issued.token).ok).toBe(true);
    expect(readRecords(h.file)).toHaveLength(1);
    // 签发之后再读不再报坏（文件已经好了）。
    h.logs.length = 0;
    h.service.verifyTaskClaimCredential(issued.token);
    expect(h.logs).toHaveLength(0);
  });

  it('文件还不存在 = 空登记表（不是坏文件，不留痕）', () => {
    const dataDir = tempDir();
    const logs: string[] = [];
    expect(createNodeTaskClaimCredentialStore({ dataDir, logger: (line) => logs.push(line) }).load()).toEqual([]);
    expect(logs).toHaveLength(0);
    const service = createNodeTaskClaimCredentialService({ dataDir, now: () => T0 });
    expect(service.verifyTaskClaimCredential(`st_${'a'.repeat(16)}.${'b'.repeat(43)}`)).toMatchObject({
      ok: false,
      reason: 'unknown',
    });
  });
});

describe('任务作用域凭据 · 登记表读不出来（IO 错，不是内容坏）', () => {
  it('校验 ⇒ unverifiable（校验不了就不认）；签发 / 吊销 ⇒ 抛错，且不碰现场', () => {
    const dataDir = tempDir();
    // 登记表的位置被一个同名目录占住：读是 EISDIR，写也会失败 —— 现场必须原样留着。
    const blocker = path.join(dataDir, TASK_CLAIM_CREDENTIALS_FILENAME);
    fs.mkdirSync(blocker);
    const logs: string[] = [];
    const service = createTaskClaimCredentialService({
      store: createNodeTaskClaimCredentialStore({ dataDir, logger: (line) => logs.push(line) }),
      now: () => T0,
    });
    const shaped = `st_${'a'.repeat(16)}.${'b'.repeat(43)}`;
    expect(service.verifyTaskClaimCredential(shaped)).toMatchObject({ ok: false, reason: 'unverifiable' });
    expect(() => service.issueTaskClaimCredential({ taskId: TASK, workerId: WORKER, epoch: 1, ttlMs: TTL })).toThrow();
    expect(() => service.revokeTaskClaimCredential(TASK)).toThrow();
    expect(fs.statSync(blocker).isDirectory()).toBe(true);
    // IO 错不是「内容坏了」，不按降级留痕（它是抛给上层的异常）。
    expect(logs).toHaveLength(0);
  });

  it('读口抛错时同样收敛：verify 回 unverifiable（不抛），issue / revoke 原样抛', () => {
    const store: TaskClaimCredentialStore = {
      load: () => {
        throw new Error('disk on fire');
      },
      save: () => {
        throw new Error('disk on fire');
      },
    };
    const service = createTaskClaimCredentialService({ store, now: () => T0 });
    const verification = service.verifyTaskClaimCredential(`st_${'a'.repeat(16)}.${'b'.repeat(43)}`);
    expect(verification).toMatchObject({ ok: false, reason: 'unverifiable' });
    if (verification.ok) throw new Error('不该走到这里');
    expect(verification.message).toContain('读不出来');
    expect(() => service.issueTaskClaimCredential({ taskId: TASK, workerId: WORKER, epoch: 1, ttlMs: TTL })).toThrow(
      /disk on fire/,
    );
    expect(() => service.revokeTaskClaimCredential(TASK)).toThrow(/disk on fire/);
  });

  it('写盘失败 ⇒ 签发失败且不返回令牌（先持久化再返回）', () => {
    let saved: readonly TaskClaimCredentialRecord[] = [];
    const store: TaskClaimCredentialStore = {
      load: () => saved,
      save: (next) => {
        throw new Error('写盘失败');
      },
    };
    const service = createTaskClaimCredentialService({ store, now: () => T0 });
    expect(() => service.issueTaskClaimCredential({ taskId: TASK, workerId: WORKER, epoch: 1, ttlMs: TTL })).toThrow(
      /写盘失败/,
    );
    expect(saved).toEqual([]);
  });
});

describe('任务作用域凭据 · 上限与裁剪（登记表有界）', () => {
  it('在期凭据到了上限 ⇒ 拒绝签发（不悄悄挤掉别人的在期令牌）；上限之内照常', () => {
    const dataDir = tempDir();
    fs.writeFileSync(
      path.join(dataDir, TASK_CLAIM_CREDENTIALS_FILENAME),
      serializeTaskClaimCredentialFile(
        Array.from({ length: TASK_CLAIM_CREDENTIAL_MAX_LIVE }, (_, index) => record(index)),
      ),
    );
    const service = createNodeTaskClaimCredentialService({ dataDir, now: () => T0 });
    const input = { taskId: TASK, workerId: WORKER, epoch: 1, ttlMs: TTL };

    expect(() => service.issueTaskClaimCredential(input)).toThrow(/上限/);
    // 原有令牌一个都没被挤掉。
    expect(readRecords(path.join(dataDir, TASK_CLAIM_CREDENTIALS_FILENAME))).toHaveLength(TASK_CLAIM_CREDENTIAL_MAX_LIVE);

    // 时钟拨到它们全部过期（且过了保留期）之后：上限腾出来，旧记录被裁掉。
    const clock = { now: T0 };
    const later = createNodeTaskClaimCredentialService({ dataDir, now: () => clock.now });
    clock.now = T0 + 100_000 + TASK_CLAIM_CREDENTIAL_DEAD_RETENTION_MS;
    const issued = later.issueTaskClaimCredential(input);
    expect(later.verifyTaskClaimCredential(issued.token).ok).toBe(true);
    expect(readRecords(path.join(dataDir, TASK_CLAIM_CREDENTIALS_FILENAME))).toEqual([
      expect.objectContaining({ id: issued.credentialId }),
    ]);
  });

  it('裁剪：在期的全留；失效未过保留期的留着（用来区分「已过期 / 已吊销」与「没签发过」）；过了保留期的丢', () => {
    const dataDir = tempDir();
    const now = T0;
    const live = record(1);
    const expiredRecently = record(2, { expiresAt: now - 1000 });
    const revokedRecently = record(3, { revokedAt: now - 1000 });
    const expiredLongAgo = record(4, { expiresAt: now - TASK_CLAIM_CREDENTIAL_DEAD_RETENTION_MS });
    const revokedLongAgo = record(5, { revokedAt: now - TASK_CLAIM_CREDENTIAL_DEAD_RETENTION_MS });
    const file = path.join(dataDir, TASK_CLAIM_CREDENTIALS_FILENAME);
    fs.writeFileSync(
      file,
      serializeTaskClaimCredentialFile([live, expiredRecently, revokedRecently, expiredLongAgo, revokedLongAgo]),
    );

    const service = createNodeTaskClaimCredentialService({ dataDir, now: () => now });
    service.issueTaskClaimCredential({ taskId: TASK, workerId: WORKER, epoch: 1, ttlMs: TTL });

    const idsLeft = readRecords(file).map((item) => item.id);
    expect(idsLeft).toEqual(
      expect.arrayContaining([live.id, expiredRecently.id, revokedRecently.id]),
    );
    expect(idsLeft).not.toContain(expiredLongAgo.id);
    expect(idsLeft).not.toContain(revokedLongAgo.id);
    expect(idsLeft).toHaveLength(4);
  });

  it('失效记录最多留 MAX_DEAD 条，超出从最旧的丢起（纯函数）', () => {
    const now = T0;
    const dead = Array.from({ length: TASK_CLAIM_CREDENTIAL_MAX_DEAD + 5 }, (_, index) =>
      record(index, { expiresAt: now - (1000 - index) }),
    );
    const live = record(900);
    const kept = compactTaskClaimCredentials([...dead, live], now);

    expect(kept).toHaveLength(TASK_CLAIM_CREDENTIAL_MAX_DEAD + 1);
    // 在期的全留，且排在前面；其后是最新的大多 MAX_DEAD 条失效记录。
    expect(kept[0]).toBe(live);
    // 最旧的 5 条（expiresAt 最早）被丢掉。
    const keptIds = new Set(kept.map((item) => item.id));
    for (const dropped of dead.slice(0, 5)) expect(keptIds.has(dropped.id)).toBe(false);
    for (const retained of dead.slice(5)) expect(keptIds.has(retained.id)).toBe(true);
  });

  it('形状不对的记录在裁剪时被丢弃，不会被写回登记表', () => {
    const live = record(1);
    const kept = compactTaskClaimCredentials(
      [{ ...live, id: 'x'.repeat(300) }, live, { ...live, tokenHash: 'nope' }],
      T0,
    );
    expect(kept).toEqual([live]);
  });
});
