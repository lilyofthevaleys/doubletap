// Sends a real MCP server what a browser and a network really do to one tool call, then counts what the tool left
// behind. It writes to the server it probes, so it takes a server on this machine unless told otherwise.

import { IDEMPOTENCY_KEY } from './shops/shop.ts';

export interface ProbeOptions {
  url: string;
  // The tool that acts, with the arguments of one harmless action.
  tool: string;
  args: Record<string, unknown>;
  // A tool that lists what exists, and the property of its JSON answer that holds the list.
  countTool: string;
  countArgs?: Record<string, unknown>;
  countPath?: string;
  headers?: Record<string, string>;
  // How long after sending the page hangs up, and how long the server gets to finish after that.
  hangUpMs?: number;
  settleMs?: number;
}

export interface Finding {
  name: string;
  verdict: 'pass' | 'fail' | 'note';
  detail: string;
}

interface RpcAnswer {
  result?: { content?: { type: string; text?: string }[]; isError?: boolean; structuredContent?: unknown };
  error?: { message: string };
}

const PROTOCOL = '2025-11-25';
const ANSWER_MS = 30_000;

export function isLocal(url: string): boolean {
  const { hostname } = new URL(url);
  return ['localhost', '127.0.0.1', '[::1]'].includes(hostname) || hostname.endsWith('.localhost');
}

// The JSON-RPC answer in a body that is JSON or an event stream.
export function readAnswer(body: string, type: string): RpcAnswer {
  if (!type.includes('text/event-stream')) {
    return JSON.parse(body) as RpcAnswer;
  }
  const messages = body.split(/\r?\n\r?\n/).map((event) => event.split(/\r?\n/)
    .filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n'))
    .filter(Boolean).map((data) => JSON.parse(data) as RpcAnswer);
  const answer = messages.find((message) => message.result || message.error);
  if (!answer) {
    throw new Error('The event stream ended without an answer');
  }
  return answer;
}

export function listIn(text: string, path?: string): unknown[] {
  const value = JSON.parse(text) as unknown;
  const found = path ? path.split('.').reduce<unknown>((held, key) => (held as Record<string, unknown>)?.[key], value)
    : [value, ...Object.values(value ?? {})].find(Array.isArray);
  if (!Array.isArray(found)) {
    throw new Error(`The count tool's answer holds no list${path ? ` at ${path}` : ''}: ${text.slice(0, 200)}`);
  }
  return found;
}

class Client {
  private id = 0;
  private session: string | undefined;
  private readonly options: ProbeOptions;

  constructor(options: ProbeOptions) {
    this.options = options;
  }

  private async post(message: object, signal?: AbortSignal): Promise<Response> {
    const response = await fetch(this.options.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream',
        'mcp-protocol-version': PROTOCOL, ...(this.session && { 'mcp-session-id': this.session }),
        ...this.options.headers },
      body: JSON.stringify({ jsonrpc: '2.0', ...message }),
      signal: signal ?? AbortSignal.timeout(ANSWER_MS),
    });
    if (!response.ok) {
      throw new Error(`The server answered ${response.status}: ${(await response.text()).slice(0, 200)}`);
    }
    return response;
  }

  async connect(): Promise<void> {
    this.id += 1;
    const response = await this.post({ id: this.id, method: 'initialize', params: { protocolVersion: PROTOCOL,
      capabilities: {}, clientInfo: { name: 'doubletap', version: '0.1.0' } } });
    this.session = response.headers.get('mcp-session-id') ?? undefined;
    readAnswer(await response.text(), response.headers.get('content-type') ?? '');
    await (await this.post({ method: 'notifications/initialized' })).body?.cancel();
  }

  async call(name: string, args: Record<string, unknown>, key: string, signal?: AbortSignal): Promise<string> {
    this.id += 1;
    const response = await this.post({ id: this.id, method: 'tools/call',
      params: { name, arguments: args, _meta: { [IDEMPOTENCY_KEY]: key } } }, signal);
    const { result, error } = readAnswer(await response.text(), response.headers.get('content-type') ?? '');
    const text = (result?.content ?? []).map((block) => block.text ?? '').join('\n')
      || JSON.stringify(result?.structuredContent ?? '');
    if (error || result?.isError) {
      throw new Error(error?.message ?? text);
    }
    return text;
  }
}

const pause = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });
const times = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

export async function probe(options: ProbeOptions): Promise<Finding[]> {
  const { tool, args, countTool, countArgs = {}, countPath, hangUpMs = 100, settleMs = 2000 } = options;
  const client = new Client(options);
  await client.connect();
  const count = async () => listIn(await client.call(countTool, countArgs, crypto.randomUUID()), countPath).length;
  const added = async (act: () => Promise<unknown>): Promise<number> => {
    const before = await count();
    await act();
    return await count() - before;
  };
  const findings: Finding[] = [];
  const once = (name: string, made: number, why: string) => {
    findings.push({ name, verdict: made === 1 ? 'pass' : 'fail',
      detail: made === 1 ? 'The tool acted once.' : `The tool acted ${times(made, 'time')}. ${why}` });
  };

  let first = '';
  const key = crypto.randomUUID();
  const plain = await added(async () => { first = await client.call(tool, args, key); });
  if (plain !== 1) {
    findings.push({ name: 'one call', verdict: 'fail', detail: `One call changed the count by ${plain}, so the count `
      + 'tool cannot judge this tool. Nothing else was tried.' });
    return findings;
  }
  findings.push({ name: 'one call', verdict: 'pass', detail: 'The tool acted once.' });

  let again = '';
  const late = await added(async () => {
    again = await client.call(tool, args, key).catch((error: Error) => `an error: ${error.message}`);
  });
  findings.push(late > 0
    ? { name: 'the same call, later', verdict: 'fail', detail: 'The tool acted again for a key it had already seen.' }
    : { name: 'the same call, later', verdict: again === first ? 'pass' : 'fail', detail: again === first
      ? 'The tool gave its first answer again.' : `The tool did not act, but its answer changed to ${again}` });

  const together = crypto.randomUUID();
  once('three copies at once', await added(async () => {
    await Promise.allSettled([1, 2, 3].map(() => client.call(tool, args, together)));
    await pause(settleMs);
  }), 'Checking the key and writing under it must be one step, such as a unique column.');

  const cut = crypto.randomUUID();
  once('hang up, then the same call', await added(async () => {
    await client.call(tool, args, cut, AbortSignal.timeout(hangUpMs)).catch(() => {});
    await client.call(tool, args, cut).catch(() => {});
    await pause(settleMs);
  }), 'The first copy was still running when the second one came.');

  const retried = await added(async () => {
    await client.call(tool, args, crypto.randomUUID()).catch(() => {});
    await client.call(tool, args, crypto.randomUUID()).catch(() => {});
  });
  findings.push({ name: 'the model asks again', verdict: 'note', detail: retried > 1
    ? 'A new call with the same arguments acts again. The call\'s key cannot stop a model that retries: ask for '
      + 'approval, or let the model carry an id of the action, as the draft shop does.'
    : 'A new call with the same arguments did not act again.' });
  return findings;
}
