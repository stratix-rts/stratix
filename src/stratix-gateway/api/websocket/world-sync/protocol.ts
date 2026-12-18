/**
 * 文件职责：HUD↔World 同步协议（wire 常量 + 编解码纯函数）兼容 shim。
 * M1-a：契约面已抽到 @stratix/contracts（拷贝语义副本），此处原样再导出，
 * gateway 内旧 import（./protocol / @/stratix-gateway/.../protocol）不受影响。
 */
export * from '@stratix/contracts';
