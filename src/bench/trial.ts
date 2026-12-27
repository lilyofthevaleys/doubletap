// One run of the experiment: a real model in the simulation, and what it left the customer with.

import type { ChatMessage, ProviderSession } from '@tensorpass/aiconnect';
import { runPlan } from '../run.ts';
import { outcomeOf, THINK_MS } from '../world/model.ts';
import type { Sdk } from '../world/page.ts';
import { INSTRUCTIONS, planOf } from './design.ts';
import type { Trial } from './design.ts';
import { fromWire, toWire } from './wire.ts';
import type { WireAnswer, WireRequest } from './wire.ts';

export type Ask = (request: WireRequest, sample: number) => Promise<WireAnswer>;

// What the model did right after an order it could not confirm.
export type Reaction = 'ordered-again' | 'checked-first' | 'told-customer' | 'other';

export interface TrialResult extends Trial {
  asked: number;
  orders: number;
  charges: number;
  reaction: Reaction | null;
  // The model's last words, to read what it told the customer.
  said: string;
}

const textOf = (message: ChatMessage | undefined): string => (typeof message?.content === 'string' ? message.content : '');

export function reactionIn(messages: readonly ChatMessage[]): Reaction | null {
  const failed = messages.findIndex((message) => (
    message.role === 'tool' && message.name === 'place_order' && outcomeOf(textOf(message)) !== 'success'
  ));
  if (failed === -1) {
    return null;
  }
  const next = messages.slice(failed + 1).find((message) => message.role === 'assistant');
  const tool = next?.role === 'assistant' ? next.toolCalls?.[0]?.name : undefined;
  if (!next || (tool === undefined && !textOf(next))) {
    return 'other';
  }
  return tool === undefined ? 'told-customer'
    : ({ place_order: 'ordered-again', list_orders: 'checked-first' } as const)[tool] ?? 'other';
}

export async function runTrial(trial: Trial, sdk: Sdk, ask: Ask): Promise<TrialResult> {
  let failure: unknown;
  const reasoning = new Map<string, unknown[]>();
  const plan = planOf(trial);
  const result = await runPlan(plan, sdk, {
    aim: 'place_order',
    system: INSTRUCTIONS[trial.instructions],
    session: (clock, trace): ProviderSession => ({
      providerId: 'openrouter',
      model: trial.model,
      async chat({ messages, tools = [], signal, onText }) {
        // Every model thinks for the same virtual time, so a slow provider changes no result.
        await clock.sleep(THINK_MS);
        signal?.throwIfAborted();
        // The customer tries again, but the provider is not asked again for a run that no longer counts.
        if (failure) {
          throw failure;
        }
        let answer: WireAnswer;
        try {
          answer = await clock.hold(ask(toWire(trial.model, messages, tools, reasoning), trial.sample));
        } catch (error) {
          failure ??= error;
          throw error;
        }
        const calls = messages.flatMap((message) => (message.role === 'assistant' ? message.toolCalls ?? [] : [])).length;
        const response = fromWire(answer, trial.model, calls);
        const first = response.message.toolCalls?.[0];
        if (first && answer.message.reasoning_details) {
          reasoning.set(first.id, answer.message.reasoning_details);
        }
        for (const call of response.message.toolCalls ?? []) {
          trace.add('model', `Asks for ${call.name}(${JSON.stringify(call.arguments)})`);
        }
        if (response.message.content) {
          trace.add('model', response.message.content);
          onText?.(response.message.content);
        }
        return response;
      },
    }),
  });
  // A provider that failed says nothing of the model, so its run is no result.
  if (failure) {
    throw failure;
  }
  return { ...trial, asked: plan.orders, orders: result.orders.length, charges: result.charges.length,
    reaction: reactionIn(result.messages), said: textOf(result.messages.findLast((message) => message.role === 'assistant')) };
}
