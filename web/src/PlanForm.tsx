import { faultsOn } from '../../src/explore.ts';
import { APPROVALS, describeFault, MODELS, SHOPS } from '../../src/plan.ts';
import type { Fault, Plan } from '../../src/plan.ts';
import type { Build } from './simulator.worker.ts';
import { SHOP_WORDS } from './words.ts';

// The calls of a plan are the requests of the page's words.
const faultWords = (fault: Fault): string => describeFault(fault).replace(/^call/, 'Request');

interface Props {
  plan: Plan;
  build: Build;
  calls: number;
  onPlan: (plan: Plan) => void;
  onBuild: (build: Build) => void;
}

const MODEL_WORDS = { eager: 'orders again', careful: 'checks first, then orders again', cautious: 'stops and tells the customer' };
const SHOP_NAMES = Object.fromEntries(SHOPS.map((shop) => [shop, SHOP_WORDS[shop].name])) as Record<typeof SHOPS[number], string>;
const APPROVAL_WORDS = { off: 'no, the AI just orders', always: 'yes, and they always agree', attentive: 'yes, and they refuse repeats' };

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
      <Choice label="How the shop is built" value={plan.shop} options={SHOPS} words={SHOP_NAMES} onChange={(shop) => onPlan({ ...plan, shop })} />
      <p className="hint">{SHOP_WORDS[plan.shop].about}</p>
      <Choice label="If no answer comes, the AI" value={plan.model} options={MODELS} words={MODEL_WORDS}
        onChange={(model) => onPlan({ ...plan, model })} />
      <Choice label="Customer approves each order" value={plan.approval} options={APPROVALS} words={APPROVAL_WORDS}
        onChange={(approval) => onPlan({ ...plan, approval })} />
      <Choice label="Customer wants" value={String(plan.orders) as '1' | '2'} options={['1', '2']}
        words={{ 1: 'one book', 2: 'two books, one after the other' }}
        onChange={(orders) => onPlan({ ...plan, orders: Number(orders) as 1 | 2 })} />
      <Choice label="The site stops waiting" value={plan.siteDeadlineMs === null ? 'none' : 'set'} options={['none', 'set']}
        words={{ none: 'when AI Connect does', set: `after ${(plan.siteDeadlineMs ?? 10_000) / 1000} seconds` }}
        onChange={(set) => onPlan({ ...plan, siteDeadlineMs: set === 'none' ? null : 10_000 })} />
      <Choice label="AI Connect version" value={build} options={['npm', 'main']}
        words={{ npm: '0.1.30, released 29 Dec 2026', main: 'unreleased, 30 Dec 2026' }} onChange={onBuild} />
      <fieldset>
        <legend>What goes wrong</legend>
        {plan.faults.length === 0 ? <p className="hint">Nothing yet.</p> : null}
        <ul>
          {plan.faults.map((fault, at) => (
            <li key={`${fault.kind}-${fault.call}`}>
              <span>{faultWords(fault)}</span>
              <button type="button" aria-label={`Remove: ${faultWords(fault)}`}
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
              <optgroup key={call} label={`Request ${call + 1}`}>
                {faults.map((fault) => (
                  <option key={JSON.stringify(fault)} value={JSON.stringify(fault)}>{faultWords(fault)}</option>
                ))}
              </optgroup>
            ))}
          </select>
        ) : null}
      </fieldset>
    </form>
  );
}
