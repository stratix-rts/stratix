/**
 * 路径别名（薄壳）—— 派单票面的验收命令按 `src/stratix-gateway/mcp/__tests__/`
 * 指向本套件，而套件本体住在 `src/stratix-gateway/mcp/tools/__tests__/`
 * （测试随被测对象同目录 —— 见 scripts/repo-split/manifest.json 的 T1 归属规则）。
 *
 * why 留这层薄壳：验收命令**原样复跑** ⇒ 指到哪个路径都得能跑出真实断言。
 * 本文件只做一件事：import 套件本体（断言逐字复用 —— 零新增假用例、零重复定义、
 * 零第二份实现）。套件本体的任何新增用例经本路径同样生效。
 *
 * @see src/stratix-gateway/mcp/tools/__tests__/task-deliverable-intent-preflight.test.ts
 */
import '../tools/__tests__/task-deliverable-intent-preflight.test';
