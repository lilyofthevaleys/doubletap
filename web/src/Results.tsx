// The recorded search: every schedule of up to two failures, on both builds. `npm run results` writes the file.

import { CHECKS } from '../../src/oracle.ts';
import type { Check } from '../../src/oracle.ts';
import { SHOPS } from '../../src/plan.ts';
import type { Plan, ShopName } from '../../src/plan.ts';
import recorded from './results.json';
import type { Build } from './simulator.worker.ts';

interface Recorded {
  runs: number;
  failing: number;
  checks: Partial<Record<Check, { count: number; plan: Plan }>>;
}

const results = recorded as unknown as Record<Build, Record<ShopName, Recorded>>;
const SHOWN = Object.keys(CHECKS).filter((check) => (
  SHOPS.some((shop) => results.npm[shop].checks[check as Check] || results.main[shop].checks[check as Check])
)) as Check[];

export function Results({ build, onOpen }: { build: Build; onOpen: (plan: Plan) => void }) {
  const shown = results[build];
  return (
    <section className="results">
      <h2>Every schedule of up to two failures</h2>
      <p>Each number is how many schedules broke that check. Open one to replay the smallest.</p>
      <div className="scroller" tabIndex={0} role="region" aria-label="Results by shop">
        <table>
          <thead><tr><th scope="col">Shop server</th><th scope="col">Schedules</th>
            {SHOWN.map((check) => <th key={check} scope="col" title={CHECKS[check]}>{check.replaceAll('-', ' ')}</th>)}</tr></thead>
          <tbody>
            {SHOPS.map((shop) => (
              <tr key={shop}>
                <th scope="row">{shop}</th><td>{shown[shop].runs.toLocaleString('en')}</td>
                {SHOWN.map((check) => {
                  const held = shown[shop].checks[check];
                  return (
                    <td key={check}>{held ? (
                      <button type="button" onClick={() => onOpen(held.plan)}
                        aria-label={`${held.count} ${check} in ${shop}. Replay the smallest`}>{held.count.toLocaleString('en')}</button>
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
