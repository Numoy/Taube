import type { Page } from '@playwright/test';
import { editorText, expect, test } from './fixture';
import { editGridCell, gridCell, gridSnapshot, menuAction, openEditableGrid } from './gridSupport';

test('header sorting cycles through numeric ascending, descending and original order without changing draft row identity', async ({
  page,
}) => {
  await openEditableGrid(page, true);
  const header = page.getByRole('button', { name: 'Sort by id', exact: true });
  await header.click();
  await expect(page.getByRole('columnheader', { name: 'Sort by id' })).toHaveAttribute(
    'aria-sort',
    'ascending',
  );
  await header.click();
  await expect(page.locator('.editable-grid tbody tr').first()).toContainText('Grace Hopper');
  await header.click();
  await expect(page.locator('.editable-grid tbody tr').first()).toContainText('Ada Lovelace');
  await header.click();
  await header.click();
  await editGridCell(page, 1, 1, 'display_name', 'Sorted edit');
  await expect(page.locator('.editable-grid tbody tr').first()).toContainText('Sorted edit');
  await page.getByRole('button', { name: 'Submit changes', exact: true }).click();
  expect((await gridSnapshot(page)).submits[0]).toEqual([
    {
      kind: 'update',
      row: 1,
      values: [{ column: 1, value: { kind: 'value', value: 'Sorted edit' } }],
    },
  ]);
});

test('column context menu copies names and values, hides columns, and restores every column', async ({
  page,
}) => {
  await openEditableGrid(page, true);
  const header = page.getByRole('button', { name: 'Sort by display_name', exact: true });
  await header.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Copy Column Name', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { __fieldworkTest: { copied: string[] } }).__fieldworkTest.copied.at(
          -1,
        ),
      ),
    )
    .toBe('display_name');
  await header.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Select Column', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toBeFocused();
  await menuAction(page, 'edit.copy');
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { __fieldworkTest: { copied: string[] } }).__fieldworkTest.copied.at(
          -1,
        ),
      ),
    )
    .toBe('Ada Lovelace\nGrace Hopper');
  await header.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Hide Other Columns', exact: true }).click();
  await expect(page.locator('.editable-grid thead th')).toHaveCount(2);
  await header.click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Hide Column', exact: true })).toBeDisabled();
  await page.getByRole('menuitem', { name: 'Show All Columns', exact: true }).click();
  await expect(page.locator('.editable-grid thead th')).toHaveCount(4);
});

test('hidden columns are skipped by arrow navigation and pasted values preserve source column indexes', async ({
  page,
}) => {
  await openEditableGrid(page, true);
  await page
    .getByRole('button', { name: 'Sort by display_name', exact: true })
    .click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Hide Column', exact: true }).click();
  await gridCell(page, 0, 0).click();
  await page.keyboard.press('ArrowRight');
  await expect(gridCell(page, 0, 2)).toBeFocused();
  await gridCell(page, 0, 0).click();
  await gridCell(page, 0, 0).evaluate((element) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', '1\tnew@example.test');
    element.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }),
    );
  });
  await page
    .getByRole('dialog', { name: 'Import rows preview' })
    .getByRole('button', { name: 'Stage 1 rows', exact: true })
    .click();
  await expect(gridCell(page, 0, 2)).toHaveText('new@example.test');
  await page.getByRole('button', { name: 'Submit changes', exact: true }).click();
  expect((await gridSnapshot(page)).submits[0]).toEqual([
    {
      kind: 'update',
      row: 0,
      values: [{ column: 2, value: { kind: 'value', value: 'new@example.test' } }],
    },
  ]);
  expect((await gridSnapshot(page)).working[0][1]).toBe('Ada Lovelace');
});

test('header order menus add secondary sorting and Clear Sorting restores the loaded order', async ({
  page,
}) => {
  await openEditableGrid(page, true);
  await page.getByRole('button', { name: 'Sort by id', exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Order By', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Descending', exact: true }).click();
  await expect(page.locator('.editable-grid tbody tr').first()).toContainText('Grace Hopper');
  await page
    .getByRole('button', { name: 'Sort by display_name', exact: true })
    .click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Add To Order By', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Add Ascending', exact: true }).click();
  await expect(page.locator('.editable-grid thead th[aria-sort="ascending"]')).toHaveCount(1);
  await expect(page.locator('.editable-grid thead th[aria-sort="descending"]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Sort by id', exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Clear Sorting', exact: true }).click();
  await expect(page.locator('.editable-grid tbody tr').first()).toContainText('Ada Lovelace');
});

async function openLargeResult(page: Page) {
  await openEditableGrid(page, true);
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
    };
    const original = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      const result = await original(command, args);
      if (command !== 'execute_query') return result;
      return {
        statements: [
          {
            command: 'SELECT',
            columns: [{ name: 'id', dataTypeId: 23 }],
            rows: Array.from({ length: 250 }, (_, index) => [String(index + 1)]),
            rowCount: 1000,
            truncated: true,
            readOnlyReason: 'Owned pagination fixture',
          },
        ],
        durationMs: 1,
        notices: [],
      };
    };
  });
  await editorText(page, 'SELECT id FROM public.customers;');
  await page.getByRole('button', { name: 'Run query', exact: false }).click();
  await page.getByLabel('Loaded result page size', { exact: true }).selectOption('100');
  await expect(page.locator('.editable-grid tbody tr')).toHaveCount(100);
  await expect(page.getByText(/Filter\/sort loaded rows only/)).toBeVisible();
}

test('paging and filtering away a selected cell restore a visible keyboard tab stop', async ({
  page,
}) => {
  await openLargeResult(page);
  await gridCell(page, 0, 0).click();
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(page.locator('.editable-grid td[tabindex="0"]')).toHaveCount(1);
  await expect(page.locator('.editable-grid td[tabindex="0"]')).toHaveAttribute(
    'data-row-id',
    'row-100',
  );
  await gridCell(page, 100, 0).click();
  await page.getByRole('textbox', { name: 'Filter result rows', exact: true }).fill('249');
  await expect(page.locator('.editable-grid td[tabindex="0"]')).toHaveAttribute(
    'data-row-id',
    'row-248',
  );
  await gridCell(page, 248, 0).focus();
  await page.keyboard.press('F2');
  await expect(page.getByRole('dialog', { name: 'View cell value', exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Cell value', exact: true })).toHaveValue('249');
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  expect((await gridSnapshot(page)).executions).toHaveLength(2);
});

test('loaded-result page sizing and custom size never issue another SQL request', async ({
  page,
}) => {
  await openLargeResult(page);
  await page.getByLabel('Loaded result page size', { exact: true }).selectOption('10');
  await expect(page.locator('.editable-grid tbody tr')).toHaveCount(10);
  await page.getByRole('button', { name: 'Last page', exact: true }).click();
  await expect(page.locator('.editable-grid tbody tr').first()).toContainText('241');
  await page.getByLabel('Loaded result page size', { exact: true }).selectOption('custom');
  await page.getByLabel('Rows per page', { exact: true }).fill('37');
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.locator('.editable-grid tbody tr')).toHaveCount(37);
  await page.getByLabel('Loaded result page size', { exact: true }).selectOption('all');
  await expect(page.getByRole('grid', { name: 'Query result', exact: true })).toHaveAttribute(
    'aria-rowcount',
    '251',
  );
  await page.locator('.result-grid.editable-grid').evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(gridCell(page, 249, 0)).toHaveText('250');
  expect((await gridSnapshot(page)).executions).toHaveLength(2);
});

test('byte-limited results disclose omitted rows and metadata without claiming an empty query', async ({
  page,
}) => {
  await openEditableGrid(page, true);
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
    };
    const original = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      const result = await original(command, args);
      if (command !== 'execute_query') return result;
      return {
        statements: [
          {
            command: 'Statement',
            columns: [{ name: 'payload', dataTypeId: 25 }],
            rows: [],
            rowCount: 2,
            truncated: true,
            readOnlyReason:
              'The 32 MiB result display limit was reached. Select fewer rows or columns.',
          },
          {
            command: '3 additional statement results omitted (32 MiB display limit)',
            columns: [],
            rows: [],
            rowCount: 7,
            truncated: true,
          },
        ],
        durationMs: 1,
        notices: [],
      };
    };
  });
  await editorText(page, 'SELECT payload FROM public.customers;');
  await page.getByRole('button', { name: 'Run query', exact: false }).click();
  await expect(page.locator('.grid-readonly')).toContainText('32 MiB result display limit');
  await expect(page.locator('.no-rows')).toHaveText(
    'No rows fit within the result display limit. Select fewer columns or smaller values.',
  );
  await expect(page.locator('.grid-result-status')).toContainText('Showing first 0 of 2 rows');
  await expect(page.getByRole('button', { name: 'Add row', exact: true })).toBeDisabled();
  await page.getByRole('tab', { name: 'Query output', exact: true }).click();
  await expect(page.getByRole('log', { name: 'Query output log' })).toContainText(
    '3 additional statement results omitted (32 MiB display limit) · 7 rows',
  );
  await page
    .getByRole('tab', {
      name: '3 additional statement results omitted (32 MiB display limit)',
      exact: true,
    })
    .click();
  await expect(
    page.getByRole('heading', {
      name: '3 additional statement results omitted (32 MiB display limit)',
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByText('PostgreSQL reported 7 rows. Some result data was not displayed.', {
      exact: true,
    }),
  ).toBeVisible();
});

for (const target of ['filter', 'cell'] as const)
  test(`delayed native Paste preserves newer ${target} input instead of applying its stale clipboard result`, async ({
    page,
  }) => {
    await openEditableGrid(page, true);
    if (target === 'cell') await gridCell(page, 0, 1).dblclick();
    const input = page.getByRole('textbox', {
      name: target === 'cell' ? 'Edit display_name' : 'Filter result rows',
      exact: true,
    });
    await input.fill('before paste');
    await input.evaluate((element) => (element as HTMLInputElement).select());
    await page.evaluate(() => {
      const host = window as unknown as {
        __TAURI_INTERNALS__: {
          invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
        };
        __resolveGridClipboard?: () => void;
      };
      const original = host.__TAURI_INTERNALS__.invoke;
      host.__TAURI_INTERNALS__.invoke = (command, args) =>
        command === 'read_text'
          ? new Promise((resolve) => {
              host.__resolveGridClipboard = () => resolve('stale clipboard');
            })
          : original(command, args);
    });
    await menuAction(page, 'edit.paste');
    await expect
      .poll(() =>
        page.evaluate(() =>
          Boolean(
            (window as unknown as { __resolveGridClipboard?: () => void }).__resolveGridClipboard,
          ),
        ),
      )
      .toBe(true);
    await input.fill('newer typing');
    await page.evaluate(() =>
      (window as unknown as { __resolveGridClipboard(): void }).__resolveGridClipboard(),
    );
    await expect(input).toHaveValue('newer typing');
    await expect(input).toBeFocused();
    await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).toHaveText(
      'SELECT id, display_name, email FROM public.customers;',
    );
  });
