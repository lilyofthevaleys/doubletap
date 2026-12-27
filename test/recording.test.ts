import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ChatResponse, ProviderSession, ToolSource } from '@tensorpass/aiconnect';
import { FORMAT, readRunFile, writeRunFile } from '../src/recording/file.ts';
import type { ChatFile } from '../src/recording/file.ts';
import { MOST_STEPS, Recorder } from '../src/recording/recorder.ts';
import { redact, REMOVED } from '../src/recording/redact.ts';
import { loadSdk } from '../src/sdk.ts';

const { runConversation } = await loadSdk();
const said = (content: string): ChatResponse => (
  { message: { role: 'assistant', content }, finishReason: 'stop', model: 'm-1',
    usage: { inputTokens: 9, outputTokens: 1, cachedInputTokens: 0 } });
const wants = (...names: string[]): ChatResponse => ({ finishReason: 'toolCalls', model: 'm-1', message: { role: 'assistant',
  content: '', toolCalls: names.map((name, at) => ({ id: `id-${at}`, name, arguments: { at, password: 'hunter2' } })) } });
const answering = (...answers: ChatResponse[]): ProviderSession => (
  { providerId: 'p', model: 'm', chat: async () => answers.shift()! });
const tools: ToolSource = {
  listTools: async () => ['look', 'fail'].map((name) => ({ name, description: name, inputSchema: { type: 'object' } })),
  callTool: async (name) => {
    if (name === 'fail') {
      throw new Error('out of stock');
    }
    return 'three left';
  },
};
const messages = [{ role: 'user' as const, content: 'How many?' }];

test('a site\'s own conversation is recorded, and gives the site what it always gave', async () => {
  const recorder = new Recorder();
  const heard: string[] = [];
  const answers = () => answering(wants('look', 'fail', 'unknown'), said('Three.'));
  const added = await recorder.run(runConversation, { session: answers(), tools, messages,
    onToolCall: (call) => heard.push(call.name), onToolResult: (_, result) => heard.push(result) });
  assert.deepEqual(added, await runConversation({ session: answers(), tools, messages }));
  assert.deepEqual(heard, ['look', 'three left', 'fail', 'Tool error: out of stock']);
  const ran = recorder.steps().flatMap((step) => (step.kind === 'tool' ? [[step.name, step.ran, step.read]] : []));
  assert.deepEqual(ran, [['look', true, 'three left'], ['fail', true, 'Tool error: out of stock'],
    ['unknown', false, 'Tool error: this tool is not available']]);
  assert.doesNotMatch(JSON.stringify(recorder.steps()), /hunter2/);
  const saved: ChatFile = { format: FORMAT, v: 1, kind: 'chat', recorded: '2026-12-28', aiconnect: '0.1.27', provider: 'P',
    cut: recorder.cut, steps: recorder.steps() };
  assert.deepEqual(readRunFile(writeRunFile(saved)), saved);
});

test('a conversation that fails or is stopped says which, and still throws', async () => {
  const failed = new Recorder();
  const session: ProviderSession = { providerId: 'p', model: 'm', chat: async () => { throw new Error('no credit'); } };
  await assert.rejects(failed.run(runConversation, { session, messages }), /no credit/);
  assert.deepEqual(failed.steps().map((step) => ('error' in step ? step.error : null)), [null, 'no credit', 'no credit']);
  const stop = new AbortController();
  const stopped = new Recorder();
  const hanging: ToolSource = { ...tools, callTool: () => { stop.abort(); return new Promise(() => {}); } };
  await assert.rejects(stopped.run(runConversation, { session: answering(wants('look')), tools: hanging, messages, signal: stop.signal }));
  const [tool, end] = stopped.steps().slice(-2);
  assert.ok(tool?.kind === 'tool' && tool.tookMs === null && tool.read === null);
  assert.ok(end?.kind === 'end' && end.status === 'stopped');
});

test('a recording stops growing at its limit and says so', async () => {
  const recorder = new Recorder();
  for (let turn = 0; turn < MOST_STEPS / 3 + 1; turn += 1) {
    await recorder.run(runConversation, { session: answering(said('Hi.')), messages });
  }
  assert.equal(recorder.steps().length, MOST_STEPS);
  assert.equal(recorder.cut, true);
});

test('secrets are taken out, and ordinary text stays', () => {
  for (const secret of ['Bearer abcdef1234567890', 'sk-proj-abcdefghijklmnop', 'eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.abc',
    'ann.lee+shop@example.co.uk', '4242 4242 4242 4242', '+62 812 3456 7890', 'https://a.example/x?key=abc', 'https://a.example/x#t=abc']) {
    const clean = redact(`before ${secret} after`);
    assert.ok(clean.includes(REMOVED) && !clean.includes(secret), clean);
    assert.ok(clean.startsWith('before ') && clean.endsWith(' after'), clean);
  }
  assert.deepEqual(redact({ apiKey: 'x', nested: [{ Authorization: 'y', title: 'Piranesi' }] }),
    { apiKey: REMOVED, nested: [{ Authorization: REMOVED, title: 'Piranesi' }] });
  assert.equal(redact('{"access_token":"abc","n":1}'), `{"access_token":"${REMOVED}","n":1}`);
  for (const plain of ['Order 1 for Piranesi is placed.', '{"draft_id": "draft_1a2b3c4d"}', 'order 1234567890123', 'https://a.example/x']) {
    assert.equal(redact(plain), plain);
  }
});

test('a file from outside is refused when anything in it is wrong', () => {
  const good = { format: FORMAT, v: 1, kind: 'chat', recorded: '2026-12-28', aiconnect: 'x', provider: 'x', cut: false, steps: [] };
  assert.doesNotThrow(() => readRunFile(JSON.stringify(good)));
  const refused: [string, RegExp][] = [
    ['null', /not a run/], ['{}', /not a run/], ['nonsense', /JSON/], [' '.repeat(2_000_001), /2 MB/],
    ['['.repeat(100_000), /nested/], [JSON.stringify({ ...good, v: 2 }), /^v/], [JSON.stringify({ ...good, extra: 1 }), /extra/],
    [JSON.stringify({ ...good, steps: [{ kind: 'end', at: -1, status: 'completed', error: null }] }), /steps\.0\.at/],
    [JSON.stringify({ ...good, kind: 'story', cut: undefined, steps: undefined, build: 'main', system: '', hash: '00000000',
      plan: { shop: 'amazon' }, answers: [{ saw: '00000000', tookMs: 1, response: { finishReason: 'stop', model: 'm',
        message: { role: 'assistant', content: '' } } }] }), /shop must be/],
  ];
  for (const [written, reason] of refused) {
    assert.throws(() => readRunFile(written), ({ message }: Error) => reason.test(message), written.slice(0, 200));
  }
});
