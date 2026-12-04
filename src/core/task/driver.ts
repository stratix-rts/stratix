/** 任务驱动者标识的纯契约；持久化与项目级仲裁在 app 层，core 只做形状校验。 */

export const DEFAULT_TASK_DRIVER = 'ui-copilot';
export const DEFAULT_EXTERNAL_TASK_DRIVER = 'external:mcp';
export const MAX_TASK_DRIVER_LENGTH = 100;

export interface ProjectDriverState {
  readonly instanceId: string;
  readonly driver: string;
  /** 默认内置副驾尚未发生显式切换时为 null。 */
  readonly updatedAt: number | null;
}

/** 不依赖 no-control-regex 禁止的控制字符转义，逐码点检查 C0/C1 删除符。 */
export function hasTaskDriverControlCharacter(value: string): boolean {
  return Array.from(value).some((char) => {
    const code = char.codePointAt(0) ?? 0;
    return code <= 0x1f || code === 0x7f;
  });
}

/** trim 后 1..100 码点；空白/控制字符会让审计查询与展示产生歧义，直接拒绝。 */
export function normalizeTaskDriver(value: string): string | null {
  const driver = value.trim();
  if (driver.length === 0 || Array.from(driver).length > MAX_TASK_DRIVER_LENGTH) return null;
  if (/\s/u.test(driver) || hasTaskDriverControlCharacter(driver)) return null;
  return driver;
}
