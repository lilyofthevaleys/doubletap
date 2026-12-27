// The run as six columns, one for each party, read from the top down. The rows keep the order of the events and print
// their time, since a scale would hide everything beside a 60 second wait.

import { useEffect, useRef } from 'react';
import type { RunResult } from '../../src/run.ts';
import type { Lane, TraceEvent } from '../../src/world/trace.ts';
import { LANE_WORDS, plainly } from './words.ts';

const LANES: Record<Lane, string> = {
  visitor: 'Visitor', model: 'Model', page: 'Page', network: 'Network', server: 'Shop server', payments: 'Payments',
};
const LANE_NAMES = Object.keys(LANES) as Lane[];

const clock = (ms: number) => `${(ms / 1000).toFixed(2)} s`;
const plainClock = (ms: number) => `${Math.round(ms / 1000)} s`;

// What broke and what it cost stay on screen longer than the steps between them.
const pauseAfter = (event: TraceEvent | undefined) => (event?.tone === 'plain' ? 700 : 1500);

interface Props {
  result: RunResult;
  step: number;
  playing: boolean;
  technical: boolean;
  onStep: (step: number) => void;
  // Plays on from this step of this run, unless the page shows something else by now.
  onAdvance: (of: RunResult, from: number) => void;
  onPlaying: (playing: boolean) => void;
  onTechnical: (technical: boolean) => void;
}

export function Replay({ result, step, playing, technical, onStep, onAdvance, onPlaying, onTechnical }: Props) {
  const last = result.trace.length;
  const scroller = useRef<HTMLDivElement>(null);
  const names = technical ? LANES : LANE_WORDS;

  useEffect(() => {
    if (!playing) {
      return;
    }
    if (step >= last) {
      onPlaying(false);
      return;
    }
    const timer = setTimeout(() => onAdvance(result, step), pauseAfter(result.trace[step - 1]));
    return () => clearTimeout(timer);
  }, [playing, step, last, result, onAdvance, onPlaying]);

  // Keeps the current event in view inside the replay, and never moves the page under the reader.
  useEffect(() => {
    const box = scroller.current;
    const row = box?.querySelector<HTMLElement>('[aria-current]');
    if (!box || !row) {
      return;
    }
    const top = row.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
    if (top + row.offsetHeight > box.scrollTop + box.clientHeight || top < box.scrollTop + 40) {
      box.scrollTop = Math.max(0, top - box.clientHeight / 2);
    }
  }, [step, result, technical]);

  const moveTo = (next: number) => {
    onPlaying(false);
    onStep(next);
  };
  const play = () => {
    if (!playing && step >= last) {
      onStep(1);
    }
    onPlaying(!playing);
  };

  return (
    <section className="replay" aria-label="Replay">
      <div className="scrub">
        <button type="button" className="play" onClick={play}>
          {playing ? 'Pause' : step >= last ? 'Play again' : 'Play'}</button>
        <button type="button" onClick={() => moveTo(step - 1)} disabled={step <= 1}>Back</button>
        <button type="button" onClick={() => moveTo(step + 1)} disabled={step >= last}>Next</button>
        <input type="range" min={1} max={last} value={step} aria-label="Step of the replay"
          onChange={(event) => moveTo(Number(event.target.value))} />
        <output>{step} of {last}</output>
      </div>
      <div className="scroller" ref={scroller} tabIndex={0} role="region" aria-label="What happened, step by step">
        <table>
          <thead><tr><th scope="col">Time</th>{LANE_NAMES.map((lane) => <th key={lane} scope="col">{names[lane]}</th>)}</tr></thead>
          <tbody>
            {result.trace.map((event, at) => (
              <tr key={at} className={at < step ? undefined : 'ahead'} aria-current={at === step - 1 ? 'step' : undefined}
                onClick={() => moveTo(at + 1)}>
                <th scope="row">{technical ? clock(event.at) : plainClock(event.at)}</th>
                {LANE_NAMES.map((lane) => (
                  <td key={lane} data-party={names[lane]}>{lane === event.lane ? (
                    <span className={`event ${event.tone}`}>{technical ? event.text : plainly(event.text)}</span>
                  ) : null}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <label className="switch">
        <input type="checkbox" checked={technical} onChange={(event) => onTechnical(event.target.checked)} />
        Technical details
      </label>
    </section>
  );
}
