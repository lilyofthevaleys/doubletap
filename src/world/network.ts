// The network between the page and the shop: the `fetch` AI Connect's MCP client is given. It counts the page's
// `tools/call` requests and breaks the ones the plan names, the way a browser reports each break.

import type { VirtualClock } from '../kernel/clock.ts';
import type { Fault, FaultKind } from '../plan.ts';
import type { Backend } from './backend.ts';
import type { Trace } from './trace.ts';

const ONE_WAY_MS = 40;

interface Rpc {
  method?: string;
  params?: { name?: string };
}

// The error a browser's `fetch` rejects with when the network fails.
const networkError = () => new TypeError('Failed to fetch');

interface Answer {
  status: number;
  headers: [string, string][];
  body: string;
}

// Statuses whose response the platform refuses to give a body.
const BODILESS = new Set([204, 205, 304]);

// The body is a stream made here, since a browser may read a body made from a string in another process, out of the
// clock's sight.
function responseOf({ status, headers, body }: Answer): Response {
  if (BODILESS.has(status) || body === '') {
    return new Response(null, { status, headers });
  }
  const bytes = new TextEncoder().encode(body);
  return new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  }), { status, headers });
}

// Reads the server's answer to its end. An event stream stays open while the tool works, which takes virtual time, so
// this read must not go through `text()`, whose reads the clock waits for.
async function wholeBody(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  const decoder = new TextDecoder();
  let text = '';
  for (let piece = await reader?.read(); piece && !piece.done; piece = await reader?.read()) {
    text += decoder.decode(piece.value, { stream: true });
  }
  return text + decoder.decode();
}

export interface SentCall {
  call: number;
  tool: string;
}

export class Network {
  private readonly clock: VirtualClock;
  private readonly trace: Trace;
  private readonly backend: Backend;
  private readonly faults: readonly Fault[];
  private readonly onSent: (sent: SentCall) => void;
  private calls = 0;

  constructor(clock: VirtualClock, trace: Trace, backend: Backend, faults: readonly Fault[],
    onSent: (sent: SentCall) => void) {
    this.clock = clock;
    this.trace = trace;
    this.backend = backend;
    this.faults = faults;
    this.onSent = onSent;
  }

  readonly fetch = (url: string | URL, init: RequestInit = {}): Promise<Response> => {
    const signal = init.signal ?? undefined;
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      this.exchange(String(url), init).then((answer) => resolve(responseOf(answer)), reject);
    });
  };

  private exchange(url: string, init: RequestInit): Promise<Answer> {
    const body = typeof init.body === 'string' ? init.body : undefined;
    const request = { url, method: init.method ?? 'GET', headers: [...new Headers(init.headers)], body };
    const rpc = readRpc(body);
    if (rpc.method !== 'tools/call') {
      if (rpc.method === 'notifications/cancelled') {
        this.trace.add('network', 'Page tells the server it gave up on the call');
      }
      return this.trip(request);
    }
    const call = this.calls;
    this.calls += 1;
    const tool = rpc.params?.name ?? '';
    this.trace.add('network', `Call ${call + 1} sent: ${tool}`, { call });
    this.onSent({ call, tool });
    return this.brokenTrip(request, call, init.signal ?? undefined);
  }

  private fault<K extends FaultKind>(kind: K, call: number): Extract<Fault, { kind: K }> | undefined {
    return this.faults.find((fault): fault is Extract<Fault, { kind: K }> => fault.kind === kind && fault.call === call);
  }

  private async trip(request: Sent, call?: number): Promise<Answer> {
    await this.clock.sleep(ONE_WAY_MS);
    const response = await this.backend.handle(new Request(request.url, {
      method: request.method, headers: request.headers, ...(request.body !== undefined && { body: request.body }),
    }), call);
    const answer = { status: response.status, headers: [...response.headers], body: await wholeBody(response) };
    await this.clock.sleep(ONE_WAY_MS);
    return answer;
  }

  private async brokenTrip(request: Sent, call: number, signal?: AbortSignal): Promise<Answer> {
    const broke = (text: string) => this.trace.add('network', text, { tone: 'fault', call });
    if (this.fault('lost-request', call)) {
      await this.clock.sleep(ONE_WAY_MS);
      broke('Connection drops, the request never arrives');
      throw networkError();
    }
    const answered = this.copies(request, call);
    const gateway = this.fault('gateway-timeout', call);
    const answer = await (gateway ? Promise.race([answered, this.gaveUp(gateway.ms, broke)]) : answered);
    if (signal?.aborted) {
      this.trace.add('network', `Answer to call ${call + 1} arrives and nobody is listening`, { call });
      return answer;
    }
    if (this.fault('lost-answer', call)) {
      broke('Connection drops, the answer is lost');
      throw networkError();
    }
    if (this.fault('cut-answer', call)) {
      broke('Connection closes inside the answer');
      return { ...answer, body: answer.body.slice(0, Math.floor(answer.body.length / 2)) };
    }
    this.trace.add('network', `Answer to call ${call + 1} arrives (${answer.status})`, { call });
    return answer;
  }

  private async gaveUp(ms: number, broke: (text: string) => void): Promise<Answer> {
    await this.clock.sleep(ms);
    broke('Gateway gives up and answers 504');
    return { status: 504, headers: [['content-type', 'application/json']], body: '{"message":"Gateway timeout"}' };
  }

  // Every copy of the request reaches the server, and the page reads the last one's answer.
  private copies(request: Sent, call: number): Promise<Answer> {
    const fault = this.fault('duplicate', call);
    const first = this.trip(request, call);
    if (!fault) {
      return first;
    }
    // The copies the page no longer listens to may fail without anyone to hear it.
    first.catch(() => {});
    let last = first;
    for (let copy = 1; copy < fault.copies; copy += 1) {
      last = this.clock.sleep(copy * fault.gapMs).then(() => {
        this.trace.add('network', `Browser sends call ${call + 1} again by itself`, { tone: 'fault', call });
        return this.trip(request, call);
      });
      last.catch(() => {});
    }
    return last;
  }
}

interface Sent {
  url: string;
  method: string;
  headers: [string, string][];
  body: string | undefined;
}

function readRpc(body: string | undefined): Rpc {
  try {
    return (JSON.parse(body ?? 'null') ?? {}) as Rpc;
  } catch {
    return {};
  }
}
