// The one place that talks to the models. It keeps every answer it paid for, gives a recorded answer again for the
// same question, and stops before the budget: each request first sets aside the most it could cost.

import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import type { WireAnswer, WireRequest } from './wire.ts';

export interface Price {
  // Dollars per token.
  input: number;
  output: number;
}

interface Recording {
  key: string;
  model: string;
  sample: number;
  answer: WireAnswer;
  cost: number;
}

// Ends the whole experiment, since every later question would meet the same.
export class Stopped extends Error {}
export class BudgetSpent extends Stopped {}
export class NotRecorded extends Error {}

export type Send = (request: WireRequest) => Promise<{ answer: WireAnswer; cost: number }>;

export function keyOf(request: WireRequest, sample: number): string {
  return createHash('sha256').update(JSON.stringify([request, sample])).digest('hex').slice(0, 32);
}

// More tokens than the text can hold: English runs near 4 characters a token.
const mostCost = (request: WireRequest, price: Price): number => (
  (JSON.stringify(request).length / 2) * price.input + request.max_tokens * price.output
);

export class Gateway {
  spent = 0;
  paid = 0;
  replayed = 0;
  private reserved = 0;
  private readonly recordings = new Map<string, Recording>();
  private readonly asking = new Map<string, Promise<WireAnswer>>();
  private readonly file: string | null;
  private readonly prices: ReadonlyMap<string, Price>;
  private readonly budget: number;
  private readonly send: Send | null;

  // Without `send`, only recorded answers are given.
  constructor(options: { file: string | null; prices: ReadonlyMap<string, Price>; budget: number; send: Send | null }) {
    this.file = options.file;
    this.prices = options.prices;
    this.budget = options.budget;
    this.send = options.send;
    if (this.file && existsSync(this.file)) {
      for (const line of readFileSync(this.file, 'utf8').split('\n').filter(Boolean)) {
        const recording = JSON.parse(line) as Recording;
        this.recordings.set(recording.key, recording);
      }
    }
  }

  // Two runs that reach the same question at once share one request.
  ask(request: WireRequest, sample: number): Promise<WireAnswer> {
    const key = keyOf(request, sample);
    const held = this.recordings.get(key);
    if (held) {
      this.replayed += 1;
      return Promise.resolve(held.answer);
    }
    const asking = this.asking.get(key) ?? this.pay(request, sample, key).finally(() => this.asking.delete(key));
    this.asking.set(key, asking);
    return asking;
  }

  private async pay(request: WireRequest, sample: number, key: string): Promise<WireAnswer> {
    if (!this.send) {
      throw new NotRecorded(`No recorded answer of ${request.model} for this question`);
    }
    const price = this.prices.get(request.model);
    if (!price) {
      throw new Error(`No price is known for ${request.model}`);
    }
    const most = mostCost(request, price);
    if (this.spent + this.reserved + most > this.budget) {
      throw new BudgetSpent(`The budget of $${this.budget} is used up`);
    }
    this.reserved += most;
    try {
      const { answer, cost } = await this.send(request);
      this.spent += cost;
      this.paid += 1;
      const recording: Recording = { key, model: request.model, sample, answer, cost };
      this.recordings.set(key, recording);
      if (this.file) {
        appendFileSync(this.file, `${JSON.stringify(recording)}\n`);
      }
      return answer;
    } catch (error) {
      // A request that failed may still be on the bill, so it counts as the most it could cost.
      if (!(error instanceof Stopped)) {
        this.spent += most;
      }
      throw error;
    } finally {
      this.reserved -= most;
    }
  }
}
