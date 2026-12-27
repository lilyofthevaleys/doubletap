// The promise everything else rests on: a plan is one run.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomPlan } from '../src/explore.ts';
import { runPlan } from '../src/run.ts';
import { loadSdk } from '../src/sdk.ts';

const sdk = await loadSdk();

test('the same plan gives the same trace, however long the clock waits at each instant', async () => {
  for (let seed = 1; seed <= 250; seed += 1) {
    const plan = randomPlan(seed);
    const [once, slower] = [await runPlan(plan, sdk), await runPlan(plan, sdk, { quietTurns: 5 })];
    assert.equal(once.hash, slower.hash, `seed ${seed}`);
  }
});

test('the same plan gives the same trace while the machine is busy with other work', async () => {
  const noise = setInterval(() => {
    // `performance.now` stands still during a run, so the noise reads the clock of the process.
    const until = process.hrtime.bigint() + 2_000_000n;
    while (process.hrtime.bigint() < until);
  }, 1);
  try {
    for (let seed = 1; seed <= 60; seed += 1) {
      const plan = randomPlan(seed);
      assert.equal((await runPlan(plan, sdk)).hash, (await runPlan(plan, sdk)).hash, `seed ${seed}`);
    }
  } finally {
    clearInterval(noise);
  }
});
