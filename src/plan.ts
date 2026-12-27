// A plan is one run written as data: which shop, which model, which visitor, and what goes wrong. The same plan always
// gives the same run, so a plan is a bug report, a test case and a link to the replay at once.
//
// Each fault is tied to the nth `tools/call` the page sends, counted from 0, and never to a moment on the clock. A
// fault then still means the same thing after another fault is removed, which is what lets shrink.ts work.

export const SHOPS = ['trusting', 'check-then-write', 'unique-key', 'time-window', 'draft'] as const;
export type ShopName = typeof SHOPS[number];

// What the model does with a call whose outcome it does not know.
//   eager     calls the tool again
//   careful   lists the orders first, and orders again only if it sees none, as AI Connect's words ask
//   cautious  stops and tells the visitor
// Every one of them tries again after a result that says the action failed.
export const MODELS = ['eager', 'careful', 'cautious'] as const;
export type ModelName = typeof MODELS[number];

// The approval card. `attentive` declines a second card for something the visitor already approved.
export const APPROVALS = ['off', 'always', 'attentive'] as const;
export type Approval = typeof APPROVALS[number];

export const CRASH_POINTS = ['before-charge', 'after-charge', 'after-write'] as const;
export type CrashPoint = typeof CRASH_POINTS[number];

export type Fault =
  // The request never reaches the server.
  | { kind: 'lost-request'; call: number }
  // The server does the work and the connection drops before the answer.
  | { kind: 'lost-answer'; call: number }
  // The connection closes in the middle of the answer.
  | { kind: 'cut-answer'; call: number }
  // A gateway gives up after `ms` and answers 504, while the server goes on working.
  | { kind: 'gateway-timeout'; call: number; ms: number }
  // The browser sends the request again by itself. The page reads the last copy's answer.
  | { kind: 'duplicate'; call: number; copies: number; gapMs: number }
  // The server sits on the request for `ms` before it starts, as a queue or a lock does.
  | { kind: 'stall'; call: number; ms: number }
  // The server process dies at this point of the work and is back a second later.
  | { kind: 'crash'; call: number; point: CrashPoint }
  // The visitor reloads the page `ms` after the call was sent.
  | { kind: 'reload'; call: number; ms: number }
  // The visitor presses Stop `ms` after the call was sent, then asks whether it went through.
  | { kind: 'stop'; call: number; ms: number };

export type FaultKind = Fault['kind'];

export interface Plan {
  v: 1;
  seed: number;
  shop: ShopName;
  model: ModelName;
  approval: Approval;
  // How many copies of the book the visitor really asks for, one after the other.
  orders: 1 | 2;
  // A deadline the site's own `fetch` puts on each request, or null for none.
  siteDeadlineMs: number | null;
  faults: Fault[];
}

export const DEFAULT_PLAN: Plan = {
  v: 1, seed: 1, shop: 'trusting', model: 'careful', approval: 'off', orders: 1, siteDeadlineMs: null, faults: [],
};

const isWhole = (value: unknown, least: number, most: number): value is number => (
  Number.isInteger(value) && Number(value) >= least && Number(value) <= most
);

function member<T extends string>(name: string, value: unknown, allowed: readonly T[]): T {
  if (!allowed.includes(value as T)) {
    throw new TypeError(`${name} must be one of ${allowed.join(', ')}, not ${JSON.stringify(value)}`);
  }
  return value as T;
}

function whole(name: string, value: unknown, least: number, most: number): number {
  if (!isWhole(value, least, most)) {
    throw new TypeError(`${name} must be a whole number from ${least} to ${most}, not ${JSON.stringify(value)}`);
  }
  return value;
}

const LONGEST_MS = 600_000;

function readFault(value: unknown, at: number): Fault {
  const given = (value ?? {}) as Record<string, unknown>;
  const name = `faults[${at}]`;
  const call = whole(`${name}.call`, given.call, 0, 20);
  const ms = () => whole(`${name}.ms`, given.ms, 0, LONGEST_MS);
  const kind = given.kind;
  switch (kind) {
    case 'lost-request': case 'lost-answer': case 'cut-answer':
      return { kind, call };
    case 'gateway-timeout': case 'stall': case 'reload': case 'stop':
      return { kind, call, ms: ms() };
    case 'duplicate':
      return { kind, call, copies: whole(`${name}.copies`, given.copies, 2, 5),
        gapMs: whole(`${name}.gapMs`, given.gapMs, 0, LONGEST_MS) };
    case 'crash':
      return { kind, call, point: member(`${name}.point`, given.point, CRASH_POINTS) };
    default:
      throw new TypeError(`${name}.kind is not a fault: ${JSON.stringify(kind)}`);
  }
}

// Reads a plan from outside, such as a link, a file or a model's tool call, and refuses anything it does not know.
export function readPlan(value: unknown): Plan {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError('A plan is a JSON object');
  }
  const given = { ...DEFAULT_PLAN, ...value as Partial<Plan> };
  if (given.v !== 1) {
    throw new TypeError(`This version reads plans of version 1, not ${JSON.stringify(given.v)}`);
  }
  if (!Array.isArray(given.faults) || given.faults.length > 8) {
    throw new TypeError('faults must be a list of at most 8 faults');
  }
  return {
    v: 1,
    seed: whole('seed', given.seed, 0, 0xffff_ffff),
    shop: member('shop', given.shop, SHOPS),
    model: member('model', given.model, MODELS),
    approval: member('approval', given.approval, APPROVALS),
    orders: whole('orders', given.orders, 1, 2) as 1 | 2,
    siteDeadlineMs: given.siteDeadlineMs === null ? null
      : whole('siteDeadlineMs', given.siteDeadlineMs, 1, LONGEST_MS),
    faults: given.faults.map(readFault),
  };
}

const seconds = (ms: number): string => (ms >= 1000 ? `${ms / 1000} s` : `${ms} ms`);

export function describeFault(fault: Fault): string {
  const call = `call ${fault.call + 1}`;
  switch (fault.kind) {
    case 'lost-request': return `${call}: the request never arrives`;
    case 'lost-answer': return `${call}: the answer is lost on its way back`;
    case 'cut-answer': return `${call}: the connection closes inside the answer`;
    case 'gateway-timeout': return `${call}: a gateway answers 504 after ${seconds(fault.ms)}, the server goes on`;
    case 'duplicate': return `${call}: the browser sends it ${fault.copies} times, ${seconds(fault.gapMs)} apart`;
    case 'stall': return `${call}: the server is busy for ${seconds(fault.ms)} first`;
    case 'crash': return `${call}: the server dies ${fault.point.replace('-', ' the ')}`;
    case 'reload': return `${call}: the visitor reloads the page ${seconds(fault.ms)} after it is sent`;
    case 'stop': return `${call}: the visitor presses Stop ${seconds(fault.ms)} after it is sent`;
  }
}
