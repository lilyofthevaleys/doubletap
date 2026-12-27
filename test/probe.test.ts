// The probe against the shops over real HTTP, on real time.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { ShopName } from '../src/plan.ts';
import { isLocal, listIn, probe, readAnswer } from '../src/probe.ts';
import { serveShop } from '../src/serve.ts';

async function verdicts(shop: ShopName, context: TestContext): Promise<Record<string, string>> {
  const { server, url } = await serveShop(shop);
  context.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const findings = await probe({ url, tool: 'place_order', args: { title: 'Piranesi' }, countTool: 'list_orders',
    settleMs: 800 });
  return Object.fromEntries(findings.map(({ name, verdict }) => [name, verdict]));
}

const EXPECTED: [ShopName, string, string, string][] = [
  ['trusting', 'fail', 'fail', 'fail'],
  ['check-then-write', 'pass', 'fail', 'fail'],
  ['unique-key', 'pass', 'pass', 'pass'],
];

test('the probe tells the shops apart', { concurrency: true }, async (context) => {
  await Promise.all(EXPECTED.map(([shop, later, together, hungUp]) => context.test(shop, async (inner) => {
    assert.deepEqual(await verdicts(shop, inner), { 'one call': 'pass', 'the same call, later': later,
      'three copies at once': together, 'hang up, then the same call': hungUp, 'the model asks again': 'note' });
  })));
});

test('the probe reads JSON and event streams', () => {
  const answer = { jsonrpc: '2.0', id: 1, result: { content: [] } };
  const progress = { jsonrpc: '2.0', method: 'notifications/progress' };
  assert.deepEqual(readAnswer(JSON.stringify(answer), 'application/json'), answer);
  assert.deepEqual(readAnswer(`event: message\r\ndata: ${JSON.stringify(progress)}\r\n\r\ndata: ${
    JSON.stringify(answer)}\r\n\r\n`, 'text/event-stream; charset=utf-8'), answer);
  assert.throws(() => readAnswer(': ping\n\n', 'text/event-stream'), /without an answer/);
});

test('the probe finds the list to count', () => {
  assert.equal(listIn('[1,2]').length, 2);
  assert.equal(listIn('{"total":2,"orders":[1,2]}').length, 2);
  assert.equal(listIn('{"a":[],"data":{"rows":[1]}}', 'data.rows').length, 1);
  assert.throws(() => listIn('{"total":2}'), /no list/);
});

test('only this machine counts as local', () => {
  assert.ok(['http://localhost:3000/mcp', 'http://127.0.0.1/mcp', 'http://[::1]:80/'].every(isLocal));
  assert.ok(!['https://shop.example/mcp', 'http://localhost.evil.example/', 'http://127.0.0.1.nip.io/'].some(isLocal));
});
