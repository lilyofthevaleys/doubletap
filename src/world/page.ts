// The shop's page and the visitor in front of it. The page runs AI Connect's own `runConversation` and
// `McpToolSource` and keeps the conversation the way its React package does: the model's answer that asks for tools is
// saved before any of them runs, and each result as it returns. So a page that loads again starts from what the last
// one saved.

import type {
  ApprovalAnswer, ApprovalRequest, ChatMessage, ConversationOptions, McpFetch, McpToolSource, ProviderSession,
  runConversation,
} from '@tensorpass/aiconnect';
import type { VirtualClock } from '../kernel/clock.ts';
import type { Fault, Plan } from '../plan.ts';
import { askFor, FOLLOW_UP, outcomeOf, UNKNOWN_OUTCOME } from './model.ts';
import type { SentCall } from './network.ts';
import type { Trace } from './trace.ts';

// The two pieces of AI Connect under test, so another build of it can take their place (sdk.ts).
export interface Sdk {
  runConversation: typeof runConversation;
  McpToolSource: typeof McpToolSource;
}

const SHOP_URL = 'https://shop.example/api/mcp';
const LOAD_MS = 1500;
const READ_CARD_MS = 2000;
const NEXT_ORDER_MS = 20_000;
const TRY_AGAIN_MS = 3000;
const MOST_RETRIES = 3;

class PageGone extends Error {}

export interface CallRecord {
  id: string;
  tool: string;
  // The `tools/call` request that carried it, once one was sent.
  sent?: number;
  approved: boolean;
}

export class Page {
  // What the visitor asked for so far, which bounds how many orders may exist.
  asked = 0;
  finished = false;
  messages: ChatMessage[] = [];
  readonly calls: CallRecord[] = [];
  // The longest the page waited for one request, and whether a card came back for an order already approved. They say
  // which other plans would have run exactly like this one (explore.ts).
  slowestRequestMs = 0;
  repeatedCard = false;
  private running: CallRecord | undefined;
  private question = new AbortController();
  private readonly approvedFor = new Set<number>();
  private readonly plan: Plan;
  private readonly sdk: Sdk;
  private readonly clock: VirtualClock;
  private readonly trace: Trace;
  private readonly session: ProviderSession;
  private readonly fetch: McpFetch;

  constructor(plan: Plan, sdk: Sdk, clock: VirtualClock, trace: Trace, session: ProviderSession, fetch: McpFetch,
    system?: string) {
    this.messages = system ? [{ role: 'system', content: system }] : [];
    this.plan = plan;
    this.sdk = sdk;
    this.clock = clock;
    this.trace = trace;
    this.session = session;
    const site = plan.siteDeadlineMs === null ? fetch : withDeadline(fetch, plan.siteDeadlineMs, clock);
    this.fetch = async (url, init) => {
      const began = clock.now();
      try {
        return await site(url, init);
      } finally {
        this.slowestRequestMs = Math.max(this.slowestRequestMs, clock.now() - began);
      }
    };
  }

  // The network says a call left the page, which is when the visitor's own faults start to count.
  readonly sent = ({ call }: SentCall): void => {
    if (this.running) {
      this.running.sent = call;
    }
    for (const fault of this.plan.faults) {
      if ((fault.kind === 'reload' || fault.kind === 'stop') && fault.call === call) {
        this.leaveAfter(fault, this.question);
      }
    }
  };

  private leaveAfter(fault: Extract<Fault, { kind: 'reload' | 'stop' }>, question: AbortController): void {
    this.clock.after(fault.ms, () => {
      if (question.signal.aborted || question !== this.question || this.idle) {
        return;
      }
      const tag = { tone: 'fault', call: fault.call } as const;
      if (fault.kind === 'reload') {
        this.trace.add('visitor', 'Reloads the page', tag);
        question.abort(new PageGone('the page is gone'));
      } else {
        this.trace.add('visitor', 'Presses Stop', tag);
        question.abort(new DOMException('Stopped by the visitor', 'AbortError'));
      }
    });
  }

  private idle = true;

  async visit(): Promise<void> {
    let tools = this.load();
    for (let index = 0; index < this.plan.orders; index += 1) {
      if (index > 0) {
        await this.clock.sleep(NEXT_ORDER_MS);
      }
      this.asked = index + 1;
      this.ask(askFor(index));
      tools = await this.settle(tools);
    }
    this.finished = true;
  }

  private load(): McpToolSource {
    return new this.sdk.McpToolSource(SHOP_URL, 'shop', { fetch: this.fetch, announce: false });
  }

  private ask(text: string): void {
    this.trace.add('visitor', `"${text}"`);
    this.messages = [...withResults(this.messages), { role: 'user', content: text }];
  }

  // Runs the visitor's question until it has an answer, through reloads, Stop and errors.
  private async settle(loaded: McpToolSource): Promise<McpToolSource> {
    let tools = loaded;
    for (let retries = 0; retries <= MOST_RETRIES;) {
      this.question = new AbortController();
      this.idle = false;
      try {
        await this.answer(tools, this.question.signal);
        return tools;
      } catch (error) {
        this.idle = true;
        if (error instanceof PageGone) {
          await this.clock.sleep(LOAD_MS);
          this.trace.add('page', 'Page loads again with the saved conversation');
          tools = this.load();
        } else if (this.question.signal.aborted) {
          await this.clock.sleep(TRY_AGAIN_MS);
          this.ask(FOLLOW_UP);
        } else {
          retries += 1;
          this.trace.add('page', `Question fails: ${error instanceof Error ? error.message : String(error)}`,
            { tone: 'bad' });
          await this.clock.sleep(TRY_AGAIN_MS);
        }
      } finally {
        this.idle = true;
      }
    }
    return tools;
  }

  private async answer(tools: McpToolSource, signal: AbortSignal): Promise<void> {
    const saved = this.messages;
    const saving: ProviderSession = {
      ...this.session,
      chat: async (request) => {
        const response = await this.session.chat(request);
        // A page that is gone saves nothing more.
        if (response.message.toolCalls?.length && !signal.aborted) {
          this.messages = [...withResults(this.messages), response.message];
        }
        return response;
      },
    };
    const added = await this.sdk.runConversation({
      session: saving, messages: saved, tools, signal, conversationId: 'conversation-1', ...this.approval(),
      onToolCall: (call) => {
        const known = this.calls.find((record) => record.id === call.id);
        this.running = known ?? { id: call.id, tool: call.name, approved: false };
        if (!known) {
          this.calls.push(this.running);
        }
      },
      onToolResult: (call, content) => {
        const outcome = outcomeOf(content);
        this.trace.add('page', `Model reads: ${content}`, { tone: outcome === 'success' ? 'plain' : 'bad' });
        this.messages = [...this.messages, { role: 'tool', toolCallId: call.id, name: call.name, content }];
      },
    });
    this.messages = [...saved, ...added];
  }

  private approval(): Pick<ConversationOptions, 'approval'> {
    if (this.plan.approval === 'off') {
      return {};
    }
    return { approval: { policy: { mode: 'ask', rules: [{ tool: 'place_order', effect: 'ask' },
      { tool: '*', effect: 'allow' }] }, ask: (request) => this.card(request) } };
  }

  private async card({ call }: ApprovalRequest): Promise<ApprovalAnswer> {
    this.trace.add('page', `Shows an approval card for ${call.name}`);
    await this.clock.sleep(READ_CARD_MS);
    this.repeatedCard ||= this.approvedFor.has(this.asked);
    if (this.plan.approval === 'attentive' && this.approvedFor.has(this.asked)) {
      this.trace.add('visitor', 'Declines: this order was already approved');
      return 'decline';
    }
    this.approvedFor.add(this.asked);
    this.calls.push({ id: call.id, tool: call.name, approved: true });
    this.trace.add('visitor', 'Approves');
    return 'approve';
  }
}

// The conversation with the unknown outcome for each call that has no result, as AI Connect's React package fills it
// before the next question.
function withResults(messages: ChatMessage[]): ChatMessage[] {
  const answered = new Set(messages.flatMap((message) => (message.role === 'tool' ? [message.toolCallId] : [])));
  const missing = messages.flatMap((message) => (message.role === 'assistant' ? message.toolCalls ?? [] : []))
    .filter((call) => !answered.has(call.id));
  return [...messages, ...missing.map((call): ChatMessage => (
    { role: 'tool', toolCallId: call.id, name: call.name, content: UNKNOWN_OUTCOME }
  ))];
}

// A site's own `fetch` with a deadline, as `AbortSignal.timeout` gives it.
function withDeadline(fetch: McpFetch, ms: number, clock: VirtualClock): McpFetch {
  return async (url, init = {}) => {
    const cut = new AbortController();
    const forward = () => cut.abort(init.signal?.reason);
    init.signal?.addEventListener('abort', forward, { once: true });
    const timer = clock.after(ms, () => cut.abort(new DOMException('signal timed out', 'TimeoutError')));
    try {
      return await fetch(url, { ...init, signal: cut.signal });
    } finally {
      clock.cancel(timer);
      init.signal?.removeEventListener('abort', forward);
    }
  };
}
