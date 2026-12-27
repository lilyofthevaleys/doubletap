// Records the full search for the web page: every schedule of up to two faults on the installed AI Connect and on
// .sdk/main. The two searches take about a minute and a half together on an 8 core laptop.
//   node scripts/results.mjs [npm.json main.json]     with the two outputs of `doubletap check --json`, reads them

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SHOPS } from '../src/plan.ts';
import { sweepShops } from '../src/pool.ts';

const root = join(import.meta.dirname, '..');
const given = process.argv.slice(2);
const search = async (sdkPath) => Object.fromEntries(await sweepShops({ shops: SHOPS, depth: 2, sdkPath }));
const [npm, main] = given.length === 2 ? given.map((file) => JSON.parse(readFileSync(file, 'utf8')).shops)
  : [await search(undefined), await search(join(root, '.sdk/main'))];

const compact = (shops) => Object.fromEntries(Object.entries(shops).map(([shop, { runs, failing, checks }]) => [shop, {
  runs, failing, checks: Object.fromEntries(Object.entries(checks).map(([check, { count, first }]) => (
    [check, { count, plan: first.plan }]
  ))),
}]));
writeFileSync(join(root, 'web/src/results.json'), `${JSON.stringify({ npm: compact(npm), main: compact(main) }, null, 1)}\n`);
