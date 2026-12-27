import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AiChatPopup } from '@tensorpass/aiconnect-react';
import { decodePlan, encodePlan } from '../../src/link.ts';
import { CHECKS } from '../../src/oracle.ts';
import { DEFAULT_PLAN } from '../../src/plan.ts';
import type { Plan } from '../../src/plan.ts';
import type { RunResult } from '../../src/run.ts';
import { simulatorTools, SYSTEM, TOOL_LABELS } from './chatTools.ts';
import { PlanForm } from './PlanForm.tsx';
import { Replay } from './Replay.tsx';
import { Results } from './Results.tsx';
import { simulate } from './simulator.ts';
import type { Build } from './simulator.worker.ts';

const EXAMPLES: { name: string; plan: Plan }[] = [
  { name: 'A slow queue', plan: { ...DEFAULT_PLAN, shop: 'unique-key', faults: [{ kind: 'stall', call: 0, ms: 65_000 }] } },
  { name: 'The server dies after the charge', plan: { ...DEFAULT_PLAN, shop: 'unique-key', model: 'cautious',
    faults: [{ kind: 'crash', call: 0, point: 'after-charge' }] } },
  { name: 'The site gives up first', plan: { ...DEFAULT_PLAN, shop: 'unique-key', siteDeadlineMs: 10_000,
    faults: [{ kind: 'stall', call: 0, ms: 65_000 }] } },
  { name: 'The same slow queue, drafts first', plan: { ...DEFAULT_PLAN, shop: 'draft',
    faults: [{ kind: 'stall', call: 1, ms: 65_000 }] } },
];

function planOfLink(): { plan: Plan; problem?: string } {
  if (!location.hash.startsWith('#plan=')) {
    return { plan: EXAMPLES[0]!.plan };
  }
  try {
    return { plan: decodePlan(location.hash) };
  } catch {
    return { plan: EXAMPLES[0]!.plan, problem: 'That link holds no plan this page can read, so here is an example.' };
  }
}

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
        <div><dt>Asked for</dt><dd>{asked}</dd></div>
        <div className={orders > asked ? 'over' : undefined}><dt>Orders</dt><dd>{orders}</dd></div>
        <div className={charges > asked ? 'over' : undefined}><dt>Card charged</dt><dd>{times(charges)}</dd></div>
      </dl>
      {settled ? (
        <ul>
          {result.violations.length === 0 ? <li className="holds">Every check holds.</li> : null}
          {result.violations.map(({ check, detail }) => <li key={check + detail}>{CHECKS[check]}</li>)}
        </ul>
      ) : null}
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
  const buildNow = useRef(build);
  buildNow.current = build;

  const show = useCallback((next: Plan) => {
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
        setStep(next.trace.length);
      }
    }, (error: Error) => current && setNotice(`The run failed: ${error.message}`));
    return () => { current = false; };
  }, [plan, build]);

  const tools = useMemo(() => simulatorTools(() => buildNow.current, show), [show]);
  const broken = result?.violations[0]?.check;

  const shrinkIt = async () => {
    if (!broken) {
      return;
    }
    setBusy(true);
    try {
      const smallest = await simulate({ kind: 'shrink', build, plan, check: broken });
      show(smallest.plan);
      setNotice(encodePlan(smallest.plan) === encodePlan(plan) ? 'This is already the smallest schedule that fails.' : '');
    } catch (error) {
      setNotice(`Could not shrink it: ${(error as Error).message}`);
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
        <p>A visitor asks an AI agent for one book. The network fails once. How many do they pay for?</p>
        <p className="how">This page runs <a href="https://github.com/tensorpass/aiconnect">AI Connect</a>’s real tool loop
          against a real MCP server on a virtual clock. The model is a script. The same schedule always gives the same run.</p>
        <nav aria-label="Examples">
          {EXAMPLES.map((example) => (
            <button key={example.name} type="button" aria-pressed={encodePlan(example.plan) === encodePlan(plan)}
              onClick={() => show(example.plan)}>{example.name}</button>
          ))}
        </nav>
      </header>
      <main>
        <aside><PlanForm plan={plan} build={build} calls={result?.calls ?? 1} onPlan={show} onBuild={setBuild} /></aside>
        <div className="run">
          {problem || notice ? <p className="notice" role="status">{notice || problem}</p> : null}
          {result ? (
            <>
              <Verdict result={result} step={step} />
              <div className="actions">
                <button type="button" onClick={shrinkIt} disabled={!broken || busy}>
                  {busy ? 'Shrinking' : 'Find the smallest failure'}</button>
                <button type="button" onClick={copyLink}>Copy link to this run</button>
              </div>
              <Replay result={result} step={step} onStep={setStep} />
            </>
          ) : <p className="notice">Starting the simulator</p>}
        </div>
      </main>
      <Results build={build} onOpen={(next) => { show(next); scrollTo({ top: 0 }); }} />
      <footer><a href="https://github.com/lilyofthevaleys/doubletap">Source and method</a></footer>
      <AiChatPopup system={SYSTEM} tools={tools} toolLabels={TOOL_LABELS} title="Ask about this run"
        intro="Your own AI can run the simulator. What it runs shows up on the page."
        suggestions={['Why does the unique-key shop still charge twice?', 'Try to break the draft shop']} />
    </>
  );
}
