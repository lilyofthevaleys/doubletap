// What each shop does under the faults that tell the shops apart, on the installed AI Connect.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { count, emptyTally, groups, sweep } from '../src/explore.ts';
import { DEFAULT_PLAN, SHOPS } from '../src/plan.ts';
import type { Plan } from '../src/plan.ts';
import { runPlan } from '../src/run.ts';
import { loadSdk } from '../src/sdk.ts';

const sdk = await loadSdk();
const broken = async (plan: Partial<Plan>) => (
  [...new Set((await runPlan({ ...DEFAULT_PLAN, ...plan }, sdk)).violations.map((violation) => violation.check))]
);

test('every shop serves one visitor when nothing goes wrong', async () => {
  for (const shop of SHOPS) {
    for (const approval of ['off', 'always', 'attentive'] as const) {
      const result = await runPlan({ ...DEFAULT_PLAN, shop, approval }, sdk);
      assert.deepEqual(result.violations, [], `${shop} ${approval}`);
      assert.equal(result.orders.length, 1);
      assert.equal(result.charges.length, 1);
    }
  }
});

test('only the shop with a time window turns away a visitor who wants a second copy', async () => {
  for (const shop of SHOPS) {
    assert.deepEqual(await broken({ shop, orders: 2 }), shop === 'time-window' ? ['turned-away'] : [], shop);
  }
});

test('a careful model still orders twice when its first order is stuck in a queue', async () => {
  const faults: Plan['faults'] = [{ kind: 'stall', call: 0, ms: 65_000 }];
  assert.deepEqual(await broken({ shop: 'unique-key', faults }), ['double-order', 'double-charge']);
  assert.deepEqual(await broken({ shop: 'draft', faults: [{ kind: 'stall', call: 1, ms: 65_000 }] }), []);
});

test('an answer cut inside brings the retry just after the one minute window', async () => {
  const main = await loadSdk('.sdk/main');
  const plan: Plan = { ...DEFAULT_PLAN, shop: 'time-window', model: 'eager', faults: [{ kind: 'cut-answer', call: 0 }] };
  const { orders } = await runPlan(plan, main);
  assert.equal(orders.length, 2);
  assert.ok(orders[1]!.at - orders[0]!.at > 60_000);
});

test('a site deadline makes the model read an order in progress as failed (tensorpass/aiconnect#1725)', async () => {
  const faults: Plan['faults'] = [{ kind: 'stall', call: 0, ms: 65_000 }];
  assert.ok((await broken({ shop: 'unique-key', siteDeadlineMs: 10_000, faults })).includes('false-failure'));
  assert.ok(!(await broken({ shop: 'unique-key', faults })).includes('false-failure'));
});

test('0.1.27 reads a lost answer as a failure, so the model orders again', async () => {
  const faults: Plan['faults'] = [{ kind: 'lost-answer', call: 0 }];
  const result = await runPlan({ ...DEFAULT_PLAN, shop: 'unique-key', model: 'careful', faults }, sdk);
  assert.ok(result.trace.some((event) => event.text === 'Model reads: Tool error: Failed to fetch'));
  assert.equal(result.orders.length, 2);
});

test('a crash after the charge leaves a charge with no order, except in the draft shop', async () => {
  assert.ok((await broken({ shop: 'unique-key', model: 'cautious',
    faults: [{ kind: 'crash', call: 0, point: 'after-charge' }] })).includes('paid-for-nothing'));
  assert.deepEqual(await broken({ shop: 'draft', model: 'cautious',
    faults: [{ kind: 'crash', call: 1, point: 'after-charge' }] }), []);
});

test('no single fault makes the draft shop order or charge twice', async () => {
  const tally = emptyTally();
  for (const group of groups('draft')) {
    await sweep(group, 1, sdk, (outcome) => count(tally, outcome));
  }
  assert.ok(tally.runs > 1000, `only ${tally.runs} schedules`);
  assert.deepEqual(Object.keys(tally.checks), ['false-failure']);
});
