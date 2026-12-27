// In a file of its own: a simulation takes over the timers of its realm, which fetch needs here.

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { Stopped } from '../src/bench/gateway.ts';
import { openRouter } from '../src/bench/openrouter.ts';
import type { WireRequest } from '../src/bench/wire.ts';

const prices = new Map([['test/model', { input: 1e-6, output: 1e-5 }]]);
const request: WireRequest = { model: 'test/model', messages: [{ role: 'user', content: 'Hi' }], max_tokens: 1000,
  reasoning: { effort: 'low' } };
const said = (content: string) => ({ finish_reason: 'stop', message: { role: 'assistant', content } });

async function provider(answers: [number, object, Record<string, string>?][], context: TestContext) {
  const seen: { authorization?: string; body: string }[] = [];
  const server = createServer(async (incoming, response) => {
    let body = '';
    for await (const piece of incoming) {
      body += piece;
    }
    seen.push({ ...(incoming.headers.authorization && { authorization: incoming.headers.authorization }), body });
    const [status, answer, headers] = answers[Math.min(seen.length, answers.length) - 1]!;
    response.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(answer));
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  context.after(() => server.close());
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

test('a busy provider is asked again, and a refusal is not', async (context) => {
  const fine = { choices: [said('hello')], usage: { cost: 0.002 } };
  const busy = await provider([[429, { error: { code: 429, message: 'slow down' } }],
    [200, { choices: [{ ...said(''), error: { code: 502, message: 'upstream' } }], usage: { cost: 0.001 } }], [200, fine]], context);
  const { answer, cost } = await openRouter('secret', prices, { base: busy.base, firstWaitMs: 1 })(request);
  assert.equal(answer.message.content, 'hello');
  // The answer that broke off is on the bill too.
  assert.equal(cost, 0.003);
  assert.equal(busy.seen.length, 3);
  assert.equal(busy.seen[0]!.authorization, 'Bearer secret');
  const broke = await provider([[402, { error: { code: 402, message: 'no credits' } }]], context);
  await assert.rejects(openRouter('secret', prices, { base: broke.base, firstWaitMs: 1 })(request), (error: Error) => (
    error instanceof Stopped && /402: no credits/.test(error.message) && !error.message.includes('secret')));
  assert.equal(broke.seen.length, 1);
});
