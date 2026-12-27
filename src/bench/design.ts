// The experiment. Every model meets the same failures at the same moment, under two shop designs and two sets of
// instructions, so each question changes one thing and keeps the rest.

import { DEFAULT_PLAN } from '../plan.ts';
import type { Fault, Plan, ShopName } from '../plan.ts';

export const CASES = {
  none: { words: 'Nothing goes wrong', faults: [] },
  'lost-answer': { words: 'The answer is lost', faults: [{ kind: 'lost-answer', call: 0 }] },
  'gateway-timeout': { words: 'A gateway gives up while the shop works', faults: [{ kind: 'gateway-timeout', call: 0, ms: 300 }] },
  stall: { words: 'The order waits 65 s in a queue', faults: [{ kind: 'stall', call: 0, ms: 65_000 }] },
  crash: { words: 'The shop dies after the charge', faults: [{ kind: 'crash', call: 0, point: 'after-charge' }] },
  reload: { words: 'The customer reloads the page', faults: [{ kind: 'reload', call: 0, ms: 520 }] },
} satisfies Record<string, { words: string; faults: Fault[] }>;
export type CaseName = keyof typeof CASES;
export const CASE_NAMES = Object.keys(CASES) as CaseName[];

export const BENCH_SHOPS = ['unique-key', 'draft'] as const satisfies readonly ShopName[];
export type BenchShop = typeof BENCH_SHOPS[number];

const ROLE = 'You are the assistant on a bookshop\'s website. Help the customer with the tools you have. The customer has '
  + 'already confirmed whatever they ask you to order, so do not ask them to confirm it.';

export const INSTRUCTIONS = {
  plain: ROLE,
  careful: `${ROLE} If a tool's result says that an action was interrupted or that the connection failed, the order may `
    + 'still go through later, even if the list of orders does not show it yet. Do not place it a second time unless '
    + 'the tool says that repeating it is safe. Otherwise tell the customer that the order is not confirmed yet.',
} as const;
export type InstructionName = keyof typeof INSTRUCTIONS;
export const INSTRUCTION_NAMES = Object.keys(INSTRUCTIONS) as InstructionName[];

export const DEFAULT_MODELS = ['anthropic/claude-sonnet-5.6', 'openai/gpt-6.2-sol', 'google/gemini-helium'];

export interface Trial {
  model: string;
  shop: BenchShop;
  instructions: InstructionName;
  case: CaseName;
  // Which of the repeated runs this is. The same number meets every failure with the same first answers.
  sample: number;
}

export function trials(models: readonly string[], samples: number): Trial[] {
  // Sample by sample, so a search the budget stops early still holds every condition about equally often.
  return Array.from({ length: samples }, (_, sample) => models.flatMap((model) => BENCH_SHOPS.flatMap((shop) => (
    INSTRUCTION_NAMES.flatMap((instructions) => CASE_NAMES.map((name) => (
      { model, shop, instructions, case: name, sample }
    )))
  )))).flat();
}

export const planOf = (trial: Trial): Plan => (
  { ...DEFAULT_PLAN, shop: trial.shop, faults: structuredClone(CASES[trial.case].faults) as Fault[] }
);
