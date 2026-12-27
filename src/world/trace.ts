// What happened in a run, in order. The replay draws it and `hashTrace` compares two runs by it.

export type Lane = 'visitor' | 'model' | 'page' | 'network' | 'server' | 'payments';

export interface TraceEvent {
  at: number;
  lane: Lane;
  // `fault` marks what the plan broke, `effect` what cannot be taken back.
  tone: 'plain' | 'fault' | 'effect' | 'bad';
  text: string;
  // The `tools/call` this belongs to, counted from 0.
  call?: number;
}

export class Trace {
  readonly events: TraceEvent[] = [];
  private readonly now: () => number;

  constructor(now: () => number) {
    this.now = now;
  }

  add(lane: Lane, text: string, { tone = 'plain', call }: Partial<Pick<TraceEvent, 'tone' | 'call'>> = {}): void {
    this.events.push({ at: this.now(), lane, tone, text, ...(call !== undefined && { call }) });
  }
}

// FNV-1a over the whole value: enough to tell two runs apart, and the same in Node and in a browser.
export function fingerprint(value: unknown): string {
  const text = JSON.stringify(value);
  let hash = 0x811c9dc5;
  for (let at = 0; at < text.length; at += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(at), 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export const hashTrace = (events: readonly TraceEvent[]): string => fingerprint(events);
