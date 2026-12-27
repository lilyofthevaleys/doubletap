// The simulator as tools for the visitor's own AI. Each run it asks for is also shown on the page, so the visitor
// checks what the AI says against the replay itself.

import type { ToolSource } from '@tensorpass/aiconnect';
import { faultsOn } from '../../src/explore.ts';
import { CHECKS } from '../../src/oracle.ts';
import { APPROVALS, describeFault, MODELS, readPlan, SHOPS } from '../../src/plan.ts';
import type { Plan, ShopName } from '../../src/plan.ts';
import { shops } from '../../src/shops/index.ts';
import { simulate } from './simulator.ts';
import type { Build } from './simulator.worker.ts';

export const SYSTEM = `You help a developer see how an AI agent can place an order twice when the network fails.
You have a simulator that runs AI Connect's real tool loop against five shop servers. Always run a schedule before you
say what it does, and never state a result no tool gave you. Calls are counted from 0. Each run you make is shown on
the page. Explain in short plain sentences: what the visitor asked, what broke, what they were left with, and what the
shop should change. The shops: ${SHOPS.map((shop) => `${shop} (${shops[shop].summary})`).join(' ')}`;

export const TOOL_LABELS = {
  run_schedule: 'Running the schedule', search_shop: 'Trying every single failure', list_failures: 'Reading the failures',
};

const PLAN_SCHEMA = {
  type: 'object',
  properties: {
    shop: { type: 'string', enum: SHOPS },
    model: { type: 'string', enum: MODELS, description: 'What the model does when an outcome is unknown' },
    approval: { type: 'string', enum: APPROVALS },
    orders: { type: 'integer', enum: [1, 2], description: 'How many copies the visitor really asks for' },
    siteDeadlineMs: { type: ['integer', 'null'], description: 'A deadline of the site\'s own fetch, or null' },
    faults: { type: 'array', maxItems: 8, items: { type: 'object' }, description: 'Faults as list_failures writes them' },
  },
  required: ['shop', 'faults'],
};

export function simulatorTools(build: () => Build, show: (plan: Plan) => void): ToolSource {
  const readOnly = { readOnlyHint: true, openWorldHint: false };
  return {
    listTools: async () => [
      { name: 'list_failures', annotations: readOnly, inputSchema: { type: 'object', properties: {} },
        description: 'Lists the failures a schedule can hold, as JSON to copy into run_schedule, and what each check means.' },
      { name: 'run_schedule', annotations: readOnly, inputSchema: PLAN_SCHEMA,
        description: 'Runs one schedule, shows it on the page, and gives the broken checks and the trace.' },
      { name: 'search_shop', annotations: readOnly,
        inputSchema: { type: 'object', properties: { shop: { type: 'string', enum: SHOPS } }, required: ['shop'] },
        description: 'Runs every schedule of one failure against a shop and gives the smallest one that breaks each check.' },
    ],
    callTool: async (name, args) => {
      if (name === 'list_failures') {
        return JSON.stringify({ faults: faultsOn(0).map((fault) => ({ fault, means: describeFault(fault) })), checks: CHECKS });
      }
      if (name === 'run_schedule') {
        const plan = readPlan(args);
        show(plan);
        const { violations, orders, charges, trace } = await simulate({ kind: 'run', build: build(), plan });
        return JSON.stringify({ violations, orders: orders.length, charges: charges.length,
          trace: trace.map(({ at, lane, text }) => `${at} ms ${lane}: ${text}`) });
      }
      if (name === 'search_shop') {
        const { shop } = readPlan(args);
        const tally = await simulate({ kind: 'search', build: build(), shop: shop as ShopName });
        return JSON.stringify(tally);
      }
      throw new Error(`Unknown tool ${name}`);
    },
  };
}
