import { faultsOn } from '../../src/explore.ts';
import { APPROVALS, describeFault, MODELS, SHOPS } from '../../src/plan.ts';
import type { Plan } from '../../src/plan.ts';
import { shops } from '../../src/shops/index.ts';
import type { Build } from './simulator.worker.ts';

interface Props {
  plan: Plan;
  build: Build;
  calls: number;
  onPlan: (plan: Plan) => void;
  onBuild: (build: Build) => void;
}

const MODEL_WORDS = { eager: 'calls again', careful: 'checks, then calls', cautious: 'tells the visitor' };
const APPROVAL_WORDS = { off: 'no card', always: 'card, always approved', attentive: 'card, repeats declined' };

function Choice<T extends string>({ label, value, options, words, onChange }: {
  label: string; value: T; options: readonly T[]; words?: Record<T, string>; onChange: (value: T) => void;
}) {
  return (
    <label className="choice">
      <span>{label}</span>
      <select value={value} onChange={(event) => onChange(event.target.value as T)}>
        {options.map((option) => <option key={option} value={option}>{words ? words[option] : option}</option>)}
      </select>
    </label>
  );
}

export function PlanForm({ plan, build, calls, onPlan, onBuild }: Props) {
  // A failure can be put on any call the run made, or on the next one it might bring about.
  const choices = Array.from({ length: Math.min(calls + 1, 6) }, (_, call) => faultsOn(call));
  const free = choices.map((faults) => faults.filter((fault) => (
    !plan.faults.some((held) => held.kind === fault.kind && held.call === fault.call)
  )));
  return (
    <form className="plan" onSubmit={(event) => event.preventDefault()}>
      <Choice label="Shop server" value={plan.shop} options={SHOPS} onChange={(shop) => onPlan({ ...plan, shop })} />
      <p className="hint">{shops[plan.shop].summary}</p>
      <Choice label="When unsure, the model" value={plan.model} options={MODELS} words={MODEL_WORDS}
        onChange={(model) => onPlan({ ...plan, model })} />
      <Choice label="Approval" value={plan.approval} options={APPROVALS} words={APPROVAL_WORDS}
        onChange={(approval) => onPlan({ ...plan, approval })} />
      <Choice label="Visitor wants" value={String(plan.orders) as '1' | '2'} options={['1', '2']}
        words={{ 1: 'one copy', 2: 'two copies, one by one' }}
        onChange={(orders) => onPlan({ ...plan, orders: Number(orders) as 1 | 2 })} />
      <Choice label="Site's own deadline" value={plan.siteDeadlineMs === null ? 'none' : 'set'} options={['none', 'set']}
        words={{ none: 'none', set: `${(plan.siteDeadlineMs ?? 10_000) / 1000} s per request` }}
        onChange={(set) => onPlan({ ...plan, siteDeadlineMs: set === 'none' ? null : 10_000 })} />
      <Choice label="AI Connect" value={build} options={['npm', 'main']}
        words={{ npm: '0.1.27 on npm', main: 'main, 27 Dec 2026' }} onChange={onBuild} />
      <fieldset>
        <legend>What goes wrong</legend>
        {plan.faults.length === 0 ? <p className="hint">Nothing yet.</p> : null}
        <ul>
          {plan.faults.map((fault, at) => (
            <li key={`${fault.kind}-${fault.call}`}>
              <span>{describeFault(fault)}</span>
              <button type="button" aria-label={`Remove: ${describeFault(fault)}`}
                onClick={() => onPlan({ ...plan, faults: plan.faults.toSpliced(at, 1) })}>Remove</button>
            </li>
          ))}
        </ul>
        {plan.faults.length < 8 ? (
          <select aria-label="Add a failure" value="" onChange={(event) => {
            onPlan({ ...plan, faults: [...plan.faults, JSON.parse(event.target.value)] });
          }}>
            <option value="" disabled>Add a failure</option>
            {free.map((faults, call) => (
              <optgroup key={call} label={`Call ${call + 1}`}>
                {faults.map((fault) => (
                  <option key={JSON.stringify(fault)} value={JSON.stringify(fault)}>{describeFault(fault)}</option>
                ))}
              </optgroup>
            ))}
          </select>
        ) : null}
      </fieldset>
    </form>
  );
}
