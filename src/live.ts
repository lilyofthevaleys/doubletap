// A real model in the simulation. AI Connect, the shop and the failure are the same as with the scripted model, and only
// the answers come from outside. The clock stands still while the model answers and then moves on by the time it took,
// so the same answers give the same run again, on any machine and without an account.

import type { ChatRequest, ChatResponse, ProviderSession } from '@tensorpass/aiconnect';
import type { VirtualClock } from './kernel/clock.ts';
import type { Plan } from './plan.ts';
import { LONGEST_ANSWER_MS } from './recording/file.ts';
import type { Answer } from './recording/file.ts';
import { Recorder } from './recording/recorder.ts';
import type { Step } from './recording/recorder.ts';
import { redact } from './recording/redact.ts';
import { runPlan } from './run.ts';
import type { RunResult } from './run.ts';
import { tellAnswer } from './world/model.ts';
import type { Sdk } from './world/page.ts';
import { fingerprint } from './world/trace.ts';
import type { Trace } from './world/trace.ts';

export type LiveRequest = Pick<ChatRequest, 'messages' | 'tools'>;
export type AskModel = (request: LiveRequest, nth: number) => Promise<{ response: ChatResponse; tookMs: number }>;

export interface LiveRun {
  result: RunResult;
  answers: Answer[];
  steps: Step[];
}

const AIM = 'place_order';

// The recorded answers no longer fit what this build of AI Connect tells the model.
export class Diverged extends Error {}

// A plan ties its failures to the calls the scripted model makes. A real one may look around first, so its failures are
// tied to its orders: the first failing call becomes its first order, and the next one its second.
export function forOrders(plan: Plan): Plan {
  const calls = [...new Set(plan.faults.map((fault) => fault.call))].sort((a, b) => a - b);
  return { ...plan, faults: plan.faults.map((fault) => ({ ...fault, call: calls.indexOf(fault.call) })) };
}

// The parts of an answer the run needs, with secrets out before the run reads them, so the saved run is the one that ran.
function cleaned({ message, finishReason, model, usage }: ChatResponse): ChatResponse {
  const toolCalls = message.toolCalls?.map(({ id, name, arguments: args }) => ({ id, name, arguments: redact(args) }));
  return {
    message: { role: 'assistant', content: redact(message.content), ...(toolCalls?.length && { toolCalls }) },
    finishReason, model, ...(usage && { usage: {
      inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, cachedInputTokens: usage.cachedInputTokens } }),
  };
}

export async function runLive({ plan, system }: { plan: Plan; system: string }, sdk: Sdk, ask: AskModel): Promise<LiveRun> {
  const answers: Answer[] = [];
  const recorder = new Recorder();
  let failure: unknown;
  const session = (clock: VirtualClock, trace: Trace): ProviderSession => ({
    providerId: 'live',
    model: '',
    async chat({ messages, tools = [], signal, onText }) {
      signal?.throwIfAborted();
      // The customer tries again after an error, and a model that failed once is not asked for a run that is over.
      if (failure) {
        throw failure;
      }
      let answer: Answer;
      try {
        const { response, tookMs } = await clock.hold(ask({ messages, tools }, answers.length));
        answer = { saw: fingerprint([messages, tools]), response: cleaned(response),
          tookMs: Math.min(Math.max(0, Math.round(tookMs)), LONGEST_ANSWER_MS) };
      } catch (error) {
        failure = error;
        throw error;
      }
      answers.push(answer);
      await clock.sleep(answer.tookMs);
      signal?.throwIfAborted();
      tellAnswer(trace, answer.response, onText);
      return answer.response;
    },
  });
  const recording: Sdk = { ...sdk, runConversation: (options) => recorder.run(sdk.runConversation, options) };
  const { messages: _, ...result } = await runPlan(plan, recording, { aim: AIM, system, session });
  if (failure) {
    throw failure;
  }
  return { result, answers, steps: recorder.steps() };
}

// Runs a saved story again from its recorded answers.
export function rerun(story: { plan: Plan; system: string; answers: readonly Answer[] }, sdk: Sdk): Promise<LiveRun> {
  return runLive(story, sdk, async ({ messages, tools }, nth) => {
    const answer = story.answers[nth];
    if (answer?.saw !== fingerprint([messages, tools])) {
      throw new Diverged(`Before its answer ${nth + 1}, this version tells the AI something the recorded one did not.`);
    }
    return answer;
  });
}
