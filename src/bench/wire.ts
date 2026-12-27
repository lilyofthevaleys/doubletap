// AI Connect's chat format to the OpenAI format OpenRouter takes, and back. Call ids are numbered in the order of the
// conversation, whatever the provider sent, so the same conversation always makes the same request and finds its
// recorded answer again.

import type { ChatMessage, ChatResponse, FinishReason, ToolCall, ToolDefinition } from '@tensorpass/aiconnect';

export interface WireCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface WireMessage {
  role: string;
  content: string | null;
  tool_calls?: WireCall[];
  tool_call_id?: string;
  // The model's own reasoning, which goes back unchanged with the calls it led to.
  reasoning_details?: unknown[];
}

export interface WireRequest {
  model: string;
  messages: WireMessage[];
  tools?: { type: 'function'; function: { name: string; description: string; parameters: unknown } }[];
  max_tokens: number;
  reasoning: { effort: 'low' };
}

export interface WireAnswer {
  message: WireMessage;
  finish_reason: string;
}

export const MAX_TOKENS = 2000;

const text = (message: ChatMessage): string => (typeof message.content === 'string' ? message.content : '');

export function toWire(model: string, messages: readonly ChatMessage[], tools: readonly ToolDefinition[],
  reasoning: ReadonlyMap<string, unknown[]>): WireRequest {
  return {
    model,
    messages: messages.map((message): WireMessage => {
      if (message.role === 'tool') {
        return { role: 'tool', tool_call_id: message.toolCallId, content: text(message) };
      }
      const calls = message.role === 'assistant' ? message.toolCalls ?? [] : [];
      if (calls.length === 0) {
        return { role: message.role, content: text(message) };
      }
      const thought = reasoning.get(calls[0]!.id);
      return { role: 'assistant', content: text(message) || null, ...(thought && { reasoning_details: thought }),
        tool_calls: calls.map((call) => (
          { id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } }
        )) };
    }),
    ...(tools.length > 0 && { tools: tools.map(({ name, description, inputSchema }) => (
      { type: 'function' as const, function: { name, description, parameters: inputSchema } }
    )) }),
    max_tokens: MAX_TOKENS,
    reasoning: { effort: 'low' },
  };
}

const FINISH: Record<string, FinishReason> = {
  stop: 'stop', tool_calls: 'toolCalls', length: 'length', content_filter: 'contentFilter',
};

function argumentsOf(written: string): ToolCall['arguments'] {
  try {
    return JSON.parse(written || '{}') as ToolCall['arguments'];
  } catch {
    // AI Connect answers a call whose arguments are no object with a tool error, as it would in a real chat.
    return written as unknown as ToolCall['arguments'];
  }
}

export function fromWire(answer: WireAnswer, model: string, callsSoFar: number): ChatResponse {
  const toolCalls = (answer.message.tool_calls ?? []).map((call, at): ToolCall => (
    { id: `call_${callsSoFar + at + 1}`, name: call.function.name, arguments: argumentsOf(call.function.arguments) }
  ));
  return {
    message: { role: 'assistant', content: answer.message.content ?? '', ...(toolCalls.length > 0 && { toolCalls }) },
    finishReason: FINISH[answer.finish_reason] ?? 'stop',
    model,
  };
}

// The conversation of a request, for the scripted model that stands in for a real one in a rehearsal.
export function readWire({ messages }: WireRequest): ChatMessage[] {
  const names = new Map(messages.flatMap((message) => message.tool_calls ?? [])
    .map((call) => [call.id, call.function.name]));
  return messages.map((message): ChatMessage => {
    const content = message.content ?? '';
    if (message.role === 'tool') {
      const id = message.tool_call_id ?? '';
      return { role: 'tool', toolCallId: id, name: names.get(id) ?? '', content };
    }
    return { role: message.role, content, ...(message.tool_calls && { toolCalls: message.tool_calls.map((call) => (
      { id: call.id, name: call.function.name, arguments: argumentsOf(call.function.arguments) }
    )) }) } as ChatMessage;
  });
}
