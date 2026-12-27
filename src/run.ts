// Runs one plan from the visitor's first question until nothing is left to happen, and judges what remains.

import type { ChatMessage, ProviderSession } from '@tensorpass/aiconnect';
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
const NEVER = -1;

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

export interface RunOptions {
  quietTurns?: number;
  // The model in place of the scripted one, made for this run's clock and trace.
  session?: (clock: VirtualClock, trace: Trace) => ProviderSession;
  system?: string;
  // Counts a fault's `call` among the calls to this tool alone. A real model may list the orders before it places one,
  // and a fault meant for the order would otherwise land on the list.
  aim?: string;
}

export interface RunMessages {
  messages: ChatMessage[];
}

export async function runPlan(asked: Plan, sdk: Sdk, options: RunOptions = {}): Promise<RunResult & RunMessages> {
  const { quietTurns, session, system, aim } = options;
  // An aimed fault waits on a call that never comes until its own call is sent.
  const aimed = aim === undefined ? [] : asked.faults.map((fault) => ({ fault: { ...fault, call: NEVER }, nth: fault.call }));
  const plan = aim === undefined ? asked : { ...asked, faults: aimed.map(({ fault }) => fault) };
  let aimedCalls = 0;
  const clock = new VirtualClock(createRandom(plan.seed), quietTurns);
  const trace = new Trace(() => clock.now());
  const ledger = new Ledger();
  const backend = new Backend(clock, trace, ledger, shops[plan.shop], plan.faults);
  let calls = 0;
  const network = new Network(clock, trace, backend, plan.faults, (sent) => {
    calls += 1;
    if (sent.tool === aim) {
      aimed.filter(({ nth }) => nth === aimedCalls).forEach(({ fault }) => { fault.call = sent.call; });
      aimedCalls += 1;
    }
    page.sent(sent);
  });
  const page: Page = new Page(plan, sdk, clock, trace,
    session?.(clock, trace) ?? scriptedModel(plan.model, clock, trace), network.fetch, system);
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
    plan: asked, messages: page.messages, violations: judge(plan, ledger, page), trace: trace.events, hash: hashTrace(trace.events),
    orders: ledger.orders, charges: ledger.charges, calls,
    slowestRequestMs: page.slowestRequestMs, repeatedCard: page.repeatedCard, endedAt: clock.now(),
  };
}
