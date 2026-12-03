import { editorText, expect, test } from './fixture';
import {
  editGridCell,
  gridCell,
  gridMode,
  gridSnapshot,
  menuAction,
  openEditableGrid,
} from './gridSupport';

test('server sorting includes rows beyond the initial loaded page and preserves the SQL editor', async ({
  page,
}) => {
  await openEditableGrid(page, false, 1203);
  await expect(page.getByRole('grid', { name: 'Query result', exact: true })).toHaveAttribute(
    'aria-rowcount',
    '501',
  );
  const viewport = page.locator('.result-grid.editable-grid');
  const bottom = await viewport.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
    return element.scrollHeight - element.clientHeight;
  });
  await expect(gridCell(page, 499, 0)).toHaveText('500');
  await expect(gridCell(page, 499, 0)).toBeInViewport();
  const settledTop = await viewport.evaluate(
    (element) =>
      new Promise<number>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(element.scrollTop)));
      }),
  );
  expect(settledTop).toBe(bottom);
  await viewport.evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await page.getByRole('button', { name: 'Sort by display_name', exact: true }).click();
  await expect(page.locator('.editable-grid th[aria-sort="ascending"]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Sort by display_name', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Zzz Last offpage');
  expect((await gridSnapshot(page)).pages.at(-1)).toMatchObject({
    offset: 0,
    limit: 500,
    sort: [{ column: 1, direction: 'desc' }],
  });
  expect((await gridSnapshot(page)).executions).toHaveLength(1);
  await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).toHaveText(
    'SELECT id, display_name, email FROM public.customers;',
  );
});

test('page size, navigation, Count Rows and Reload issue database requests across the complete result', async ({
  page,
}) => {
  await openEditableGrid(page, false, 1203);
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(gridCell(page, 0, 0)).toHaveText('501');
  expect((await gridSnapshot(page)).pages.at(-1)).toMatchObject({ offset: 500, limit: 500 });
  await page.getByRole('button', { name: 'Last page', exact: true }).click();
  await expect(gridCell(page, 0, 0)).toHaveText('1001');
  await expect(page.getByRole('button', { name: 'Next page', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Previous page', exact: true }).click();
  await expect(gridCell(page, 0, 0)).toHaveText('501');
  await page.getByLabel('Result page size', { exact: true }).selectOption('10');
  await expect(page.locator('.editable-grid tbody tr')).toHaveCount(10);
  await expect(gridCell(page, 0, 0)).toHaveText('1');
  await page.getByRole('button', { name: 'Last page', exact: true }).click();
  await expect(gridCell(page, 0, 0)).toHaveText('1201');
  await page.evaluate(() =>
    (window as unknown as { __gridTest: { appendRow(): void } }).__gridTest.appendRow(),
  );
  await page.getByRole('button', { name: 'Count rows', exact: true }).click();
  await expect(page.getByText('1,204 rows · Server sorting/paging', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Reload result', exact: true }).click();
  await expect(gridCell(page, 3, 1)).toHaveText('New counted row');
  expect((await gridSnapshot(page)).pages.slice(-2)).toEqual(
    expect.arrayContaining([expect.objectContaining({ offset: 1200, limit: 10, sort: [] })]),
  );
  expect((await gridSnapshot(page)).executions).toHaveLength(1);
});

test('changing server pages resets vertical scroll while reloading the same page preserves it', async ({
  page,
}) => {
  await openEditableGrid(page, false, 1203);
  const viewport = page.locator('.result-grid.editable-grid');
  await viewport.evaluate((element) => {
    element.scrollTop = 800;
  });
  await expect.poll(() => viewport.evaluate((element) => element.scrollTop)).toBe(800);
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(gridCell(page, 0, 0)).toHaveText('501');
  await expect.poll(() => viewport.evaluate((element) => element.scrollTop)).toBe(0);
  await viewport.evaluate((element) => {
    element.scrollTop = 400;
  });
  await page.getByRole('button', { name: 'Reload result', exact: true }).click();
  await expect.poll(async () => (await gridSnapshot(page)).pages.length).toBe(2);
  await expect.poll(() => viewport.evaluate((element) => element.scrollTop)).toBe(400);
  await page.getByRole('button', { name: 'First page', exact: true }).click();
  await expect(gridCell(page, 0, 0)).toHaveText('1');
  await expect.poll(() => viewport.evaluate((element) => element.scrollTop)).toBe(0);
});

test('local drafts and submitted transactions prevent every server browsing action', async ({
  page,
}) => {
  await openEditableGrid(page, false, 1203);
  await editGridCell(page, 0, 1, 'display_name', 'Protected draft');
  for (const name of ['Sort by id', 'Next page', 'Last page', 'Count rows', 'Reload result'])
    await expect(page.getByRole('button', { name, exact: true })).toBeDisabled();
  await expect(page.getByLabel('Result page size', { exact: true })).toBeDisabled();
  expect((await gridSnapshot(page)).pages).toHaveLength(0);
  await page.getByRole('button', { name: 'Submit changes', exact: true }).click();
  await expect(page.getByText('Uncommitted transaction', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Next page', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Reload result', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Rollback transaction', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await expect(page.getByRole('button', { name: 'Next page', exact: true })).toBeEnabled();
});

test('editing a later server page addresses its original database row and Commit retains the page', async ({
  page,
}) => {
  await openEditableGrid(page, false, 1203);
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(gridCell(page, 0, 0)).toHaveText('501');
  await editGridCell(page, 0, 1, 'display_name', 'Edited row 501');
  await page.getByRole('button', { name: 'Commit transaction', exact: true }).click();
  await expect(gridCell(page, 0, 0)).toHaveText('501');
  await expect(gridCell(page, 0, 1)).toHaveText('Edited row 501');
  const snapshot = await gridSnapshot(page);
  expect(snapshot.committed[500][1]).toBe('Edited row 501');
  expect(snapshot.committed[0][1]).toBe('Ada Lovelace');
  expect(snapshot.pages.at(-1)).toMatchObject({ offset: 500, limit: 500 });
  expect(snapshot.executions).toHaveLength(1);
});

test('failed server navigation preserves the displayed page and reports the actual error', async ({
  page,
}) => {
  await openEditableGrid(page, false, 1203);
  await gridMode(page, 'pageFailure');
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(page.locator('.grid-edit-error[role="alert"]')).toContainText(
    'Sorting failed because the server is unavailable.',
  );
  await expect(gridCell(page, 0, 0)).toHaveText('1');
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await gridMode(page, 'normal');
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(gridCell(page, 0, 0)).toHaveText('501');
});

test('a pending page request updates its original console without replacing another console or its SQL', async ({
  page,
}) => {
  await openEditableGrid(page, false, 1203);
  await gridMode(page, 'holdPage');
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect.poll(async () => (await gridSnapshot(page)).pages.length).toBe(1);
  await expect(page.getByRole('button', { name: 'Add row', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await editorText(page, "SELECT 'new console document';");
  await page.evaluate(() =>
    (window as unknown as { __gridTest: { releasePage(): void } }).__gridTest.releasePage(),
  );
  await expect(page.getByRole('tab', { name: 'Query 2.sql', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).toHaveText(
    "SELECT 'new console document';",
  );
  await expect(page.locator('.editable-grid')).toHaveCount(0);
  await page.getByRole('tab', { name: 'Query 1.sql', exact: true }).click();
  await expect(gridCell(page, 0, 0)).toHaveText('501');
});

test('a delayed tabular Paste from an earlier page cannot create stale drafts on a later page', async ({
  page,
}) => {
  await openEditableGrid(page, false, 1203);
  await gridCell(page, 0, 1).click();
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      __releaseServerClipboard?: () => void;
    };
    const original = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = (command, args) =>
      command === 'read_text'
        ? new Promise((resolve) => {
            host.__releaseServerClipboard = () => resolve('stale old page');
          })
        : original(command, args);
  });
  await menuAction(page, 'edit.paste');
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(gridCell(page, 0, 0)).toHaveText('501');
  await gridCell(page, 0, 1).click();
  await page.evaluate(() =>
    (window as unknown as { __releaseServerClipboard(): void }).__releaseServerClipboard(),
  );
  await expect(gridCell(page, 0, 1)).toHaveText('Person 501');
  await expect(page.getByRole('button', { name: 'Submit changes', exact: true })).toBeDisabled();
});

test('finishing edits on an unsupported script result never replays the script or its DML', async ({
  page,
}) => {
  await openEditableGrid(page);
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
    };
    const original = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      const result = await original(command, args);
      if (command !== 'execute_query' && command !== 'submit_grid') return result;
      const query = result as {
        statements: { page?: unknown; pagingUnavailableReason?: string }[];
      };
      query.statements.forEach((statement) => {
        statement.page = null;
        statement.pagingUnavailableReason =
          'A script containing multiple statements cannot be browsed safely.';
      });
      return query;
    };
  });
  const script =
    'UPDATE public.customers SET email = email; SELECT id, display_name, email FROM public.customers;';
  await editorText(page, script);
  await page.getByRole('button', { name: 'Run all statements', exact: true }).click();
  await expect(page.getByText(/multiple statements cannot be browsed safely/)).toBeVisible();
  await editGridCell(page, 0, 1, 'display_name', 'Safe commit without script replay');
  await page.getByRole('button', { name: 'Commit transaction', exact: true }).click();
  await expect(page.locator('.grid-readonly')).toContainText(
    'This script result cannot be refreshed safely.',
  );
  expect((await gridSnapshot(page)).executions).toEqual([
    'SELECT id, display_name, email FROM public.customers;',
    script,
  ]);
  expect((await gridSnapshot(page)).pages).toHaveLength(0);
});
