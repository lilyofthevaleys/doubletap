// A recorded conversation step by step, each with a bar for when it ran and how long it took. A step opens to what it
// held. Everything here may come from a stranger's file, so it is only ever shown as text.

import type { Step } from '../../src/recording/recorder.ts';

const long = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`);
const failed = (step: Step) => (
  (step.kind === 'tool' && (step.tookMs === null || step.read?.startsWith('Tool error:')))
  || (step.kind === 'answer' && step.error !== null) || (step.kind === 'end' && step.status !== 'completed')
);

const FINISH = { stop: 'finished', length: 'reached its length limit', toolCalls: 'asked for tools', contentFilter: 'was filtered' };
const ENDS = { completed: 'The conversation ended', stopped: 'Stopped before its end', failed: 'The conversation failed' };

function titleOf(step: Step): string {
  switch (step.kind) {
    case 'question': return `Visitor: ${step.text}`;
    case 'answer': return step.error ? 'AI gave no answer'
      : step.calls.length > 0 ? `AI asks for ${step.calls.map((call) => call.name).join(', ')}` : `AI: ${step.text}`;
    case 'tool': return step.ran ? step.name : `${step.name}, refused`;
    case 'end': return ENDS[step.status];
  }
}

function timeOf(step: Step): string {
  if (step.kind === 'question' || step.kind === 'end' || (step.kind === 'tool' && !step.ran)) {
    return '';
  }
  return step.tookMs === null ? 'no end' : long(step.tookMs);
}

function detailsOf(step: Step): [string, string][] {
  const json = (value: unknown) => JSON.stringify(value, null, 2) ?? '';
  const rows: [string, string | null][] = step.kind === 'question' ? [['Text', step.text]]
    : step.kind === 'end' ? [['Reason', step.error]]
      : step.kind === 'tool' ? [['Sent', json(step.args)], ['AI read', step.read ?? 'Nothing. It never came back.']]
        : [['Model', step.model], ['Text', step.text], ['Tools asked for', step.calls.length > 0 ? json(step.calls) : null],
          ['First text after', step.firstTextMs === null ? null : long(step.firstTextMs)],
          ['Ended because it', step.finishReason && FINISH[step.finishReason]],
          ['Tokens', step.usage && `${step.usage.inputTokens} in, ${step.usage.outputTokens} out`], ['Error', step.error]];
  return rows.filter((row): row is [string, string] => Boolean(row[1]));
}

export function Inspector({ steps }: { steps: readonly Step[] }) {
  const end = Math.max(1, ...steps.map((step) => step.at + ('tookMs' in step ? step.tookMs ?? 0 : 0)));
  return (
    <section className="inspector" aria-label="Recording">
      <h2>What the AI did</h2>
      <p>Each answer and tool call of the conversation, over {long(end)}. Open one to read it.</p>
      <ol>
        {steps.map((step, at) => {
          const left = (step.at / end) * 100;
          const width = 'tookMs' in step ? ((step.tookMs ?? 0) / end) * 100 : 0;
          return (
            <li key={at}>
              <details>
                <summary className={failed(step) ? 'bad' : step.kind}>
                  <span className="what">{titleOf(step)}</span>
                  <span className="bar" aria-hidden="true"><i style={{ left: `min(${left}%, 100% - 3px)`, width: `${width}%` }} /></span>
                  <span className="took">{timeOf(step)}</span>
                </summary>
                <dl>{[['Started at', long(step.at)], ...detailsOf(step)].map(([name, value]) => (
                  <div key={name}><dt>{name}</dt><dd>{value}</dd></div>
                ))}</dl>
              </details>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
