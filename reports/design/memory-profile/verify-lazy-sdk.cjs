'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../../..');
const { LLMConnector } = require(path.join(root, 'dist/stratix-agent/core/LLMConnector.js'));
const loaded = (fragment) => Object.keys(require.cache).some((file) => file.includes(fragment));
const requests = [];
const server = http.createServer((request, response) => {
  let body = '';
  request.on('data', (chunk) => { body += chunk; });
  request.on('end', () => {
    requests.push({ method: request.method, url: request.url, bodyBytes: Buffer.byteLength(body) });
    response.setHeader('content-type', 'application/json');
    if (request.url === '/v1/chat/completions') {
      response.end(JSON.stringify({
        id: 'chatcmpl-local', object: 'chat.completion', created: 0, model: 'local-openai',
        choices: [{ index: 0, message: { role: 'assistant', content: 'openai-ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }));
      return;
    }
    if (request.url === '/v1/messages') {
      response.end(JSON.stringify({
        id: 'msg_local', type: 'message', role: 'assistant', model: 'local-anthropic',
        content: [{ type: 'text', text: 'anthropic-ok' }], stop_reason: 'end_turn', stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      }));
      return;
    }
    response.statusCode = 404;
    response.end(JSON.stringify({ error: 'unexpected path' }));
  });
});
server.listen(17824, '127.0.0.1', async () => {
  try {
    const before = { openai: loaded('/node_modules/openai/'), anthropic: loaded('/node_modules/@anthropic-ai/sdk/') };
    const openai = new LLMConnector({ provider: 'openai', model: 'local-openai', apiKey: 'local-test', baseUrl: 'http://127.0.0.1:17824/v1' });
    const results = await Promise.all([
      openai.generate([{ role: 'user', content: 'one' }]),
      openai.generate([{ role: 'user', content: 'two' }]),
    ]);
    const afterOpenAI = { openai: loaded('/node_modules/openai/'), anthropic: loaded('/node_modules/@anthropic-ai/sdk/') };
    const anthropic = new LLMConnector({ provider: 'anthropic', model: 'local-anthropic', apiKey: 'local-test', baseUrl: 'http://127.0.0.1:17824' });
    const anthropicResult = await anthropic.generate([{ role: 'user', content: 'hello' }]);
    const evidence = {
      ok: results.every((result) => result.content === 'openai-ok') && anthropicResult.content === 'anthropic-ok',
      before,
      afterOpenAI,
      afterAnthropic: { openai: loaded('/node_modules/openai/'), anthropic: loaded('/node_modules/@anthropic-ai/sdk/') },
      openAIContents: results.map((result) => result.content),
      anthropicContent: anthropicResult.content,
      requests,
    };
    fs.writeFileSync(path.join(__dirname, 'verify-lazy-sdk.json'), `${JSON.stringify(evidence, null, 2)}\n`);
    console.log(JSON.stringify(evidence, null, 2));
    if (!evidence.ok) process.exitCode = 1;
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    server.close();
  }
});
