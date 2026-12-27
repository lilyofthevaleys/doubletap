// The checks. Each reads the books after everything has settled, so a run is judged by what the visitor is left with
// and never by how it got there.

import type { Plan } from './plan.ts';
import type { Ledger } from './world/ledger.ts';
import { outcomeOf } from './world/model.ts';
import type { Page } from './world/page.ts';

export const CHECKS = {
  'double-order': 'More orders exist than the visitor asked for.',
  'double-charge': 'The card was charged more times than the visitor asked to buy.',
  'paid-for-nothing': 'The card was charged and no order exists for it.',
  'false-failure': 'The model read that the action failed, and the action had happened.',
  'false-success': 'The model read that the order is placed, and no such order exists.',
  'no-approval': 'An order was placed that no approval card covered.',
  'broken-transcript': 'A tool call of the conversation has no result, or more than one.',
  'turned-away': 'Nothing broke, and the visitor still did not get what they asked for.',
  stuck: 'The conversation never ended.',
} as const;

export type Check = keyof typeof CHECKS;

export interface Violation {
  check: Check;
  detail: string;
}

export function judge(plan: Plan, ledger: Ledger, page: Page): Violation[] {
  const found: Violation[] = [];
  const add = (check: Check, detail: string) => found.push({ check, detail });
  const { orders, charges } = ledger;
  if (!page.finished) {
    add('stuck', 'The clock ran out before the visitor had an answer.');
  }
  if (orders.length > page.asked) {
    add('double-order', `Asked for ${page.asked}, got ${orders.length}.`);
  }
  if (charges.length > page.asked) {
    add('double-charge', `Asked for ${page.asked}, charged ${charges.length} times.`);
  }
  // Each order is paid by one charge, so the charges past the orders bought nothing.
  if (charges.length > orders.length) {
    add('paid-for-nothing', `${charges.length} charges, ${orders.length} orders.`);
  }
  for (const record of page.calls) {
    const written = record.sent === undefined ? undefined : orders.find((order) => order.origin === record.sent);
    const result = page.messages.find((message) => message.role === 'tool' && message.toolCallId === record.id);
    const text = typeof result?.content === 'string' ? result.content : '';
    if (written && result && outcomeOf(text) === 'failed') {
      add('false-failure', `Order ${written.number} exists, and the model read "${text}".`);
    }
    if (written && plan.approval !== 'off' && !page.calls.some((one) => one.id === record.id && one.approved)) {
      add('no-approval', `Order ${written.number} ran without a card.`);
    }
  }
  for (const message of page.messages) {
    const said = message.role === 'tool' && message.name === 'place_order' && typeof message.content === 'string'
      ? /^Order (\d+) for/.exec(message.content) : null;
    if (said && !orders.some((order) => order.number === Number(said[1]) && order.status === 'placed')) {
      add('false-success', `The model read that order ${said[1]} is placed.`);
    }
  }
  const asked = page.messages.flatMap((message) => (message.role === 'assistant' ? message.toolCalls ?? [] : []));
  for (const call of asked) {
    const results = page.messages.filter((message) => message.role === 'tool' && message.toolCallId === call.id).length;
    if (results !== 1) {
      add('broken-transcript', `Call ${call.id} has ${results} results.`);
    }
  }
  const deadlineFired = plan.siteDeadlineMs !== null && page.slowestRequestMs >= plan.siteDeadlineMs;
  if (plan.faults.length === 0 && !deadlineFired && page.finished && orders.length < page.asked) {
    add('turned-away', `Asked for ${page.asked}, got ${orders.length}.`);
  }
  return found;
}
