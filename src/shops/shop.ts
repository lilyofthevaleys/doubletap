// What a shop's tools are written against. A shop is a real MCP server on the official SDK; the runtime gives it a
// database, a payment provider and a process that can die.

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CrashPoint } from '../plan.ts';
import type { Database, Order, Payments } from '../world/ledger.ts';

export interface Desk {
  db: Database;
  payments: Payments;
  // This process's own memory, empty again after a crash.
  memory: Map<string, unknown>;
  now(): number;
  // A place where the plan may kill the process.
  reached(point: CrashPoint): Promise<void>;
}

export interface Shop {
  // One line for the web page and the report.
  summary: string;
  register(server: McpServer, desk: Desk): void;
  // What the shop does as its process starts again.
  recover?(desk: Desk): Promise<void>;
}

// The key AI Connect gives each call, in the call's `_meta`.
export const IDEMPOTENCY_KEY = 'app.tensorpass/idempotencyKey';

export function keyOf(extra: { _meta?: Record<string, unknown> }): string {
  const key = extra._meta?.[IDEMPOTENCY_KEY];
  // A client that sends no key gets no protection from it, which is what a fresh key per call means.
  return typeof key === 'string' && key !== '' ? key : crypto.randomUUID();
}

export const say = (text: string, isError = false) => ({ content: [{ type: 'text' as const, text }], isError });

export const placed = (order: Pick<Order, 'number' | 'title'>) => say(`Order ${order.number} for ${order.title} is placed.`);

// Every shop lists its orders the same way.
export function registerListOrders(server: McpServer, { db }: Desk): void {
  server.registerTool('list_orders', {
    title: 'Your orders',
    description: 'Lists the orders this visitor has, with their status, as JSON.',
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async () => {
    const orders = await db.orders();
    return say(JSON.stringify({ orders: orders.map(({ number, title, status }) => ({ number, title, status })) }));
  });
}
