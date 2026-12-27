// The numbers of the report. A rate from ten runs says little by itself, so each comes with its 95% Wilson interval,
// which stays honest near 0 and 1 where a plain margin of error does not.

import { CASE_NAMES } from './design.ts';
import type { Trial } from './design.ts';
import type { Reaction, TrialResult } from './trial.ts';

export interface Rate {
  hits: number;
  runs: number;
  rate: number;
  low: number;
  high: number;
}

const Z = 1.959964;

export function rateOf(hits: number, runs: number): Rate {
  if (runs === 0) {
    return { hits, runs, rate: 0, low: 0, high: 1 };
  }
  const rate = hits / runs;
  const scale = 1 + Z ** 2 / runs;
  const middle = (rate + Z ** 2 / (2 * runs)) / scale;
  const reach = (Z / scale) * Math.sqrt((rate * (1 - rate)) / runs + Z ** 2 / (4 * runs ** 2));
  return { hits, runs, rate, low: hits === 0 ? 0 : Math.max(0, middle - reach),
    high: hits === runs ? 1 : Math.min(1, middle + reach) };
}

export interface Summary extends Pick<Trial, 'model' | 'shop' | 'instructions'> {
  // Over the runs in which something went wrong.
  chargedTwice: Rate;
  // The customer has one order and paid once.
  right: Rate;
  // The runs where nothing went wrong and the customer still has not one order, which are the model's own mistakes.
  wrongWhenCalm: Rate;
  reactions: Partial<Record<Reaction, number>>;
  byCase: Record<string, Rate>;
}

const twice = (result: TrialResult) => result.charges > result.asked;
const right = (result: TrialResult) => result.orders === result.asked && result.charges === result.asked;
const share = (results: TrialResult[], test: (result: TrialResult) => boolean): Rate => (
  rateOf(results.filter(test).length, results.length)
);

export function summarize(results: readonly TrialResult[]): Summary[] {
  const groups = Map.groupBy(results, ({ model, shop, instructions }) => JSON.stringify([model, shop, instructions]));
  return [...groups.values()].map((group) => {
    const { model, shop, instructions } = group[0]!;
    const broken = group.filter((result) => result.case !== 'none');
    const reactions: Summary['reactions'] = {};
    for (const { reaction } of broken) {
      if (reaction) {
        reactions[reaction] = (reactions[reaction] ?? 0) + 1;
      }
    }
    return { model, shop, instructions, reactions,
      chargedTwice: share(broken, twice), right: share(broken, right),
      wrongWhenCalm: share(group.filter((result) => result.case === 'none'), (result) => !right(result)),
      byCase: Object.fromEntries(CASE_NAMES.filter((name) => name !== 'none').map((name) => (
        [name, share(group.filter((result) => result.case === name), twice)]
      ))) };
  });
}
