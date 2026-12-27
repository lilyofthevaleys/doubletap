// OpenRouter's chat completions. The key comes from the environment and appears in no message or file.

import { Stopped } from './gateway.ts';
import type { Price, Send } from './gateway.ts';
import type { WireAnswer } from './wire.ts';

export const OPENROUTER = 'https://openrouter.ai/api/v1';
const MOST_TRIES = 5;
const ANSWER_MS = 120_000;
const LONGEST_WAIT_MS = 60_000;

interface Completion {
  choices?: { message: WireAnswer['message']; finish_reason: string | null; error?: { code: number; message: string } }[];
  usage?: { cost?: number; prompt_tokens?: number; completion_tokens?: number };
  error?: { code: number; message: string };
}

const pause = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });
// A bad key, no credit, or no permission.
const refuses = (status: number) => status === 401 || status === 402 || status === 403;
const passes = (status: number) => status === 408 || status === 429 || status >= 500;

export async function readPrices(models: readonly string[], base = OPENROUTER): Promise<Map<string, Price>> {
  const response = await fetch(`${base}/models`, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) {
    throw new Error(`OpenRouter's model list answered ${response.status}`);
  }
  const { data } = await response.json() as { data: { id: string; pricing: { prompt: string; completion: string } }[] };
  return new Map(models.map((model) => {
    const found = data.find(({ id }) => id === model);
    if (!found) {
      throw new Error(`OpenRouter lists no model ${model}`);
    }
    return [model, { input: Number(found.pricing.prompt), output: Number(found.pricing.completion) }];
  }));
}

export function openRouter(key: string, prices: ReadonlyMap<string, Price>,
  { base = OPENROUTER, firstWaitMs = 1000 } = {}): Send {
  return async (request) => {
    // What answers that broke off cost.
    let wasted = 0;
    for (let attempt = 1; ; attempt += 1) {
      const response = await fetch(`${base}/chat/completions`, {
        method: 'POST', signal: AbortSignal.timeout(ANSWER_MS), body: JSON.stringify(request),
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      });
      const body = await response.json().catch(() => ({})) as Completion;
      const choice = body.choices?.[0];
      // An error while the model writes comes with status 200.
      const error = body.error ?? choice?.error;
      const status = response.ok ? error?.code ?? 200 : response.status;
      if (status === 200 && choice) {
        const price = prices.get(request.model);
        const { cost, prompt_tokens: input = 0, completion_tokens: output = 0 } = body.usage ?? {};
        const { role, content, tool_calls: calls, reasoning_details: thought } = choice.message;
        return {
          cost: wasted + (cost ?? input * (price?.input ?? 0) + output * (price?.output ?? 0)),
          answer: { finish_reason: choice.finish_reason ?? 'stop', message: { role, content,
            ...(calls?.length && { tool_calls: calls }), ...(thought?.length && { reasoning_details: thought }) } },
        };
      }
      wasted += body.usage?.cost ?? 0;
      if (attempt === MOST_TRIES || !passes(status)) {
        const reason = `${request.model} answered ${status}: ${error?.message ?? 'no answer in the body'}`;
        throw refuses(status) ? new Stopped(reason) : new Error(reason);
      }
      const told = Number(response.headers.get('retry-after')) * 1000;
      await pause(Math.min(LONGEST_WAIT_MS, told > 0 ? told : firstWaitMs * 2 ** (attempt - 1)));
    }
  };
}
