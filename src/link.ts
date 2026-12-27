// A plan as the end of a link, so a failure can be sent to someone and replayed in their browser.

import { readPlan } from './plan.ts';
import type { Plan } from './plan.ts';

export function encodePlan(plan: Plan): string {
  return btoa(JSON.stringify(plan)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

// Takes the code alone or a whole link that ends in `#plan=<code>`.
export function decodePlan(text: string): Plan {
  const code = text.includes('#plan=') ? text.slice(text.indexOf('#plan=') + 6) : text;
  return readPlan(JSON.parse(atob(code.replaceAll('-', '+').replaceAll('_', '/'))));
}
