// The search. `schedules` walks every plan of one and two faults for a context, from the fewest faults up, so the
// first plan that breaks a check is one no simpler plan of that context breaks. A fault is only tried on a call the
// run really made: a fault on a call that never happens would count the same run twice.

import { createRandom } from './kernel/random.ts';
import type { Check } from './oracle.ts';
import { APPROVALS, CRASH_POINTS, DEFAULT_PLAN, MODELS, SHOPS } from './plan.ts';
import type { Fault, Plan, ShopName } from './plan.ts';
import { runPlan } from './run.ts';
import type { RunResult } from './run.ts';
import type { Sdk } from './world/page.ts';

// The calls faults are tried on. A question makes a handful, and the later ones repeat the earlier ones' code.
const CALLS = 4;

// The times sit on both sides of the limits that matter: the server's 490 ms of work, the model's 800 ms of thought
// and AI Connect's 60 seconds of silence.
export function faultsOn(call: number): Fault[] {
  return [
    { kind: 'lost-request', call },
    { kind: 'lost-answer', call },
    { kind: 'cut-answer', call },
    { kind: 'gateway-timeout', call, ms: 300 },
    { kind: 'duplicate', call, copies: 2, gapMs: 0 },
    { kind: 'duplicate', call, copies: 2, gapMs: 1000 },
    { kind: 'stall', call, ms: 5000 },
    { kind: 'stall', call, ms: 65_000 },
    ...CRASH_POINTS.map((point): Fault => ({ kind: 'crash', call, point })),
    { kind: 'reload', call, ms: 200 },
    { kind: 'reload', call, ms: 520 },
    { kind: 'stop', call, ms: 200 },
  ];
}

// The deadline a site's own `fetch` has, when it has one.
const DEADLINE_MS = 10_000;

// Every visitor, model and site a shop meets, the plainest first, in groups whose plans often run the same: a deadline
// that never fires and a visitor who never sees a second card change nothing.
export function groups(shop: ShopName): Plan[][] {
  const found: Plan[][] = [];
  for (const orders of [1, 2] as const) {
    for (const approvals of [['off'], ['always', 'attentive']] as const) {
      for (const model of MODELS) {
        found.push([null, DEADLINE_MS].flatMap((siteDeadlineMs) => (
          approvals.map((approval): Plan => ({ ...DEFAULT_PLAN, shop, model, approval, orders, siteDeadlineMs }))
        )));
      }
    }
  }
  return found;
}

export interface Witness {
  plan: Plan;
  detail: string;
}

export interface Tally {
  runs: number;
  failing: number;
  checks: Partial<Record<Check, { count: number; first: Witness }>>;
}

export const emptyTally = (): Tally => ({ runs: 0, failing: 0, checks: {} });

// How far a plan is from the plainest one that could show the same thing.
export function weight(plan: Plan): number {
  return plan.faults.length * 100 + (plan.siteDeadlineMs === null ? 0 : 50) + (plan.orders - 1) * 20
    + APPROVALS.indexOf(plan.approval) * 5 + MODELS.indexOf(plan.model);
}

function witness(tally: Tally, check: Check, count: number, first: Witness): void {
  const held = tally.checks[check];
  if (!held) {
    tally.checks[check] = { count, first };
    return;
  }
  held.count += count;
  if (weight(first.plan) < weight(held.first.plan)) {
    held.first = first;
  }
}

export function count(tally: Tally, result: Outcome): void {
  tally.runs += 1;
  tally.failing += result.violations.length > 0 ? 1 : 0;
  const seen = new Set<Check>();
  for (const { check, detail } of result.violations) {
    if (!seen.has(check)) {
      seen.add(check);
      witness(tally, check, 1, { plan: result.plan, detail });
    }
  }
}

export function merge(into: Tally, from: Tally): void {
  into.runs += from.runs;
  into.failing += from.failing;
  for (const [check, held] of Object.entries(from.checks)) {
    witness(into, check as Check, held.count, held.first);
  }
}

const sameSpot = (a: Fault, b: Fault): boolean => a.kind === b.kind && a.call === b.call;

// What the search keeps of a run.
export type Outcome = Pick<RunResult, 'plan' | 'violations' | 'calls' | 'slowestRequestMs' | 'repeatedCard'>;

// Runs a plan, or takes the outcome of a plainer one that ran the same. The two shortcuts are exact, and
// test/explore.test.ts holds them to the traces:
//   a site's deadline changes nothing when no request took that long without it
//   an attentive visitor does what one who always approves does until a second card for one order
class Runs {
  private readonly held = new Map<string, Outcome>();
  private readonly sdk: Sdk;

  constructor(sdk: Sdk) {
    this.sdk = sdk;
  }

  async outcome(plan: Plan): Promise<Outcome> {
    const id = `${plan.approval} ${plan.siteDeadlineMs} ${JSON.stringify(plan.faults)}`;
    const held = this.held.get(id) ?? await this.find(plan);
    this.held.set(id, held);
    return { ...held, plan };
  }

  private async find(plan: Plan): Promise<Outcome> {
    if (plan.approval === 'attentive') {
      const trusting = await this.outcome({ ...plan, approval: 'always' });
      if (!trusting.repeatedCard) {
        return trusting;
      }
    }
    if (plan.siteDeadlineMs !== null) {
      const patient = await this.outcome({ ...plan, siteDeadlineMs: null });
      if (patient.slowestRequestMs < plan.siteDeadlineMs) {
        return patient;
      }
    }
    const { violations, calls, slowestRequestMs, repeatedCard } = await runPlan(plan, this.sdk);
    return { plan, violations, calls, slowestRequestMs, repeatedCard };
  }
}

// Every plan of up to `depth` faults for each context of a group. A pair is reached from either of its faults, so one
// whose second fault is on a call only the first one brings about is found too.
export async function sweep(group: readonly Plan[], depth: 0 | 1 | 2, sdk: Sdk,
  each: (outcome: Outcome) => void): Promise<void> {
  const runs = new Runs(sdk);
  for (const context of group) {
    await sweepContext(context, depth, runs, each);
  }
}

async function sweepContext(context: Plan, depth: 0 | 1 | 2, runs: Runs,
  each: (outcome: Outcome) => void): Promise<void> {
  const seen = new Set<string>();
  let level: Fault[][] = [[]];
  for (let size = 0; size <= depth; size += 1) {
    const next: Fault[][] = [];
    for (const faults of level) {
      const outcome = await runs.outcome({ ...context, faults });
      each(outcome);
      const reached = size === depth ? 0 : Math.min(CALLS, outcome.calls);
      for (const fault of Array.from({ length: reached }, (_, call) => faultsOn(call)).flat()) {
        if (faults.some((held) => sameSpot(held, fault))) {
          continue;
        }
        const grown = [...faults, fault].sort((a, b) => a.call - b.call || a.kind.localeCompare(b.kind));
        const id = JSON.stringify(grown);
        if (!seen.has(id)) {
          seen.add(id);
          next.push(grown);
        }
      }
    }
    level = next;
  }
}

// A plan with up to four faults at any time, for what the sweep's fixed times would miss.
export function randomPlan(seed: number, shop?: ShopName): Plan {
  const random = createRandom(seed);
  const anyMs = () => random.pick([random.int(1000), random.int(10_000), random.int(120_000)]);
  const fault = (): Fault => {
    const chosen = random.pick(faultsOn(random.int(CALLS)));
    if (chosen.kind === 'duplicate') {
      return { ...chosen, copies: 2 + random.int(3), gapMs: anyMs() };
    }
    return 'ms' in chosen ? { ...chosen, ms: anyMs() } : chosen;
  };
  return {
    ...DEFAULT_PLAN,
    seed,
    shop: shop ?? random.pick(SHOPS),
    model: random.pick(MODELS),
    approval: random.pick(APPROVALS),
    orders: random.pick([1, 2] as const),
    siteDeadlineMs: random.pick([null, null, null, 100 + random.int(20_000)]),
    faults: Array.from({ length: 1 + random.int(4) }, fault),
  };
}
