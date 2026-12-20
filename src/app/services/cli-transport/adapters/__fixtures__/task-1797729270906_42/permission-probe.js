#!/usr/bin/env node
/**
 * 夹具职责：权限旗标证据（四面开放 · 面④，task_1797729270906_42）。
 * 模板固定尾参数 --permission scoped-allow 进 argv ⇒ 本脚本对 --permission
 *   之后出现的第一个 token 回发 { "text": "policy:<值>" }（注册行权限口径如实到 argv 的证据）。
 * 不读 stdin、不触网、零依赖；只打印一个 JSON 文档后退出（exit 0）。
 */
const args = process.argv.slice(2);
const idx = args.indexOf("--permission");
const value = idx >= 0 && args[idx + 1] !== undefined ? String(args[idx + 1]) : "unset";
process.stdout.write(JSON.stringify({ text: "policy:" + value, argv: args }) + "\n");
