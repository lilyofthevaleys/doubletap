// Records what an AI Connect conversation did, for any site: what the visitor asked, each answer of the model, each
// tool that ran, how long it all took and how it ended. It wraps the options of `runConversation` through its public
// interface and changes nothing the conversation does.
//
//   const recorder = new Recorder();
//   await recorder.run(runConversation, { session, tools, messages });
//   recorder.steps();
//
// It sees what the page sees. A model's private reasoning and what the provider did inside an answer are not here.

import type {
  ChatMessage, ChatResponse, ConversationOptions, FinishReason, ProviderSession, runConversation, ToolCall, Usage,
} from '@tensorpass/aiconnect';
import { redact } from './redact.ts';

type RunConversation = typeof runConversation;

// Times are milliseconds since the first step. A `tookMs` of null is a step that never came to its end.
export type Step =
  | { kind: 'question'; at: number; text: string }
  | { kind: 'answer'; at: number; tookMs: number | null; firstTextMs: number | null; model: string | null; text: string;
    calls: ToolCall[]; finishReason: FinishReason | null; usage: Usage | null; error: string | null }
  // `ran` is false for a call AI Connect refused before it reached the tool.
  | { kind: 'tool'; at: number; tookMs: number | null; id: string; name: string; args: unknown; read: string | null;
    ran: boolean }
  | { kind: 'end'; at: number; status: 'completed' | 'stopped' | 'failed'; error: string | null };

type StepOf<K extends Step['kind']> = Extract<Step, { kind: K }>;

// A page left open all day must not fill its memory with a recording nobody reads.
export const MOST_STEPS = 1000;

const wordsOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function textOf(content: ChatMessage['content']): string {
  return typeof content === 'string' ? content
    : content.map((part) => (part.type === 'text' ? part.text : `[${part.type}]`)).join('\n');
}

// Reads only what someone wrote. The step's own fields hold names such as `inputTokens`, which are no secrets.
function withoutSecrets(step: Step): Step {
  switch (step.kind) {
    case 'question': return { ...step, text: redact(step.text) };
    case 'answer': return { ...step, text: redact(step.text), error: redact(step.error),
      calls: step.calls.map((call) => ({ ...call, arguments: redact(call.arguments) })) };
    case 'tool': return { ...step, args: redact(step.args), read: redact(step.read) };
    case 'end': return { ...step, error: redact(step.error) };
  }
}

export class Recorder {
  // Whether steps past the limit were left out.
  cut = false;
  private readonly kept: Step[] = [];
  private readonly now: () => number;
  private began: number | undefined;

  constructor(now: () => number = () => performance.now()) {
    this.now = now;
  }

  // The steps so far, with secrets taken out.
  steps(): Step[] {
    return this.kept.map(withoutSecrets);
  }

  async run(converse: RunConversation, options: ConversationOptions): Promise<ChatMessage[]> {
    const last = options.messages.at(-1);
    if (last?.role === 'user') {
      this.add({ kind: 'question', at: this.at(), text: textOf(last.content) });
    }
    const running = new Map<string, StepOf<'tool'>>();
    try {
      const added = await converse({
        ...options,
        session: this.session(options.session),
        onToolCall: (call) => {
          running.set(call.id, this.add({ kind: 'tool', at: this.at(), tookMs: null, id: call.id, name: call.name,
            args: structuredClone(call.arguments), read: null, ran: true }));
          options.onToolCall?.(call);
        },
        onToolResult: (call, result) => {
          const step = running.get(call.id);
          if (step) {
            step.tookMs = this.at() - step.at;
            step.read = result;
          }
          options.onToolResult?.(call, result);
        },
      });
      this.addRefused(added, running);
      this.add({ kind: 'end', at: this.at(), status: 'completed', error: null });
      return added;
    } catch (error) {
      this.add({ kind: 'end', at: this.at(), status: options.signal?.aborted ? 'stopped' : 'failed', error: wordsOf(error) });
      throw error;
    }
  }

  private at(): number {
    const now = this.now();
    this.began ??= now;
    return Math.round(now - this.began);
  }

  private add<S extends Step>(step: S): S {
    if (this.kept.length < MOST_STEPS) {
      this.kept.push(step);
    } else {
      this.cut = true;
    }
    return step;
  }

  // AI Connect calls no hook for a call it refuses, so the refusal is read from the conversation it gives back.
  private addRefused(added: ChatMessage[], ran: ReadonlyMap<string, unknown>): void {
    const calls = added.flatMap((message) => (message.role === 'assistant' ? message.toolCalls ?? [] : []));
    for (const message of added) {
      if (message.role === 'tool' && !ran.has(message.toolCallId)) {
        this.add({ kind: 'tool', at: this.at(), tookMs: null, id: message.toolCallId, name: message.name,
          args: calls.find((call) => call.id === message.toolCallId)?.arguments ?? null, read: textOf(message.content), ran: false });
      }
    }
  }

  private session(session: ProviderSession): ProviderSession {
    return {
      providerId: session.providerId,
      model: session.model,
      chat: async (request): Promise<ChatResponse> => {
        const step = this.add({ kind: 'answer', at: this.at(), tookMs: null, firstTextMs: null, model: session.model || null,
          text: '', calls: [], finishReason: null, usage: null, error: null } as StepOf<'answer'>);
        try {
          const response = await session.chat({
            ...request,
            onStart: (start) => {
              step.model = start.model;
              request.onStart?.(start);
            },
            onText: (delta) => {
              step.firstTextMs ??= this.at() - step.at;
              step.text += delta;
              request.onText?.(delta);
            },
          });
          step.model = response.model || step.model;
          step.text = response.message.content;
          step.calls = structuredClone(response.message.toolCalls ?? []);
          step.finishReason = response.finishReason;
          step.usage = response.usage ?? null;
          return response;
        } catch (error) {
          step.error = wordsOf(error);
          throw error;
        } finally {
          step.tookMs = this.at() - step.at;
        }
      },
    };
  }
}
