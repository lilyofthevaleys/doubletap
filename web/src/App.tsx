import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AiChatPopup } from '@tensorpass/aiconnect-react';
import { decodePlan, encodePlan } from '../../src/link.ts';
import { DEFAULT_PLAN } from '../../src/plan.ts';
import type { Plan } from '../../src/plan.ts';
import type { RunResult } from '../../src/run.ts';
import { simulatorTools, SYSTEM, TOOL_LABELS } from './chatTools.ts';
import { PlanForm } from './PlanForm.tsx';
import { Replay } from './Replay.tsx';
import { Results } from './Results.tsx';
import { simulate } from './simulator.ts';
import type { Build } from './simulator.worker.ts';
import { CHECK_WORDS } from './words.ts';

const EXAMPLES: { name: string; plan: Plan }[] = [
  { name: 'The shop is slow', plan: { ...DEFAULT_PLAN, shop: 'unique-key', faults: [{ kind: 'stall', call: 0, ms: 65_000 }] } },
  { name: 'The shop crashes', plan: { ...DEFAULT_PLAN, shop: 'unique-key', model: 'cautious',
    faults: [{ kind: 'crash', call: 0, point: 'after-charge' }] } },
  { name: 'The site stops waiting', plan: { ...DEFAULT_PLAN, shop: 'unique-key', siteDeadlineMs: 10_000,
    faults: [{ kind: 'stall', call: 0, ms: 65_000 }] } },
  { name: 'Slow shop, safer design', plan: { ...DEFAULT_PLAN, shop: 'draft',
    faults: [{ kind: 'stall', call: 1, ms: 65_000 }] } },
];

function planOfLink(): { plan: Plan; problem?: string } {
  if (!location.hash.startsWith('#plan=')) {
    return { plan: EXAMPLES[0]!.plan };
  }
  try {
    return { plan: decodePlan(location.hash) };
  } catch {
    return { plan: EXAMPLES[0]!.plan, problem: 'That link holds no story this page can read, so here is an example.' };
  }
}

// Where a new run opens: at its first event, playing from there, or at its end.
type Opening = 'start' | 'play' | 'end';

const times = (count: number) => ['never', 'once', 'twice'][count] ?? `${count} times`;

function Verdict({ result, step }: { result: RunResult; step: number }) {
  const now = result.trace[step - 1]?.at ?? 0;
  const settled = step === result.trace.length;
  const orders = result.orders.filter((order) => settled || order.at <= now).length;
  const charges = result.charges.filter((charge) => settled || charge.at <= now).length;
  const asked = result.plan.orders;
  return (
    <section className="verdict" aria-live="polite">
      <dl>
        <div><dt>Books asked for</dt><dd>{asked}</dd></div>
        <div className={orders > asked ? 'over' : undefined}><dt>Books ordered</dt><dd>{orders}</dd></div>
        <div className={charges > asked ? 'over' : undefined}><dt>Card charged</dt><dd>{times(charges)}</dd></div>
      </dl>
      {settled ? (
        <ul>
          {result.violations.length === 0 ? <li className="holds">The customer got what they asked for, and paid once for each book.</li> : null}
          {result.violations.map(({ check, detail }) => <li key={check + detail}>{CHECK_WORDS[check].about}</li>)}
        </ul>
      ) : <p>So far. The story is not over yet.</p>}
    </section>
  );
}

export function App() {
  const [{ plan, problem }, setAsked] = useState(planOfLink);
  const [build, setBuild] = useState<Build>('main');
  const [result, setResult] = useState<RunResult | null>(null);
  const [step, setStep] = useState(1);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [technical, setTechnical] = useState(false);
  const opening = useRef<Opening>(location.hash.startsWith('#plan=') ? 'end' : 'start');
  const buildNow = useRef(build);
  buildNow.current = build;

  const show = useCallback((next: Plan, open: Opening = 'end') => {
    opening.current = open;
    setPlaying(false);
    history.replaceState(null, '', `#plan=${encodePlan(next)}`);
    setNotice('');
    setAsked({ plan: next });
  }, []);

  useEffect(() => {
    const follow = () => setAsked(planOfLink());
    addEventListener('hashchange', follow);
    return () => removeEventListener('hashchange', follow);
  }, []);

  useEffect(() => {
    let current = true;
    simulate({ kind: 'run', build, plan }).then((next) => {
      if (current) {
        setResult(next);
        setStep(opening.current === 'end' ? next.trace.length : 1);
        setPlaying(opening.current === 'play');
        opening.current = 'end';
      }
    }, (error: Error) => current && setNotice(`The run failed: ${error.message}`));
    return () => { current = false; };
  }, [plan, build]);

  const tools = useMemo(() => simulatorTools(() => buildNow.current, (next) => show(next)), [show]);
  const broken = result?.violations[0]?.check;

  const playExample = (example: Plan) => {
    if (encodePlan(example) === encodePlan(plan)) {
      setStep(1);
      setPlaying(true);
    } else {
      show(example, 'play');
    }
  };

  const shrinkIt = async () => {
    if (!broken) {
      return;
    }
    setBusy(true);
    try {
      const smallest = await simulate({ kind: 'shrink', build, plan, check: broken });
      show(smallest.plan);
      setNotice(encodePlan(smallest.plan) === encodePlan(plan) ? 'This is already the simplest version of this failure.' : '');
    } catch (error) {
      setNotice(`Could not simplify it: ${(error as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(location.href);
      setNotice('Link copied.');
    } catch {
      setNotice('The browser refused the clipboard. Copy the address of this page instead.');
    }
  };

  return (
    <>
      <header>
        <h1>Doubletap</h1>
        <p>A customer asks an AI for one book. The internet fails once. How many do they pay for?</p>
        <p className="how">Press Play to watch. The chat software is real: it is <a
          href="https://github.com/tensorpass/aiconnect">AI Connect</a>, which websites use to add an AI assistant. The
          customer, the payments, the failures and the AI’s choices are simulated.</p>
        <nav aria-label="Stories to play">
          {EXAMPLES.map((example) => (
            <button key={example.name} type="button" aria-pressed={encodePlan(example.plan) === encodePlan(plan)}
              onClick={() => playExample(example.plan)}>{example.name}</button>
          ))}
        </nav>
      </header>
      <main>
        <aside><PlanForm plan={plan} build={build} calls={result?.calls ?? 1} onPlan={(next) => show(next)} onBuild={setBuild} /></aside>
        <div className="run">
          {problem || notice ? <p className="notice" role="status">{notice || problem}</p> : null}
          {result ? (
            <>
              <Verdict result={result} step={step} />
              <Replay result={result} step={step} playing={playing} technical={technical}
                onStep={setStep} onPlaying={setPlaying} onTechnical={setTechnical} />
              <div className="actions">
                <button type="button" onClick={shrinkIt} disabled={!broken || busy}>
                  {busy ? 'Simplifying' : 'Simplify this failure'}</button>
                <button type="button" onClick={copyLink}>Copy link to this story</button>
              </div>
            </>
          ) : <p className="notice">Starting the simulator</p>}
        </div>
      </main>
      <Results build={build} onOpen={(next) => { show(next); scrollTo({ top: 0 }); }} />
      <footer><a href="https://github.com/lilyofthevaleys/doubletap">Code and method on GitHub</a></footer>
      <AiChatPopup system={SYSTEM} tools={tools} toolLabels={TOOL_LABELS} title="Ask about this story"
        intro="Your own AI can try failures here. Each one shows up on the page."
        suggestions={['Why does AI Connect’s recipe still charge twice?', 'Try to break the draft first shop']} />
    </>
  );
}
