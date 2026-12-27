// Makes a failing plan as small as it gets. It tries one simplification at a time, keeps it when the same check still
// breaks, and starts over, until no simplification survives. The result is minimal in that sense: take any one thing
// out of it and the failure is gone.

import type { Check } from './oracle.ts';
import type { Fault, Plan } from './plan.ts';
import { runPlan } from './run.ts';
import type { RunResult } from './run.ts';
import type { Sdk } from './world/page.ts';

const ROUND_MS = [0, 200, 500, 1000, 2000, 5000, 10_000, 30_000, 65_000];

function simplerFaults(fault: Fault): Fault[] {
  const simpler: Fault[] = [];
  if ('ms' in fault) {
    simpler.push(...ROUND_MS.filter((ms) => ms < fault.ms).map((ms) => ({ ...fault, ms })));
  }
  if (fault.kind === 'duplicate') {
    if (fault.copies > 2) {
      simpler.push({ ...fault, copies: 2 });
    }
    simpler.push(...ROUND_MS.filter((gapMs) => gapMs < fault.gapMs).map((gapMs) => ({ ...fault, gapMs })));
  }
  if (fault.call > 0) {
    simpler.push({ ...fault, call: fault.call - 1 });
  }
  return simpler;
}

// The plans one step simpler than this one, the biggest step first.
export function simplerPlans(plan: Plan): Plan[] {
  const without = plan.faults.map((_, at) => ({ ...plan, faults: plan.faults.toSpliced(at, 1) }));
  const plainer: Plan[] = [];
  if (plan.siteDeadlineMs !== null) {
    plainer.push({ ...plan, siteDeadlineMs: null });
  }
  if (plan.orders > 1) {
    plainer.push({ ...plan, orders: 1 });
  }
  if (plan.approval !== 'off') {
    plainer.push({ ...plan, approval: 'off' });
  }
  if (plan.seed !== 1) {
    plainer.push({ ...plan, seed: 1 });
  }
  const smaller = plan.faults.flatMap((fault, at) => (
    simplerFaults(fault).map((simpler) => ({ ...plan, faults: plan.faults.with(at, simpler) }))
  ));
  return [...without, ...plainer, ...smaller];
}

export interface Shrunk {
  result: RunResult;
  tried: number;
}

export async function shrink(plan: Plan, check: Check, sdk: Sdk): Promise<Shrunk> {
  const breaks = (result: RunResult) => result.violations.some((violation) => violation.check === check);
  let best = await runPlan(plan, sdk);
  let tried = 1;
  if (!breaks(best)) {
    throw new Error(`This plan does not break the check ${check}`);
  }
  for (let shrunk = true; shrunk;) {
    shrunk = false;
    for (const candidate of simplerPlans(best.plan)) {
      const result = await runPlan(candidate, sdk);
      tried += 1;
      if (breaks(result)) {
        best = result;
        shrunk = true;
        break;
      }
    }
  }
  return { result: best, tried };
}
