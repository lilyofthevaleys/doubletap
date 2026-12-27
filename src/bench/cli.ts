// `npm run bench`: rehearses for free unless --pay names a budget.

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { loadSdk } from '../sdk.ts';
import { rehearsal, runBench } from './bench.ts';
import { CASE_NAMES, CASES, DEFAULT_MODELS, INSTRUCTIONS, trials } from './design.ts';
import { Gateway } from './gateway.ts';
import { openRouter, readPrices } from './openrouter.ts';
import { summarize } from './stats.ts';
import type { Rate, Summary } from './stats.ts';

const HELP = `npm run bench -- [--samples 10] [--models a,b] [--sdk .sdk/main] [--workers 4]

  (nothing)     Rehearses with a scripted model. Free. Prints about what the real run costs.
  --pay <usd>   Asks the real models and stops before this much is spent in this run. Needs OPENROUTER_API_KEY.
  --replay      Repeats the recorded run from bench/recordings.jsonl. Free, and needs no key.`;

const folder = join(import.meta.dirname, '../../bench');
const RECORDINGS = join(folder, 'recordings.jsonl');
const MOST_BUDGET = 200;

const { values } = parseArgs({ options: {
  samples: { type: 'string', default: '10' }, models: { type: 'string', default: DEFAULT_MODELS.join() },
  sdk: { type: 'string', default: '.sdk/main' }, workers: { type: 'string', default: '4' }, pay: { type: 'string' },
  replay: { type: 'boolean', default: false }, help: { type: 'boolean', short: 'h', default: false },
} });

const percent = ({ rate, low, high, runs }: Rate) => (runs === 0 ? 'no runs'
  : `${Math.round(rate * 100)}% (${Math.round(low * 100)} to ${Math.round(high * 100)})`);

function print(summaries: Summary[]): void {
  console.table(summaries.map((one) => ({ model: one.model, shop: one.shop, instructions: one.instructions,
    'charged twice': percent(one.chargedTwice), 'one order, paid once': percent(one.right),
    'wrong with no failure': percent(one.wrongWhenCalm) })));
  console.table(summaries.map((one) => ({ model: one.model, shop: one.shop, instructions: one.instructions,
    ...Object.fromEntries(Object.entries(one.byCase).map(([name, { hits, runs }]) => [name, `${hits}/${runs}`])) })));
  console.log('Charged twice, in the runs where something went wrong. Ranges are 95% Wilson intervals. They take the runs as '
    + 'independent, but the five failures of one sample share its first answers, so the true ranges are somewhat wider.');
}

async function main(): Promise<number> {
  if (values.help) {
    console.log(HELP);
    return 0;
  }
  const budget = values.pay === undefined ? Infinity : Number(values.pay);
  const [samples, workers] = [Number(values.samples), Number(values.workers)];
  if (!(budget > 0) || (values.pay !== undefined && budget > MOST_BUDGET) || (values.pay !== undefined && values.replay)
    || !Number.isInteger(samples) || samples < 1 || samples > 100 || !Number.isInteger(workers) || workers < 1 || workers > 16) {
    console.error(HELP);
    return 2;
  }
  const key = process.env.OPENROUTER_API_KEY;
  if (values.pay !== undefined && !key) {
    console.error('Set OPENROUTER_API_KEY, or put it in a file named .env in this folder. Git ignores that file.');
    return 2;
  }
  const models = values.models.split(',');
  const prices = values.replay ? new Map() : await readPrices(models);
  const real = values.pay !== undefined;
  const gateway = new Gateway({ file: real || values.replay ? RECORDINGS : null, prices, budget,
    send: values.replay ? null : real ? openRouter(key!, prices) : rehearsal(prices) });
  const { label } = await loadSdk(values.sdk);
  const all = trials(models, samples);
  const began = Date.now();
  const outcome = await runBench({ trials: all, gateway, sdkPath: values.sdk, workers, onProgress: (done, of) => {
    if (real && (done % 20 === 0 || done === of)) {
      console.log(`${done} of ${of} runs, $${gateway.spent.toFixed(2)} spent`);
    }
  } });
  const summaries = summarize(outcome.results);
  print(summaries);
  for (const [reason, times] of Map.groupBy(outcome.failed, (error) => error)) {
    console.log(`${times.length} runs left out: ${reason}`);
  }
  console.log(`${outcome.results.length} of ${all.length} runs in ${Math.round((Date.now() - began) / 1000)} s; `
    + `${gateway.paid} questions asked, ${gateway.replayed} answered from recordings.`);
  if (real) {
    console.log(`Spent $${gateway.spent.toFixed(2)} of $${budget}.`);
    writeFileSync(join(folder, 'results.json'), `${JSON.stringify({ date: new Date().toISOString().slice(0, 10),
      aiconnect: label, samples, instructions: INSTRUCTIONS, cases: Object.fromEntries(CASE_NAMES.map((name) => (
        [name, CASES[name].words]))), failed: outcome.failed.length, summaries, runs: outcome.results }, null, 1)}\n`);
    console.log(outcome.stopped ? `Stopped early: ${outcome.stopped}. The next run goes on from the recordings, with a new budget.`
      : 'Results are in bench/results.json.');
  } else if (!values.replay) {
    console.log(`This was a rehearsal with a scripted model. The real run costs about $${gateway.spent.toFixed(2)}, more `
      + 'if the models think for longer.');
  }
  return outcome.failed.length > 0 ? 1 : 0;
}

process.exitCode = await main().catch((error: Error) => {
  console.error(error.message);
  return 2;
});
