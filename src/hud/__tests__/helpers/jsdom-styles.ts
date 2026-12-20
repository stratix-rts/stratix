/**
 * 让主屏的真实样式表进入 jsdom 的 CSSOM，供计算样式断言使用。
 *
 * jsdom 29 的 CSS 解析器不支持 `@starting-style` / `@container`，遇到它们会把整张
 * 样式表丢掉；`allow-discrete` 同样超出了其 transition 语法。这里只移除过渡和窄屏
 * 容器查询块，桌面的选择器、定位、尺寸与 pointer-events 等被测声明仍逐字来自生产样式表。
 * 真实的排版、碰撞和间距继续由 scripts/check-hud-island-layout.mjs 在浏览器中验收。
 */
export function makeStylesComputableInJsdom(host: HTMLElement): void {
  const styles = Array.from(host.querySelectorAll('style'));
  if (styles.length === 0) throw new Error('主屏没有挂载样式表');

  for (const style of styles) {
    const replacement = document.createElement('style');
    replacement.textContent = (style.textContent ?? '')
      // jsdom 不计算 var()；把已有边距声明的值替成可计算的 0。属性和选择器仍来自真实 CSS，
      // 因而删掉 left/right 等定位声明仍会失败；具体间距由浏览器布局脚本验收。
      .replace(/var\(--hud-gap\)/g, '0px')
      // 这两个 at-rule 只含一层普通规则；保留这个约束，避免“清理”误伤其它 CSS。
      .replace(/@(starting-style|container)\b[^{}]*\{(?:[^{}]|\{[^{}]*\})*\}/g, '')
      .replace(/\s+allow-discrete(?=\s*[,;])/g, '');
    // 换掉节点以强制 jsdom 重建 CSSOM；仅改 textContent 会留下首次解析失败后的空缓存。
    style.replaceWith(replacement);
  }
}
