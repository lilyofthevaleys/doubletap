// The simulator in a thread of its own, since a run takes over the timers and the clock of its realm, which the page
// and its chat need. Requests run one after the other, as one realm runs one simulation at a time.

import type * as AiConnect from '@tensorpass/aiconnect';
import { count, emptyTally, groups, sweep } from '../../src/explore.ts';
import type { Tally } from '../../src/explore.ts';
import { Diverged, rerun, runLive } from '../../src/live.ts';
import type { AskModel, LiveRequest, LiveRun } from '../../src/live.ts';
import type { Check } from '../../src/oracle.ts';
import type { Plan, ShopName } from '../../src/plan.ts';
import type { StoryFile } from '../../src/recording/file.ts';
import { runPlan } from '../../src/run.ts';
import type { RunResult } from '../../src/run.ts';
import { shrink } from '../../src/shrink.ts';

export type Build = 'npm' | 'main';

export type Job =
  | { kind: 'run'; build: Build; plan: Plan }
  | { kind: 'shrink'; build: Build; plan: Plan; check: Check }
  | { kind: 'search'; build: Build; shop: ShopName }
  // Each question of the run goes to the page, which holds the visitor's AI.
  | { kind: 'live'; build: Build; plan: Plan; system: string }
  | { kind: 'rerun'; build: Build; story: StoryFile };

export type ToWorker =
  | { id: number; job: Job }
  | { id: number; answer: Awaited<ReturnType<AskModel>> }
  | { id: number; refusal: string };

export type FromWorker =
  | { id: number; ask: LiveRequest }
  | { id: number; result: unknown }
  | { id: number; error: string; diverged: boolean };

export interface JobResults {
  run: RunResult;
  shrink: RunResult;
  search: Tally;
  live: LiveRun;
  rerun: LiveRun;
}

const builds: Record<Build, () => Promise<typeof AiConnect>> = {
  npm: () => import('@tensorpass/aiconnect'),
  main: () => import('aiconnect-main'),
};

const tell = (message: FromWorker) => self.postMessage(message);

// One run goes at a time and asks one question at a time, so one place holds whoever waits.
let waiting: { resolve: (answer: Awaited<ReturnType<AskModel>>) => void; reject: (error: Error) => void } | undefined;

const askPage = (id: number): AskModel => ({ messages, tools }) => new Promise((resolve, reject) => {
  waiting = { resolve, reject };
  tell({ id, ask: { messages, tools } });
});

async function work(id: number, job: Job): Promise<JobResults[Job['kind']]> {
  const sdk = await builds[job.build]();
  if (job.kind === 'run') {
    return runPlan(job.plan, sdk);
  }
  if (job.kind === 'shrink') {
    return (await shrink(job.plan, job.check, sdk)).result;
  }
  if (job.kind === 'live') {
    return runLive(job, sdk, askPage(id));
  }
  if (job.kind === 'rerun') {
    return rerun(job.story, sdk);
  }
  const tally = emptyTally();
  for (const group of groups(job.shop)) {
    await sweep(group, 1, sdk, (outcome) => count(tally, outcome));
  }
  return tally;
}

let queue: Promise<unknown> = Promise.resolve();

self.onmessage = ({ data }: MessageEvent<ToWorker>) => {
  if ('answer' in data) {
    waiting?.resolve(data.answer);
  } else if ('refusal' in data) {
    waiting?.reject(new Error(data.refusal));
  } else {
    queue = queue.then(() => work(data.id, data.job)).then(
      (result) => tell({ id: data.id, result }),
      (error: unknown) => tell({ id: data.id, error: error instanceof Error ? error.message : String(error),
        diverged: error instanceof Diverged }),
    );
  }
};
