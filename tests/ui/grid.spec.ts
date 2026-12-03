import { editorText, expect, test } from './fixture';
import {
  editGridCell,
  gridCell,
  gridMode,
  gridSnapshot,
  menuAction,
  openEditableGrid,
} from './gridSupport';

test('cell edits stage locally, submit without committing, and rollback restores committed rows', async ({
  page,
}) => {
  await openEditableGrid(page);
  await editGridCell(page, 0, 1, 'display_name', 'Ada edited');
  const transaction = page.getByRole('group', { name: 'Transaction', exact: true });
  await expect(transaction.getByRole('status')).toContainText('Staged locally');
  await expect(transaction.getByText('1 pending row', { exact: true })).toBeVisible();
  expect((await gridSnapshot(page)).working[0][1]).toBe('Ada Lovelace');
  await page.getByRole('button', { name: 'Submit changes', exact: true }).click();
  await expect(transaction.getByText('Uncommitted transaction', { exact: true })).toBeVisible();
  await expect(transaction.getByText('Changes submitted', { exact: true })).toBeVisible();
  expect((await gridSnapshot(page)).working[0][1]).toBe('Ada edited');
  expect((await gridSnapshot(page)).committed[0][1]).toBe('Ada Lovelace');
  await editGridCell(page, 1, 1, 'display_name', 'Still local');
  await expect(transaction.getByText('1 pending row', { exact: true })).toBeVisible();
  await expect(transaction.getByText('Uncommitted transaction', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Rollback transaction', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  expect((await gridSnapshot(page)).finishes).toEqual([false]);
  await expect(
    page.getByRole('button', { name: 'Commit transaction', exact: true }),
  ).toBeDisabled();
  await expect(transaction.getByRole('status')).toHaveText('No pending changes');
});

test('an aborted submission keeps the pending count beside the available rollback action at laptop width', async ({
  page,
}) => {
  await openEditableGrid(page);
  await page.setViewportSize({ width: 900, height: 650 });
  await editGridCell(page, 0, 1, 'display_name', 'Retry');
  await expect(gridCell(page, 0, 1)).toBeInViewport({ ratio: 0.95 });
  await gridMode(page, 'failedSubmit');
  const transaction = page.getByRole('group', { name: 'Transaction', exact: true });
  await transaction.getByRole('button', { name: 'Submit changes' }).click();
  await expect(transaction.getByText('1 pending row', { exact: true })).toBeInViewport();
  await expect(transaction.getByText('Transaction failed', { exact: true })).toBeInViewport();
  await expect(transaction.getByRole('button', { name: 'Commit transaction' })).toBeDisabled();
  const rollback = transaction.getByRole('button', { name: 'Rollback transaction' });
  await expect(rollback).toBeInViewport();
  await rollback.click();
  await expect(transaction.getByRole('status')).toHaveText('No pending changes');
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
});

test('commit submits NULL and DEFAULT sentinels, inserted rows, and original selected row deletion', async ({
  page,
}) => {
  await openEditableGrid(page);
  await gridCell(page, 0, 2).click();
  await page.getByRole('button', { name: 'Set NULL', exact: true }).click();
  await gridCell(page, 0, 1).click();
  await page.getByRole('button', { name: 'Set DEFAULT', exact: true }).click();
  await page.getByRole('button', { name: 'Select row 2', exact: true }).click();
  await page.getByRole('button', { name: 'Delete selected rows', exact: true }).click();
  await page.getByRole('button', { name: 'Add row', exact: true }).click();
  await editGridCell(page, 'new-1', 1, 'display_name', 'New customer');
  await expect(page.getByText('3 pending rows', { exact: true })).toBeVisible();
  await page.screenshot({ path: 'BirdSQL-grid-preview.png' });
  await page.getByRole('button', { name: 'Commit transaction', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Unnamed customer');
  await expect(gridCell(page, 0, 2)).toHaveText('NULL');
  await expect(gridCell(page, 1, 1)).toHaveText('New customer');
  const snapshot = await gridSnapshot(page);
  expect(snapshot.finishes).toEqual([true]);
  expect(snapshot.submits[0]).toEqual([
    { kind: 'delete', row: 1 },
    {
      kind: 'update',
      row: 0,
      values: [
        { column: 1, value: { kind: 'default' } },
        { column: 2, value: { kind: 'null' } },
      ],
    },
    { kind: 'insert', values: [{ column: 1, value: { kind: 'value', value: 'New customer' } }] },
  ]);
  expect(snapshot.committed).toEqual(snapshot.working);
});

test('deleting an unsent inserted row cancels insertion and Escape restores a cell draft', async ({
  page,
}) => {
  await openEditableGrid(page);
  await gridCell(page, 0, 1).dblclick();
  await page
    .getByRole('textbox', { name: 'Edit display_name', exact: true })
    .fill('Canceled value');
  await page.keyboard.press('Escape');
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await expect(page.getByRole('button', { name: 'Submit changes', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Add row', exact: true }).click();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Delete selected rows', exact: true }).click();
  await expect(gridCell(page, 'new-1', 1)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Submit changes', exact: true })).toBeDisabled();
  expect((await gridSnapshot(page)).submits).toEqual([]);
});

test('native Execute submits the focused grid and native Select All selects result rows', async ({
  page,
}) => {
  await openEditableGrid(page);
  await editGridCell(page, 0, 1, 'display_name', 'Native submit');
  await gridCell(page, 0, 1).focus();
  await menuAction(page, 'run.statement');
  await expect(page.getByText('Uncommitted transaction', { exact: true })).toBeVisible();
  const snapshot = await gridSnapshot(page);
  expect(snapshot.submits).toHaveLength(1);
  expect(snapshot.executions).toHaveLength(1);
  await gridCell(page, 0, 1).focus();
  await menuAction(page, 'edit.selectAll');
  await expect(page.locator('.editable-grid tr[aria-selected="true"]')).toHaveCount(2);
  await page.getByRole('button', { name: 'Delete selected rows', exact: true }).click();
  await expect(page.getByText('2 pending rows', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Rollback transaction', exact: true }).click();
  await expect(page.locator('.editable-grid tbody tr')).toHaveCount(2);
});

test('filtering preserves original row identity and changed rows remain visible', async ({
  page,
}) => {
  await openEditableGrid(page);
  await page.getByRole('textbox', { name: 'Filter result rows', exact: true }).fill('Grace');
  await editGridCell(page, 1, 1, 'display_name', 'Different name');
  await expect(gridCell(page, 1, 1)).toHaveText('Different name');
  await page.getByRole('button', { name: 'Submit changes', exact: true }).click();
  await expect.poll(async () => (await gridSnapshot(page)).submits.length).toBe(1);
  expect((await gridSnapshot(page)).submits[0][0]).toMatchObject({ kind: 'update', row: 1 });
  expect((await gridSnapshot(page)).working[0][1]).toBe('Ada Lovelace');
  expect((await gridSnapshot(page)).working[1][1]).toBe('Different name');
});

test('pending edits block tab close, window close and disconnect until reverted', async ({
  page,
}) => {
  await openEditableGrid(page);
  await editGridCell(page, 0, 1, 'display_name', 'Protected draft');
  await page.getByRole('button', { name: 'Close Query 1', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Query 1.sql', exact: true })).toBeVisible();
  await menuAction(page, 'tools.disconnect');
  await expect(page.getByText('Connected to postgres', { exact: true })).toBeVisible();
  await page.evaluate(() =>
    (window as unknown as { __fieldworkTest: { emitClose(): void } }).__fieldworkTest.emitClose(),
  );
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as unknown as { __fieldworkTest: { getDestroyed(): number } }
        ).__fieldworkTest.getDestroyed(),
      ),
    )
    .toBe(0);
  await expect(page.getByText('1 pending row', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Revert local changes', exact: true }).click();
  await menuAction(page, 'tools.disconnect');
  await expect(page.getByText('Not connected', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Choose data source', exact: true })).toContainText(
    'Verification workspace',
  );
  await expect(
    page.getByRole('button', { name: 'Choose data source', exact: true }),
  ).not.toHaveClass(/online/);
});

test('a blocked submit can be canceled through native Stop without losing its draft', async ({
  page,
}) => {
  await openEditableGrid(page);
  await editGridCell(page, 0, 1, 'display_name', 'Retry after cancel');
  await gridMode(page, 'hold');
  await page.getByRole('button', { name: 'Submit changes', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Cancel operation', exact: true })).toBeVisible();
  await menuAction(page, 'run.cancel');
  await expect(page.getByRole('button', { name: 'Cancel operation', exact: true })).toHaveCount(0);
  await expect(page.getByText('1 pending row', { exact: true })).toBeVisible();
  await expect(gridCell(page, 0, 1)).toHaveText('Retry after cancel');
  expect((await gridSnapshot(page)).canceled).toBe(1);
  await page.getByRole('button', { name: 'Submit changes', exact: true }).click();
  await expect(page.getByText('Uncommitted transaction', { exact: true })).toBeVisible();
});

test('connection loss disables stale result edits and exposes recovery for remaining local drafts', async ({
  page,
}) => {
  await openEditableGrid(page);
  await editGridCell(page, 0, 1, 'display_name', 'Unsent draft');
  await gridMode(page, 'lost');
  await page.getByRole('button', { name: 'Submit changes', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Add row', exact: true })).toBeDisabled();
  await expect(page.getByText('Not connected', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Choose data source', exact: true })).toContainText(
    'Verification workspace',
  );
  await expect(
    page.getByRole('button', { name: 'Choose data source', exact: true }),
  ).not.toHaveClass(/online/);
  await expect(
    page.getByRole('button', { name: 'Revert Local Changes', exact: true }),
  ).toBeVisible();
  expect((await gridSnapshot(page)).committed[0][1]).toBe('Ada Lovelace');
  await page.getByRole('button', { name: 'Revert Local Changes', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Revert Local Changes', exact: true })).toHaveCount(
    0,
  );
});

test('a deferred COMMIT failure refreshes rolled back data and releases transaction controls', async ({
  page,
}) => {
  await openEditableGrid(page);
  await editGridCell(page, 0, 1, 'display_name', 'Rejected at commit');
  await gridMode(page, 'failedCommit');
  await page.getByRole('button', { name: 'Commit transaction', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await expect(
    page.getByRole('button', { name: 'Commit transaction', exact: true }),
  ).toBeDisabled();
  await expect(page.getByText(/Deferred constraint failed/)).toBeVisible();
  expect((await gridSnapshot(page)).executions).toHaveLength(1);
  expect((await gridSnapshot(page)).refreshed).toHaveLength(1);
  expect((await gridSnapshot(page)).committed[0][1]).toBe('Ada Lovelace');
});

test('successful commit reports refresh failures without claiming the transaction is still pending', async ({
  page,
}) => {
  await openEditableGrid(page);
  await editGridCell(page, 0, 1, 'display_name', 'Committed value');
  await gridMode(page, 'failedRefresh');
  await page.getByRole('button', { name: 'Commit transaction', exact: true }).click();
  await expect(page.locator('.status-error[role="alert"]')).toContainText(
    'The table was removed after commit',
  );
  await expect(page.locator('.grid-readonly')).toContainText('The table was removed after commit');
  await expect(
    page.getByText(/The transaction finished, but a result could not be refreshed/),
  ).toBeVisible();
  expect((await gridSnapshot(page)).committed[0][1]).toBe('Committed value');
  await expect(page.locator('.transaction-session-bar')).toHaveCount(0);
});

test('connection loss returned by Finish keeps local drafts recoverable', async ({ page }) => {
  await openEditableGrid(page);
  await editGridCell(page, 0, 1, 'display_name', 'Unsent rollback draft');
  await gridMode(page, 'finishLost');
  await page.getByRole('button', { name: 'Rollback transaction', exact: true }).click();
  await expect(page.getByText('Not connected', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Choose data source', exact: true })).toContainText(
    'Verification workspace',
  );
  await expect(
    page.getByRole('button', { name: 'Choose data source', exact: true }),
  ).not.toHaveClass(/online/);
  await expect(
    page.getByRole('button', { name: 'Revert Local Changes', exact: true }),
  ).toBeVisible();
  expect((await gridSnapshot(page)).executions).toHaveLength(1);
  await page.getByRole('button', { name: 'Revert Local Changes', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Revert Local Changes', exact: true })).toHaveCount(
    0,
  );
});

test('native copy and undo/redo target grid drafts while Revert Selected preserves other rows', async ({
  page,
}) => {
  await openEditableGrid(page);
  await editGridCell(page, 0, 1, 'display_name', 'Edited Ada');
  await gridCell(page, 0, 1).focus();
  await menuAction(page, 'edit.copy');
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { __fieldworkTest: { copied: string[] } }).__fieldworkTest.copied.at(
          -1,
        ),
      ),
    )
    .toBe('Edited Ada');
  await menuAction(page, 'edit.undo');
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await menuAction(page, 'edit.redo');
  await expect(gridCell(page, 0, 1)).toHaveText('Edited Ada');
  await editGridCell(page, 1, 1, 'display_name', 'Edited Grace');
  await gridCell(page, 0, 1).click();
  await page.getByRole('button', { name: 'Revert selected rows', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await expect(gridCell(page, 1, 1)).toHaveText('Edited Grace');
  await expect(page.getByText('1 pending row', { exact: true })).toBeVisible();
  expect((await gridSnapshot(page)).submits).toHaveLength(0);
});

test('Commit submits staged edits from every query tab before committing the shared transaction', async ({
  page,
}) => {
  await openEditableGrid(page);
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await editorText(page, 'SELECT id, display_name, email FROM public.customers;');
  await page.getByRole('button', { name: 'Run query', exact: false }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await page.getByRole('tab', { name: 'Query 1.sql', exact: true }).click();
  await editGridCell(page, 0, 1, 'display_name', 'First tab edit');
  await page.getByRole('tab', { name: 'Query 2.sql', exact: true }).click();
  const transaction = page.getByRole('group', { name: 'Transaction', exact: true });
  await expect(transaction.getByText('1 row in another result', { exact: true })).toBeVisible();
  await expect(transaction.getByRole('button', { name: 'Submit changes' })).toBeDisabled();
  await editGridCell(page, 1, 1, 'display_name', 'Second tab edit');
  await expect(transaction.getByText('1 pending row', { exact: true })).toBeVisible();
  await expect(transaction.getByText('1 elsewhere', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Commit transaction', exact: true }).click();
  await expect(gridCell(page, 1, 1)).toHaveText('Second tab edit');
  const snapshot = await gridSnapshot(page);
  expect(snapshot.submits).toHaveLength(2);
  expect(snapshot.finishes).toEqual([true]);
  expect(snapshot.committed.map((row) => row[1])).toEqual(['First tab edit', 'Second tab edit']);
  await page.getByRole('tab', { name: 'Query 1.sql', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('First tab edit');
  await expect(gridCell(page, 1, 1)).toHaveText('Second tab edit');
  await expect(page.getByRole('button', { name: 'Submit changes', exact: true })).toBeDisabled();
});

for (const sql of ['ROLLBACK;', 'ROLLBACK AND CHAIN;'])
  test(`${sql} from a different console refreshes the submitted grid and makes it editable again`, async ({
    page,
  }) => {
    await openEditableGrid(page);
    await editGridCell(page, 0, 1, 'display_name', 'Rolled back from SQL');
    await page.getByRole('button', { name: 'Submit changes', exact: true }).click();
    await expect(page.getByText('Uncommitted transaction', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'New query', exact: true }).click();
    await editorText(page, sql);
    await page.getByRole('button', { name: 'Run query', exact: false }).click();
    await expect(
      page.getByRole('heading', { name: `${sql.slice(0, -1)} completed`, exact: true }),
    ).toBeVisible();
    await page.getByRole('tab', { name: 'Query 1.sql', exact: true }).click();
    await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
    await editGridCell(page, 0, 1, 'display_name', 'Fresh after rollback');
    await page.getByRole('button', { name: 'Submit changes', exact: true }).click();
    await expect(page.getByText('Uncommitted transaction', { exact: true })).toBeVisible();
    expect((await gridSnapshot(page)).working[0][1]).toBe('Fresh after rollback');
  });

test('HTML Edit menu restores grid focus for undo, copy and Select All', async ({ page }) => {
  await openEditableGrid(page);
  await editGridCell(page, 0, 1, 'display_name', 'Menu draft');
  await gridCell(page, 0, 1).focus();
  await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Undo', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Redo', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Menu draft');
  await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Copy', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { __fieldworkTest: { copied: string[] } }).__fieldworkTest.copied.at(
          -1,
        ),
      ),
    )
    .toBe('Menu draft');
  await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Select All', exact: true }).click();
  await expect(page.locator('.editable-grid tr[aria-selected="true"]')).toHaveCount(2);
});

test('editable grid transaction controls remain usable at minimum window size in both themes', async ({
  page,
}) => {
  await openEditableGrid(page);
  await editGridCell(page, 0, 1, 'display_name', 'Visible edit');
  await page.setViewportSize({ width: 900, height: 680 });
  for (const theme of ['dark', 'light']) {
    if (theme === 'light')
      await page.getByRole('button', { name: 'Switch to light theme', exact: true }).click();
    await expect(
      page.getByRole('button', { name: 'Submit changes', exact: true }),
    ).toBeInViewport();
    await expect(
      page.getByRole('button', { name: 'Commit transaction', exact: true }),
    ).toBeInViewport();
    await expect(
      page.getByRole('button', { name: 'Rollback transaction', exact: true }),
    ).toBeInViewport();
    await expect(
      page.getByRole('textbox', { name: 'Filter result rows', exact: true }),
    ).toBeInViewport();
    await page.screenshot({ path: `BirdSQL-grid-minimum-${theme}.png` });
  }
});
