// Runs contexts on every core. A simulation owns the globals of its realm, so each worker thread runs one at a time.

import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import { groups, emptyTally, merge } from './explore.ts';
import type { Tally } from './explore.ts';
import type { Plan, ShopName } from './plan.ts';

export interface Job {
  shop: ShopName;
  group: Plan[];
  depth: 0 | 1 | 2;
}

export interface SweepOptions {
  shops: readonly ShopName[];
  depth: 0 | 1 | 2;
  sdkPath?: string;
  workers?: number;
}

export async function sweepShops({ shops, depth, sdkPath, workers }: SweepOptions): Promise<Map<ShopName, Tally>> {
  const tallies = new Map(shops.map((shop) => [shop, emptyTally()]));
  const jobs: Job[] = shops.flatMap((shop) => groups(shop).map((group) => ({ shop, group, depth })));
  // Half the cores: past that, the workers wait for memory and the whole search gets slower.
  const size = Math.min(jobs.length, workers ?? Math.ceil(availableParallelism() / 2));
  await Promise.all(Array.from({ length: size }, () => new Promise<void>((resolve, reject) => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { workerData: { sdkPath } });
    let job: Job | undefined;
    const give = () => {
      job = jobs.shift();
      if (job) {
        worker.postMessage(job);
      } else {
        void worker.terminate().then(() => resolve());
      }
    };
    worker.on('message', (tally: Tally | 'ready') => {
      if (tally !== 'ready' && job) {
        merge(tallies.get(job.shop)!, tally);
      }
      give();
    });
    worker.on('error', reject);
  })));
  return tallies;
}
