// Loads the build of AI Connect to test: the installed one, or one from a folder, such as a checkout of its repository
// with a pull request applied.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Sdk } from './world/page.ts';

export interface LoadedSdk extends Sdk {
  label: string;
}

function entryOf(path: string): string {
  const full = resolve(path);
  if (!existsSync(full)) {
    throw new Error(`There is no AI Connect build at ${full}`);
  }
  if (!statSync(full).isDirectory()) {
    return full;
  }
  const entry = ['dist/index.js', 'packages/core/dist/index.js'].map((file) => join(full, file)).find(existsSync);
  if (!entry) {
    throw new Error(`${full} holds no dist/index.js. Run its build first.`);
  }
  return entry;
}

export async function loadSdk(path?: string): Promise<LoadedSdk> {
  const url = path ? pathToFileURL(entryOf(path)).href : import.meta.resolve('@tensorpass/aiconnect');
  const { runConversation, McpToolSource } = await import(url) as Sdk;
  if (typeof runConversation !== 'function' || typeof McpToolSource !== 'function') {
    throw new Error(`${url} does not export runConversation and McpToolSource`);
  }
  const { version } = JSON.parse(readFileSync(new URL('../package.json', url), 'utf8')) as { version: string };
  return { runConversation, McpToolSource, label: path ? `${version} from ${basename(resolve(path))}` : version };
}
