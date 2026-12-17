/**
 * 夹具（P1-4 · task_1797539918077_27）：**真 stdin 接线**的证据脚本。
 *
 * 做什么：把「从 stdin 读到的全文」与「进程实际收到的 argv」原样打印两行：
 *   STDIN:<stdin 全文>
 *   ARGV:<argv 的 JSON 串>
 *
 * why 两行都要：只证明「stdin 收到了」不够 —— 还要证明 **argv 里没有 prompt**
 * （声明走 stdin ⇒ prompt 不许同时出现在 argv；两条路同时开 = 注入面多一份）。
 * 反过来（未声明路径）也要能看出「stdin 是空的（ignore）+ prompt 在 argv 里」。
 *
 * argv 取 slice(1)（含脚本自身路径）：slice(2) 会把脚本路径吃掉，
 *   那样就看不出「脚本到底是怎么被调起来的」。
 *
 * 用法：node stdin-echo.js {prompt}
 * 注入纪律：本文件是**夹具**，不进产品代码路径（产品侧只经 cli-transport 的真实工厂调用它）。
 */

/* eslint-disable no-console */

const chunks = [];

process.stdin.on('data', (chunk) => chunks.push(chunk));
process.stdin.on('end', () => {
  const received = Buffer.concat(chunks).toString('utf8');
  process.stdout.write(`STDIN:${received}\n`);
  process.stdout.write(`ARGV:${JSON.stringify(process.argv.slice(1))}\n`);
});
// stdin 为 ignore（/dev/null）时这里立刻 EOF ⇒ STDIN 为空串（这正是「未声明路径」的证据）。
process.stdin.resume();
