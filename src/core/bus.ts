/**
 * 文件职责：world/hud 两层共用的事件总线（mitt 封装）兼容 shim。
 * M1-a：实现已抽到 @stratix/contracts（拷贝语义副本），此处原样再导出，
 * 旧 import 路径（@/core/bus / ../core/bus）不受影响；emit/on/resetBus 是运行时值，
 * 与 contracts dist 单例同源（node_modules 链接指向同一份 dist）。
 */
export * from '@stratix/contracts';
