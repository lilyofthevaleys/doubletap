import assert from 'node:assert/strict';
import { test } from 'node:test';
import { faultsOn, randomPlan } from '../src/explore.ts';
import { decodePlan, encodePlan } from '../src/link.ts';
import { DEFAULT_PLAN, describeFault, readPlan } from '../src/plan.ts';

test('a plan survives its link', () => {
  for (let seed = 0; seed < 300; seed += 1) {
    const plan = randomPlan(seed);
    assert.deepEqual(decodePlan(`https://example.com/#plan=${encodePlan(plan)}`), plan);
  }
});

test('a plan from outside is refused when anything in it is unknown', () => {
  const refused: [unknown, RegExp][] = [
    [null, /JSON object/], [[], /JSON object/], [{ v: 2 }, /version 1/], [{ shop: 'amazon' }, /shop must be/],
    [{ shop: '__proto__' }, /shop must be/], [{ orders: 3 }, /orders/], [{ orders: '1' }, /orders/],
    [{ seed: -1 }, /seed/], [{ siteDeadlineMs: 0 }, /siteDeadlineMs/], [{ faults: {} }, /faults/],
    [{ faults: Array(9).fill({ kind: 'lost-answer', call: 0 }) }, /at most 8/],
    [{ faults: [{ kind: 'fire', call: 0 }] }, /not a fault/], [{ faults: [{ kind: 'stall', call: 0 }] }, /ms/],
    [{ faults: [{ kind: 'stall', call: 0, ms: 1e12 }] }, /ms/], [{ faults: [null] }, /call/],
    [{ faults: [{ kind: 'crash', call: 0, point: 'never' }] }, /point/],
    [{ faults: [{ kind: 'duplicate', call: 0, copies: 1e9, gapMs: 0 }] }, /copies/],
  ];
  for (const [value, reason] of refused) {
    assert.throws(() => readPlan(value), reason, JSON.stringify(value));
  }
});

test('what a plan leaves out takes its default, and what it adds is dropped', () => {
  assert.deepEqual(readPlan({ shop: 'draft', extra: true }), { ...DEFAULT_PLAN, shop: 'draft' });
});

test('every fault is described in words', () => {
  for (const fault of faultsOn(0)) {
    assert.match(describeFault(fault), /^call 1: .{10,}/);
  }
});
