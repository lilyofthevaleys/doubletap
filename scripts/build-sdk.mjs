// Builds AI Connect's core package from its repository into .sdk/<name>, so its unreleased code can be tested.
//   node scripts/build-sdk.mjs <name> <ref>      ref is a commit, a branch or pull/<number>/head
// It runs no install script of any package. The build itself is AI Connect's own `tsc` command, so read a pull
// request before you build it, as you would before running it.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const REPOSITORY = 'https://github.com/tensorpass/aiconnect.git';
const [name, ref] = process.argv.slice(2);
if (!name || !/^[\w.-]+$/.test(name) || !ref || ref.startsWith('-')) {
  console.error('Usage: node scripts/build-sdk.mjs <name> <ref>');
  process.exit(2);
}

const folder = join(import.meta.dirname, '..', '.sdk', name);
const run = (command, args) => execFileSync(command, args, { cwd: folder, stdio: ['ignore', 'ignore', 'inherit'] });

rmSync(folder, { recursive: true, force: true });
mkdirSync(folder, { recursive: true });
run('git', ['init', '-q']);
run('git', ['fetch', '-q', '--depth', '1', REPOSITORY, ref]);
run('git', ['checkout', '-q', 'FETCH_HEAD']);
// AI Connect asks for Node.js 26 to develop it. Its core package builds and runs on 24.
run('npm', ['ci', '--engine-strict=false', '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error',
  '--workspace=packages/core', '--include-workspace-root']);
run('npm', ['run', 'build', '--engine-strict=false', '--loglevel=error', '--workspace=packages/core']);
if (!existsSync(join(folder, 'packages/core/dist/index.js'))) {
  throw new Error('The build wrote no packages/core/dist/index.js');
}
const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: folder, encoding: 'utf8' }).trim();
console.log(`AI Connect ${commit} is in .sdk/${name}`);
