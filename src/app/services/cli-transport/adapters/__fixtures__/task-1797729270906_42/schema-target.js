#!/usr/bin/env node
/**
 * 夹具职责：schema 校验证据（四面开放 · 面③，task_1797729270906_42）。
 * argv[2] 给模式（good / bad）：good → { "text": "ok", "confidence": 0.9 }；
 *   bad → { "text": 123, "confidence": "high" }（text 非串、confidence 非数值 ——
 *   违反 properties.type 两条，供 parseLine 本地校验产生 error 事件）。
 * 字段口径：custom json 解析取整段文档的 .text；schema 校验的是整段文档 ——
 *   样例带 text 字段，good 文档过校验也被解析出文本。
 * 只打印一个 JSON 文档后退出（exit 0）；不读 stdin、不触网、零依赖。
 */
const mode = process.argv[2] === undefined ? "good" : String(process.argv[2]);
const doc = mode === "bad" ? { text: 123, confidence: "high" } : { text: "ok", confidence: 0.9 };
process.stdout.write(JSON.stringify(doc) + "\n");
