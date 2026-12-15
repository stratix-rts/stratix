import {
  detectSandboxAvailability,
  sandboxDegradationMessage,
} from '../sandbox-availability';

describe('沙箱可用性探测', () => {
  test('Linux + bwrap 可用 ⇒ 沙箱可用', () => {
    expect(detectSandboxAvailability({ platform: 'linux', probeBwrap: () => true })).toEqual({
      platform: 'linux',
      available: true,
      reason: null,
    });
  });

  test('Linux + bwrap 不可用 ⇒ 不可用并保留 fail-closed 原因', () => {
    const availability = detectSandboxAvailability({ platform: 'linux', probeBwrap: () => false });
    expect(availability.available).toBe(false);
    expect(availability.reason).toContain('bwrap');
  });

  test('darwin ⇒ 不探测 bwrap，交回可见降级说明', () => {
    const probe = jest.fn(() => true);
    const availability = detectSandboxAvailability({ platform: 'darwin', probeBwrap: probe });
    expect(availability.available).toBe(false);
    expect(probe).not.toHaveBeenCalled();
    expect(sandboxDegradationMessage(availability)).toContain('不包裹直接执行');
  });
});
