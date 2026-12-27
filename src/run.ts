// Runs one plan from the visitor's first question until nothing is left to happen, and judges what remains.

import { VirtualClock } from './kernel/clock.ts';
import { createRandom } from './kernel/random.ts';
import { judge } from './oracle.ts';
import type { Violation } from './oracle.ts';
import type { Plan } from './plan.ts';
import { shops } from './shops/index.ts';
import { Backend } from './world/backend.ts';
import { Ledger } from './world/ledger.ts';
import type { Charge, Order } from './world/ledger.ts';
import { scriptedModel } from './world/model.ts';
import { Network } from './world/network.ts';
import { Page } from './world/page.ts';
import type { Sdk } from './world/page.ts';
import { hashTrace, Trace } from './world/trace.ts';
import type { TraceEvent } from './world/trace.ts';

// Longer than any plan can keep a page waiting.
const LONGEST_RUN_MS = 3_600_000;

export interface RunResult {
  plan: Plan;
  violations: Violation[];
  trace: TraceEvent[];
  hash: string;
  orders: Order[];
  charges: Charge[];
  // How many `tools/call` requests the page sent, which says which calls a fault can still reach.
  calls: number;
  slowestRequestMs: number;
  repeatedCard: boolean;
  endedAt: number;
}

export async function runPlan(plan: Plan, sdk: Sdk, quietTurns?: number): Promise<RunResult> {
  const clock = new VirtualClock(createRandom(plan.seed), quietTurns);
  const trace = new Trace(() => clock.now());
  const ledger = new Ledger();
  const backend = new Backend(clock, trace, ledger, shops[plan.shop], plan.faults);
  let calls = 0;
  const network = new Network(clock, trace, backend, plan.faults, (sent) => {
    calls += 1;
    page.sent(sent);
  });
  const page: Page = new Page(plan, sdk, clock, trace, scriptedModel(plan.model, clock, trace), network.fetch);
  let failure: unknown;
  clock.install();
  try {
    page.visit().catch((error: unknown) => { failure = error; });
    await clock.drain(LONGEST_RUN_MS);
  } finally {
    clock.uninstall();
  }
  if (failure) {
    throw failure;
  }
  return {
    plan, violations: judge(plan, ledger, page), trace: trace.events, hash: hashTrace(trace.events),
    orders: ledger.orders, charges: ledger.charges, calls,
    slowestRequestMs: page.slowestRequestMs, repeatedCard: page.repeatedCard, endedAt: clock.now(),
  };
}
