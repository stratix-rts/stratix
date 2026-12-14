/**
 * 探针 02（问② · 静态半边）：从**已装包**里解出两条路径各自的工具面。
 *
 *   - 网关路径（`openclaw agent --message …`）：用**环境配置**的档位（本机 tools.profile = full）；
 *   - exec 路径（`openclaw agent exec --config-override …`）：用 Stratix 生产覆盖里的
 *     tools.profile = "coding" + tools.deny = OPENCLAW_EXEC_DENIED_TOOLS（41 项）。
 *
 * 只 import 上游的纯函数（不起 CLI、不连网关），所以这是**确定性**的目录解析，不是模型自述。
 */
import fs from 'node:fs';
import path from 'node:path';

const DIST =
  process.env.OPENCLAW_DIST ??
  '/home/hotjp/.openclaw/tools/node-v24.22.1/lib/node_modules/openclaw/dist';

// —— 1. 找 tool-catalog 模块（文件名带构建哈希；注意有目录名以 .mjs 结尾，要 stat 过滤）——
const catalogFile = fs
  .readdirSync(DIST)
  .find((f) => f.startsWith('tool-catalog-') && f.endsWith('.mjs') && fs.statSync(path.join(DIST, f)).isFile());
if (!catalogFile) throw new Error('tool-catalog 模块未找到');
const catalog = await import(path.join(DIST, catalogFile));

// —— 2. 找「档位解析器」：导出里返回带 allow 的对象的那个函数（导出的压缩别名每版不同）——
let policyFn = null;
for (const [name, value] of Object.entries(catalog)) {
  if (typeof value !== 'function') continue;
  try {
    const out = value('coding');
    if (out && typeof out === 'object' && 'allow' in out) {
      policyFn = { name, fn: value };
      break;
    }
  } catch {
    /* 不是档位解析器 */
  }
}
if (!policyFn) throw new Error('没找到档位解析器；导出：' + Object.keys(catalog).join(','));

const DENY = [
  'message', 'group:messaging', 'sessions_send', 'conversations_send', 'sessions_spawn', 'sessions_yield',
  'subagents', 'sessions_list', 'sessions_history', 'sessions_search', 'gateway', 'openclaw', 'plugins',
  'cron', 'automations', 'nodes', 'computer', 'group:ui', 'process', 'secrets', 'github_publish',
  'github_identity_status', 'bundle-mcp', 'code_execution', 'sessions', 'sessions_create', 'session_project',
  'session_status', 'conversations_list', 'conversations_turn', 'presence', 'agents_wait', 'group:memory',
  'ask_user', 'suggest_task', 'dismiss_task', 'create_goal', 'update_goal', 'get_goal', 'progress_card',
  'skill_workshop', 'group:web',
];

const allowOf = (profile) => {
  const policy = policyFn.fn(profile);
  const allow = policy.allow;
  return Array.isArray(allow) ? allow : Object.keys(allow ?? {});
};

const gateway = allowOf('full');
const coding = allowOf('coding');
const deniedSet = new Set(DENY);
const codingAfterDeny = coding.filter((t) => !deniedSet.has(t));

const out = {
  upstream: {
    dist: DIST,
    catalogFile,
    packageVersion: JSON.parse(
      fs.readFileSync(path.join(DIST, '..', 'package.json'), 'utf8'),
    ).version,
    policyExportName: policyFn.name,
  },
  counts: {
    gatewayFullProfile: gateway.length,
    execCodingProfile: coding.length,
    execCodingAfterDeny: codingAfterDeny.length,
    denyListSize: DENY.length,
  },
  execCodingAfterDeny: codingAfterDeny,
  denyEntriesNotInCodingProfile: DENY.filter((t) => !coding.includes(t)),
  gatewayFullProfileList: gateway,
};

console.log(JSON.stringify(out, null, 2));
fs.writeFileSync(
  path.join(path.dirname(new URL(import.meta.url).pathname), '02-tool-surface.static.json'),
  JSON.stringify(out, null, 2) + '\n',
);
