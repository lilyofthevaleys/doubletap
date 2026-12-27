import assert from 'node:assert/strict';
import { test } from 'node:test';
import { count, emptyTally, groups, randomPlan, sweep } from '../src/explore.ts';
import { runPlan } from '../src/run.ts';
import { loadSdk } from '../src/sdk.ts';
import type { TraceEvent } from '../src/world/trace.ts';

const sdk = await loadSdk();
const texts = (trace: TraceEvent[]) => trace.map(({ at, text }) => `${at} ${text}`);

test('a deadline no request reaches changes nothing, as the search assumes', async () => {
  let same = 0;
  for (let seed = 1; seed <= 150; seed += 1) {
    const plan = { ...randomPlan(seed), siteDeadlineMs: null };
    const patient = await runPlan(plan, sdk);
    if (patient.slowestRequestMs < 10_000) {
      const strict = await runPlan({ ...plan, siteDeadlineMs: 10_000 }, sdk);
      assert.equal(strict.hash, patient.hash, `seed ${seed}`);
      assert.deepEqual(strict.violations, patient.violations, `seed ${seed}`);
      same += 1;
    }
  }
  assert.ok(same > 50, `only ${same} plans tried it`);
});

test('an attentive visitor who sees no second card does what a trusting one does, as the search assumes', async () => {
  let same = 0;
  for (let seed = 1; seed <= 150; seed += 1) {
    const plan = { ...randomPlan(seed), approval: 'always' as const };
    const trusting = await runPlan(plan, sdk);
    if (!trusting.repeatedCard) {
      const attentive = await runPlan({ ...plan, approval: 'attentive' }, sdk);
      assert.deepEqual(texts(attentive.trace), texts(trusting.trace), `seed ${seed}`);
      assert.deepEqual(attentive.violations, trusting.violations, `seed ${seed}`);
      same += 1;
    }
  }
  assert.ok(same > 30, `only ${same} plans tried it`);
});

test('the search counts what running every plan by itself counts', async () => {
  const group = groups('time-window')[3]!;
  const [quick, slow] = [emptyTally(), emptyTally()];
  const plans: Parameters<typeof runPlan>[0][] = [];
  await sweep(group, 1, sdk, (outcome) => {
    count(quick, outcome);
    plans.push(outcome.plan);
  });
  for (const plan of plans) {
    count(slow, await runPlan(plan, sdk));
  }
  assert.ok(quick.runs > 50);
  assert.deepEqual(quick, slow);
});
