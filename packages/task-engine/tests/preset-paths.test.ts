import {
  excludePresetPaths,
  normalizeTaskDeliveryContract,
  matchesPresetPath,
} from '@stratix-rts/task-engine';

describe('presetPaths 契约归一（@since task_1798177939438_15）', () => {
  it('归一保留 presetPaths 键（去尾斜杠），且与既有全形状断言同形', () => {
    expect(normalizeTaskDeliveryContract({
      allowedPaths: [' .kling-home/ '],
      forbiddenPaths: [],
      verificationCommands: ['npm test'],
      presetPaths: ['.kling-home/'],
    })).toEqual({
      allowedPaths: ['.kling-home'],
      forbiddenPaths: [],
      verificationCommands: ['npm test'],
      presetPaths: ['.kling-home'],
    });
  });

  it('未登记 presetPaths ⇒ 归一产物不出键（形状逐字节不变）', () => {
    const contract = normalizeTaskDeliveryContract({
      allowedPaths: ['src/app'],
      forbiddenPaths: [],
      verificationCommands: ['npm test'],
    });
    expect('presetPaths' in contract).toBe(false);
  });
});

describe('matchesPresetPath（目录前缀语义，与写范围同一把尺）', () => {
  const presets = ['.kling-home'];

  it('精确相等命中', () => {
    expect(matchesPresetPath('.kling-home', presets)).toBe(true);
  });

  it('目录内文件与深层子路径命中', () => {
    expect(matchesPresetPath('.kling-home/token.json', presets)).toBe(true);
    expect(matchesPresetPath('.kling-home/sub/deep/creds', presets)).toBe(true);
  });

  it('段前缀不误伤同名兄弟路径（.kling-home2 / .kling-home-backup）', () => {
    expect(matchesPresetPath('.kling-home2/token.json', presets)).toBe(false);
    expect(matchesPresetPath('.kling-home-backup', presets)).toBe(false);
  });

  it('预置目录之外的文件不命中', () => {
    expect(matchesPresetPath('src/app/index.ts', presets)).toBe(false);
  });
});

describe('excludePresetPaths（两层闸门共用的剔除件）', () => {
  it('未登记（undefined / 空数组）⇒ 原样返回、零排除（零回归腿）', () => {
    const files = ['.kling-home/token.json', 'src/app/index.ts'];
    expect(excludePresetPaths(files, undefined)).toEqual({ files, excluded: [] });
    expect(excludePresetPaths(files, [])).toEqual({ files, excluded: [] });
  });

  it('命中条目剔除并留痕，保留顺序不变', () => {
    const files = ['src/a.ts', '.kling-home/token.json', '.kling-home/sub/creds', 'src/b.ts'];
    expect(excludePresetPaths(files, ['.kling-home'])).toEqual({
      files: ['src/a.ts', 'src/b.ts'],
      excluded: ['.kling-home/token.json', '.kling-home/sub/creds'],
    });
  });

  it('多预置目录并存时逐条命中', () => {
    const files = ['.kling-home/t', '.cache-run/x', 'src/a.ts'];
    expect(excludePresetPaths(files, ['.kling-home', '.cache-run'])).toEqual({
      files: ['src/a.ts'],
      excluded: ['.kling-home/t', '.cache-run/x'],
    });
  });

  it('零命中 ⇒ files 原样、excluded 空（审计空则不写键）', () => {
    const files = ['src/a.ts', 'src/b.ts'];
    expect(excludePresetPaths(files, ['.kling-home'])).toEqual({ files, excluded: [] });
  });
});
