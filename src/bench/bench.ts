// Runs the experiment. Each simulation has a thread of its own, since a run takes over its realm's clock, and every
// question to a model comes back to this thread, whose gateway holds the recordings and the budget.

import { Worker } from 'node:worker_threads';
import { decide } from '../world/model.ts';
import type { Trial } from './design.ts';
import { Stopped } from './gateway.ts';
import type { Gateway, Price, Send } from './gateway.ts';
import type { TrialResult } from './trial.ts';
import { readWire } from './wire.ts';
import type { WireAnswer, WireRequest } from './wire.ts';

export type FromWorker =
  | { kind: 'ready' }
  | { kind: 'ask'; id: number; request: WireRequest; sample: number }
  | { kind: 'result'; result: TrialResult }
  | { kind: 'failed'; error: string };

export type ToWorker =
  | { kind: 'trial'; trial: Trial }
  | { kind: 'answer'; id: number; answer: WireAnswer }
  | { kind: 'refusal'; id: number; error: string };

export interface BenchOptions {
  trials: readonly Trial[];
  gateway: Gateway;
  sdkPath?: string;
  workers: number;
  onProgress?: (done: number, all: number) => void;
}

export interface BenchOutcome {
  results: TrialResult[];
  // The runs a provider's error ended, each with its reason.
  failed: string[];
  // Why it ended before its last run, if it did.
  stopped: string | null;
}

export async function runBench({ trials, gateway, sdkPath, workers, onProgress }: BenchOptions): Promise<BenchOutcome> {
  const waiting = [...trials];
  const outcome: BenchOutcome = { results: [], failed: [], stopped: null };
  let done = 0;
  await Promise.all(Array.from({ length: Math.min(workers, waiting.length) }, () => new Promise<void>((resolve, reject) => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { workerData: { sdkPath } });
    const tell = (message: ToWorker) => worker.postMessage(message);
    const next = () => {
      const trial = outcome.stopped ? undefined : waiting.shift();
      if (trial) {
        tell({ kind: 'trial', trial });
      } else {
        void worker.terminate().then(() => resolve());
      }
    };
    worker.on('error', reject);
    worker.on('message', (message: FromWorker) => {
      if (message.kind === 'ask') {
        gateway.ask(message.request, message.sample).then(
          (answer) => tell({ kind: 'answer', id: message.id, answer }),
          (error: Error) => {
            if (error instanceof Stopped) {
              outcome.stopped ??= error.message;
            }
            tell({ kind: 'refusal', id: message.id, error: error.message });
          },
        );
        return;
      }
      if (message.kind === 'result') {
        outcome.results.push(message.result);
      } else if (message.kind === 'failed') {
        outcome.failed.push(message.error);
      }
      if (message.kind !== 'ready') {
        done += 1;
        onProgress?.(done, trials.length);
      }
      next();
    });
  })));
  const order = new Map(trials.map((trial, at) => [JSON.stringify(Object.values(trial)), at]));
  const placeOf = ({ model, shop, instructions, case: name, sample }: TrialResult) => (
    order.get(JSON.stringify([model, shop, instructions, name, sample])) ?? 0
  );
  outcome.results.sort((a, b) => placeOf(a) - placeOf(b));
  return outcome;
}

const CHARS_PER_TOKEN = 4;
// A tool call or a short answer, with some reasoning before it.
const ANSWER_TOKENS = 300;

// The scripted model behind the same gateway: it costs nothing, runs every part of the experiment but the models, and
// says about what the real one will cost.
export function rehearsal(prices: ReadonlyMap<string, Price>): Send {
  return async (request) => {
    const step = decide(readWire(request), (request.tools ?? []).map((tool) => tool.function.name), 'careful');
    const price = prices.get(request.model) ?? { input: 0, output: 0 };
    const cost = (JSON.stringify(request).length / CHARS_PER_TOKEN) * price.input + ANSWER_TOKENS * price.output;
    if ('say' in step) {
      return { cost, answer: { finish_reason: 'stop', message: { role: 'assistant', content: step.say } } };
    }
    return { cost, answer: { finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [
      { id: 'any', type: 'function', function: { name: step.call, arguments: JSON.stringify(step.args) } },
    ] } } };
  };
}
