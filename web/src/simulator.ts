import { Diverged } from '../../src/live.ts';
import type { AskModel } from '../../src/live.ts';
import type { FromWorker, Job, JobResults, ToWorker } from './simulator.worker.ts';

interface Waiting {
  resolve: (value: never) => void;
  reject: (error: Error) => void;
  ask?: AskModel;
  asked: number;
}

const waiting = new Map<number, Waiting>();
let nextId = 1;

const worker = new Worker(new URL('./simulator.worker.ts', import.meta.url), { type: 'module' });
const tell = (message: ToWorker) => worker.postMessage(message);

worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
  const { id } = data;
  const held = waiting.get(id);
  if ('ask' in data) {
    const answer = held?.ask?.(data.ask, held.asked) ?? Promise.reject(new Error('Nobody answers this run'));
    if (held) {
      held.asked += 1;
    }
    answer.then((given) => tell({ id, answer: given }),
      (error: unknown) => tell({ id, refusal: error instanceof Error ? error.message : String(error) }));
    return;
  }
  waiting.delete(id);
  if ('error' in data) {
    held?.reject(data.diverged ? new Diverged(data.error) : new Error(data.error));
  } else {
    held?.resolve(data.result as never);
  }
};
worker.onerror = (event) => {
  for (const held of waiting.values()) {
    held.reject(new Error(event.message || 'The simulator could not start'));
  }
  waiting.clear();
};

// `ask` answers the questions of a `live` job.
export function simulate<K extends Job['kind']>(job: Extract<Job, { kind: K }>, ask?: AskModel): Promise<JobResults[K]> {
  const id = nextId;
  nextId += 1;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject, asked: 0, ...(ask && { ask }) });
    tell({ id, job });
  });
}
