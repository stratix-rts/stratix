/**
 * 文件职责：进入项目后的镜头推进事件（`stratix:atlas-focus`）—— HUD 侧发出「把镜头推到某个项目的
 *   当前任务」的请求，组合根（src/app/main/main-entry.ts）接 world 的焦点导航（world-focus-navigation）。
 *   事件名沿用原 Atlas 页卡片双击的那一条（HUD 不直接认识 world）；页面已于 task_226 删除，
 *   现在的发出点是项目抽屉的「进入」（src/hud/panels/project-drawer.ts）。
 * 输入：无（纯常量与类型）。
 * 输出：ATLAS_FOCUS_EVENT 与 AtlasFocusDetail。
 * 禁止事项：在这里做任何导航逻辑 —— 焦点怎么落是 world 的事。
 */

export const ATLAS_FOCUS_EVENT = 'stratix:atlas-focus';

export interface AtlasFocusDetail {
  readonly instanceId: string;
  readonly taskId: string | null;
}
