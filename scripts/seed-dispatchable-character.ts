import { ensureDispatchableCharacter } from '../src/stratix-gateway/service/dispatchable-character-seed';

const DEFAULT_MCP_URL = 'http://127.0.0.1:7524/mcp';
const DEFAULT_WAIT_MS = 120_000;

interface JsonRpcResponse {
  readonly result?: {
    readonly structuredContent?: {
      readonly ok: boolean;
      readonly data?: unknown;
      readonly error?: { readonly message?: string; readonly hint?: string };
    };
  };
  readonly error?: { readonly message?: string };
}

async function main(): Promise<void> {
  const url = process.env.STRATIX_MCP_URL ?? DEFAULT_MCP_URL;
  const waitMs = Number(process.env.STRATIX_SEED_WAIT_MS ?? DEFAULT_WAIT_MS);
  if (!Number.isFinite(waitMs) || waitMs < 0) throw new Error('STRATIX_SEED_WAIT_MS 必须是非负数字');

  let requestId = 0;
  const callTool = async (name: string, args: Readonly<Record<string, unknown>>): Promise<unknown> => {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: ++requestId,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`MCP HTTP ${response.status}（${url}）`);
    const frame = (await response.json()) as JsonRpcResponse;
    if (frame.error) throw new Error(`MCP ${frame.error.message ?? '未知协议错误'}`);
    const envelope = frame.result?.structuredContent;
    if (!envelope) throw new Error(`工具 ${name} 未返回 structuredContent`);
    if (!envelope.ok) {
      const detail = envelope.error?.hint ? `；${envelope.error.hint}` : '';
      throw new Error(`${envelope.error?.message ?? `工具 ${name} 失败`}${detail}`);
    }
    return envelope.data;
  };

  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      const result = await ensureDispatchableCharacter(callTool);
      console.log(
        JSON.stringify(
          {
            ok: true,
            created: result.created,
            character: result.character,
            mcp: url,
          },
          null,
          2
        )
      );
      return;
    } catch (error) {
      const waitingForDetection =
        error instanceof Error && error.message.startsWith('尚未检出可绑定的本地 CLI agent');
      if (!waitingForDetection || Date.now() >= deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }
}

main().catch((error) => {
  console.error(`seed 失败：${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
