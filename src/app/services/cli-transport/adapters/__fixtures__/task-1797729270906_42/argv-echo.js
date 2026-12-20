#!/usr/bin/env node
/**
 * 夹具职责：argv 直拼证据（四面开放 · 面①，task_1797729270906_42）。
 * 从 argv[2..] 原样产出一个 JSON 文档（argument-sequence 证据）：
 *   { "argv": [...], "text": "..." } —— parseCustomJsonOutput 取 .text；
 *   argv 全文进 JSON.stringify，任何 shell 侧的二次拼接都不可能发生
 *   （本进程拿到的 argv[2] 就是那个字面量本身）。
 * 不读 stdin、不触网、零依赖；只打印一个 JSON 文档后退出（exit 0）。
 */
const args = process.argv.slice(2);
const answer = args.includes("--resume") ? "resumed" : "fresh";
process.stdout.write(JSON.stringify({ text: answer, argv: args }) + "\n");
