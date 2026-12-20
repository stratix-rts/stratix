#!/usr/bin/env node
/**
 * 夹具职责：stdin 通道证据（四面开放 · 面②，task_1797729270906_42）。
 * 零依赖读 stdin 至 EOF，校验载荷恰好是一个 JSON 文档且 .prompt 为字符串，
 *   然后回发 { "text": "echo:<prompt>", "received": <原载荷> }（exit 0）。
 * 非法载荷 → 打印 { "text": "bad-input" } 仍以 exit 0 退出（负样例断言用）。
 */
let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { raw += chunk; });
process.stdin.on("end", () => {
  let prompt = null;
  try { prompt = JSON.parse(raw).prompt; } catch { /* 落到 bad-input */ }
  if (typeof prompt !== "string") {
    process.stdout.write(JSON.stringify({ text: "bad-input" }) + "\n");
    return;
  }
  process.stdout.write(JSON.stringify({ text: "echo:" + prompt, received: prompt }) + "\n");
});
