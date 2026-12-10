/**
 * 评审域（SAC C08）的桶文件：裁决 schema 与解析（verdict）+ 评审任务的纯逻辑（review-task）。
 * 「写」只有 app 层 review-service 一处 —— 本目录全部是纯函数，core 零 IO。
 *
 * @since SAC C08（评审任务类型 + 跨模型规则 + 裁决 schema）。
 */

export * from './verdict';
export * from './review-task';
