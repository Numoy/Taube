import type { Page } from '@playwright/test';
import type { ProjectTab, WorkspaceState } from '../../src/shared/types';
import { editorText, expect, test } from './fixture';
import {
  editGridCell,
  gridCell,
  gridSnapshot,
  installGridFixture,
  menuAction,
  openEditableGrid,
} from './gridSupport';

const resultTabs = (page: Page) => page.locator('.result-tabs [role=tab]');
const sqlFor = (id: number) =>
  `SELECT id, display_name, email FROM public.customers WHERE id = ${id};`;
async function savedTab(page: Page): Promise<ProjectTab> {
  return page.evaluate(() => {
    const workspace = JSON.parse(localStorage.getItem('test-workspace')!) as WorkspaceState;
    return workspace.projects.find((project) => project.id === workspace.activeProjectId)!.tabs[0];
  });
}
async function pin(page: Page, index = 0) {
  await resultTabs(page).nth(index).click({ button: 'right' });
  await page.getByRole('menuitemcheckbox', { name: 'Pin Tab', exact: true }).click();
  await expect(
    resultTabs(page).nth(index).getByLabel('Pinned result', { exact: true }),
  ).toBeVisible();
}
async function runSql(page: Page, sql: string) {
  await editorText(page, sql);
  await menuAction(page, 'run.all');
  await expect(page.getByRole('button', { name: 'Run query', exact: false })).toBeEnabled();
}
async function restart(page: Page, count: number, rowCount = 2) {
  await expect.poll(async () => (await savedTab(page)).pinnedResultRecipes?.length).toBe(count);
  await page.reload();
  await expect(resultTabs(page)).toHaveCount(count);
  await expect(page.locator('.pinned-result-placeholder')).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __taubeTest: { connected: unknown[] } }).__taubeTest.connected
            .length,
      ),
    )
    .toBe(0);
  await installGridFixture(page, false, rowCount);
  expect((await gridSnapshot(page)).executions).toEqual([]);
  expect((await gridSnapshot(page)).restores).toEqual([]);
}

test('restart preserves independent same-table pins, names, selection and original SQL without connecting at startup', async ({
  page,
}) => {
  await openEditableGrid(page);
  await runSql(page, sqlFor(1));
  await pin(page);
  await resultTabs(page).first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Rename Tab', exact: true }).click();
  const rename = page.getByRole('dialog', { name: /^Rename '.*' Tab$/ });
  await rename.getByRole('textbox', { name: 'Enter new name:', exact: true }).fill('Ada review');
  await rename.getByRole('button', { name: 'Rename', exact: true }).click();
  await runSql(page, sqlFor(2));
  await pin(page, 1);
  await resultTabs(page).first().click();
  await editorText(page, 'DELETE FROM public.customers;');
  await expect.poll(async () => (await savedTab(page)).pinnedResultRecipes?.length).toBe(2);
  await expect
    .poll(async () => (await savedTab(page)).selectedPinnedResultId)
    .toBe((await savedTab(page)).pinnedResultRecipes![0].id);
  await restart(page, 2);
  await expect(resultTabs(page).first()).toHaveText('Ada review');
  await expect(resultTabs(page).first()).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).toHaveText(
    'DELETE FROM public.customers;',
  );
  await resultTabs(page).nth(1).click();
  await expect(gridCell(page, 0, 0)).toHaveText('2');
  await resultTabs(page).first().click();
  await expect(gridCell(page, 0, 0)).toHaveText('1');
  expect((await gridSnapshot(page)).restores.map((spec) => spec.sql)).toEqual([
    sqlFor(2),
    sqlFor(1),
  ]);
  expect((await gridSnapshot(page)).executions).toEqual([]);
  await expect(page.getByRole('button', { name: 'Add row', exact: true })).toBeEnabled();
  const saved = await savedTab(page);
  expect(saved.pinnedResultRecipes?.map((recipe) => recipe.sql)).toEqual([sqlFor(1), sqlFor(2)]);
  const serialized = JSON.stringify(saved.pinnedResultRecipes);
  expect(serialized).not.toContain('result-browse');
  expect(serialized).not.toContain('grid-');
  expect(serialized).not.toContain('Ada Lovelace');
});

test('restart restores server sort, page size and offset and keeps the pinned grid editable', async ({
  page,
}) => {
  await openEditableGrid(page, false, 620);
  await pin(page);
  await page.getByRole('button', { name: 'Sort by id', exact: true }).click();
  await page.getByRole('button', { name: 'Sort by id', exact: true }).click();
  await page.getByLabel('Result page size', { exact: true }).selectOption('10');
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(gridCell(page, 0, 0)).toHaveText('610');
  await expect
    .poll(async () => (await savedTab(page)).pinnedResultRecipes?.[0]?.spec)
    .toMatchObject({ offset: 10, limit: 10, sort: [{ column: 'id', direction: 'desc' }] });
  await restart(page, 1, 620);
  await page.getByRole('button', { name: 'Load Result', exact: true }).click();
  await expect(gridCell(page, 0, 0)).toHaveText('610');
  await expect(page.getByLabel('Result page size', { exact: true })).toHaveValue('10');
  await expect(page.locator('.editable-grid th[aria-sort="descending"]')).toHaveCount(1);
  expect((await gridSnapshot(page)).restores[0]).toMatchObject({
    offset: 10,
    limit: 10,
    sort: [{ column: 'id', direction: 'desc' }],
  });
  await editGridCell(page, 0, 1, 'display_name', 'Restored edit');
  await page.getByRole('button', { name: 'Commit transaction', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Restored edit');
  expect((await gridSnapshot(page)).finishes).toEqual([true]);
});

test('unsupported script results persist as manual-only placeholders and never replay SQL', async ({
  page,
}) => {
  await openEditableGrid(page, true);
  const original = 'UPDATE public.customers SET display_name = display_name RETURNING *;';
  await runSql(page, original);
  await pin(page);
  await restart(page, 1);
  await expect(page.getByRole('button', { name: 'Load Result', exact: true })).toBeDisabled();
  expect((await savedTab(page)).pinnedResultRecipes?.[0]).toMatchObject({
    sql: original,
    spec: null,
  });
  await page.getByRole('button', { name: 'Open Original SQL', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).toHaveText(original);
  expect((await gridSnapshot(page)).restores).toEqual([]);
  expect((await gridSnapshot(page)).executions).toEqual([]);
});

test('changed original connection targets block pin restoration before a connection is attempted', async ({
  page,
}) => {
  await openEditableGrid(page);
  await pin(page);
  await expect.poll(async () => (await savedTab(page)).pinnedResultRecipes?.length).toBe(1);
  await page.evaluate(() => {
    const workspace = JSON.parse(localStorage.getItem('test-workspace')!) as WorkspaceState;
    workspace.projects[0].profiles[0].config.host = 'different.example.test';
    localStorage.setItem('test-workspace', JSON.stringify(workspace));
  });
  await page.reload();
  await expect(page.locator('.pinned-result-placeholder')).toBeVisible();
  await installGridFixture(page);
  await page.getByRole('button', { name: 'Load Result', exact: true }).click();
  await expect(page.locator('.pinned-result-placeholder')).toContainText(
    'connection settings have changed',
  );
  expect((await gridSnapshot(page)).restores).toEqual([]);
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __taubeTest: { connected: unknown[] } }).__taubeTest.connected
          .length,
    ),
  ).toBe(0);
});

test('restore failures remain local to one pin, retry works, and closing removes only its persisted recipe', async ({
  page,
}) => {
  await openEditableGrid(page);
  await runSql(page, sqlFor(1));
  await pin(page);
  await runSql(page, sqlFor(2));
  await pin(page, 1);
  await restart(page, 2);
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
    };
    const invoke = host.__TAURI_INTERNALS__.invoke;
    let fail = true;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'restore_grid_result' && fail) {
        fail = false;
        throw { message: 'The saved table is temporarily unavailable.', code: '42P01' };
      }
      return invoke(command, args);
    };
  });
  await resultTabs(page).first().click();
  await expect(page.locator('.pinned-result-placeholder')).toContainText('temporarily unavailable');
  await resultTabs(page).nth(1).click();
  await expect(gridCell(page, 0, 0)).toHaveText('2');
  await resultTabs(page).first().click();
  await expect(gridCell(page, 0, 0)).toHaveText('1');
  await resultTabs(page).first().focus();
  await page.keyboard.press('Meta+w');
  await expect(resultTabs(page)).toHaveCount(1);
  await expect
    .poll(async () => (await savedTab(page)).pinnedResultRecipes?.map((recipe) => recipe.sql))
    .toEqual([sqlFor(2)]);
  await page.reload();
  await expect(resultTabs(page)).toHaveCount(1);
  await expect(page.locator('.pinned-result-placeholder pre')).toHaveText(sqlFor(2));
});

test('Output selection and pinned recipe order survive restart without restoring results', async ({
  page,
}) => {
  await openEditableGrid(page);
  await runSql(page, sqlFor(1));
  await resultTabs(page).first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Rename Tab', exact: true }).click();
  await page.getByRole('textbox', { name: 'Enter new name:', exact: true }).fill('First retained');
  await page.getByRole('button', { name: 'Rename', exact: true }).click();
  await runSql(page, sqlFor(2));
  await pin(page, 1);
  await pin(page, 0);
  await page.getByRole('tab', { name: 'Query output', exact: true }).click();
  await expect.poll(async () => (await savedTab(page)).selectedPinnedResultId).toBeNull();
  await page.reload();
  await expect(resultTabs(page)).toHaveCount(2);
  await expect(resultTabs(page).first()).toHaveText('First retained');
  await expect(page.getByRole('tab', { name: 'Query output', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await installGridFixture(page);
  expect((await gridSnapshot(page)).restores).toEqual([]);
  expect((await gridSnapshot(page)).executions).toEqual([]);
});

async function holdPinnedRestore(page: Page, withExistingResult = false) {
  await openEditableGrid(page);
  await pin(page);
  if (withExistingResult) {
    await runSql(page, sqlFor(2));
    await pin(page, 1);
    await restart(page, 2);
    await resultTabs(page).nth(1).click();
    await expect(gridCell(page, 0, 0)).toHaveText('2');
  } else await restart(page, 1);
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      __releasePinnedLease?: () => void;
    };
    const invoke = host.__TAURI_INTERNALS__.invoke;
    let hold = true;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'manage_grid_results' && hold) {
        hold = false;
        await new Promise<void>((resolve) => {
          host.__releasePinnedLease = resolve;
        });
      }
      return invoke(command, args);
    };
  });
  await resultTabs(page).first().click();
  await expect(
    page.getByText(withExistingResult ? 'Running your query…' : 'Updating session…', {
      exact: true,
    }),
  ).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          typeof (window as unknown as { __releasePinnedLease?: () => void }).__releasePinnedLease,
      ),
    )
    .toBe('function');
}

test('disconnected restore keeps its exact placeholder identity while lease admission waits for React to render', async ({
  page,
}) => {
  await holdPinnedRestore(page);
  await expect(
    page.getByRole('group', { name: 'Query activity' }).getByRole('button', { name: 'Cancel' }),
  ).toBeDisabled();
  await page.evaluate(() =>
    (window as unknown as { __releasePinnedLease: () => void }).__releasePinnedLease(),
  );
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await expect(resultTabs(page).first()).toBeFocused();
  expect((await gridSnapshot(page)).restores).toHaveLength(1);
  expect((await gridSnapshot(page)).executions).toEqual([]);
});

test('stopping a pinned result before its leases settle prevents the restore and keeps the recipe', async ({
  page,
}) => {
  await holdPinnedRestore(page, true);
  const activity = page.getByRole('group', { name: 'Query activity' });
  await expect(activity).toContainText('Preparing query');
  await expect(activity.getByRole('button', { name: 'Independent console' })).toHaveCount(0);
  await activity.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Canceled before sending SQL');
  await page.evaluate(() =>
    (window as unknown as { __releasePinnedLease: () => void }).__releasePinnedLease(),
  );
  await expect(page.locator('.pinned-result-placeholder')).toContainText('Canceled before loading');
  expect((await gridSnapshot(page)).restores.map((entry) => entry.sql)).toEqual([sqlFor(2)]);
  expect((await gridSnapshot(page)).canceled).toBe(0);
  await page.getByRole('button', { name: 'Load Result', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  expect((await gridSnapshot(page)).restores).toHaveLength(2);
});

test('unpinning the selected result omits its recipe and does not persist an invalid selected reference', async ({
  page,
}) => {
  await openEditableGrid(page);
  await pin(page);
  await resultTabs(page).first().click({ button: 'right' });
  await page.getByRole('menuitemcheckbox', { name: 'Pin Tab', exact: true }).click();
  await expect(resultTabs(page).first().getByLabel('Pinned result', { exact: true })).toHaveCount(
    0,
  );
  await expect.poll(async () => (await savedTab(page)).pinnedResultRecipes?.length).toBe(0);
  expect((await savedTab(page)).selectedPinnedResultId).toBeUndefined();
  await page.reload();
  await expect(resultTabs(page)).toHaveCount(0);
});

test('canceling a restored query preserves its cold recipe and allows retry without executing editor SQL', async ({
  page,
}) => {
  await openEditableGrid(page);
  await pin(page);
  await restart(page, 1);
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
    };
    const invoke = host.__TAURI_INTERNALS__.invoke;
    let hold = true;
    let cancelRestore: (() => void) | null = null;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'restore_grid_result' && hold) {
        hold = false;
        return new Promise((_resolve, reject) => {
          cancelRestore = () => reject({ message: 'Pinned query canceled.', code: '57014' });
        });
      }
      if (command === 'cancel_query') {
        cancelRestore?.();
        cancelRestore = null;
      }
      return invoke(command, args);
    };
  });
  await page.getByRole('button', { name: 'Load Result', exact: true }).click();
  await expect(page.getByText('Running your query…', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.locator('.pinned-result-placeholder')).toContainText('Pinned query canceled');
  expect((await savedTab(page)).pinnedResultRecipes?.[0]?.spec).not.toBeNull();
  await page.getByRole('button', { name: 'Load Result', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  expect((await gridSnapshot(page)).canceled).toBe(1);
  expect((await gridSnapshot(page)).restores).toHaveLength(1);
  expect((await gridSnapshot(page)).executions).toEqual([]);
});

test('a restored result saves the actual clamped offset when rows disappeared while the app was closed', async ({
  page,
}) => {
  await openEditableGrid(page, false, 620);
  await pin(page);
  await page.getByRole('button', { name: 'Last page', exact: true }).click();
  await expect(gridCell(page, 0, 0)).toHaveText('501');
  await expect
    .poll(async () => (await savedTab(page)).pinnedResultRecipes?.[0]?.spec?.offset)
    .toBe(500);
  await restart(page, 1, 2);
  await page.getByRole('button', { name: 'Load Result', exact: true }).click();
  await expect(gridCell(page, 0, 0)).toHaveText('1');
  expect((await gridSnapshot(page)).restores[0].offset).toBe(500);
  await expect
    .poll(async () => (await savedTab(page)).pinnedResultRecipes?.[0]?.spec?.offset)
    .toBe(0);
  await restart(page, 1, 2);
  await page.getByRole('button', { name: 'Load Result', exact: true }).click();
  await expect(gridCell(page, 0, 0)).toHaveText('1');
  expect((await gridSnapshot(page)).restores[0].offset).toBe(0);
});

test('disconnect compacts away unpinned results while preserving the selected pin by recipe identity', async ({
  page,
}) => {
  await openEditableGrid(page);
  await resultTabs(page).first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Rename Tab', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'Enter new name:', exact: true })
    .fill('Unpinned retained result');
  await page.getByRole('button', { name: 'Rename', exact: true }).click();
  await runSql(page, sqlFor(1));
  await pin(page, 1);
  await runSql(page, sqlFor(2));
  await pin(page, 2);
  await expect.poll(async () => (await savedTab(page)).pinnedResultRecipes?.length).toBe(2);
  const selectedId = (await savedTab(page)).pinnedResultRecipes![1].id;
  await expect.poll(async () => (await savedTab(page)).selectedPinnedResultId).toBe(selectedId);
  await menuAction(page, 'tools.disconnect');
  await expect(resultTabs(page)).toHaveCount(2);
  await expect(resultTabs(page).nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.pinned-result-placeholder pre')).toHaveText(sqlFor(2));
  await expect.poll(async () => (await savedTab(page)).selectedPinnedResultId).toBe(selectedId);
  await page.reload();
  await expect(resultTabs(page)).toHaveCount(2);
  await expect(resultTabs(page).nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.pinned-result-placeholder pre')).toHaveText(sqlFor(2));
});

test('committing deletions in another result saves the clamped page of a refreshed pinned sibling', async ({
  page,
}) => {
  await openEditableGrid(page, false, 12);
  await pin(page);
  await page.getByLabel('Result page size', { exact: true }).selectOption('10');
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(gridCell(page, 0, 0)).toHaveText('11');
  await expect
    .poll(async () => (await savedTab(page)).pinnedResultRecipes?.[0]?.spec?.offset)
    .toBe(10);
  await runSql(page, 'SELECT id, display_name, email FROM public.customers;');
  await expect(resultTabs(page)).toHaveCount(2);
  await page.getByRole('button', { name: 'Select row 11', exact: true }).click();
  await page
    .getByRole('button', { name: 'Select row 12', exact: true })
    .click({ modifiers: ['Shift'] });
  await page.getByRole('button', { name: 'Delete selected rows', exact: true }).click();
  await expect(page.getByText('2 pending rows', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Commit transaction', exact: true }).click();
  await expect.poll(async () => (await gridSnapshot(page)).committed.length).toBe(10);
  await resultTabs(page).first().click();
  await expect(gridCell(page, 0, 0)).toHaveText('1');
  await expect(page.getByLabel('Result page size', { exact: true })).toHaveValue('10');
  expect((await gridSnapshot(page)).refreshed).toContain('result-browse-1');
  await expect
    .poll(async () => (await savedTab(page)).pinnedResultRecipes?.[0]?.spec?.offset)
    .toBe(0);
  await restart(page, 1, 10);
  await page.getByRole('button', { name: 'Load Result', exact: true }).click();
  await expect(gridCell(page, 0, 0)).toHaveText('1');
  expect((await gridSnapshot(page)).restores[0].offset).toBe(0);
});
