import { parentPort, workerData } from 'node:worker_threads';
import { count, emptyTally, sweep } from './explore.ts';
import type { Job } from './pool.ts';
import { loadSdk } from './sdk.ts';

const sdk = await loadSdk((workerData as { sdkPath?: string }).sdkPath);

parentPort!.on('message', async ({ group, depth }: Job) => {
  const tally = emptyTally();
  await sweep(group, depth, sdk, (result) => count(tally, result));
  parentPort!.postMessage(tally);
});
parentPort!.postMessage('ready');
