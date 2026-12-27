// The page's plain words for what the simulator says in technical ones. The technical ones stay one click away.

import type { Check } from '../../src/oracle.ts';
import type { ShopName } from '../../src/plan.ts';
import type { Lane } from '../../src/world/trace.ts';

export const SHOP_WORDS: Record<ShopName, { name: string; about: string }> = {
  trusting: { name: 'No protection', about: 'Places an order every time it is asked.' },
  'check-then-write': { name: 'Quick check', about: 'Checks for a repeat first, but two copies can slip past together.' },
  'unique-key': { name: 'AI Connect\'s recipe', about: 'Gives each request a number and ignores a number it has seen.' },
  'time-window': { name: 'Recipe and a one minute block', about: 'Also refuses the same book again within a minute.' },
  draft: { name: 'Draft first', about: 'Writes a draft, then orders that draft. Ordering it again changes nothing.' },
};

export const CHECK_WORDS: Record<Check, { name: string; about: string }> = {
  'double-order': { name: 'Ordered twice', about: 'The shop will send more books than the customer asked for.' },
  'double-charge': { name: 'Charged twice', about: 'The customer paid more times than they agreed to.' },
  'paid-for-nothing': { name: 'Paid, no order', about: 'The customer paid and the shop has no order for it.' },
  'false-failure': { name: 'AI told it failed', about: 'The AI was told the order failed, and it had gone through.' },
  'false-success': { name: 'AI told it worked', about: 'The AI was told the order went through, and there is none.' },
  'no-approval': { name: 'No approval', about: 'An order went through that the customer never approved.' },
  'broken-transcript': { name: 'Broken chat', about: 'A request in the chat has no answer, or two.' },
  'turned-away': { name: 'Turned away', about: 'Nothing went wrong, and the customer still did not get their book.' },
  stuck: { name: 'Stuck', about: 'The chat never finished.' },
};

export const LANE_WORDS: Record<Lane, string> = {
  visitor: 'Customer', model: 'AI', page: 'Chat', network: 'Internet', server: 'Shop', payments: 'Card',
};

const PLAIN: [RegExp, string][] = [
  [/^Shows an approval card.*/, 'Asks the customer to approve the order'],
  [/^Asks for place_order.*/, 'Asks the shop to place the order'],
  [/^Asks for prepare_order.*/, 'Asks the shop to write a draft'],
  [/^Asks for list_orders.*/, 'Asks the shop for the list of orders'],
  [/^Call (\d+) sent.*/, 'Request $1 goes out'],
  [/^Answer to call (\d+) arrives and nobody.*/, 'The answer to request $1 arrives, too late'],
  [/^Answer to call (\d+) arrives \(2\d\d\)/, 'The answer to request $1 arrives'],
  [/^Answer to call (\d+) arrives.*/, 'An error comes back for request $1'],
  [/^Browser sends call (\d+) again.*/, 'The browser sends request $1 again by itself'],
  [/^Page tells the server it gave up.*/, 'Tells the shop it stopped waiting'],
  [/^Gateway gives up.*/, 'Stops waiting for the shop and reports an error'],
  [/^Request waits (\d+) s.*/, 'Too busy: the request waits $1 seconds'],
  [/^Model reads: Tool error: This action was interrupted.*/, 'Tells the AI: "No answer came. Check before you try again."'],
  [/^Model reads: Tool error: (signal timed out|Failed to fetch).*/, 'Tells the AI: "It failed."'],
  [/^Model reads: Tool error: the visitor declined.*/, 'Tells the AI: "The customer said no."'],
  [/^Model reads: Tool error: (.*)/, 'Tells the AI there was an error: $1'],
  [/^Model reads: \{"orders":\[\]\}/, 'Tells the AI: "There are no orders."'],
  [/^Model reads: \{"orders".*/, 'Shows the AI the list of orders'],
  [/^Model reads: \{"draft_id".*/, 'Gives the AI the draft'],
  [/^Model reads: (Order \d+).*/, 'Tells the AI: "$1 is placed."'],
  [/^Database: order (\d+) written as pending/, 'Saves order $1, not paid yet'],
  [/^Database: order (\d+) written/, 'Saves order $1'],
  [/^Database: order (\d+) marked as placed/, 'Order $1 is complete'],
  [/^Database: key already used by order (\d+).*/, 'Already has order $1, saves nothing new'],
  [/^Card charged \(charge (\d+)\)/, 'Charged (payment $1)'],
  [/^Same key as charge.*/, 'Already paid, not charged again'],
  [/^Process dies (.*)/, 'The shop\'s server crashes $1'],
  [/^Process is back/, 'The shop\'s server is back'],
];

export function plainly(text: string): string {
  const found = PLAIN.find(([pattern]) => pattern.test(text));
  return found ? text.replace(found[0], found[1]) : text;
}
