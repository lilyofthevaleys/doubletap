import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { randomPlan } from '../src/explore.ts';
import { encodePlan } from '../src/link.ts';
import { runPlan } from '../src/run.ts';
import { loadSdk } from '../src/sdk.ts';
import { plainly } from '../web/src/words.ts';

const figure = (page: Page, name: string) => page.locator('.verdict dl div', { hasText: name }).locator('dd');

const toEnd = (page: Page) => page.getByRole('slider').press('End');

test('the page opens at the start, and Play tells the story to its end', async ({ page }) => {
  await page.clock.install();
  await page.goto('/');
  await expect(figure(page, 'Books ordered')).toHaveText('0');
  await expect(figure(page, 'Card charged')).toHaveText('never');
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();
  for (let tick = 0; tick < 30; tick += 1) {
    await page.clock.runFor(1500);
  }
  await expect(page.getByRole('button', { name: 'Play again' })).toBeVisible();
  await expect(figure(page, 'Books ordered')).toHaveText('2');
  await expect(figure(page, 'Card charged')).toHaveText('twice');
  await page.getByRole('button', { name: 'Play again' }).click();
  await expect(figure(page, 'Books ordered')).toHaveText('0');
});

test('Pause holds the story, and moving by hand stops it', async ({ page }) => {
  await page.clock.install();
  await page.goto('/');
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await page.clock.runFor(800);
  await page.getByRole('button', { name: 'Pause' }).click();
  const held = await page.locator('output').textContent();
  await page.clock.runFor(10_000);
  await expect(page.locator('output')).toHaveText(held!);
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
});

test('a story button plays it, and the safer design holds', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Slow shop, safer design' }).click();
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();
  await toEnd(page);
  await expect(page.getByText('The customer got what they asked for')).toBeVisible();
  await expect(figure(page, 'Books ordered')).toHaveText('1');
});

test('every event of the stories and of random plans has plain words', async () => {
  const sdk = await loadSdk('.sdk/main');
  for (let seed = 1; seed <= 150; seed += 1) {
    for (const { text } of (await runPlan(randomPlan(seed), sdk)).trace) {
      expect(plainly(text)).not.toMatch(/tool|_order|call \d|draft_id|database|process|gateway|50[24]/i);
    }
  }
});

test('a run in the browser is the run in Node, event for event', async ({ page }) => {
  const sdk = await loadSdk('.sdk/main');
  for (const seed of [3, 14, 159, 265]) {
    const plan = randomPlan(seed);
    const { trace } = await runPlan(plan, sdk);
    await page.goto('about:blank');
    await page.goto(`/#plan=${encodePlan(plan)}`);
    await page.getByLabel('Technical details').check();
    await expect(page.locator('.replay tbody tr')).toHaveCount(trace.length);
    expect(await page.locator('.replay .event').allTextContents()).toEqual(trace.map((event) => event.text));
    expect(await page.locator('.replay tbody th').allTextContents())
      .toEqual(trace.map((event) => `${(event.at / 1000).toFixed(2)} s`));
  }
});

test('failures can be added, shrunk and shared', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Add a failure').selectOption({ label: 'Request 2: the answer is lost on its way back' });
  await expect(page.locator('fieldset li')).toHaveCount(2);
  await page.getByRole('button', { name: 'Simplify this failure' }).click();
  await expect(page.locator('fieldset li')).toHaveCount(1);
  const link = page.url();
  const other = await page.context().newPage();
  await other.goto(link);
  await expect(other.locator('fieldset li')).toHaveCount(1);
  await expect(figure(other, 'Books ordered')).toHaveText('2');
});

test('a broken link says so and shows an example', async ({ page }) => {
  await page.goto('/#plan=nonsense');
  await expect(page.getByText('That link holds no story')).toBeVisible();
  await expect(figure(page, 'Books ordered')).toHaveText('2');
});

test('the results open the smallest failure', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /one minute block, Charged twice/ }).click();
  await expect(page.getByLabel('How the shop is built')).toHaveValue('time-window');
  await expect(figure(page, 'Card charged')).toHaveText('twice');
});

test('a visitor\'s AI runs the simulator through AI Connect', async ({ page }) => {
  // A stand-in for the AI Wallet extension: it asks for one run, then repeats what the tool said.
  await page.addInitScript(() => {
    const link = { connected: true, providerName: 'Stand-in', model: 'script' };
    Object.assign(window, { aiwallet: {
      isAIWallet: true, host: 'extension', onLink: () => () => {},
      request: async (method: string, params: { messages: { role: string; content: string }[] },
        onEvent?: (event: object) => void) => {
        if (method !== 'chat') {
          return link;
        }
        const last = params.messages.at(-1)!;
        const message = last.role === 'tool'
          ? { role: 'assistant', content: last.content.includes('double-charge') ? 'It charged twice.' : 'It held.' }
          : { role: 'assistant', content: '', toolCalls: [{ id: 'one', name: 'run_schedule',
            arguments: { shop: 'trusting', faults: [{ kind: 'duplicate', call: 0, copies: 2, gapMs: 0 }] } }] };
        onEvent?.({ kind: 'start', providerName: 'Stand-in', model: 'script' });
        if (message.content) {
          onEvent?.({ kind: 'text', delta: message.content });
        }
        return { message, finishReason: last.role === 'tool' ? 'stop' : 'toolCalls', model: 'script' };
      },
    } });
  });
  await page.goto('/');
  await expect(figure(page, 'Books ordered')).toHaveText('0');
  await page.getByRole('button', { name: 'Open the chat' }).click();
  await page.getByRole('button', { name: 'Try to break the draft first shop' }).click();
  await expect(page.getByText('It charged twice.')).toBeVisible();
  await expect(page.getByLabel('How the shop is built')).toHaveValue('trusting');
});

for (const [name, width] of [['phone', 390], ['laptop', 1280]] as const) {
  test(`nothing spills over the side on a ${name}, and the console stays clean`, async ({ page }) => {
    const problems: string[] = [];
    page.on('pageerror', (error) => problems.push(error.message));
    page.on('console', (message) => message.type() === 'error' && problems.push(message.text()));
    await page.setViewportSize({ width, height: 850 });
    await page.goto('/');
    await expect(figure(page, 'Books ordered')).toHaveText('0');
    await page.screenshot({ path: `test-results/${name}-start.png` });
    await toEnd(page);
    await expect(figure(page, 'Books ordered')).toHaveText('2');
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    expect(problems).toEqual([]);
    await page.screenshot({ path: `test-results/${name}.png`, fullPage: true });
  });
}
