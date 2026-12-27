// Serves one of the shops over real HTTP on real time, to try the probe or a real AI Connect chat against it.

import { createServer } from 'node:http';
import type { IncomingMessage, Server } from 'node:http';
import type { Clock } from './kernel/clock.ts';
import type { ShopName } from './plan.ts';
import { shops } from './shops/index.ts';
import { Backend } from './world/backend.ts';
import { Ledger } from './world/ledger.ts';
import { Trace } from './world/trace.ts';

const MAX_BODY_BYTES = 65_536;

function realClock(): Clock {
  const began = performance.now();
  return {
    now: () => Math.round(performance.now() - began),
    sleep: (delay) => new Promise((resolve) => { setTimeout(resolve, delay); }),
    after: (delay, run) => setTimeout(run, delay),
    cancel: (id) => clearTimeout(id as NodeJS.Timeout),
  };
}

async function bodyOf(request: IncomingMessage): Promise<Buffer | null> {
  const pieces: Buffer[] = [];
  let size = 0;
  for await (const piece of request) {
    size += (piece as Buffer).length;
    if (size > MAX_BODY_BYTES) {
      return null;
    }
    pieces.push(piece as Buffer);
  }
  return Buffer.concat(pieces);
}

export interface Served {
  server: Server;
  url: string;
  ledger: Ledger;
  trace: Trace;
}

// Listens on this machine alone. The shop's work goes on when the client hangs up, as in the simulation.
export async function serveShop(shop: ShopName, port = 0): Promise<Served> {
  const clock = realClock();
  const trace = new Trace(() => clock.now());
  const ledger = new Ledger();
  const backend = new Backend(clock, trace, ledger, shops[shop], []);
  const server = createServer(async (request, response) => {
    try {
      const body = await bodyOf(request);
      if (!body) {
        response.writeHead(413).end();
        return;
      }
      const headers = Object.entries(request.headers).map(([name, value]) => [name, String(value)] as [string, string]);
      const answer = await backend.handle(new Request(`http://${request.headers.host}${request.url}`, {
        method: request.method ?? 'GET', headers, ...(body.length > 0 && { body: new Uint8Array(body) }),
      }));
      response.writeHead(answer.status, Object.fromEntries(answer.headers));
      for await (const piece of answer.body ?? []) {
        response.write(piece);
      }
      response.end();
    } catch {
      response.destroy();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject).listen(port, '127.0.0.1', resolve);
  });
  const address = server.address();
  const chosen = typeof address === 'object' && address ? address.port : port;
  return { server, url: `http://127.0.0.1:${chosen}/api/mcp`, ledger, trace };
}
