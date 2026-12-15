import { DEFAULT_MCP_TOOLS } from './src/stratix-gateway/mcp/server';
import { isSnakeCaseKey } from './src/stratix-gateway/mcp/dialect';
import type { JsonSchemaProperty } from './src/stratix-gateway/mcp/types';

const hits: string[] = [];
for (const spec of DEFAULT_MCP_TOOLS) {
  const visit = (node: JsonSchemaProperty | undefined, path: string): void => {
    if (!node) return;
    if (node.items) {
      for (const key of Object.keys(node.items.properties ?? {})) {
        if (isSnakeCaseKey(key)) hits.push(`${spec.name} ${path}.items.${key}`);
      }
      visit(node.items, `${path}.items`);
    }
    for (const [key, value] of Object.entries(node.properties ?? {})) {
      visit(value, `${path}.${key}`);
    }
  };
  visit(spec.inputSchema as JsonSchemaProperty, '');
}
console.log(hits.join('\n'));
console.log('total', hits.length);
