// A run as a file to attach to a bug report. There are two kinds, and neither needs an AI account to open:
//   story  a run of this simulator with a real model. It holds the plan and the model's answers, and no outcome: whoever
//          opens it runs AI Connect again against the same failure and sees for themselves.
//   chat   a conversation of any site (recorder.ts). It holds what happened, to read and not to run.
// A file comes from someone else, so everything in it is checked before it is used.

import { z } from 'zod';
import { readPlan } from '../plan.ts';
import type { Plan } from '../plan.ts';
import { MOST_STEPS } from './recorder.ts';
import type { Step } from './recorder.ts';

export const FORMAT = 'doubletap-run';
export const MOST_BYTES = 2_000_000;
const MOST_ANSWERS = 100;
export const LONGEST_ANSWER_MS = 600_000;
const DEEPEST = 30;

const text = z.string().max(200_000);
const short = z.string().max(200);
const ms = z.number().int().min(0).max(1e10);
const usage = z.strictObject({ inputTokens: z.number(), outputTokens: z.number(), cachedInputTokens: z.number() });
const finishReason = z.enum(['stop', 'length', 'toolCalls', 'contentFilter']);
// The arguments stay as the model wrote them, since AI Connect itself answers the ones that are no object.
const call = z.strictObject({ id: short, name: short, arguments: z.any() });

const answer = z.strictObject({
  // The fingerprint of what the model was sent, which says whether its answer still fits.
  saw: z.string().regex(/^[0-9a-f]{8}$/),
  tookMs: ms.max(LONGEST_ANSWER_MS),
  response: z.strictObject({
    message: z.strictObject({ role: z.literal('assistant'), content: text, toolCalls: z.array(call).max(50).optional() }),
    finishReason, model: short, usage: usage.optional(),
  }),
});

const step = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('question'), at: ms, text }),
  z.strictObject({ kind: z.literal('answer'), at: ms, tookMs: ms.nullable(), firstTextMs: ms.nullable(), model: short.nullable(),
    text, calls: z.array(call).max(50), finishReason: finishReason.nullable(), usage: usage.nullable(), error: text.nullable() }),
  z.strictObject({ kind: z.literal('tool'), at: ms, tookMs: ms.nullable(), id: short, name: short, args: z.any(),
    read: text.nullable(), ran: z.boolean() }),
  z.strictObject({ kind: z.literal('end'), at: ms, status: z.enum(['completed', 'stopped', 'failed']), error: text.nullable() }),
]);

const about = {
  format: z.literal(FORMAT), v: z.literal(1),
  recorded: z.iso.date(),
  // The version of AI Connect it ran on, in words.
  aiconnect: short,
  provider: short,
};

const file = z.discriminatedUnion('kind', [
  z.strictObject({ ...about, kind: z.literal('story'), build: z.enum(['npm', 'main']), plan: z.unknown(), system: text,
    answers: z.array(answer).min(1).max(MOST_ANSWERS), hash: z.string().regex(/^[0-9a-f]{8}$/) }),
  z.strictObject({ ...about, kind: z.literal('chat'), cut: z.boolean(), steps: z.array(step).max(MOST_STEPS) }),
]);

export type Answer = z.infer<typeof answer>;
export type StoryFile = Omit<Extract<z.infer<typeof file>, { kind: 'story' }>, 'plan'> & { plan: Plan };
export type ChatFile = Omit<Extract<z.infer<typeof file>, { kind: 'chat' }>, 'steps'> & { steps: Step[] };
export type RunFile = StoryFile | ChatFile;

// Counts brackets before anything walks the value, since a walk into a file nested without end would never come back.
function checkDepth(written: string): void {
  let depth = 0;
  let quoted = false;
  for (let at = 0; at < written.length; at += 1) {
    const letter = written[at];
    if (quoted) {
      at += letter === '\\' ? 1 : 0;
      quoted = letter !== '"';
    } else if (letter === '"') {
      quoted = true;
    } else if (letter === '{' || letter === '[') {
      depth += 1;
      if (depth > DEEPEST) {
        throw new TypeError('This file is nested too deeply');
      }
    } else if (letter === '}' || letter === ']') {
      depth -= 1;
    }
  }
}

export function readRunFile(written: string): RunFile {
  if (written.length > MOST_BYTES) {
    throw new TypeError('This file is larger than 2 MB');
  }
  checkDepth(written);
  const value: unknown = JSON.parse(written);
  if ((value as { format?: unknown } | null)?.format !== FORMAT) {
    throw new TypeError('This is not a run saved by Doubletap');
  }
  const read = file.safeParse(value);
  if (!read.success) {
    const { path, message } = read.error.issues[0]!;
    throw new TypeError(`${path.join('.') || 'The file'}: ${message}`);
  }
  return read.data.kind === 'story' ? { ...read.data, plan: readPlan(read.data.plan) } : read.data as ChatFile;
}

export const writeRunFile = (run: RunFile): string => `${JSON.stringify(run, null, 1)}\n`;
