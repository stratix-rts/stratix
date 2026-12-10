/**
 * 工作链判定器（SAC E16）的公共出口。app 层只从这里 import，不跨层摸子文件。
 */
export {
  DEFAULT_KILL_ROUNDS,
  advanceLinkRound,
  approachFingerprintOf,
  isLinkState,
  LINK_STATES,
  resolveLink,
} from './resolve-link';
export type {
  LinkAction,
  LinkDecision,
  LinkState,
  OpenLink,
  TaskLinkRecord,
} from './resolve-link';
