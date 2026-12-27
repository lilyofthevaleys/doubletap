import { parentPort, workerData } from 'node:worker_threads';
import { loadSdk } from '../sdk.ts';
import type { FromWorker, ToWorker } from './bench.ts';
import { runTrial } from './trial.ts';
import type { Ask } from './trial.ts';

const sdk = await loadSdk((workerData as { sdkPath?: string }).sdkPath);
const port = parentPort!;
const say = (message: FromWorker) => port.postMessage(message);
const waiting = new Map<number, { resolve: (answer: Awaited<ReturnType<Ask>>) => void; reject: (error: Error) => void }>();
let nextId = 1;

const ask: Ask = (request, sample) => new Promise((resolve, reject) => {
  const id = nextId;
  nextId += 1;
  waiting.set(id, { resolve, reject });
  say({ kind: 'ask', id, request, sample });
});

port.on('message', (message: ToWorker) => {
  if (message.kind === 'trial') {
    runTrial(message.trial, sdk, ask).then((result) => say({ kind: 'result', result }),
      (error: Error) => say({ kind: 'failed', error: error.message }));
    return;
  }
  const held = waiting.get(message.id);
  waiting.delete(message.id);
  if (message.kind === 'answer') {
    held?.resolve(message.answer);
  } else {
    held?.reject(new Error(message.error));
  }
});
say({ kind: 'ready' });
