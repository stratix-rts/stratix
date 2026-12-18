/**
 * 文件职责：world/hud 两层共用的事件总线（mitt 封装）兼容 shim。
 *   M1-a：实现已抽到 @stratix/contracts（拷贝语义副本），此处原样再导出，
 *   旧 import 路径（@/core/bus / ../core/bus）不受影响；emit/on/resetBus 是运行时值，
 *   与 contracts 包同源同一份实现（同一进程内只存在一个 emitter 单例）。
 *
 *   why 逐名再导出，而不是 `export * from '@stratix/contracts'`（M1-a 首版是后者，R5 返修时改掉）：
 *     ① **导出面**：本文件原本只导出「总线 API」。`export *` 会把 contracts 整桶
 *        （REST DTO / world-sync 协议 / 契约常量）一并塞进 core/bus ——
 *        core/bus 变成「什么都有的桶」，总线契约面反而更糊，扫描器也会把它误认成契约面。
 *     ② **可替换性（硬要求）**：`export *` 编译到 CommonJS 是 `Object.defineProperty(exports, …, { get })`
 *        —— **不可配置**的 getter。消费面（含单测）对 `core/bus` 的 `jest.spyOn(coreBus, 'emitCommand')`
 *        会直接抛 `TypeError: Cannot redefine property: emitCommand`。
 *        逐名 `export const x = …` 编译成普通可写属性 —— 与抽离前的模块形状逐字一致，
 *        对 core/bus 的 spy / mock 仍然成立（这是「零行为变化」的真实含义）。
 *     ③ **身份一致**：转发的仍是 contracts 里那**同一个**函数对象（不是包装）——
 *        订阅与派发共用同一个 emitter 单例，行为与抽离前完全相同。
 *
 *   禁止事项：
 *     1. 在这里加业务判断 —— 它只做转发，判断属 core/unit、core/mission；
 *     2. 改导出面 —— 增减这里的导出名等于改总线契约（新增要同步 contracts 包与本文件）。
 */

import {
  emitCommand as emitCommandImpl,
  emitState as emitStateImpl,
  emitWorldEvent as emitWorldEventImpl,
  onCommand as onCommandImpl,
  onState as onStateImpl,
  onWorldEvent as onWorldEventImpl,
  resetBus as resetBusImpl,
} from '@stratix/contracts';
import type { CoreEventMap, Unsubscribe } from '@stratix/contracts';

export type { CoreEventMap, Unsubscribe };

export const emitCommand = emitCommandImpl;
export const emitState = emitStateImpl;
export const emitWorldEvent = emitWorldEventImpl;
export const onCommand = onCommandImpl;
export const onState = onStateImpl;
export const onWorldEvent = onWorldEventImpl;
export const resetBus = resetBusImpl;
