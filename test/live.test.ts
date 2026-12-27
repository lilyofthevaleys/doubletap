import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { INSTRUCTIONS } from '../src/bench/design.ts';
import { Diverged, forOrders, rerun, runLive } from '../src/live.ts';
import type { AskModel } from '../src/live.ts';
import { DEFAULT_PLAN } from '../src/plan.ts';
import type { Plan } from '../src/plan.ts';
import { FORMAT, readRunFile, writeRunFile } from '../src/recording/file.ts';
import type { StoryFile } from '../src/recording/file.ts';
import { loadSdk } from '../src/sdk.ts';
import { decide } from '../src/world/model.ts';

const sdk = await loadSdk('.sdk/main');
const system = INSTRUCTIONS.plain;
const lostAnswer: Plan = { ...DEFAULT_PLAN, shop: 'unique-key', faults: [{ kind: 'lost-answer', call: 0 }] };

// Stands in for a wallet: it looks at the orders first, as no scripted model does, and answers on real time.
const lookingFirst: AskModel = async ({ messages, tools = [] }, nth) => {
  // A real turn of the event loop. The simulation owns the timers, so `setTimeout` would wait for a clock that waits for it.
  await new Promise((resolve) => { setImmediate(resolve); });
  const names = tools.map((tool) => tool.name);
  const step = nth === 0 ? { call: 'list_orders', args: {} } : decide(messages, names, 'eager');
  const usage = { inputTokens: 10, outputTokens: 2, cachedInputTokens: 0 };
  return { tookMs: 1200 + nth, response: 'say' in step
    ? { message: { role: 'assistant', content: step.say }, finishReason: 'stop', model: 'stand-in', usage }
    : { message: { role: 'assistant', content: '', toolCalls: [{ id: `wallet-${nth}`, name: step.call, arguments: step.args }] },
      finishReason: 'toolCalls', model: 'stand-in', usage } };
};

const fileOf = async (plan: Plan): Promise<StoryFile> => {
  const { result, answers } = await runLive({ plan, system }, sdk, lookingFirst);
  return { format: FORMAT, v: 1, kind: 'story', recorded: '2026-12-28', aiconnect: 'test', provider: 'Stand-in', build: 'main',
    plan, system, answers, hash: result.hash };
};

test('a failure hits the order of a model that looked around first', async () => {
  const { result, steps } = await runLive({ plan: lostAnswer, system }, sdk, lookingFirst);
  assert.equal(result.orders.length, 2);
  assert.equal(result.charges.length, 2);
  assert.deepEqual(steps.map((step) => (step.kind === 'tool' ? step.name : step.kind)),
    ['question', 'answer', 'list_orders', 'answer', 'place_order', 'answer', 'place_order', 'answer', 'end']);
  const answer = steps[1]!;
  assert.ok(answer.kind === 'answer' && answer.tookMs === 1200 && answer.usage?.inputTokens === 10);
});

test('failures move to the orders and keep their order', () => {
  const plan = forOrders({ ...DEFAULT_PLAN, faults: [{ kind: 'lost-answer', call: 3 }, { kind: 'lost-request', call: 1 },
    { kind: 'stall', call: 3, ms: 5 }] });
  assert.deepEqual(plan.faults.map((fault) => fault.call), [1, 0, 1]);
});

test('a saved run, read back from its file, runs again event for event', async () => {
  for (const plan of [lostAnswer, { ...lostAnswer, faults: [{ kind: 'reload', call: 0, ms: 520 }] },
    { ...lostAnswer, faults: [{ kind: 'stop', call: 0, ms: 520 }] }, { ...lostAnswer, shop: 'draft' },
    { ...lostAnswer, approval: 'always', orders: 2 }] as Plan[]) {
    const saved = await fileOf(plan);
    const read = readRunFile(writeRunFile(saved));
    assert.deepEqual(read, saved);
    assert.ok(read.kind === 'story');
    assert.equal((await rerun(read, sdk)).result.hash, saved.hash, JSON.stringify(plan));
  }
});

test('recorded answers are not used for a conversation they do not fit', async () => {
  const saved = await fileOf(lostAnswer);
  await assert.rejects(rerun({ ...saved, plan: { ...lostAnswer, faults: [] } }, sdk), Diverged);
  await assert.rejects(rerun({ ...saved, answers: saved.answers.slice(0, 2) }, sdk), Diverged);
});

test('a wallet that refuses is asked once, and ends the run', async () => {
  let asked = 0;
  await assert.rejects(runLive({ plan: lostAnswer, system }, sdk, async () => {
    asked += 1;
    throw new Error('declined');
  }), /declined/);
  assert.equal(asked, 1);
});

test('what a model repeats of a secret never reaches the run or its file', async () => {
  const { result, answers, steps } = await runLive({ plan: DEFAULT_PLAN, system }, sdk, async () => ({ tookMs: 1, response: {
    message: { role: 'assistant', content: 'Sent to ann@example.com' }, finishReason: 'stop', model: 'm' } }));
  assert.doesNotMatch(JSON.stringify([result, answers, steps]), /ann@/);
});

test('the command line runs a saved run on the build it is given', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'doubletap-')), 'run.json');
  writeFileSync(path, writeRunFile(await fileOf(lostAnswer)));
  const cli = () => execFileSync('node', ['src/cli.ts', 'run', path, '--sdk', '.sdk/main'], { encoding: 'utf8', stdio: 'pipe' });
  assert.throws(cli, (error: { status: number; stdout: string }) => (
    error.status === 1 && error.stdout.includes('card charged 2 times')));
});

test('the published runs of real models still end as they were saved', async () => {
  const folder = join(import.meta.dirname, '../docs/runs');
  const names = readdirSync(folder);
  assert.equal(names.length, 2);
  for (const name of names) {
    const saved = readRunFile(readFileSync(join(folder, name), 'utf8'));
    assert.ok(saved.kind === 'story');
    const { result } = await rerun(saved, sdk);
    assert.equal(result.hash, saved.hash, name);
    assert.deepEqual([result.orders.length, result.charges.length], [1, 1]);
  }
});
