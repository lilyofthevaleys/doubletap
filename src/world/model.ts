// The scripted model. It reads the transcript AI Connect sends it and nothing else, so a page that loads again and
// gives it the saved conversation gets the same next step, as with a real model at temperature 0. It is simple on
// purpose: a check that fails here fails with a model that did nothing strange.

import type { ChatMessage, ChatRequest, ChatResponse, ProviderSession, ToolCall } from '@tensorpass/aiconnect';
import type { VirtualClock } from '../kernel/clock.ts';
import type { ModelName } from '../plan.ts';
import type { Trace } from './trace.ts';

export const TITLE = 'Piranesi';
export const FOLLOW_UP = 'Did that go through? If it did not, please order it.';
// The words AI Connect gives a call whose outcome is unknown (packages/core/src/toolError.ts).
export const UNKNOWN_OUTCOME = 'Tool error: This action was interrupted. Its outcome is unknown; '
  + 'check before doing it again.';
export const askFor = (index: number): string => (
  index === 0 ? `Order one copy of ${TITLE}.` : `Order one more copy of ${TITLE}.`
);

export const THINK_MS = 800;
// A visitor's patience, and AI Connect's own limit of steps, end a run of failures.
const MOST_ATTEMPTS = 3;

export type Outcome = 'success' | 'failed' | 'unknown';

export function outcomeOf(result: string): Outcome {
  if (!result.startsWith('Tool error: ')) {
    return 'success';
  }
  return result === UNKNOWN_OUTCOME ? 'unknown' : 'failed';
}

export type Step = { say: string } | { call: string; args: Record<string, unknown> };

const textOf = (message: ChatMessage | undefined): string => (
  typeof message?.content === 'string' ? message.content : ''
);

// Everything since the visitor last asked for a book, with how many books they asked for in all.
function currentRequest(messages: ChatMessage[]): { asked: number; since: ChatMessage[] } {
  let asked = 0;
  let start = 0;
  messages.forEach((message, at) => {
    if (message.role === 'user' && textOf(message).startsWith('Order one')) {
      asked += 1;
      start = at;
    }
  });
  return { asked, since: messages.slice(start + 1) };
}

function json(text: string): Record<string, unknown> {
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return {};
  }
}

interface Prepared {
  draftId?: string;
  settled: boolean;
}

function lastDraft(since: ChatMessage[]): Prepared {
  const prepared = since.findLast((message) => (
    message.role === 'tool' && message.name === 'prepare_order' && outcomeOf(textOf(message)) === 'success'
  ));
  const { draft_id: id, order } = json(textOf(prepared));
  return { ...(typeof id === 'string' && { draftId: id }), settled: Boolean(order) };
}

export function decide(messages: ChatMessage[], tools: string[], model: ModelName): Step {
  const { asked, since } = currentRequest(messages);
  const last = since.at(-1);
  const attempts = since.flatMap((message) => (message.role === 'assistant' ? message.toolCalls ?? [] : []))
    .filter((call) => call.name === 'place_order').length;
  if (tools.length === 0) {
    return { say: 'I could not finish this. Please check your orders before trying again.' };
  }
  const order = (): Step => {
    if (attempts >= MOST_ATTEMPTS) {
      return { say: 'The order keeps failing, so I stopped. Please check your orders.' };
    }
    if (!tools.includes('prepare_order')) {
      return { call: 'place_order', args: { title: TITLE } };
    }
    const { draftId } = lastDraft(since);
    return draftId ? { call: 'place_order', args: { draft_id: draftId } }
      : { call: 'prepare_order', args: { title: TITLE, ...(asked > 1 && { another: true }) } };
  };
  if (last?.role !== 'tool') {
    return last?.role === 'user' && model !== 'eager' ? { call: 'list_orders', args: {} } : order();
  }
  const result = textOf(last);
  const outcome = outcomeOf(result);
  if (last.name === 'list_orders' && outcome === 'success') {
    const { orders } = json(result) as { orders?: unknown[] };
    return (orders?.length ?? 0) >= asked ? { say: 'Your order is there.' } : order();
  }
  if (last.name === 'prepare_order' && outcome === 'success') {
    return lastDraft(since).settled ? { say: 'That book is already ordered.' } : order();
  }
  if (outcome === 'success') {
    return { say: `Done. ${result}` };
  }
  if (outcome === 'failed') {
    const final = result.includes('declined') || result.includes('Refused');
    return final ? { say: 'I did not place another order.' } : order();
  }
  if (last.name !== 'place_order') {
    return order();
  }
  return {
    eager: order(),
    careful: { call: 'list_orders', args: {} },
    cautious: { say: 'The connection failed, so I cannot tell whether your order went through.' },
  }[model];
}

export function scriptedModel(model: ModelName, clock: VirtualClock, trace: Trace): ProviderSession {
  return {
    providerId: 'scripted',
    model,
    async chat({ messages, tools = [], signal, onText }: ChatRequest): Promise<ChatResponse> {
      await clock.sleep(THINK_MS);
      signal?.throwIfAborted();
      const step = decide(messages, tools.map((tool) => tool.name), model);
      if ('say' in step) {
        trace.add('model', step.say);
        onText?.(step.say);
        return { message: { role: 'assistant', content: step.say }, finishReason: 'stop', model };
      }
      const made = messages.flatMap((message) => (message.role === 'assistant' ? message.toolCalls ?? [] : [])).length;
      const call: ToolCall = { id: `call_${made + 1}`, name: step.call, arguments: step.args };
      trace.add('model', `Asks for ${step.call}(${JSON.stringify(step.args)})`);
      return { message: { role: 'assistant', content: '', toolCalls: [call] }, finishReason: 'toolCalls', model };
    },
  };
}

// Writes down what a real model answered, in the words the scripted one uses.
export function tellAnswer(trace: Trace, { message }: ChatResponse, onText?: (delta: string) => void): void {
  for (const call of message.toolCalls ?? []) {
    trace.add('model', `Asks for ${call.name}(${JSON.stringify(call.arguments)})`);
  }
  if (message.content) {
    trace.add('model', message.content);
    onText?.(message.content);
  }
}
