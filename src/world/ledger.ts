// What survives a crash: the shop's database, and the payment provider's own books. Shops write here through
// `Database` and `Payments`, whose calls take time, so two copies of a request can interleave between them.

import type { Clock } from '../kernel/clock.ts';
import type { Trace } from './trace.ts';

export interface Order {
  number: number;
  title: string;
  status: 'pending' | 'placed';
  // The unique column a shop chose for this order, if it has one.
  key: string | null;
  at: number;
  // The `tools/call` that wrote it, for the checks alone. No shop reads it.
  origin: number;
}

export interface Charge {
  id: number;
  key: string | null;
  at: number;
  origin: number;
}

export interface Draft {
  id: string;
  title: string;
}

export class Ledger {
  readonly orders: Order[] = [];
  readonly charges: Charge[] = [];
  readonly drafts: Draft[] = [];
}

export const DB_MS = 10;
export const CHARGE_MS = 400;
const NO_ORIGIN = -1;

// Runs an operation for one server process: a dead process never gets its answer.
export type Alive = <T>(work: Promise<T>) => Promise<T>;

export class Database {
  private readonly ledger: Ledger;
  private readonly clock: Clock;
  private readonly trace: Trace;
  private readonly alive: Alive;
  private readonly origin: number;

  constructor(ledger: Ledger, clock: Clock, trace: Trace, alive: Alive, origin = NO_ORIGIN) {
    this.ledger = ledger;
    this.clock = clock;
    this.trace = trace;
    this.alive = alive;
    this.origin = origin;
  }

  private async query<T>(run: () => T): Promise<T> {
    await this.alive(this.clock.sleep(DB_MS));
    return run();
  }

  // Inserts an order. With a key, the column is unique: the row already there is given back untouched.
  insertOrder(title: string, key: string | null, status: Order['status'] = 'placed'):
    Promise<{ order: Order; inserted: boolean }> {
    return this.query(() => {
      const held = key === null ? undefined : this.ledger.orders.find((order) => order.key === key);
      if (held) {
        this.trace.add('server', `Database: key already used by order ${held.number}, nothing written`, this.tag());
        return { order: { ...held }, inserted: false };
      }
      const order: Order = {
        number: this.ledger.orders.length + 1, title, status, key, at: this.clock.now(), origin: this.origin,
      };
      this.ledger.orders.push(order);
      this.trace.add('server', `Database: order ${order.number} written${status === 'pending' ? ' as pending' : ''}`,
        { ...this.tag(), tone: 'effect' });
      return { order: { ...order }, inserted: true };
    });
  }

  orderByKey(key: string): Promise<Order | null> {
    return this.query(() => {
      const held = this.ledger.orders.find((order) => order.key === key);
      return held ? { ...held } : null;
    });
  }

  markPlaced(number: number): Promise<void> {
    return this.query(() => {
      const order = this.ledger.orders.find((held) => held.number === number);
      if (order && order.status !== 'placed') {
        order.status = 'placed';
        this.trace.add('server', `Database: order ${number} marked as placed`, this.tag());
      }
    });
  }

  orders(): Promise<Order[]> {
    return this.query(() => this.ledger.orders.map((order) => ({ ...order })));
  }

  // The visitor's draft for this title that is not an order yet, or their last one, or a new one.
  draftFor(title: string, another: boolean, newId: () => string):
    Promise<{ draft: Draft; order: Order | null; fresh: boolean }> {
    return this.query(() => {
      const orderOf = (draft: Draft) => this.ledger.orders.find((order) => order.key === draft.id) ?? null;
      const drafts = this.ledger.drafts.filter((draft) => draft.title === title);
      const last = drafts.at(-1);
      if (last && (!another || !orderOf(last))) {
        return { draft: last, order: orderOf(last), fresh: false };
      }
      const draft = { id: newId(), title };
      this.ledger.drafts.push(draft);
      return { draft, order: null, fresh: true };
    });
  }

  draft(id: string): Promise<Draft | null> {
    return this.query(() => this.ledger.drafts.find((draft) => draft.id === id) ?? null);
  }

  private tag(): { call?: number } {
    return this.origin === NO_ORIGIN ? {} : { call: this.origin };
  }
}

// The payment provider, which keeps its own books. With an idempotency key it charges once and repeats its answer.
export class Payments {
  private readonly ledger: Ledger;
  private readonly clock: Clock;
  private readonly trace: Trace;
  private readonly alive: Alive;
  private readonly origin: number;

  constructor(ledger: Ledger, clock: Clock, trace: Trace, alive: Alive, origin = NO_ORIGIN) {
    this.ledger = ledger;
    this.clock = clock;
    this.trace = trace;
    this.alive = alive;
    this.origin = origin;
  }

  async charge(key: string | null): Promise<Charge> {
    const tag = this.origin === NO_ORIGIN ? {} : { call: this.origin };
    // The provider works on its own machine, so its half of the call goes on when the shop's process dies.
    const work = this.clock.sleep(CHARGE_MS / 2).then(() => {
      const held = key === null ? undefined : this.ledger.charges.find((charge) => charge.key === key);
      if (held) {
        this.trace.add('payments', `Same key as charge ${held.id}, card not charged again`, tag);
        return held;
      }
      const charge: Charge = { id: this.ledger.charges.length + 1, key, at: this.clock.now(), origin: this.origin };
      this.ledger.charges.push(charge);
      this.trace.add('payments', `Card charged (charge ${charge.id})`, { ...tag, tone: 'effect' });
      return charge;
    });
    const charge = await this.alive(work);
    await this.alive(this.clock.sleep(CHARGE_MS / 2));
    return charge;
  }
}
