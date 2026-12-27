// The virtual clock. While it is installed, timers, `Date`, `performance.now` and the random sources of this realm
// belong to the simulation, so AI Connect's 60 second timeout passes in microseconds and a run repeats exactly.
//
// Time moves only when nothing is left to do at the current instant. Promise callbacks settle by themselves, but
// reading a `Response` body takes real turns of the event loop, so the clock counts the body reads in progress and
// waits for them before it moves. Without that count, a browser that reads a body in another process could let the
// clock run ahead of an answer that had already arrived.
//
// The globals are shared by the whole realm, so one realm runs one simulation at a time (`install` refuses a second).

import type { Random } from './random.ts';

interface Timer {
  id: number;
  at: number;
  order: number;
  run: () => void;
  every?: number;
}

const EPOCH = Date.UTC(2027, 0, 1, 9, 0, 0);
// Turns of the event loop with nothing pending before the current instant counts as finished. Node settles every
// promise and stream of a run within one turn (test/determinism.test.ts compares it with more turns); a browser gets
// a margin, since it may finish a body read in a later task.
const DEFAULT_QUIET_TURNS = typeof setImmediate === 'function' ? 1 : 3;
// A run that never goes quiet at one instant is a bug of the simulation, so it fails in place of hanging.
const MAX_TURNS_PER_INSTANT = 20_000;

const BODY_READS = ['text', 'json', 'arrayBuffer', 'bytes', 'blob'] as const;

let installed = false;

// One real turn of the event loop, kept from before the timers are replaced.
const realTurn: () => Promise<void> = (() => {
  if (typeof setImmediate === 'function') {
    const immediate = setImmediate;
    return () => new Promise((resolve) => { immediate(() => resolve()); });
  }
  const channel = new MessageChannel();
  const waiting: (() => void)[] = [];
  channel.port1.onmessage = () => waiting.shift()?.();
  return () => new Promise((resolve) => {
    waiting.push(resolve);
    channel.port2.postMessage(0);
  });
})();

// What the simulated world needs of a clock, so `doubletap serve` can run a shop on real time (serve.ts).
export interface Clock {
  now(): number;
  sleep(delay: number): Promise<void>;
  after(delay: number, run: () => void): unknown;
  cancel(id: unknown): void;
}

export class VirtualClock implements Clock {
  private time = 0;
  private order = 0;
  private nextId = 1;
  private readonly timers = new Map<number, Timer>();
  private reading = 0;
  private readonly held = new Set<Promise<unknown>>();
  private readonly restore: (() => void)[] = [];
  private readonly random: Random;
  private readonly quietTurns: number;

  constructor(random: Random, quietTurns = DEFAULT_QUIET_TURNS) {
    this.random = random;
    this.quietTurns = quietTurns;
  }

  // Milliseconds since the run began.
  now(): number {
    return this.time;
  }

  after(delay: number, run: () => void): number {
    return this.schedule(run, delay);
  }

  sleep(delay: number): Promise<void> {
    return new Promise((resolve) => { this.schedule(resolve, delay); });
  }

  cancel(id: unknown): void {
    this.timers.delete(Number(id));
  }

  // Stands still until `work` settles, for work the world outside the simulation does, such as a real model's answer.
  // It takes no virtual time.
  async hold<T>(work: Promise<T>): Promise<T> {
    const settled = work.then(() => {}, () => {});
    this.held.add(settled);
    try {
      return await work;
    } finally {
      this.held.delete(settled);
    }
  }

  private schedule(run: () => void, delay: unknown, every?: number): number {
    const id = this.nextId;
    this.nextId += 1;
    this.order += 1;
    const wait = Math.max(0, Number(delay) || 0);
    this.timers.set(id, { id, at: this.time + wait, order: this.order, run, ...(every !== undefined && { every }) });
    return id;
  }

  private earliest(): Timer | undefined {
    let first: Timer | undefined;
    for (const timer of this.timers.values()) {
      if (!first || timer.at < first.at || (timer.at === first.at && timer.order < first.order)) {
        first = timer;
      }
    }
    return first;
  }

  private async quiet(): Promise<void> {
    let calm = 0;
    for (let turn = 0; calm < this.quietTurns; turn += 1) {
      if (turn > MAX_TURNS_PER_INSTANT) {
        throw new Error(`The simulation never went quiet at ${this.time} ms`);
      }
      if (this.held.size > 0) {
        // Waits without spinning, since a model takes seconds.
        await Promise.race(this.held);
        turn = 0;
      }
      await realTurn();
      calm = this.reading > 0 || this.held.size > 0 ? 0 : calm + 1;
    }
  }

  // Runs timers in order until none is left or the next one is past `limit`. Says whether every timer ran.
  async drain(limit: number): Promise<boolean> {
    await this.quiet();
    for (let timer = this.earliest(); timer; timer = this.earliest()) {
      if (timer.at > limit) {
        return false;
      }
      this.time = timer.at;
      // An interval is set again before it runs, so its own callback can clear it.
      if (timer.every === undefined) {
        this.timers.delete(timer.id);
      } else {
        this.order += 1;
        this.timers.set(timer.id, { ...timer, at: this.time + Math.max(1, timer.every), order: this.order });
      }
      timer.run();
      await this.quiet();
    }
    return true;
  }

  private replace(target: object, key: string, value: unknown): void {
    const before = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { value, configurable: true, writable: true });
    this.restore.push(() => {
      if (before) {
        Object.defineProperty(target, key, before);
      } else {
        delete (target as Record<string, unknown>)[key];
      }
    });
  }

  // Counts a body read while it runs, whichever side of the simulated network reads it.
  private countReads(prototype: object): void {
    const clock = this;
    for (const name of BODY_READS) {
      const read = (prototype as Record<string, unknown>)[name];
      if (typeof read !== 'function') {
        continue;
      }
      this.replace(prototype, name, async function counted(this: unknown): Promise<unknown> {
        clock.reading += 1;
        try {
          return await read.call(this);
        } finally {
          clock.reading -= 1;
        }
      });
    }
  }

  install(): void {
    if (installed) {
      throw new Error('Another simulation is running in this realm');
    }
    installed = true;
    this.replace(globalThis, 'setTimeout',
      (run: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => this.schedule(() => run(...args), delay));
    this.replace(globalThis, 'setInterval',
      (run: (...args: unknown[]) => void, delay = 0, ...args: unknown[]) => (
        this.schedule(() => run(...args), delay, delay)
      ));
    this.replace(globalThis, 'clearTimeout', (id: unknown) => this.cancel(id));
    this.replace(globalThis, 'clearInterval', (id: unknown) => this.cancel(id));
    const clock = this;
    const RealDate = Date;
    this.replace(globalThis, 'Date', class extends RealDate {
      constructor(...args: unknown[]) {
        super(...(args.length > 0 ? args : [EPOCH + clock.time]) as [number]);
      }

      static override now(): number {
        return EPOCH + clock.time;
      }
    });
    this.replace(performance, 'now', () => this.time);
    this.replace(Math, 'random', () => this.random.next());
    this.replace(crypto, 'getRandomValues', <T extends ArrayBufferView>(view: T): T => {
      this.random.fill(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
      return view;
    });
    this.replace(crypto, 'randomUUID', () => {
      const bytes = new Uint8Array(16);
      this.random.fill(bytes);
      bytes[6] = (bytes[6]! & 0x0f) | 0x40;
      bytes[8] = (bytes[8]! & 0x3f) | 0x80;
      const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
      return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
    });
    this.countReads(Request.prototype);
    this.countReads(Response.prototype);
  }

  uninstall(): void {
    while (this.restore.length > 0) {
      this.restore.pop()!();
    }
    this.timers.clear();
    installed = false;
  }
}
