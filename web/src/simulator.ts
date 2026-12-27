import type { Job, JobResults } from './simulator.worker.ts';

interface Waiting {
  resolve: (value: never) => void;
  reject: (error: Error) => void;
}

const waiting = new Map<number, Waiting>();
let nextId = 1;

const worker = new Worker(new URL('./simulator.worker.ts', import.meta.url), { type: 'module' });
worker.onmessage = ({ data }: MessageEvent<{ id: number; result?: unknown; error?: string }>) => {
  const held = waiting.get(data.id);
  waiting.delete(data.id);
  if (data.error === undefined) {
    held?.resolve(data.result as never);
  } else {
    held?.reject(new Error(data.error));
  }
};
worker.onerror = (event) => {
  for (const held of waiting.values()) {
    held.reject(new Error(event.message || 'The simulator could not start'));
  }
  waiting.clear();
};

export function simulate<K extends Job['kind']>(job: Extract<Job, { kind: K }>): Promise<JobResults[K]> {
  const id = nextId;
  nextId += 1;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    worker.postMessage({ id, job });
  });
}
