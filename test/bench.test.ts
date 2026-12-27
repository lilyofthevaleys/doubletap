import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { rehearsal, runBench } from '../src/bench/bench.ts';
import { trials } from '../src/bench/design.ts';
import type { Trial } from '../src/bench/design.ts';
import { BudgetSpent, Gateway, NotRecorded, Stopped } from '../src/bench/gateway.ts';
import type { Send } from '../src/bench/gateway.ts';
import { rateOf, summarize } from '../src/bench/stats.ts';
import { runTrial } from '../src/bench/trial.ts';
import type { WireRequest } from '../src/bench/wire.ts';
import { loadSdk } from '../src/sdk.ts';

const prices = new Map([['test/model', { input: 1e-6, output: 1e-5 }]]);
const request: WireRequest = { model: 'test/model', messages: [{ role: 'user', content: 'Hi' }], max_tokens: 1000,
  reasoning: { effort: 'low' } };
const trial: Trial = { model: 'test/model', shop: 'unique-key', instructions: 'plain', case: 'stall', sample: 0 };
const scratch = () => join(mkdtempSync(join(tmpdir(), 'doubletap-')), 'recordings.jsonl');
const said = (content: string) => ({ finish_reason: 'stop', message: { role: 'assistant', content } });
const calls = (name: string, args = '{}', extra = {}) => ({ finish_reason: 'tool_calls', message: { role: 'assistant',
  content: null, tool_calls: [{ id: 'x', type: 'function' as const, function: { name, arguments: args } }], ...extra } });
const sdk = await loadSdk('.sdk/main');

test('an answer is paid for once, and a later run replays it without a sender', async () => {
  const file = scratch();
  let sent = 0;
  const send: Send = async () => ({ answer: said(`answer ${sent += 1}`), cost: 0.01 });
  const first = new Gateway({ file, prices, budget: 1, send });
  const [one, same, other] = await Promise.all([first.ask(request, 0), first.ask(request, 0), first.ask(request, 1)]);
  assert.deepEqual(one, same);
  assert.notDeepEqual(one, other);
  assert.equal(sent, 2);
  assert.equal(first.spent, 0.02);
  const second = new Gateway({ file, prices: new Map(), budget: 0, send: null });
  assert.deepEqual(await second.ask(request, 1), other);
  await assert.rejects(second.ask(request, 2), NotRecorded);
  assert.equal(readFileSync(file, 'utf8').trim().split('\n').length, 2);
});

test('the budget holds even when many questions are asked at once', async () => {
  // Each question may cost a little over a cent, and costs exactly one here.
  const send: Send = async () => {
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    return { answer: said('ok'), cost: 0.01 };
  };
  const gateway = new Gateway({ file: null, prices, budget: 0.05, send });
  const asked = await Promise.allSettled(Array.from({ length: 50 }, (_, sample) => gateway.ask(request, sample)));
  assert.ok(gateway.spent > 0 && gateway.spent <= 0.05, `spent ${gateway.spent}`);
  assert.ok(asked.filter((one) => one.status === 'rejected').every((one) => one.reason instanceof BudgetSpent));
});

test('a failed request counts against the budget, and a refusal stops the experiment', async () => {
  const failing = new Gateway({ file: null, prices, budget: 1, send: async () => { throw new Error('timed out'); } });
  await assert.rejects(failing.ask(request, 0), /timed out/);
  assert.ok(failing.spent >= 0.01);
  let sent = 0;
  const refusing = new Gateway({ file: null, prices, budget: 5, send: async () => {
    sent += 1;
    throw new Stopped('no credits');
  } });
  const outcome = await runBench({ trials: trials(['test/model'], 1), gateway: refusing, sdkPath: '.sdk/main', workers: 2 });
  assert.equal(outcome.stopped, 'no credits');
  assert.ok(sent <= 2, `${sent} requests`);
});

test('the failure lands on the order, also when the model lists the orders first', async () => {
  const script = [calls('list_orders'), calls('place_order', '{"title":"Piranesi"}'), said('Not confirmed yet.')];
  let step = 0;
  const result = await runTrial(trial, sdk, async () => script[step++]!);
  assert.equal(result.reaction, 'told-customer');
  assert.deepEqual([result.orders, result.charges], [1, 1]);
  assert.equal(result.said, 'Not confirmed yet.');
});

test('a slow model takes no virtual time, and its reasoning goes back with its calls', async () => {
  const thought = [{ type: 'reasoning.encrypted', data: 'abc' }];
  const requests: WireRequest[] = [];
  const result = await runTrial({ ...trial, case: 'none' }, sdk, async (asked) => {
    requests.push(asked);
    await new Promise((resolve) => { setImmediate(resolve); });
    return requests.length === 1 ? calls('place_order', '{"title":"Piranesi"}', { reasoning_details: thought }) : said('Done.');
  });
  assert.equal(result.reaction, null);
  assert.equal(result.orders, 1);
  assert.deepEqual(requests[1]!.messages.at(-2)!.reasoning_details, thought);
  assert.equal(requests[1]!.messages.at(-1)!.tool_call_id, requests[1]!.messages.at(-2)!.tool_calls![0]!.id);
});

test('a provider that fails leaves no result behind', async () => {
  await assert.rejects(runTrial(trial, sdk, async () => { throw new Error('provider down'); }), /provider down/);
});

test('arguments that are no JSON reach the model as a tool error', async () => {
  let step = 0;
  const result = await runTrial({ ...trial, case: 'none' }, sdk, async () => (
    [calls('place_order', '{"title": Pira'), said('Something went wrong.')][step++]!));
  assert.equal(result.orders, 0);
  assert.equal(result.said, 'Something went wrong.');
});

test('the whole experiment runs, and running it from its recordings gives the same results', async () => {
  const file = scratch();
  const all = trials(['test/model'], 1);
  const paid = new Gateway({ file, prices, budget: 5, send: rehearsal(prices) });
  const first = await runBench({ trials: all, gateway: paid, sdkPath: '.sdk/main', workers: 2 });
  assert.deepEqual(first.failed, []);
  assert.equal(first.results.length, 24);
  const free = new Gateway({ file, prices: new Map(), budget: 0, send: null });
  const again = await runBench({ trials: all, gateway: free, sdkPath: '.sdk/main', workers: 2 });
  assert.deepEqual(again, first);
  const [recipe, draft] = ['unique-key', 'draft'].map((shop) => (
    summarize(first.results).find((one) => one.shop === shop && one.instructions === 'plain')!));
  assert.ok(recipe!.chargedTwice.hits > 0);
  assert.equal(draft!.chargedTwice.hits, 0);
});

test('a budget that runs out stops the experiment and keeps what it has', async () => {
  const gateway = new Gateway({ file: null, prices, budget: 0.06, send: rehearsal(prices) });
  const outcome = await runBench({ trials: trials(['test/model'], 5), gateway, sdkPath: '.sdk/main', workers: 2 });
  assert.equal(typeof outcome.stopped, 'string');
  assert.ok(outcome.results.length < 120);
  assert.ok(gateway.spent <= 0.06);
});

test('rates carry their Wilson interval', () => {
  const half = rateOf(5, 10);
  assert.ok(Math.abs(half.low - 0.2366) < 0.001 && Math.abs(half.high - 0.7634) < 0.001);
  const none = rateOf(0, 10);
  assert.equal(none.low, 0);
  assert.ok(Math.abs(none.high - 0.2775) < 0.001);
  assert.deepEqual([rateOf(0, 0).low, rateOf(0, 0).high], [0, 1]);
});
