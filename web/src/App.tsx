import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { answeringState } from '@tensorpass/aiconnect';
import { AiChatPopup, useAiConnect } from '@tensorpass/aiconnect-react';
import { INSTRUCTIONS } from '../../src/bench/design.ts';
import { decodePlan, encodePlan } from '../../src/link.ts';
import { Diverged, forOrders } from '../../src/live.ts';
import { DEFAULT_PLAN } from '../../src/plan.ts';
import type { Plan } from '../../src/plan.ts';
import { FORMAT, MOST_BYTES, readRunFile, writeRunFile } from '../../src/recording/file.ts';
import type { RunFile } from '../../src/recording/file.ts';
import type { Step } from '../../src/recording/recorder.ts';
import type { RunResult } from '../../src/run.ts';
import { simulatorTools, SYSTEM, TOOL_LABELS } from './chatTools.ts';
import { Inspector } from './Inspector.tsx';
import { askOwnAi } from './ownAi.ts';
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

// A run with a real AI, or a file someone saved. While one is open, the page shows it in place of the plan's own run.
interface Opened {
  file: RunFile;
  steps: Step[];
  // Whether it came from a file, which this page then ran again.
  again?: 'same' | 'different';
}

const pause = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });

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

function OpenedRun({ opened: { file, again }, onSave, onClose }: { opened: Opened; onSave: () => void; onClose: () => void }) {
  const models = file.kind === 'story' ? file.answers.map((answer) => answer.response.model)
    : file.steps.flatMap((step) => (step.kind === 'answer' && step.model ? [step.model] : []));
  return (
    <section className="opened" aria-label="Opened run">
      <p><strong>{file.kind === 'chat' ? 'A recorded chat' : 'A run with a real AI'}</strong>: {[file.provider, ...new Set(models)].join(', ')}.
        AI Connect {file.aiconnect}, {file.recorded}.</p>
      {again === 'same' ? <p>AI Connect just ran again on this page with the recorded answers, and it ended the same way.</p> : null}
      {again === 'different' ? <p>AI Connect just ran again on this page with the recorded answers, and it went differently
        than when it was saved. What you see is the new run.</p> : null}
      {file.kind === 'chat' ? <p>This is what the file says happened. This page cannot run another site’s chat again.
        {file.cut ? ' The recording reached its limit, so its end is missing.' : ''}</p> : null}
      <div className="actions">
        {again || file.kind === 'chat' ? null : <button type="button" onClick={onSave}>Save this run as a file</button>}
        <button type="button" onClick={onClose}>Back to the simulated AI</button>
      </div>
      <details>
        <summary>Read the file{again || file.kind === 'chat' ? '' : ' before you share it'}</summary>
        <p>Keys, email addresses and card numbers are taken out when they are recognised. Names and other plain words are not.</p>
        <pre tabIndex={0}>{writeRunFile(file)}</pre>
      </details>
    </section>
  );
}

export function App() {
  const [{ plan, problem }, setAsked] = useState(planOfLink);
  const [build, setBuild] = useState<Build>('main');
  const [result, setShownResult] = useState<RunResult | null>(null);
  const latest = useRef<RunResult | null>(null);
  const setResult = useCallback((next: RunResult) => {
    latest.current = next;
    setShownResult(next);
  }, []);
  const [step, setStep] = useState(1);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [technical, setTechnical] = useState(false);
  const opening = useRef<Opening>(location.hash.startsWith('#plan=') ? 'end' : 'start');
  const [opened, setOpened] = useState<Opened | null>(null);
  // The nth answer the page waits for, while the visitor's own AI is at work.
  const [asking, setAsking] = useState<number | null>(null);
  const live = useRef<AbortController | null>(null);
  // Counts the plans shown, so a file that opens late does not replace what the visitor chose meanwhile.
  const shown = useRef(0);
  const { state, openPicker } = useAiConnect();
  const buildNow = useRef(build);
  buildNow.current = build;

  const show = useCallback((next: Plan, open: Opening = 'end') => {
    opening.current = open;
    live.current?.abort();
    shown.current += 1;
    setOpened(null);
    setPlaying(false);
    history.replaceState(null, '', `#plan=${encodePlan(next)}`);
    setNotice('');
    setAsked({ plan: next });
  }, []);

  useEffect(() => {
    const follow = () => {
      live.current?.abort();
      setOpened(null);
      setAsked(planOfLink());
    };
    addEventListener('hashchange', follow);
    return () => removeEventListener('hashchange', follow);
  }, []);

  useEffect(() => {
    if (opened) {
      return;
    }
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
  }, [plan, build, opened, setResult]);

  // A run can arrive just as the timer of the story before it fires, and must keep its own step.
  const advance = useCallback((of: RunResult, from: number) => {
    if (latest.current === of) {
      setStep((now) => (now === from ? from + 1 : now));
    }
  }, []);

  const showRun = (next: Opened, ran: RunResult | null) => {
    setOpened(next);
    setNotice('');
    setPlaying(false);
    if (ran) {
      setResult(ran);
      setStep(ran.trace.length);
    }
  };

  const runOwnAi = async () => {
    const connection = answeringState(state);
    if (!connection) {
      openPicker();
      return;
    }
    const stop = new AbortController();
    live.current = stop;
    setNotice('');
    setAsking(1);
    try {
      const story = { plan: forOrders(plan), system: INSTRUCTIONS.plain };
      const { result: ran, answers, steps } = await simulate({ kind: 'live', build, ...story },
        askOwnAi(connection.session, stop.signal, setAsking));
      stop.signal.throwIfAborted();
      const file: RunFile = { format: FORMAT, v: 1, kind: 'story',
        // Sweden writes dates as the file does, and this gives the visitor's own day.
        recorded: new Date().toLocaleDateString('sv-SE'),
        aiconnect: AICONNECT[build], provider: connection.providerName, build, ...story, answers, hash: ran.hash };
      showRun({ file, steps }, ran);
    } catch (error) {
      if (!stop.signal.aborted) {
        setNotice(`Your AI could not finish the run: ${(error as Error).message}`);
      }
    } finally {
      if (live.current === stop) {
        live.current = null;
        setAsking(null);
      }
    }
  };

  const openFile = async (chosen: File) => {
    live.current?.abort();
    const turn = shown.current;
    try {
      if (chosen.size > MOST_BYTES) {
        throw new Error('it is larger than 2 MB');
      }
      const file = readRunFile(await chosen.text());
      if (file.kind === 'chat') {
        showRun({ file, steps: file.steps }, null);
        return;
      }
      const { result: ran, steps } = await simulate({ kind: 'rerun', build: file.build, story: file });
      if (turn !== shown.current) {
        return;
      }
      // The form shows the file's own shop and failure.
      history.replaceState(null, '', `#plan=${encodePlan(file.plan)}`);
      setAsked({ plan: file.plan });
      setBuild(file.build);
      showRun({ file, steps, again: ran.hash === file.hash ? 'same' : 'different' }, ran);
    } catch (error) {
      setNotice(error instanceof Diverged ? `This run no longer fits this page. ${error.message}`
        : `That file could not be opened: ${(error as Error).message}`);
    }
  };

  const save = async (file: RunFile) => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([writeRunFile(file)], { type: 'application/json' }));
    link.download = 'doubletap-run.json';
    link.click();
    // Some browsers read the address only after the click has returned.
    await pause(1000);
    URL.revokeObjectURL(link.href);
  };

  const tools = useMemo(() => simulatorTools(() => buildNow.current, (next) => show(next)), [show]);
  const broken = result?.violations[0]?.check;

  const playExample = (example: Plan) => {
    if (!opened && encodePlan(example) === encodePlan(plan)) {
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
        <aside><PlanForm plan={plan} build={build} calls={result?.calls ?? 1} onPlan={(next) => show(next)}
          onBuild={(next) => { show(plan); setBuild(next); }} /></aside>
        <div className="run">
          {problem || notice ? <p className="notice" role="status">{notice || problem}</p> : null}
          {opened ? <OpenedRun opened={opened} onSave={() => save(opened.file)} onClose={() => show(plan)} /> : null}
          {opened?.file.kind === 'chat' ? null : result ? (
            <>
              <Verdict result={result} step={step} />
              <Replay result={result} step={step} playing={playing} technical={technical}
                onStep={setStep} onAdvance={advance} onPlaying={setPlaying} onTechnical={setTechnical} />
              {opened ? null : <div className="actions">
                <button type="button" onClick={shrinkIt} disabled={!broken || busy}>
                  {busy ? 'Simplifying' : 'Simplify this failure'}</button>
                <button type="button" onClick={copyLink}>Copy link to this story</button>
              </div>}
            </>
          ) : <p className="notice">Starting the simulator</p>}
          {opened ? <Inspector steps={opened.steps} /> : null}
          <section className="own">
            <h2>What would your own AI do?</h2>
            <p>Your ChatGPT, Claude, Gemini or OpenRouter account takes the place of the simulated AI and meets this same
              failure at its first order. It takes about five answers from your plan. The shop and the card stay simulated.</p>
            <div className="actions">
              {asking === null ? <button type="button" onClick={runOwnAi}>
                {answeringState(state) ? 'Run it with my AI' : 'Connect my AI'}</button> : (
                <>
                  <button type="button" onClick={() => { live.current?.abort(); }}>Stop</button>
                  <p role="status">Waiting for answer {asking} of your AI</p>
                </>
              )}
              <label className="file">Open a saved run
                <input type="file" accept=".json,application/json" onChange={(event) => {
                  const [chosen] = event.target.files ?? [];
                  // So the same file can be chosen again.
                  event.target.value = '';
                  if (chosen) {
                    void openFile(chosen);
                  }
                }} /></label>
            </div>
          </section>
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
