#!/usr/bin/env node
// The command line. `check` searches, `run` replays one plan, `shrink` reduces one, `fuzz` tries random ones, `probe`
// tests a real server and `serve` runs one of the shops.

import { readFileSync } from 'node:fs';
import { parseArgs, styleText } from 'node:util';
import { randomPlan } from './explore.ts';
import type { Tally } from './explore.ts';
import { decodePlan, encodePlan } from './link.ts';
import { rerun } from './live.ts';
import { CHECKS } from './oracle.ts';
import type { Check } from './oracle.ts';
import { describeFault, readPlan, SHOPS } from './plan.ts';
import type { Plan, ShopName } from './plan.ts';
import { sweepShops } from './pool.ts';
import { isLocal, probe } from './probe.ts';
import { FORMAT, readRunFile } from './recording/file.ts';
import { runPlan } from './run.ts';
import type { RunResult } from './run.ts';
import { loadSdk } from './sdk.ts';
import { serveShop } from './serve.ts';
import { shops } from './shops/index.ts';
import { shrink } from './shrink.ts';

const HELP = `doubletap: find the network failure that makes an AI agent place your order twice

  doubletap check [--shop <name>] [--depth 0|1|2] [--sdk <path>] [--json]
      Runs every schedule of up to <depth> faults (1 when left out). Exits 1 when a check breaks.
  doubletap run <plan> [--sdk <path>] [--json]
      Replays one plan. A plan is a .json file, its JSON, a replay link or the code at the end of one. A run saved on
      the web page works too: the recorded answers of its AI meet the build you name.
  doubletap shrink <plan> [--check <name>] [--sdk <path>]
      Reduces a failing plan to the smallest one that still fails.
  doubletap fuzz [--shop <name>] [--runs 500] [--seed 1] [--sdk <path>]
      Tries random plans of up to four faults at any time, and shrinks the first failure of each check.
  doubletap probe <url> --tool <name> --args <json> --count <tool> [--count-path <path>] [--header "Name: value"]
      Repeats, races and cuts a real tool call, and counts what it left behind. It writes to that server.
  doubletap serve [--shop <name>] [--port 4610]
      Serves one of the shops over HTTP on this machine.

  Shops: ${SHOPS.join(', ')}
  --sdk takes a checkout of AI Connect after its build. Without it, the installed package is tested.`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    shop: { type: 'string' }, depth: { type: 'string', default: '1' }, sdk: { type: 'string' },
    json: { type: 'boolean', default: false }, check: { type: 'string' }, runs: { type: 'string', default: '500' },
    seed: { type: 'string', default: '1' }, tool: { type: 'string' }, args: { type: 'string', default: '{}' },
    count: { type: 'string' }, 'count-path': { type: 'string' }, header: { type: 'string', multiple: true },
    'allow-remote': { type: 'boolean', default: false }, port: { type: 'string', default: '4610' },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

class Usage extends Error {}

function shopNamed(name: string | undefined): ShopName | undefined {
  if (name !== undefined && !SHOPS.includes(name as ShopName)) {
    throw new Usage(`There is no shop ${name}. The shops are ${SHOPS.join(', ')}.`);
  }
  return name as ShopName | undefined;
}

function numberOf(name: string, text: string, least: number, most: number): number {
  const value = Number(text);
  if (!Number.isInteger(value) || value < least || value > most) {
    throw new Usage(`--${name} takes a whole number from ${least} to ${most}`);
  }
  return value;
}

function planFrom(text: string | undefined): Plan {
  if (!text) {
    throw new Usage('Give a plan: a .json file, its JSON or a replay link');
  }
  if (text.endsWith('.json')) {
    return readPlan(JSON.parse(readFileSync(text, 'utf8')));
  }
  return text.trimStart().startsWith('{') ? readPlan(JSON.parse(text)) : decodePlan(text);
}

const print = (text = '') => console.log(text);
const good = (text: string) => styleText('green', text);
const bad = (text: string) => styleText('red', text);
const dim = (text: string) => styleText('dim', text);

function describe(plan: Plan): string {
  const orders = plan.orders === 1 ? 'one order' : 'two orders';
  const deadline = plan.siteDeadlineMs === null ? '' : `, ${plan.siteDeadlineMs} ms site deadline`;
  const faults = plan.faults.length === 0 ? ['nothing goes wrong'] : plan.faults.map(describeFault);
  return `${plan.model} model, approval ${plan.approval}, ${orders}${deadline}; ${faults.join('; ')}`;
}

function printRun(result: RunResult): void {
  const tones = { plain: (text: string) => text, fault: (text: string) => styleText('yellow', text),
    effect: (text: string) => styleText('cyan', text), bad };
  for (const event of result.trace) {
    print(`${dim(`${(event.at / 1000).toFixed(2).padStart(8)} s`)}  ${event.lane.padEnd(8)}  ${tones[event.tone](event.text)}`);
  }
  print();
  print(`Asked for ${result.plan.orders}, ${result.orders.length} written, card charged ${result.charges.length} `
    + `time${result.charges.length === 1 ? '' : 's'}.`);
  for (const { check, detail } of result.violations) {
    print(`${bad('BROKEN')}  ${check}: ${detail}`);
  }
  if (result.violations.length === 0) {
    print(good('Every check holds.'));
  }
}

function printTally(shop: ShopName, tally: Tally): void {
  const clean = tally.failing === 0;
  print(`\n${clean ? good('HOLDS ') : bad('BREAKS')}  ${shop}  ${dim(shops[shop].summary)}`);
  print(`        ${tally.runs} schedules, ${tally.failing} break a check`);
  for (const [check, { count, first }] of Object.entries(tally.checks)) {
    print(`        ${bad(check)} in ${count}. ${CHECKS[check as Check]}`);
    print(`          smallest: ${describe(first.plan)}`);
    print(dim(`          doubletap run ${encodePlan(first.plan)}`));
  }
}

async function check(): Promise<number> {
  const chosen = shopNamed(values.shop);
  const depth = numberOf('depth', values.depth, 0, 2) as 0 | 1 | 2;
  const { label } = await loadSdk(values.sdk);
  const tallies = await sweepShops({ shops: chosen ? [chosen] : SHOPS, depth,
    ...(values.sdk && { sdkPath: values.sdk }) });
  if (values.json) {
    print(JSON.stringify({ aiconnect: label, depth, shops: Object.fromEntries(tallies) }, null, 2));
  } else {
    print(`AI Connect ${label}, every schedule of up to ${depth} fault${depth === 1 ? '' : 's'}`);
    tallies.forEach((tally, shop) => printTally(shop, tally));
  }
  return [...tallies.values()].some((tally) => tally.failing > 0) ? 1 : 0;
}

async function resultOf(given: string | undefined): Promise<RunResult> {
  const sdk = await loadSdk(values.sdk);
  const written = given?.endsWith('.json') ? readFileSync(given, 'utf8') : '';
  if (!written.includes(`"${FORMAT}"`)) {
    return runPlan(planFrom(given), sdk);
  }
  const saved = readRunFile(written);
  if (saved.kind === 'chat') {
    throw new Usage('This file is a chat of another site, which can be read on the web page and not run again.');
  }
  return (await rerun(saved, sdk)).result;
}

async function run(): Promise<number> {
  const result = await resultOf(positionals[1]);
  if (values.json) {
    print(JSON.stringify(result, null, 2));
  } else {
    printRun(result);
  }
  return result.violations.length > 0 ? 1 : 0;
}

async function shrinkPlan(): Promise<number> {
  const plan = planFrom(positionals[1]);
  const sdk = await loadSdk(values.sdk);
  const broken = (values.check ?? (await runPlan(plan, sdk)).violations[0]?.check) as Check | undefined;
  if (!broken) {
    print(good('This plan breaks no check.'));
    return 0;
  }
  const { result, tried } = await shrink(plan, broken, sdk);
  print(`${broken}, after ${tried} runs: ${describe(result.plan)}`);
  print(encodePlan(result.plan));
  print();
  printRun(result);
  return 1;
}

async function fuzz(): Promise<number> {
  const shop = shopNamed(values.shop);
  const runs = numberOf('runs', values.runs, 1, 1_000_000);
  const from = numberOf('seed', values.seed, 0, 0xffff_ffff - runs);
  const sdk = await loadSdk(values.sdk);
  const found = new Map<string, RunResult>();
  let failing = 0;
  for (let seed = from; seed < from + runs; seed += 1) {
    const result = await runPlan(randomPlan(seed, shop), sdk);
    failing += result.violations.length > 0 ? 1 : 0;
    for (const { check: broken } of result.violations) {
      const id = `${result.plan.shop} ${broken}`;
      if (!found.has(id)) {
        found.set(id, (await shrink(result.plan, broken, sdk)).result);
      }
    }
  }
  print(`AI Connect ${sdk.label}: ${runs} random plans, ${failing} break a check`);
  for (const [id, result] of found) {
    print(`${bad(id)}  ${describe(result.plan)}`);
    print(dim(`  doubletap run ${encodePlan(result.plan)}`));
  }
  return failing > 0 ? 1 : 0;
}

async function probeServer(): Promise<number> {
  const url = positionals[1];
  if (!url || !values.tool || !values.count) {
    throw new Usage('probe needs an address, --tool and --count');
  }
  if (!isLocal(url) && !values['allow-remote']) {
    throw new Usage(`${new URL(url).hostname} is not this machine, and the probe places real orders there. Add `
      + '--allow-remote if it is your own test server.');
  }
  const headers = Object.fromEntries((values.header ?? []).map((line) => {
    const at = line.indexOf(':');
    if (at < 1) {
      throw new Usage(`--header takes "Name: value", not ${line}`);
    }
    return [line.slice(0, at).trim(), line.slice(at + 1).trim()];
  }));
  const findings = await probe({ url, tool: values.tool, args: JSON.parse(values.args) as Record<string, unknown>,
    countTool: values.count, headers, ...(values['count-path'] && { countPath: values['count-path'] }) });
  const marks = { pass: good('PASS'), fail: bad('FAIL'), note: styleText('yellow', 'NOTE') };
  for (const { name, verdict, detail } of findings) {
    print(`${marks[verdict]}  ${name}: ${detail}`);
  }
  return findings.some((finding) => finding.verdict === 'fail') ? 1 : 0;
}

async function serve(): Promise<number> {
  const shop = shopNamed(values.shop) ?? 'unique-key';
  const { url } = await serveShop(shop, numberOf('port', values.port, 0, 65_535));
  print(`${shop} is at ${url}\n${shops[shop].summary}`);
  return new Promise(() => {});
}

const COMMANDS: Record<string, () => Promise<number>> = {
  check, run, shrink: shrinkPlan, fuzz, probe: probeServer, serve,
};

const command = COMMANDS[positionals[0] ?? ''];
if (values.help || !command) {
  print(HELP);
  process.exitCode = values.help || positionals.length === 0 ? 0 : 2;
} else {
  try {
    process.exitCode = await command();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 2;
  }
}
