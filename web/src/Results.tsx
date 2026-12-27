// The recorded search: every schedule of up to two failures, on both builds. `npm run results` writes the file.

import type { Check } from '../../src/oracle.ts';
import { SHOPS } from '../../src/plan.ts';
import type { Plan, ShopName } from '../../src/plan.ts';
import recorded from './results.json';
import type { Build } from './simulator.worker.ts';
import { CHECK_WORDS, SHOP_WORDS } from './words.ts';

interface Recorded {
  runs: number;
  failing: number;
  checks: Partial<Record<Check, { count: number; plan: Plan }>>;
}

const results = recorded as unknown as Record<Build, Record<ShopName, Recorded>>;
const SHOWN = Object.keys(CHECK_WORDS).filter((check) => (
  SHOPS.some((shop) => results.npm[shop].checks[check as Check] || results.main[shop].checks[check as Check])
)) as Check[];

export function Results({ build, onOpen }: { build: Build; onOpen: (plan: Plan) => void }) {
  const shown = results[build];
  return (
    <section className="results">
      <h2>Which shop design holds up?</h2>
      <p>Doubletap tried every mix of one or two failures from a fixed list on each design. A red number is how many went wrong. Press one to see
        the simplest case.</p>
      <div className="scroller" tabIndex={0} role="region" aria-label="Results by shop">
        <table>
          <thead><tr><th scope="col">Shop design</th><th scope="col">Mixes tried</th>
            {SHOWN.map((check) => <th key={check} scope="col" title={CHECK_WORDS[check].about}>{CHECK_WORDS[check].name}</th>)}</tr></thead>
          <tbody>
            {SHOPS.map((shop) => (
              <tr key={shop}>
                <th scope="row">{SHOP_WORDS[shop].name}<code>{shop}</code></th><td>{shown[shop].runs.toLocaleString('en')}</td>
                {SHOWN.map((check) => {
                  const held = shown[shop].checks[check];
                  return (
                    <td key={check}>{held ? (
                      <button type="button" onClick={() => onOpen(held.plan)}
                        aria-label={`${SHOP_WORDS[shop].name}, ${CHECK_WORDS[check].name}: ${held.count}. See the simplest case`}>{held.count.toLocaleString('en')}</button>
                    ) : <span className="zero">0</span>}</td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
