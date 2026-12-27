// The simulator in a thread of its own, since a run takes over the timers and the clock of its realm, which the page
// and its chat need. Requests run one after the other, as one realm runs one simulation at a time.

import type * as AiConnect from '@tensorpass/aiconnect';
import { count, emptyTally, groups, sweep } from '../../src/explore.ts';
import type { Tally } from '../../src/explore.ts';
import type { Check } from '../../src/oracle.ts';
import type { Plan, ShopName } from '../../src/plan.ts';
import { runPlan } from '../../src/run.ts';
import type { RunResult } from '../../src/run.ts';
import { shrink } from '../../src/shrink.ts';

export type Build = 'npm' | 'main';

export type Job =
  | { kind: 'run'; build: Build; plan: Plan }
  | { kind: 'shrink'; build: Build; plan: Plan; check: Check }
  | { kind: 'search'; build: Build; shop: ShopName };

export interface JobResults {
  run: RunResult;
  shrink: RunResult;
  search: Tally;
}

const builds: Record<Build, () => Promise<typeof AiConnect>> = {
  npm: () => import('@tensorpass/aiconnect'),
  main: () => import('aiconnect-main'),
};

async function work(job: Job): Promise<RunResult | Tally> {
  const sdk = await builds[job.build]();
  if (job.kind === 'run') {
    return runPlan(job.plan, sdk);
  }
  if (job.kind === 'shrink') {
    return (await shrink(job.plan, job.check, sdk)).result;
  }
  const tally = emptyTally();
  for (const group of groups(job.shop)) {
    await sweep(group, 1, sdk, (outcome) => count(tally, outcome));
  }
  return tally;
}

let queue: Promise<unknown> = Promise.resolve();

self.onmessage = ({ data: { id, job } }: MessageEvent<{ id: number; job: Job }>) => {
  queue = queue.then(() => work(job)).then(
    (result) => self.postMessage({ id, result }),
    (error: unknown) => self.postMessage({ id, error: error instanceof Error ? error.message : String(error) }),
  );
};
