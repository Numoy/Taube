import type { Page } from '@playwright/test';
import type { SchemaInfo } from '../../src/shared/types';
import { connect, editorText, expect, test } from './fixture';

const editor = (page: Page) => page.getByRole('textbox', { name: 'SQL editor', exact: true });
const popup = (page: Page) => page.locator('.cm-tooltip-autocomplete');
const labels = (page: Page) => popup(page).locator('.cm-completionLabel');
const option = (page: Page, label: string) =>
  popup(page)
    .locator('li[role="option"]')
    .filter({
      has: page.locator('.cm-completionLabel', {
        hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`),
      }),
    });
async function completeAt(page: Page, marked: string, smart = false) {
  const position = marked.indexOf('|');
  const sql = marked.replace('|', '');
  await editorText(page, sql, position < 0 ? sql.length : position);
  await page.keyboard.press(smart ? 'Control+Shift+Space' : 'Control+Space');
  await expect(popup(page)).toBeVisible();
  return sql;
}
async function orderedBefore(page: Page, first: string, second: string) {
  await expect(labels(page)).toContainText([first, second]);
  const values = await labels(page).allTextContents();
  expect(values.indexOf(first)).toBeLessThan(values.indexOf(second));
}
async function noExecution(page: Page) {
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest.executed,
    ),
  ).toEqual([]);
}

test.beforeEach(async ({ page }) => {
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
    };
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      const value = await invoke(command, args);
      return command === 'get_schema'
        ? {
            ...(value as SchemaInfo),
            routines: [
              {
                schema: 'public',
                name: 'format_customer',
                arguments: 'customer_id integer, label text',
                returnType: 'text',
              },
              {
                schema: 'public',
                name: 'lookup_value',
                arguments: 'key integer, fallback text',
                returnType: 'text',
              },
              {
                schema: 'public',
                name: 'lookup_value',
                arguments: 'key text, fallback numeric',
                returnType: 'numeric',
              },
              {
                schema: 'public',
                name: 'numeric_value',
                arguments: 'value numeric',
                returnType: 'numeric',
              },
            ],
          }
        : value;
    };
  });
  await connect(page);
});

test('chained CTEs retain arithmetic, CASE, boolean and scalar-query output types', async ({
  page,
}) => {
  const sql = await completeAt(
    page,
    "WITH normalized AS (SELECT total + 1.5 AS amount, total > 10 AS expensive FROM public.orders), report AS (SELECT n.amount * 2 AS doubled, CASE WHEN n.expensive THEN 'high' ELSE 'low' END AS band, n.expensive, (SELECT max(o.total) FROM public.orders o) AS maximum FROM normalized n) SELECT r.| FROM report r;",
  );
  await expect(option(page, 'doubled').locator('.cm-completionDetail')).toContainText(
    /numeric|decimal/,
  );
  await expect(option(page, 'band').locator('.cm-completionDetail')).toContainText('text');
  await expect(option(page, 'expensive').locator('.cm-completionDetail')).toContainText(
    /boolean|bool/,
  );
  await expect(option(page, 'maximum').locator('.cm-completionDetail')).toContainText(
    /numeric|decimal/,
  );
  await expect(option(page, 'total')).toHaveCount(0);
  await expect(option(page, 'customer_id')).toHaveCount(0);
  await expect(editor(page)).toHaveText(sql);
  await noExecution(page);
});

test('derived typed projections remain usable without fabricating unnamed expression aliases', async ({
  page,
}) => {
  await completeAt(
    page,
    'SELECT d.| FROM (SELECT id, total * 2 AS amount, customer_id::text AS customer_key, total > 10 AS expensive, total + 1, customer_id::text FROM public.orders) d; SELECT 9;',
  );
  await expect(option(page, 'amount').locator('.cm-completionDetail')).toContainText(
    /numeric|decimal/,
  );
  await expect(option(page, 'customer_key').locator('.cm-completionDetail')).toContainText('text');
  await expect(option(page, 'expensive').locator('.cm-completionDetail')).toContainText(
    /boolean|bool/,
  );
  await expect(option(page, 'text')).toHaveCount(0);
  await expect(option(page, 'total')).toHaveCount(0);
  await option(page, 'amount').click();
  await expect(editor(page)).toHaveText(
    'SELECT d.amount FROM (SELECT id, total * 2 AS amount, customer_id::text AS customer_key, total > 10 AS expensive, total + 1, customer_id::text FROM public.orders) d; SELECT 9;',
  );
  await noExecution(page);
});

test('function argument types rank relevant columns and nested commas do not advance the outer slot', async ({
  page,
}) => {
  for (const smart of [false, true]) {
    await completeAt(page, 'SELECT format_customer(|) FROM public.customers;', smart);
    await orderedBefore(page, 'id', 'display_name');
    await page.keyboard.press('Escape');
    await completeAt(page, 'SELECT format_customer(1, |) FROM public.customers;', smart);
    await orderedBefore(page, 'display_name', 'id');
    await page.keyboard.press('Escape');
    await completeAt(
      page,
      'SELECT format_customer(coalesce(id, 0), |) FROM public.customers;',
      smart,
    );
    await orderedBefore(page, 'display_name', 'id');
    await expect(option(page, 'id')).toBeVisible();
    await page.keyboard.press('Escape');
  }
  await noExecution(page);
});

test('overloads keep signature details and known arguments narrow expected types without hiding other fields', async ({
  page,
}) => {
  await completeAt(page, 'SELECT lookup_v| FROM public.customers;');
  const overloads = option(page, 'lookup_value');
  await expect(overloads).toHaveCount(2);
  await expect(overloads.filter({ hasText: '(key integer, fallback text) → text' })).toHaveCount(1);
  await expect(overloads.filter({ hasText: '(key text, fallback numeric) → numeric' })).toHaveCount(
    1,
  );
  await page.keyboard.press('Escape');
  await completeAt(page, 'SELECT lookup_value(1, |) FROM public.customers;', true);
  await orderedBefore(page, 'display_name', 'id');
  await page.keyboard.press('Escape');
  await completeAt(page, "SELECT lookup_value('key'::text, |) FROM public.orders;", true);
  await expect(option(page, 'total').locator('.cm-completionDetail')).toContainText('numeric');
  await orderedBefore(page, 'total', 'lookup_value');
  await noExecution(page);
});

test('local columns outrank correlated columns while explicit outer qualification remains available', async ({
  page,
}) => {
  await completeAt(
    page,
    'SELECT outer_c.id FROM public.customers outer_c WHERE EXISTS (SELECT | FROM public.orders inner_o WHERE inner_o.customer_id = outer_c.id);',
  );
  await orderedBefore(page, 'customer_id', 'display_name');
  await expect(option(page, 'id')).toHaveCount(1);
  await expect(option(page, 'outer_c.id')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await completeAt(
    page,
    'SELECT outer_c.id FROM public.customers outer_c WHERE EXISTS (SELECT outer_c.| FROM public.orders inner_o WHERE inner_o.customer_id = outer_c.id);',
  );
  await expect(option(page, 'display_name')).toBeVisible();
  await expect(option(page, 'id')).toBeVisible();
  await expect(option(page, 'customer_id')).toHaveCount(0);
  await noExecution(page);
});

test('a nested alias shadows its outer relation and completion recovers the outer alias after leaving the subquery', async ({
  page,
}) => {
  await completeAt(
    page,
    'SELECT c.id FROM public.customers c WHERE EXISTS (SELECT c.| FROM public.orders c);',
  );
  await expect(option(page, 'customer_id')).toBeVisible();
  await expect(option(page, 'display_name')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await completeAt(
    page,
    'SELECT c.| FROM public.customers c WHERE EXISTS (SELECT c.id FROM public.orders c);',
  );
  await expect(option(page, 'display_name')).toBeVisible();
  await expect(option(page, 'customer_id')).toHaveCount(0);
  await noExecution(page);
});

test('smart ranking uses cast, numeric, boolean and CASE expectations from derived outputs', async ({
  page,
}) => {
  const prefix =
    'WITH typed AS (SELECT id AS number_value, display_name AS text_value, id > 0 AS flag, CAST(id AS text) AS cast_value, CASE WHEN id > 0 THEN 1 ELSE 0 END AS case_value FROM public.customers) ';
  for (const scenario of [
    { expression: 'number_value = |', first: 'number_value', second: 'text_value' },
    { expression: 'flag = |', first: 'flag', second: 'number_value' },
    { expression: 'cast_value = |', first: 'text_value', second: 'number_value' },
    { expression: 'case_value BETWEEN | AND 10', first: 'number_value', second: 'text_value' },
    { expression: 'number_value IN (|)', first: 'number_value', second: 'text_value' },
    { expression: 'CASE WHEN | THEN true ELSE false END', first: 'flag', second: 'number_value' },
  ]) {
    await completeAt(page, `${prefix}SELECT * FROM typed WHERE ${scenario.expression};`, true);
    await orderedBefore(page, scenario.first, scenario.second);
    await page.keyboard.press('Escape');
  }
  const unknown =
    'WITH typed AS (SELECT id AS number_value, display_name AS text_value, mystery(id) AS unknown_value FROM public.customers) SELECT * FROM typed WHERE unknown_value = |;';
  await completeAt(page, unknown);
  await expect(option(page, 'unknown_value').locator('.cm-completionDetail')).toContainText(
    'expression',
  );
  const basic = (await labels(page).allTextContents()).filter((label) =>
    ['number_value', 'text_value', 'unknown_value'].includes(label),
  );
  await page.keyboard.press('Escape');
  await completeAt(page, unknown, true);
  expect(
    (await labels(page).allTextContents()).filter((label) =>
      ['number_value', 'text_value', 'unknown_value'].includes(label),
    ),
  ).toEqual(basic);
  await noExecution(page);
});

test('incomplete nested syntax keeps completion stable and editing back to valid SQL restores typed results', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  for (const marked of [
    'SELECT format_customer(coalesce(id, | FROM public.customers',
    'WITH partial AS (SELECT total + FROM public.orders) SELECT | FROM partial p',
    'SELECT c.| FROM public.customers c WHERE EXISTS (SELECT',
  ]) {
    const sql = await completeAt(page, marked);
    await page.keyboard.press('Escape');
    await expect(popup(page)).not.toBeVisible();
    await expect(editor(page)).toHaveText(sql);
  }
  await completeAt(
    page,
    'WITH fixed AS (SELECT total + 1 AS amount FROM public.orders) SELECT f.| FROM fixed f;',
  );
  await expect(option(page, 'amount').locator('.cm-completionDetail')).toContainText(
    /numeric|decimal/,
  );
  await page.keyboard.press('Tab');
  await expect(editor(page)).toContainText('SELECT f.amount FROM fixed f;');
  expect(errors).toEqual([]);
  await noExecution(page);
});
