import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomPlan } from '../src/explore.ts';
import { DEFAULT_PLAN } from '../src/plan.ts';
import { runPlan } from '../src/run.ts';
import { loadSdk } from '../src/sdk.ts';
import { shrink, simplerPlans } from '../src/shrink.ts';

const sdk = await loadSdk();

test('a shrunk plan breaks the same check, and nothing simpler does', async () => {
  let shrunk = 0;
  for (let seed = 1; shrunk < 6; seed += 1) {
    const plan = randomPlan(seed, 'unique-key');
    const broken = (await runPlan(plan, sdk)).violations[0]?.check;
    if (!broken || plan.faults.length < 2) {
      continue;
    }
    shrunk += 1;
    const { result } = await shrink(plan, broken, sdk);
    assert.ok(result.violations.some((violation) => violation.check === broken));
    for (const simpler of simplerPlans(result.plan)) {
      const { violations } = await runPlan(simpler, sdk);
      assert.ok(!violations.some((violation) => violation.check === broken), JSON.stringify(simpler));
    }
  }
});

test('a plan that breaks nothing cannot be shrunk', async () => {
  await assert.rejects(shrink(DEFAULT_PLAN, 'double-order', sdk), /does not break/);
});
