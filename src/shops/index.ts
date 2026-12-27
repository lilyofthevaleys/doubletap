// Five ways to write `place_order`, from the one every tutorial shows to one that holds. Each charges the card and
// then writes the order, since a shop hands over nothing unpaid.

import { z } from 'zod';
import type { ShopName } from '../plan.ts';
import { keyOf, placed, registerListOrders, say } from './shop.ts';
import type { Desk, Shop } from './shop.ts';

const TITLE = { title: z.string().min(1).max(200).describe('The title of the book') };
const WRITES = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const PLACE_ORDER = {
  title: 'Place an order',
  description: 'Places an order for one copy of a book and charges the visitor\'s card.',
  inputSchema: TITLE,
  annotations: WRITES,
};

const trusting: Shop = {
  summary: 'Runs every call it receives. No key, no check.',
  register(server, desk) {
    registerListOrders(server, desk);
    server.registerTool('place_order', PLACE_ORDER, async ({ title }) => {
      await desk.reached('before-charge');
      await desk.payments.charge(null);
      await desk.reached('after-charge');
      const { order } = await desk.db.insertOrder(title, null);
      await desk.reached('after-write');
      return placed(order);
    });
  },
};

const checkThenWrite: Shop = {
  summary: 'Looks the call\'s key up, then charges, then writes. Two copies can both pass the look up.',
  register(server, desk) {
    registerListOrders(server, desk);
    server.registerTool('place_order', PLACE_ORDER, async ({ title }, extra) => {
      const key = `order:${keyOf(extra)}`;
      const held = desk.memory.get(key) as { number: number; title: string } | undefined;
      if (held) {
        return placed(held);
      }
      await desk.reached('before-charge');
      await desk.payments.charge(null);
      await desk.reached('after-charge');
      const { order } = await desk.db.insertOrder(title, null);
      desk.memory.set(key, order);
      await desk.reached('after-write');
      return placed(order);
    });
  },
};

// The order of work of the README's example: the call's key is a unique column, and the same key goes to the payment
// provider.
async function placeUnderKey(desk: Desk, title: string, key: string) {
  await desk.reached('before-charge');
  await desk.payments.charge(key);
  await desk.reached('after-charge');
  const { order } = await desk.db.insertOrder(title, key);
  await desk.reached('after-write');
  return placed(order);
}

const uniqueKey: Shop = {
  summary: 'AI Connect\'s documented recipe: the call\'s key is a unique column and the payment\'s key.',
  register(server, desk) {
    registerListOrders(server, desk);
    server.registerTool('place_order', PLACE_ORDER, ({ title }, extra) => placeUnderKey(desk, title, keyOf(extra)));
  },
};

const WINDOW_MS = 60_000;

const timeWindow: Shop = {
  summary: 'The documented recipe, and it refuses the same order again within a minute.',
  register(server, desk) {
    registerListOrders(server, desk);
    server.registerTool('place_order', PLACE_ORDER, async ({ title }, extra) => {
      const key = keyOf(extra);
      const recent = (await desk.db.orders())
        .find((order) => order.title === title && order.key !== key && desk.now() - order.at < WINDOW_MS);
      if (recent) {
        return say(`Refused: order ${recent.number} for ${title} was placed less than a minute ago.`, true);
      }
      return placeUnderKey(desk, title, key);
    });
  },
};

// The order is written as pending before the card is charged, under the draft's id, so every later step can be done
// again by anyone who finds the row: another copy of the call, another call, or the process as it starts.
async function settleDraft(desk: Desk, title: string, draftId: string) {
  const { order } = await desk.db.insertOrder(title, draftId, 'pending');
  if (order.status !== 'placed') {
    await desk.reached('before-charge');
    await desk.payments.charge(draftId);
    await desk.reached('after-charge');
    await desk.db.markPlaced(order.number);
    await desk.reached('after-write');
  }
  return placed(order);
}

const draft: Shop = {
  summary: 'The model asks for a draft, then orders the draft by its id, so the id outlives the call.',
  register(server, desk) {
    registerListOrders(server, desk);
    server.registerTool('prepare_order', {
      title: 'Prepare an order',
      description: 'Prepares an order for one copy of a book and gives its draft id. It charges nothing. Preparing the '
        + 'same book again gives the same draft, so call it again whenever you are unsure. Set another to true only '
        + 'when the visitor asks for one more copy of a book they already ordered.',
      inputSchema: { ...TITLE, another: z.boolean().optional().describe('One more copy of a book already ordered') },
      annotations: { ...WRITES, idempotentHint: true },
    }, async ({ title, another = false }) => {
      const found = await desk.db.draftFor(title, another, () => `draft_${crypto.randomUUID().slice(0, 8)}`);
      const { number, status } = found.order ?? {};
      return say(JSON.stringify({ draft_id: found.draft.id, title, order: number ? { number, status } : null }));
    });
    server.registerTool('place_order', {
      ...PLACE_ORDER,
      description: 'Places the order of a draft and charges the visitor\'s card. Placing the same draft again gives the '
        + 'same order and charges nothing more, so after an interruption call it again with the same draft_id.',
      inputSchema: { draft_id: z.string().describe('The draft_id that prepare_order gave') },
      annotations: { ...WRITES, idempotentHint: true },
    }, async ({ draft_id: id }) => {
      const found = await desk.db.draft(id);
      return found ? settleDraft(desk, found.title, id) : say(`There is no draft ${id}. Call prepare_order first.`, true);
    });
  },
  async recover(desk) {
    for (const order of await desk.db.orders()) {
      if (order.status === 'pending' && order.key) {
        await desk.payments.charge(order.key);
        await desk.db.markPlaced(order.number);
      }
    }
  },
};

export const shops: Record<ShopName, Shop> = {
  trusting, 'check-then-write': checkThenWrite, 'unique-key': uniqueKey, 'time-window': timeWindow, draft,
};
