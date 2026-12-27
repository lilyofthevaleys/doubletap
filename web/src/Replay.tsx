// The run as six columns, one for each party, read from the top down. The rows keep the order of the events and print
// their time, since a scale would hide everything beside a 60 second wait.

import type { RunResult } from '../../src/run.ts';
import type { Lane } from '../../src/world/trace.ts';

const LANES: Record<Lane, string> = {
  visitor: 'Visitor', model: 'Model', page: 'Page', network: 'Network', server: 'Shop server', payments: 'Payments',
};
const LANE_NAMES = Object.keys(LANES) as Lane[];

const clock = (ms: number) => `${(ms / 1000).toFixed(2)} s`;

export function Replay({ result, step, onStep }: { result: RunResult; step: number; onStep: (step: number) => void }) {
  const last = result.trace.length;
  return (
    <section className="replay" aria-label="Replay">
      <div className="scrub">
        <button type="button" onClick={() => onStep(Math.max(1, step - 1))} disabled={step <= 1}>Back</button>
        <input type="range" min={1} max={last} value={step} aria-label="Step of the replay"
          onChange={(event) => onStep(Number(event.target.value))} />
        <button type="button" onClick={() => onStep(Math.min(last, step + 1))} disabled={step >= last}>Next</button>
        <output>{step} of {last}</output>
      </div>
      <div className="scroller" tabIndex={0} role="region" aria-label="Events by party">
        <table>
          <thead><tr><th scope="col">Time</th>{LANE_NAMES.map((lane) => <th key={lane} scope="col">{LANES[lane]}</th>)}</tr></thead>
          <tbody>
            {result.trace.map((event, at) => (
              <tr key={at} className={at < step ? undefined : 'ahead'} aria-current={at === step - 1 ? 'step' : undefined}
                onClick={() => onStep(at + 1)}>
                <th scope="row">{clock(event.at)}</th>
                {LANE_NAMES.map((lane) => (
                  <td key={lane} data-party={LANES[lane]}>{lane === event.lane ? <span className={`event ${event.tone}`}>{event.text}</span> : null}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
