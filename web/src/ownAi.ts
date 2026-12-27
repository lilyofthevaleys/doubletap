// The visitor's own AI as the model of a run. It goes through AI Connect's session, so the wallet asks, answers and
// counts as in any chat, and this page never holds a key.

import type { ProviderSession } from '@tensorpass/aiconnect';
import type { AskModel } from '../../src/live.ts';

// A run needs about five answers. A model that keeps going would spend the visitor's quota for nothing.
export const MOST_QUESTIONS = 20;

export function askOwnAi(session: ProviderSession, signal: AbortSignal, onAsk: (nth: number) => void): AskModel {
  return async ({ messages, tools }, nth) => {
    signal.throwIfAborted();
    if (nth >= MOST_QUESTIONS) {
      throw new Error(`Your AI was still going after ${MOST_QUESTIONS} answers, so the run was stopped.`);
    }
    onAsk(nth + 1);
    const began = performance.now();
    const response = await session.chat({ messages, signal, ...(tools && { tools }) });
    // The parts the run reads, since a wallet may answer with more than a message between threads can carry.
    const { message, finishReason, model, usage } = response;
    return { tookMs: performance.now() - began, response: { message, finishReason, model: model || session.model || 'unknown', ...(usage && { usage }) } };
  };
}
