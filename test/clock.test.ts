import assert from 'node:assert/strict';
import { test } from 'node:test';
import { VirtualClock } from '../src/kernel/clock.ts';
import { createRandom } from '../src/kernel/random.ts';

async function simulated(work: (clock: VirtualClock) => void): Promise<VirtualClock> {
  const clock = new VirtualClock(createRandom(1));
  clock.install();
  try {
    work(clock);
    await clock.drain(1_000_000);
  } finally {
    clock.uninstall();
  }
  return clock;
}

test('timers run in the order of their time, then of their making', async () => {
  const seen: string[] = [];
  const clock = await simulated(() => {
    setTimeout(() => seen.push('late'), 60_000);
    setTimeout(() => seen.push('first'), 5);
    setTimeout(() => seen.push('second'), 5);
  });
  assert.deepEqual(seen, ['first', 'second', 'late']);
  assert.equal(clock.now(), 60_000);
});

test('a cleared timer never runs and an interval runs until it is cleared', async () => {
  let ticks = 0;
  await simulated(() => {
    clearTimeout(setTimeout(() => assert.fail('cleared'), 1));
    const every = setInterval(() => {
      ticks += 1;
      if (ticks === 3) {
        clearInterval(every);
      }
    }, 10);
  });
  assert.equal(ticks, 3);
});

test('dates and random bytes belong to the run, and the real ones come back', async () => {
  const real = [Date, setTimeout, Math.random, crypto.randomUUID, Response.prototype.text];
  const read = async () => {
    const seen: unknown[] = [];
    await simulated(() => {
      setTimeout(() => seen.push(new Date().toISOString(), Math.random(), crypto.randomUUID()), 1500);
    });
    return seen;
  };
  const [first, second] = [await read(), await read()];
  assert.equal(first[0], '2027-01-01T09:00:01.500Z');
  assert.match(String(first[2]), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.deepEqual(first, second);
  assert.deepEqual([Date, setTimeout, Math.random, crypto.randomUUID, Response.prototype.text], real);
});

test('one realm runs one simulation at a time', async () => {
  await simulated(() => {
    assert.throws(() => new VirtualClock(createRandom(2)).install(), /Another simulation/);
  });
});
