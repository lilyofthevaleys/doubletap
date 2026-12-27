// The shop's server: a real MCP server behind the official SDK's stateless HTTP transport, in a process that can die.
// Each request gets a server of its own, as AI Connect's Next.js example does.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  WebStandardStreamableHTTPServerTransport,
} from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import type { Clock } from '../kernel/clock.ts';
import type { CrashPoint, Fault } from '../plan.ts';
import type { Desk, Shop } from '../shops/shop.ts';
import { Database, Payments } from './ledger.ts';
import type { Alive, Ledger } from './ledger.ts';
import type { Trace } from './trace.ts';

const RESTART_MS = 1000;
// Shared by every server of a run. Each would otherwise build its own, which cost more than the rest of the request.
const validator = new AjvJsonSchemaValidator();

const badGateway = () => new Response('{"message":"Bad gateway"}', {
  status: 502, headers: { 'content-type': 'application/json' },
});

export class Backend {
  private readonly clock: Clock;
  private readonly trace: Trace;
  private readonly ledger: Ledger;
  private readonly shop: Shop;
  private readonly faults: readonly Fault[];
  private life = 0;
  private up = true;
  private memory = new Map<string, unknown>();
  private died: (() => void)[] = [];
  private readonly crashed = new Set<Fault>();
  // The transports this process holds open. Each keeps a timer for its event stream, which dies with the process.
  private open = new Set<WebStandardStreamableHTTPServerTransport>();

  constructor(clock: Clock, trace: Trace, ledger: Ledger, shop: Shop, faults: readonly Fault[]) {
    this.clock = clock;
    this.trace = trace;
    this.ledger = ledger;
    this.shop = shop;
    this.faults = faults;
  }

  // Answers one HTTP request. A dead process answers through the gateway in front of it.
  async handle(request: Request, call?: number): Promise<Response> {
    if (!this.up) {
      return badGateway();
    }
    // A stateless server opens no stream for GET and keeps no session for DELETE to end.
    if (request.method !== 'POST') {
      return new Response(null, { status: 405, headers: { allow: 'POST' } });
    }
    const death = new Promise<Response>((resolve) => { this.died.push(() => resolve(badGateway())); });
    return Promise.race([this.serve(request, call), death]);
  }

  private async serve(request: Request, call?: number): Promise<Response> {
    const desk = this.desk(call);
    const stall = this.faults.find((fault) => fault.kind === 'stall' && fault.call === call);
    if (stall?.kind === 'stall') {
      this.trace.add('server', `Request waits ${stall.ms / 1000} s in a queue`, { tone: 'fault', call });
      await this.alive(this.life)(this.clock.sleep(stall.ms));
    }
    const server = new McpServer({ name: 'bookshop', version: '1.0.0' }, { jsonSchemaValidator: validator });
    this.shop.register(server, desk);
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await server.connect(transport);
    this.open.add(transport);
    return transport.handleRequest(request);
  }

  // Lets work go on only for the process that began it: in a dead one, nothing after an `await` ever runs.
  private alive(life: number): Alive {
    return (work) => new Promise((resolve, reject) => {
      const ifAlive = <T>(settle: (value: T) => void) => (value: T) => {
        if (this.life === life) {
          settle(value);
        }
      };
      work.then(ifAlive(resolve), ifAlive(reject));
    });
  }

  private desk(call?: number): Desk {
    const life = this.life;
    const alive = this.alive(life);
    return {
      db: new Database(this.ledger, this.clock, this.trace, alive, call),
      payments: new Payments(this.ledger, this.clock, this.trace, alive, call),
      memory: this.memory,
      now: () => this.clock.now(),
      reached: (point) => this.reached(point, call),
    };
  }

  private reached(point: CrashPoint, call?: number): Promise<void> {
    const fault = this.faults.find((one) => one.kind === 'crash' && one.call === call && one.point === point);
    if (!fault || this.crashed.has(fault)) {
      return Promise.resolve();
    }
    this.crashed.add(fault);
    this.crash(point, call);
    return new Promise(() => {});
  }

  private crash(point: CrashPoint, call?: number): void {
    this.trace.add('server', `Process dies ${point.replace('-', ' the ')}`, { tone: 'fault', ...(call !== undefined && { call }) });
    this.life += 1;
    this.up = false;
    this.memory = new Map();
    for (const tell of this.died.splice(0)) {
      tell();
    }
    for (const transport of this.open) {
      void transport.close();
    }
    this.open = new Set();
    this.clock.after(RESTART_MS, () => {
      this.up = true;
      this.trace.add('server', 'Process is back');
      void this.shop.recover?.(this.desk());
    });
  }
}
