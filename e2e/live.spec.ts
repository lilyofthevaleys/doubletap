import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

const figure = (page: Page, name: string) => page.locator('.verdict dl div', { hasText: name }).locator('dd');
const chooser = (page: Page) => page.getByLabel('Open a saved run');
const file = (value: unknown) => (
  { name: 'run.json', mimeType: 'application/json', buffer: Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)) });

// Stands in for the AI Wallet extension: it orders again whenever it does not read that the order is placed.
const addWallet = (page: Page, how: 'orders' | 'hangs' | 'refuses' = 'orders') => page.addInitScript((manner) => {
  const link = { connected: true, providerName: 'Stand-in', model: 'script' };
  Object.assign(window, { aiwallet: {
    isAIWallet: true, host: 'extension', onLink: () => () => {},
    request: async (method: string, params: { messages: { role: string; content: string }[]; tools?: object[] }, onEvent?: (event: object) => void,
      signal?: AbortSignal) => {
      if (method !== 'chat') {
        return link;
      }
      if (manner === 'refuses') {
        throw new Error('You declined');
      }
      if (manner === 'hangs') {
        return new Promise((_, reject) => { signal?.addEventListener('abort', () => reject(signal.reason)); });
      }
      await new Promise((resolve) => { setTimeout(resolve, 30); });
      const last = params.messages.at(-1)!;
      const done = last.role === 'tool' && last.content.includes('is placed');
      onEvent?.({ kind: 'start', providerName: 'Stand-in', model: 'script' });
      const message = !params.tools?.length ? { role: 'assistant', content: 'I could not order it.' } : done ? { role: 'assistant', content: 'Ordered, and a mail went to ann@example.com.' }
        : { role: 'assistant', content: '', toolCalls: [{ id: `w${params.messages.length}`, name: 'place_order', arguments: { title: 'Piranesi' } }] };
      return { message, finishReason: 'toolCalls' in message ? 'toolCalls' : 'stop', model: 'script' };
    },
  } });
}, how);

test('a real AI meets the failure, and its saved run opens anywhere without an AI', async ({ page, browser }) => {
  await addWallet(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'The site stops waiting' }).click();
  await page.getByRole('button', { name: 'Run it with my AI' }).click();
  await expect(page.getByText('A run with a real AI')).toBeVisible();
  await expect(figure(page, 'Card charged')).toHaveText('twice');
  await expect(page.locator('.inspector summary')).toHaveCount(7);
  await page.getByText('Read the file before you share it').click();
  await expect(page.locator('.opened pre')).toContainText('[removed]');
  await expect(page.locator('.opened pre')).not.toContainText('ann@');
  const saving = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save this run as a file' }).click();
  const saved = readFileSync(await (await saving).path(), 'utf8');
  await page.screenshot({ path: 'test-results/live.png', fullPage: true });

  const elsewhere = await (await browser.newContext()).newPage();
  await elsewhere.goto('http://localhost:4611/');
  await expect(figure(elsewhere, 'Books ordered')).toHaveText('0');
  await elsewhere.context().setOffline(true);
  await chooser(elsewhere).setInputFiles(file(saved));
  await expect(elsewhere.getByText('it ended the same way')).toBeVisible();
  await expect(figure(elsewhere, 'Card charged')).toHaveText('twice');
  await expect(elsewhere.locator('.inspector summary')).toHaveCount(7);
  await expect(elsewhere.locator('fieldset li')).toHaveCount(1);

  // The verdict comes from the run, so a file whose failure was taken out no longer fits its answers.
  const changed = JSON.parse(saved);
  changed.plan.faults = [];
  await chooser(elsewhere).setInputFiles(file(changed));
  await expect(elsewhere.getByText('This run no longer fits this page')).toBeVisible();
  changed.plan = JSON.parse(saved).plan;
  changed.hash = '00000000';
  await chooser(elsewhere).setInputFiles(file(changed));
  await expect(elsewhere.getByText('it went differently')).toBeVisible();
  await elsewhere.getByRole('button', { name: 'Back to the simulated AI' }).click();
  await expect(elsewhere.locator('.inspector')).toHaveCount(0);
  await expect(elsewhere.locator('.verdict')).toBeVisible();
});

test('leaving a real run brings the simulated one back', async ({ page }) => {
  await addWallet(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Slow shop, safer design' }).click();
  await page.getByRole('button', { name: 'Run it with my AI' }).click();
  // This stand-in never prepares a draft, so the shop turns it away and nothing is charged.
  await expect(page.getByText('A run with a real AI')).toBeVisible();
  await expect(figure(page, 'Card charged')).toHaveText('never');
  await page.getByRole('button', { name: 'Back to the simulated AI' }).click();
  await expect(figure(page, 'Card charged')).toHaveText('once');
});

test('Stop ends a real run, and the page goes on', async ({ page }) => {
  await addWallet(page, 'hangs');
  await page.goto('/');
  await page.getByRole('button', { name: 'Run it with my AI' }).click();
  await expect(page.getByText('Waiting for answer 1 of your AI')).toBeVisible();
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Run it with my AI' })).toBeVisible();
  await page.getByRole('button', { name: 'The shop crashes' }).click();
  await page.getByRole('slider').press('End');
  await expect(figure(page, 'Card charged')).toHaveText('once');
});

test('an AI that refuses says why, and a visitor without one is asked to connect', async ({ page, browser }) => {
  await addWallet(page, 'refuses');
  await page.goto('/');
  await page.getByRole('button', { name: 'Run it with my AI' }).click();
  await expect(page.getByText('Your AI could not finish the run')).toBeVisible();
  const without = await (await browser.newContext()).newPage();
  await without.goto('http://localhost:4611/');
  await without.getByRole('button', { name: 'Connect my AI' }).click();
  await expect(without.getByRole('dialog')).toBeVisible();
});

test('a chat of another site opens as text, and a broken file says so', async ({ page }) => {
  const attack = '<img src=x onerror="document.title=\'owned\'">';
  await page.setViewportSize({ width: 390, height: 850 });
  await page.goto('/');
  await chooser(page).setInputFiles(file({ format: 'doubletap-run', v: 1, kind: 'chat', recorded: '2026-12-28', aiconnect: '0.1.27',
    provider: attack, cut: false, steps: [{ kind: 'question', at: 0, text: attack },
      { kind: 'tool', at: 10, tookMs: null, id: 'a', name: 'pay', args: { note: attack }, read: null, ran: true },
      { kind: 'end', at: 9000, status: 'stopped', error: attack }] }));
  await expect(page.locator('.inspector summary')).toHaveCount(3);
  await page.locator('.inspector summary').nth(1).click();
  await expect(page.getByText('Nothing. It never came back.')).toBeVisible();
  expect(await page.locator('.opened img, .inspector img').count()).toBe(0);
  expect(await page.title()).toContain('Doubletap');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  await page.screenshot({ path: 'test-results/chat-phone.png', fullPage: true });
  await chooser(page).setInputFiles(file('nonsense'));
  await expect(page.getByText('That file could not be opened')).toBeVisible();
});
