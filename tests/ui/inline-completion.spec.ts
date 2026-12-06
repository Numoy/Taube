import type { Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { expect, test } from './fixture';
import type { InlineHarness } from './inline-completion-harness';

type InlineHost = Window & { inlineHarness: InlineHarness };
async function mount(page: Page, document = 'SELECT') {
  const path = '/@fs' + fileURLToPath(new URL('./inline-completion-harness.tsx', import.meta.url));
  await page.evaluate(
    async ({ document, path }) => {
      const { mountInlineHarness } = (await import(
        path
      )) as typeof import('./inline-completion-harness');
      (window as unknown as InlineHost).inlineHarness = mountInlineHarness(document);
    },
    { document, path },
  );
  await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).toBeFocused();
  await page.keyboard.press('Meta+End');
}
const ghost = (page: Page) => page.locator('.cm-ai-suggestion');
const requestCount = (page: Page) =>
  page.evaluate(() => (window as unknown as InlineHost).inlineHarness.requests.length);
const value = (page: Page) =>
  page.evaluate(() => (window as unknown as InlineHost).inlineHarness.value);
async function offer(page: Page, text: string, closePopup = false) {
  await expect.poll(() => requestCount(page)).toBeGreaterThan(0);
  await page.evaluate((text) => {
    (window as unknown as InlineHost).inlineHarness.resolve(text);
  }, text);
  if (closePopup)
    await page.evaluate(() => (window as unknown as InlineHost).inlineHarness.closePopup());
  await expect(ghost(page)).toBeVisible();
}

test('ordinary typing automatically requests one continuation and Tab accepts with one undo', async ({
  page,
}) => {
  await mount(page);
  await page.keyboard.type(' id ', { delay: 80 });
  await expect.poll(() => requestCount(page)).toBe(1);
  expect(
    await page.evaluate(() => (window as unknown as InlineHost).inlineHarness.requests[0].document),
  ).toBe('SELECT id ');
  await offer(page, 'FROM customers\nWHERE id > 0');
  await expect(ghost(page)).toContainText('AI · Tab');
  expect(await value(page)).toBe('SELECT id ');
  expect(
    await page.evaluate(() => (window as unknown as InlineHost).inlineHarness.clipboard()),
  ).toBe('SELECT id \n');
  await page.keyboard.press('Tab');
  expect(await value(page)).toBe('SELECT id FROM customers\nWHERE id > 0');
  await expect(ghost(page)).toHaveCount(0);
  await page.keyboard.press('Meta+z');
  expect(await value(page)).toBe('SELECT id ');
  await page.clock.install();
  await page.clock.runFor(550);
  expect(await requestCount(page)).toBe(1);
});

test('Enter triggers a continuation but paste, selection replacement and programmatic moves do not', async ({
  page,
}) => {
  await mount(page, 'SELECT id');
  await page.keyboard.press('Enter');
  await expect.poll(() => requestCount(page)).toBe(1);
  expect(
    await page.evaluate(() => (window as unknown as InlineHost).inlineHarness.requests[0].document),
  ).toBe('SELECT id\n');
  await page.keyboard.press('Escape');
  await page.keyboard.insertText('FROM customers');
  await page.keyboard.press('Meta+A');
  await page.keyboard.type('SELECT 2');
  await page.keyboard.press('ArrowLeft');
  await page.clock.install();
  await page.clock.runFor(600);
  expect(await requestCount(page)).toBe(1);
  await page.evaluate(() =>
    (window as unknown as InlineHost).inlineHarness.resolve('FROM orders', 0),
  );
  await expect(ghost(page)).toHaveCount(0);
});

test('late responses after edits, scope changes and tab switches never become insertable', async ({
  page,
}) => {
  await mount(page);
  await page.keyboard.type(' ');
  await expect.poll(() => requestCount(page)).toBe(1);
  await page.keyboard.type('1');
  await expect.poll(() => requestCount(page)).toBe(2);
  await page.evaluate(() =>
    (window as unknown as InlineHost).inlineHarness.resolve('old_table', 0),
  );
  await expect(ghost(page)).toHaveCount(0);
  await page.evaluate(() => (window as unknown as InlineHost).inlineHarness.scope('other-source'));
  await page.evaluate(() =>
    (window as unknown as InlineHost).inlineHarness.resolve(' stale_source', 1),
  );
  await expect(ghost(page)).toHaveCount(0);
  await page.keyboard.type(' ');
  await expect.poll(() => requestCount(page)).toBe(3);
  await page.evaluate(() =>
    (window as unknown as InlineHost).inlineHarness.tab('second', 'SELECT 2'),
  );
  await page.evaluate(() =>
    (window as unknown as InlineHost).inlineHarness.resolve(' stale_tab', 2),
  );
  await page.evaluate(() =>
    (window as unknown as InlineHost).inlineHarness.tab('first', 'SELECT 1 '),
  );
  await expect(ghost(page)).toHaveCount(0);
  expect(
    await page.evaluate(() => (window as unknown as InlineHost).inlineHarness.cancels),
  ).toHaveLength(3);
  expect(await value(page)).toBe('SELECT 1 ');
});

test('schema completion keeps Tab priority while an automatic AI request is pending', async ({
  page,
}) => {
  await mount(page, 'SELECT ');
  await page.keyboard.type('FR');
  await expect(page.locator('.cm-tooltip-autocomplete')).toBeVisible();
  await expect.poll(() => requestCount(page)).toBe(1);
  await page.evaluate(() =>
    (window as unknown as InlineHost).inlineHarness.resolve('OM invented_table'),
  );
  await expect(ghost(page)).toHaveCount(0);
  await page.keyboard.press('Tab');
  expect(await value(page)).toBe('SELECT FROM');
  await expect(ghost(page)).toHaveCount(0);
});

test('a current AI continuation appears when the schema dropdown closes without changing SQL', async ({
  page,
}) => {
  await mount(page, 'SELECT ');
  await page.keyboard.type('FR');
  await expect(page.locator('.cm-tooltip-autocomplete')).toBeVisible();
  await expect.poll(() => requestCount(page)).toBe(1);
  await page.evaluate(() =>
    (window as unknown as InlineHost).inlineHarness.resolve('OM customers'),
  );
  await expect(ghost(page)).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as InlineHost).inlineHarness.statuses.at(-1)),
    )
    .toBe('idle');
  await page.evaluate(() => (window as unknown as InlineHost).inlineHarness.closePopup());
  await expect(ghost(page)).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as InlineHost).inlineHarness.statuses.at(-1)),
    )
    .toBe('suggestion');
  await page.keyboard.press('Tab');
  expect(await value(page)).toBe('SELECT FROM customers');
});

test('Escape dismisses both completion surfaces until more typing and never executes ghost SQL', async ({
  page,
}) => {
  await mount(page, 'SELECT 1');
  await page.keyboard.type(' ');
  await offer(page, 'AS one');
  await page.keyboard.press('Escape');
  await expect(ghost(page)).toHaveCount(0);
  await page.clock.install();
  await page.clock.runFor(600);
  expect(await requestCount(page)).toBe(1);
  await page.clock.resume();
  await page.keyboard.type(' ');
  await expect.poll(() => requestCount(page)).toBe(2);
  await offer(page, 'AS two');
  await page.evaluate(() => (window as unknown as InlineHost).inlineHarness.run());
  expect(
    await page.evaluate(() => (window as unknown as InlineHost).inlineHarness.executed),
  ).toEqual(['SELECT 1  ']);
  await expect(ghost(page)).toHaveCount(0);
});

test('mid-document acceptance preserves suffix text without duplicating its punctuation', async ({
  page,
}) => {
  await mount(page, 'SELECT  FROM customers;\nSELECT 2;');
  await page.evaluate(() => (window as unknown as InlineHost).inlineHarness.select(7, 7));
  await page.keyboard.type('i');
  await offer(page, 'd FROM customers;\nSELECT 2;', true);
  await page.keyboard.press('Tab');
  expect(await value(page)).toBe('SELECT id FROM customers;\nSELECT 2;');
  await page.keyboard.press('Meta+z');
  expect(await value(page)).toBe('SELECT i FROM customers;\nSELECT 2;');
});

test('pausing AI, moving the caret and composing text cancel pending completions', async ({
  page,
}) => {
  await mount(page);
  await page.keyboard.type(' ');
  await expect.poll(() => requestCount(page)).toBe(1);
  await page.evaluate(() => (window as unknown as InlineHost).inlineHarness.enabled(false));
  await page.evaluate(() => (window as unknown as InlineHost).inlineHarness.resolve('disabled', 0));
  await expect(ghost(page)).toHaveCount(0);
  await page.keyboard.type('1 ');
  await page.clock.install();
  await page.clock.runFor(550);
  expect(await requestCount(page)).toBe(1);
  await page.clock.resume();
  await page.evaluate(() => (window as unknown as InlineHost).inlineHarness.enabled(true));
  await page.keyboard.type(' ');
  await expect.poll(() => requestCount(page)).toBe(2);
  await page.keyboard.press('ArrowLeft');
  await page.evaluate(() =>
    (window as unknown as InlineHost).inlineHarness.resolve('wrong caret', 1),
  );
  await expect(ghost(page)).toHaveCount(0);
  await page.getByRole('textbox', { name: 'SQL editor' }).dispatchEvent('compositionstart');
  await page.keyboard.type(' ');
  await page.getByRole('textbox', { name: 'SQL editor' }).dispatchEvent('compositionend');
  await page.clock.install();
  await page.clock.runFor(550);
  expect(await requestCount(page)).toBe(2);
});

test('failed and unsuitable automatic responses leave the document and editor focus intact', async ({
  page,
}) => {
  await mount(page, 'SELECT 1');
  await page.keyboard.type(' ');
  await expect.poll(() => requestCount(page)).toBe(1);
  await page.evaluate(() =>
    (window as unknown as InlineHost).inlineHarness.reject('Model unavailable'),
  );
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as InlineHost).inlineHarness.statuses.at(-1)),
    )
    .toBe('error');
  await expect(ghost(page)).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toBeFocused();
  await page.keyboard.type(' ');
  await expect.poll(() => requestCount(page)).toBe(2);
  await page.evaluate(() =>
    (window as unknown as InlineHost).inlineHarness.resolve('```sql\nSELECT 2\n```'),
  );
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as InlineHost).inlineHarness.statuses.at(-1)),
    )
    .toBe('idle');
  await expect(ghost(page)).toHaveCount(0);
  expect(await value(page)).toBe('SELECT 1  ');
  expect(
    await page.evaluate(() => (window as unknown as InlineHost).inlineHarness.executed),
  ).toEqual([]);
});
