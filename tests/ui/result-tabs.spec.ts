import { editorText, expect, test } from './fixture';
import {
  editGridCell,
  gridCell,
  gridSnapshot,
  installGridFixture,
  menuAction,
  openEditableGrid,
} from './gridSupport';
import type { Page } from '@playwright/test';
import type { ConnectionConfig, ImportedSource, WorkspaceState } from '../../src/shared/types';

async function openThreeResults(page: Page) {
  await openEditableGrid(page);
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
    };
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      const result = await invoke(command, args);
      if (command !== 'execute_query') return result;
      const response = result as { statements: { rows: string[][] }[] };
      return {
        ...response,
        statements: ['First result', 'Second result', 'Third result'].map((name) => ({
          ...response.statements[0],
          edit: null,
          page: null,
          rows: [['1', name, null]],
          rowCount: 1,
          truncated: false,
        })),
      };
    };
  });
  await editorText(page, 'SELECT 1; SELECT 2; SELECT 3;');
  await menuAction(page, 'run.all');
  await expect(page.locator('.result-tabs [role=tab]')).toHaveCount(3);
}

const resultTabs = (page: Page) => page.locator('.result-tabs [role=tab]');

test('closing a background SQL file preserves the active console’s selected result', async ({
  page,
}) => {
  await openThreeResults(page);
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await page.getByRole('tab', { name: 'Query 1.sql', exact: true }).click();
  await resultTabs(page).nth(1).click();
  await page.getByRole('button', { name: 'Close Query 2', exact: true }).click();

  await expect(page.getByRole('tab', { name: 'Query 2.sql', exact: true })).toHaveCount(0);
  await expect(resultTabs(page).nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(gridCell(page, 0, 1)).toHaveText('Second result');
});

test('closing the active SQL file restores the neighboring console’s selected result', async ({
  page,
}) => {
  await openThreeResults(page);
  await resultTabs(page).nth(2).click();
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await menuAction(page, 'run.all');
  await page.getByRole('tab', { name: 'Query output', exact: true }).click();
  await page.getByRole('button', { name: 'Close Query 2', exact: true }).click();

  await expect(page.getByRole('tab', { name: 'Query 1.sql', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(resultTabs(page).nth(2)).toHaveAttribute('aria-selected', 'true');
  await expect(gridCell(page, 0, 1)).toHaveText('Third result');
});

test('switching consoles from Window during a delayed session close keeps the newer selection', async ({
  page,
}) => {
  await openThreeResults(page);
  await resultTabs(page).nth(1).click();
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await menuAction(page, 'file.newSession');
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      finishConsoleClose?: () => void;
    };
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'close_database_session')
        await new Promise<void>((resolve) => {
          host.finishConsoleClose = resolve;
        });
      return invoke(command, args);
    };
  });
  await page.getByRole('button', { name: 'Close Query 3', exact: true }).click();
  await expect(page.locator('.workspace-body')).toHaveAttribute('inert', '');
  await page.getByRole('menuitem', { name: 'Window', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Query 1.sql', exact: true }).click();
  await expect(page.locator('.query-tab-list [aria-selected=true]')).toHaveAttribute(
    'aria-label',
    'Query 1.sql',
  );
  await page.evaluate(() =>
    (window as unknown as { finishConsoleClose(): void }).finishConsoleClose(),
  );
  await expect(page.locator('.workspace-body')).not.toHaveAttribute('inert', '');
  await expect(page.getByRole('tab', { name: 'Query 1.sql', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(gridCell(page, 0, 1)).toHaveText('Second result');
});

test('reopening a closed SQL file restores its selected pin independently of the adjacent Output view', async ({
  page,
}) => {
  await openEditableGrid(page);
  await pinResult(page, 0);
  await menuAction(page, 'run.all');
  await pinResult(page, 1);
  await resultTabs(page).nth(1).click();
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await menuAction(page, 'run.all');
  await page.getByRole('tab', { name: 'Query output', exact: true }).click();
  await page.getByRole('button', { name: 'Close Query 1', exact: true }).click();
  await page.getByRole('button', { name: 'Discard', exact: true }).click();
  await menuAction(page, 'file.reopenTab');
  await expect(page.getByRole('tab', { name: 'Query 1.sql', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(resultTabs(page).nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.pinned-result-placeholder')).toBeVisible();
  expect((await gridSnapshot(page)).restores).toEqual([]);
});

test('result tabs use keyboard selection through Output without rerunning SQL', async ({
  page,
}) => {
  await openThreeResults(page);
  const tabs = resultTabs(page);
  await tabs.first().focus();
  await page.keyboard.press('End');
  await expect(tabs.nth(2)).toBeFocused();
  await expect(tabs.nth(2)).toHaveAttribute('aria-selected', 'true');
  await expect(gridCell(page, 0, 1)).toHaveText('Third result');
  await page.keyboard.press('Home');
  await expect(page.getByRole('tab', { name: 'Query output', exact: true })).toBeFocused();
  await expect(page.getByRole('log', { name: 'Query output log' })).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Meta+Shift+BracketRight');
  await expect(tabs.nth(1)).toBeFocused();
  await expect(gridCell(page, 0, 1)).toHaveText('Second result');
  await page.keyboard.press('Control+ArrowLeft');
  await expect(tabs.first()).toBeFocused();
  expect((await gridSnapshot(page)).executions).toHaveLength(2);
  await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).toHaveText(
    'SELECT 1; SELECT 2; SELECT 3;',
  );
});

test('middle click and the close shortcut close only the targeted result and select its neighbor', async ({
  page,
}) => {
  await openThreeResults(page);
  let tabs = resultTabs(page);
  await tabs.nth(1).click();
  const selectedName = await tabs.nth(1).innerText();
  await tabs.first().click({ button: 'middle' });
  await expect(tabs).toHaveCount(2);
  await expect(tabs.first()).toHaveText(selectedName);
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
  await tabs.first().focus();
  await page.keyboard.press('Meta+w');
  tabs = resultTabs(page);
  await expect(tabs).toHaveCount(1);
  await expect(gridCell(page, 0, 1)).toHaveText('Third result');
  await page.keyboard.press('Control+Shift+F4');
  await expect(tabs).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Query output', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('tab', { name: 'Query 1.sql', exact: true })).toBeVisible();
  expect((await gridSnapshot(page)).executions).toHaveLength(2);
});

test('pinned and renamed results survive execution and close-all-but-pinned honors pin state', async ({
  page,
}) => {
  await openThreeResults(page);
  const tabs = resultTabs(page);
  await tabs.first().click({ button: 'right' });
  const menu = page.getByRole('menu', { name: 'Result tab actions', exact: true });
  await expect(menu.getByRole('menuitem')).toHaveText([
    'Close⌘W',
    'Close Others',
    'Close All',
    'Close All but Pinned',
    'Rename Tab',
  ]);
  await menu.getByRole('menuitemcheckbox', { name: 'Pin Tab', exact: true }).click();
  await tabs.nth(1).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Rename Tab', exact: true }).click();
  const rename = page.getByRole('dialog', { name: /^Rename '.*' Tab$/ });
  await rename.getByRole('textbox', { name: 'Enter new name:', exact: true }).fill('Kept review');
  await rename.getByRole('button', { name: 'Rename', exact: true }).click();
  await menuAction(page, 'run.all');
  await expect(tabs).toHaveCount(5);
  await expect(tabs.nth(1)).toHaveText('Kept review');
  await tabs.first().click();
  await expect(
    page.getByText(
      'Saved snapshot from a previous execution. Execute a new result to edit or browse the database.',
      { exact: true },
    ),
  ).toHaveCount(0);
  await tabs.nth(4).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Close All but Pinned', exact: true }).click();
  await expect(tabs).toHaveCount(1);
  await expect(tabs.first().getByLabel('Pinned result', { exact: true })).toBeVisible();
  await tabs.first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Close All', exact: true }).click();
  await expect(tabs).toHaveCount(0);
});

test('result keyboard menus restore focus and closing protects pending cell edits', async ({
  page,
}) => {
  await openEditableGrid(page);
  const tab = resultTabs(page).first();
  await editGridCell(page, 0, 1, 'display_name', 'Protected draft');
  await tab.focus();
  await page.keyboard.press('Shift+F10');
  const menu = page.getByRole('menu', { name: 'Result tab actions', exact: true });
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tab).toBeFocused();
  await page.keyboard.press('Meta+w');
  await expect(page.getByRole('alert')).toContainText('Submit or revert pending grid edits');
  await expect(gridCell(page, 0, 1)).toHaveText('Protected draft');
  await page.getByRole('button', { name: 'Revert local changes', exact: true }).click();
  await tab.focus();
  await page.keyboard.press('Meta+w');
  await expect(resultTabs(page)).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Query 1.sql', exact: true })).toBeVisible();
});

test('selecting a console restores its selected result or Output without extra execution', async ({
  page,
}) => {
  await openThreeResults(page);
  await resultTabs(page).nth(2).click();
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await editorText(page, 'SELECT 4;');
  await menuAction(page, 'run.all');
  await page.getByRole('tab', { name: 'Query output', exact: true }).click();
  await page.getByRole('tab', { name: 'Query 1.sql', exact: true }).click();
  await expect(resultTabs(page).nth(2)).toHaveAttribute('aria-selected', 'true');
  await expect(gridCell(page, 0, 1)).toHaveText('Third result');
  await page.getByRole('tab', { name: 'Query 2.sql', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Query output', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  expect((await gridSnapshot(page)).executions).toHaveLength(3);
});

test('submitting and committing a current result refresh its live pinned sibling and preserve selection', async ({
  page,
}) => {
  await openEditableGrid(page);
  const tabs = resultTabs(page);
  await tabs.first().click({ button: 'right' });
  await page.getByRole('menuitemcheckbox', { name: 'Pin Tab', exact: true }).click();
  await menuAction(page, 'run.all');
  await expect(tabs).toHaveCount(2);
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  await editGridCell(page, 0, 1, 'display_name', 'New result committed');
  await page.getByRole('button', { name: 'Submit changes', exact: true }).click();
  await expect(tabs).toHaveCount(2);
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(gridCell(page, 0, 1)).toHaveText('New result committed');
  await page.getByRole('button', { name: 'Commit transaction', exact: true }).click();
  await expect(tabs).toHaveCount(2);
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  await tabs.first().click();
  await expect(gridCell(page, 0, 1)).toHaveText('New result committed');
  await expect(page.getByRole('button', { name: 'Add row', exact: true })).toBeEnabled();
  expect((await gridSnapshot(page)).refreshed).toEqual(
    expect.arrayContaining(['result-browse-1', 'result-browse-2']),
  );
  expect((await gridSnapshot(page)).committed[0][1]).toBe('New result committed');
  expect((await gridSnapshot(page)).executions).toHaveLength(2);
});

test('native contextual Close targets the clicked result while preserving the selected result', async ({
  page,
}) => {
  await openThreeResults(page);
  const tabs = resultTabs(page);
  await tabs.first().click();
  const selectedName = await tabs.first().innerText();
  await tabs.nth(2).click({ button: 'right' });
  await menuAction(page, 'file.closeTab');
  await expect(page.getByRole('menu', { name: 'Result tab actions', exact: true })).toHaveCount(0);
  await expect(tabs).toHaveCount(2);
  await expect(tabs.first()).toHaveText(selectedName);
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
  await expect(gridCell(page, 0, 1)).toHaveText('First result');
  await expect(page.getByRole('tab', { name: 'Query 1.sql', exact: true })).toBeVisible();
});

test('Control-arrow switches results from a focused grid cell', async ({ page }) => {
  await openThreeResults(page);
  const tabs = resultTabs(page);
  await gridCell(page, 0, 1).focus();
  await page.keyboard.press('Control+ArrowRight');
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(tabs.nth(1)).toBeFocused();
  await expect(gridCell(page, 0, 1)).toHaveText('Second result');
  await gridCell(page, 0, 1).focus();
  await page.keyboard.press('Control+ArrowLeft');
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
  await expect(gridCell(page, 0, 1)).toHaveText('First result');
  expect((await gridSnapshot(page)).executions).toHaveLength(2);
});

test('a failed rerun keeps pinned and renamed results live and shows the actual error in Output', async ({
  page,
}) => {
  await openEditableGrid(page);
  const tabs = resultTabs(page);
  await tabs.first().click({ button: 'right' });
  await page.getByRole('menuitemcheckbox', { name: 'Pin Tab', exact: true }).click();
  await menuAction(page, 'run.all');
  await expect(tabs).toHaveCount(2);
  await tabs.nth(1).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Rename Tab', exact: true }).click();
  const rename = page.getByRole('dialog', { name: /^Rename '.*' Tab$/ });
  await rename
    .getByRole('textbox', { name: 'Enter new name:', exact: true })
    .fill('Named before error');
  await rename.getByRole('button', { name: 'Rename', exact: true }).click();
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      __failedResultAttempts: number;
    };
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.__failedResultAttempts = 0;
    host.__TAURI_INTERNALS__.invoke = (command, args) => {
      if (command === 'execute_query') {
        host.__failedResultAttempts++;
        return Promise.reject({
          message: 'Owned fixture syntax failure',
          code: '42601',
          position: 8,
        });
      }
      return invoke(command, args);
    };
  });
  await editorText(page, 'SELECT invalid;');
  await menuAction(page, 'run.all');
  await expect(tabs).toHaveCount(2);
  await expect(page.getByRole('tab', { name: 'Query output', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('alert')).toContainText('Owned fixture syntax failure');
  await expect(page.getByRole('log', { name: 'Query output log', exact: true })).toContainText(
    'SELECT invalid;',
  );
  await expect(tabs.nth(1)).toHaveText('Named before error');
  for (const tab of [tabs.first(), tabs.nth(1)]) {
    await tab.click();
    await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
    await expect(
      page.getByText(
        'Saved snapshot from a previous execution. Execute a new result to edit or browse the database.',
        { exact: true },
      ),
    ).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Add row', exact: true })).toBeEnabled();
  }
  expect(
    await page.evaluate(
      () => (window as unknown as { __failedResultAttempts: number }).__failedResultAttempts,
    ),
  ).toBe(1);
  expect((await gridSnapshot(page)).pages).toHaveLength(0);
  expect((await gridSnapshot(page)).submits).toHaveLength(0);
  await tabs.first().click();
  await editGridCell(page, 0, 1, 'display_name', 'Pinned edit after failed query');
  await page.getByRole('button', { name: 'Submit changes', exact: true }).click();
  await page.getByRole('button', { name: 'Commit transaction', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Pinned edit after failed query');
  await page.getByRole('tab', { name: 'Query output', exact: true }).click();
  await expect(page.getByRole('log', { name: 'Query output log', exact: true })).toContainText(
    'Owned fixture syntax failure',
  );
  await expect(page.getByRole('log', { name: 'Query output log', exact: true })).toContainText(
    'SELECT invalid;',
  );
  await expect(page.getByRole('log', { name: 'Query output log', exact: true })).not.toContainText(
    'Completed in',
  );
});

test('a background execution selects its new result without stealing the active console or leaking previous notices', async ({
  page,
}) => {
  await openEditableGrid(page);
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      __holdResult?: boolean;
      __releaseResult?: () => void;
    };
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      const response = await invoke(command, args);
      if (command !== 'execute_query') return response;
      if (!host.__holdResult)
        return { ...(response as object), notices: ['Previous execution notice'] };
      return new Promise((resolve) => {
        host.__releaseResult = () => resolve({ ...(response as object), notices: [] });
      });
    };
  });
  await menuAction(page, 'run.all');
  await page.getByRole('tab', { name: 'Query output', exact: true }).click();
  await expect(page.getByRole('log', { name: 'Query output log', exact: true })).toContainText(
    'Previous execution notice',
  );
  await resultTabs(page).first().click({ button: 'right' });
  await page.getByRole('menuitemcheckbox', { name: 'Pin Tab', exact: true }).click();
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await editorText(page, 'SELECT current_user();');
  await page.getByRole('tab', { name: 'Query 1.sql', exact: true }).click();
  await page.evaluate(() => {
    (window as unknown as { __holdResult: boolean }).__holdResult = true;
  });
  await menuAction(page, 'run.all');
  await expect(page.getByText('Running your query…', { exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'Query output', exact: true }).click();
  const output = page.getByRole('log', { name: 'Query output log', exact: true });
  await expect(output).not.toContainText('Previous execution notice');
  await expect(output).not.toContainText('Completed in');
  await page.getByRole('tab', { name: 'Query 2.sql', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () => typeof (window as unknown as { __releaseResult?: () => void }).__releaseResult,
      ),
    )
    .toBe('function');
  await page.evaluate(() => {
    (window as unknown as { __releaseResult: () => void }).__releaseResult();
  });
  await expect(page.getByRole('button', { name: 'Run query', exact: false })).toBeEnabled();
  await expect(page.getByRole('tab', { name: 'Query 2.sql', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).toHaveText(
    'SELECT current_user();',
  );
  await page.getByRole('tab', { name: 'Query 1.sql', exact: true }).click();
  await expect(resultTabs(page)).toHaveCount(2);
  await expect(resultTabs(page).nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('button', { name: 'Add row', exact: true })).toBeEnabled();
  expect((await gridSnapshot(page)).executions).toHaveLength(3);
});

async function pinResult(page: Page, index: number) {
  const tab = resultTabs(page).nth(index);
  await tab.click({ button: 'right' });
  await page.getByRole('menuitemcheckbox', { name: 'Pin Tab', exact: true }).click();
  await expect(tab.getByLabel('Pinned result', { exact: true })).toBeVisible();
}

test('an older live pinned result sorts and pages on its own handle and commits the original database row', async ({
  page,
}) => {
  await openEditableGrid(page, false, 1203);
  await pinResult(page, 0);
  await menuAction(page, 'run.all');
  await expect(resultTabs(page)).toHaveCount(2);
  await resultTabs(page).first().click();
  await page.getByRole('button', { name: 'Sort by id', exact: true }).click();
  await expect(page.locator('.editable-grid th[aria-sort="ascending"]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Sort by id', exact: true }).click();
  await expect(gridCell(page, 0, 0)).toHaveText('1203');
  await page.getByLabel('Result page size', { exact: true }).selectOption('10');
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(gridCell(page, 0, 0)).toHaveText('1193');
  await editGridCell(page, 0, 1, 'display_name', 'Pinned row 1193');
  await page.getByRole('button', { name: 'Commit transaction', exact: true }).click();
  await expect(gridCell(page, 0, 0)).toHaveText('1193');
  await expect(gridCell(page, 0, 1)).toHaveText('Pinned row 1193');
  await expect(resultTabs(page).first()).toHaveAttribute('aria-selected', 'true');
  await resultTabs(page).nth(1).click();
  await expect(gridCell(page, 0, 0)).toHaveText('1');
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  const snapshot = await gridSnapshot(page);
  expect(snapshot.committed[1192][1]).toBe('Pinned row 1193');
  expect(snapshot.pages.every((request) => request.token === 'browse-1')).toBe(true);
  expect(snapshot.refreshed).toEqual(
    expect.arrayContaining(['result-browse-1', 'result-browse-2']),
  );
  expect(snapshot.executions).toHaveLength(2);
});

test('multiple nonpaged pinned results retain original queries through Commit and SQL transaction boundaries', async ({
  page,
}) => {
  await openEditableGrid(page, true);
  await pinResult(page, 0);
  await editorText(page, 'SELECT id, display_name, email FROM public.customers WHERE id = 2;');
  await menuAction(page, 'run.all');
  await expect(gridCell(page, 0, 0)).toHaveText('2');
  await pinResult(page, 1);
  await editorText(page, 'SELECT id, display_name, email FROM public.customers WHERE id = 1;');
  await menuAction(page, 'run.all');
  await expect(resultTabs(page)).toHaveCount(3);
  await resultTabs(page).first().click();
  await editGridCell(page, 0, 1, 'display_name', 'First pinned committed');
  await resultTabs(page).nth(1).click();
  await editGridCell(page, 0, 1, 'display_name', 'Second pinned committed');
  await page.getByRole('button', { name: 'Commit transaction', exact: true }).click();
  await expect(gridCell(page, 0, 0)).toHaveText('2');
  await expect(gridCell(page, 0, 1)).toHaveText('Second pinned committed');
  await resultTabs(page).nth(2).click();
  await expect(gridCell(page, 0, 0)).toHaveText('1');
  await expect(gridCell(page, 0, 1)).toHaveText('First pinned committed');
  await editorText(page, 'BEGIN;');
  await menuAction(page, 'run.all');
  await expect(page.locator('.transaction-session-bar')).toContainText('Transaction open');
  await editorText(page, 'ROLLBACK;');
  await menuAction(page, 'run.all');
  await expect(resultTabs(page)).toHaveCount(3);
  await resultTabs(page).nth(1).click();
  await expect(gridCell(page, 0, 0)).toHaveText('2');
  await expect(gridCell(page, 0, 1)).toHaveText('Second pinned committed');
  await expect(page.getByRole('button', { name: 'Add row', exact: true })).toBeEnabled();
  const snapshot = await gridSnapshot(page);
  expect(snapshot.committed.map((row) => row[1])).toEqual([
    'First pinned committed',
    'Second pinned committed',
  ]);
  expect(snapshot.executions).toEqual([
    'SELECT id, display_name, email FROM public.customers;',
    'SELECT id, display_name, email FROM public.customers WHERE id = 2;',
    'SELECT id, display_name, email FROM public.customers WHERE id = 1;',
    'BEGIN;',
    'ROLLBACK;',
  ]);
  expect(snapshot.refreshed.filter((id) => id === 'result-browse-1').length).toBeGreaterThanOrEqual(
    2,
  );
  expect(snapshot.refreshed.filter((id) => id === 'result-browse-2').length).toBeGreaterThanOrEqual(
    2,
  );
});

test('refreshing an invalid pinned result leaves a valid sibling and its execution output usable', async ({
  page,
}) => {
  await openEditableGrid(page);
  await pinResult(page, 0);
  await menuAction(page, 'run.all');
  await expect(resultTabs(page)).toHaveCount(2);
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
    };
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = (command, args) =>
      command === 'refresh_grid_result' && args?.resultId === 'result-browse-1'
        ? Promise.reject({ message: 'Owned pinned table is unavailable', code: '42P01' })
        : invoke(command, args);
  });
  await editGridCell(page, 0, 1, 'display_name', 'Valid sibling committed');
  await page.getByRole('button', { name: 'Commit transaction', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Valid sibling committed');
  await expect(page.getByRole('button', { name: 'Add row', exact: true })).toBeEnabled();
  await expect(page.locator('.query-error')).toHaveCount(0);
  await page.getByRole('tab', { name: 'Query output', exact: true }).click();
  const output = page.getByRole('log', { name: 'Query output log', exact: true });
  await expect(output).toContainText('Completed in');
  await expect(output).not.toContainText('Owned pinned table is unavailable');
  await resultTabs(page).first().click();
  await expect(page.locator('.grid-readonly')).toContainText('Owned pinned table is unavailable');
  await expect(page.getByRole('button', { name: 'Add row', exact: true })).toBeDisabled();
  await resultTabs(page).nth(1).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Valid sibling committed');
  expect((await gridSnapshot(page)).committed[0][1]).toBe('Valid sibling committed');
});

test('Rollback reaches PostgreSQL when result-retention admission would fail', async ({ page }) => {
  await openEditableGrid(page);
  await pinResult(page, 0);
  await menuAction(page, 'run.all');
  await expect(resultTabs(page)).toHaveCount(2);
  await editGridCell(page, 0, 1, 'display_name', 'Submitted to roll back');
  await page.getByRole('button', { name: 'Submit changes', exact: true }).click();
  await expect(page.getByText('Uncommitted transaction', { exact: true })).toBeVisible();
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      __retentionAdmission: number;
    };
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.__retentionAdmission = 0;
    host.__TAURI_INTERNALS__.invoke = (command, args) => {
      if (command === 'manage_grid_results') {
        host.__retentionAdmission++;
        return Promise.reject({
          message: 'Owned retained-result capacity exceeded',
          code: 'GRID_LIMIT',
        });
      }
      return invoke(command, args);
    };
  });
  await page.getByRole('button', { name: 'Rollback transaction', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await expect(page.getByRole('button', { name: 'Sort by id', exact: true })).toBeEnabled();
  expect((await gridSnapshot(page)).finishes).toEqual([false]);
  expect((await gridSnapshot(page)).working[0][1]).toBe('Ada Lovelace');
  expect(
    await page.evaluate(
      () => (window as unknown as { __retentionAdmission: number }).__retentionAdmission,
    ),
  ).toBe(0);
});

test('pending edits protect live pinned tabs and closing siblings releases only their exact result handles', async ({
  page,
}) => {
  await openEditableGrid(page);
  await pinResult(page, 0);
  await menuAction(page, 'run.all');
  await expect(resultTabs(page)).toHaveCount(2);
  await pinResult(page, 1);
  await menuAction(page, 'run.all');
  await expect(resultTabs(page)).toHaveCount(3);
  await resultTabs(page).first().click();
  await editGridCell(page, 0, 1, 'display_name', 'Protected pinned draft');
  await page
    .locator('.result-tab')
    .first()
    .getByRole('button', { name: /^Close result / })
    .click();
  await expect(resultTabs(page)).toHaveCount(3);
  await expect(page.getByRole('alert')).toContainText('Submit or revert pending grid edits');
  await resultTabs(page).nth(1).click();
  await expect(page.getByRole('button', { name: 'Sort by id', exact: true })).toBeDisabled();
  await resultTabs(page).nth(1).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Close Others', exact: true }).click();
  await expect(resultTabs(page)).toHaveCount(3);
  expect(
    (await gridSnapshot(page)).managed.flatMap((operation) => operation.release),
  ).not.toContain('result-browse-1');
  await resultTabs(page).first().click();
  await page.getByRole('button', { name: 'Revert local changes', exact: true }).click();
  await resultTabs(page).nth(1).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Close Others', exact: true }).click();
  await expect(resultTabs(page)).toHaveCount(1);
  await expect
    .poll(async () => (await gridSnapshot(page)).managed.flatMap((operation) => operation.release))
    .toEqual(expect.arrayContaining(['result-browse-1', 'result-browse-3']));
  expect(
    (await gridSnapshot(page)).managed.flatMap((operation) => operation.release),
  ).not.toContain('result-browse-2');
  await editGridCell(page, 0, 1, 'display_name', 'Surviving pin still live');
  await page.getByRole('button', { name: 'Commit transaction', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Surviving pin still live');
  expect((await gridSnapshot(page)).executions).toHaveLength(3);
});

test('failed pre-execution retention leaves the old unpinned result editable and pageable without releasing it', async ({
  page,
}) => {
  await openEditableGrid(page, false, 1203);
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await editorText(page, 'SELECT id, display_name, email FROM public.customers;');
  await menuAction(page, 'run.all');
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await page.getByRole('tab', { name: 'Query 1.sql', exact: true }).click();
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      __failedPreflight: number;
    };
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.__failedPreflight = 0;
    host.__TAURI_INTERNALS__.invoke = (command, args) => {
      const retain = args?.retain as string[] | undefined;
      const release = args?.release as string[] | undefined;
      if (
        command === 'manage_grid_results' &&
        !host.__failedPreflight &&
        retain?.includes('result-browse-2') &&
        release?.includes('result-browse-1')
      ) {
        host.__failedPreflight++;
        return Promise.reject({ message: 'Owned preflight capacity failure', code: 'GRID_LIMIT' });
      }
      return invoke(command, args);
    };
  });
  await editorText(page, 'SELECT id, display_name, email FROM public.customers WHERE id = 2;');
  await menuAction(page, 'run.all');
  await expect(page.getByRole('alert')).toContainText('Owned preflight capacity failure');
  await expect(resultTabs(page)).toHaveCount(1);
  await expect(gridCell(page, 0, 0)).toHaveText('1');
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(gridCell(page, 0, 0)).toHaveText('501');
  await editGridCell(page, 0, 1, 'display_name', 'Original result survived admission failure');
  await page.getByRole('button', { name: 'Commit transaction', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Original result survived admission failure');
  const snapshot = await gridSnapshot(page);
  expect(snapshot.committed[500][1]).toBe('Original result survived admission failure');
  expect(snapshot.executions).toHaveLength(2);
  expect(snapshot.managed.flatMap((operation) => operation.release)).not.toContain(
    'result-browse-1',
  );
  expect(
    await page.evaluate(
      () => (window as unknown as { __failedPreflight: number }).__failedPreflight,
    ),
  ).toBe(1);
});

test('connecting another source clears old session handles before the resumed SQL is retained and executed once', async ({
  page,
}) => {
  await openEditableGrid(page);
  await pinResult(page, 0);
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await page.getByRole('button', { name: 'Data source properties', exact: true }).click();
  const sources = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await sources.getByRole('button', { name: 'Add data source', exact: true }).click();
  await sources.getByLabel('Connection name', { exact: true }).fill('Second owned source');
  await sources.getByRole('button', { name: 'Apply', exact: true }).click();
  await sources.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Choose data source', exact: true }).click();
  await page.getByRole('menuitemcheckbox').filter({ hasText: 'Second owned source' }).click();
  await editorText(page, 'SELECT id, display_name, email FROM public.customers WHERE id = 2;');
  const managedBeforeConnect = (await gridSnapshot(page)).managed.length;
  await menuAction(page, 'run.all');
  await expect(gridCell(page, 0, 0)).toHaveText('2');
  await expect(gridCell(page, 0, 1)).toHaveText('Grace Hopper');
  await expect(resultTabs(page)).toHaveCount(1);
  const snapshot = await gridSnapshot(page);
  expect(snapshot.executions).toEqual([
    'SELECT id, display_name, email FROM public.customers;',
    'SELECT id, display_name, email FROM public.customers WHERE id = 2;',
  ]);
  expect(
    snapshot.managed
      .slice(managedBeforeConnect)
      .flatMap((operation) => [...operation.retain, ...operation.release]),
  ).not.toContain('result-browse-1');
  await page.getByRole('tab', { name: 'Query 1.sql', exact: true }).click();
  await expect(resultTabs(page)).toHaveCount(1);
  await expect(page.locator('.pinned-result-placeholder')).toBeVisible();
  await expect(resultTabs(page).first().getByLabel('Pinned result', { exact: true })).toBeVisible();
  expect((await gridSnapshot(page)).restores).toEqual([]);
});

test('Run with no saved source resumes exactly once after creating its first connection', async ({
  page,
}) => {
  await editorText(page, 'SELECT 61;');
  await page.keyboard.press('Meta+Enter');
  const sources = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await expect(sources).toBeVisible();
  await expect(page.getByRole('menu', { name: 'Data source selector', exact: true })).toHaveCount(
    0,
  );
  await sources.getByLabel('Connection name', { exact: true }).fill('First queued connection');
  await sources.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(sources).not.toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const state = (
          window as unknown as {
            __fieldworkTest: { connected: { name: string }[]; executed: string[] };
          }
        ).__fieldworkTest;
        return { names: state.connected.map((config) => config.name), executed: state.executed };
      }),
    )
    .toEqual({ names: ['First queued connection'], executed: ['SELECT 61;'] });
  await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).toHaveText(
    'SELECT 61;',
  );
  await expect(page.getByRole('button', { name: 'Choose data source', exact: true })).toContainText(
    'First queued connection',
  );
});

test('the source picker transfers queued SQL to Data Sources without canceling it', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Data source properties', exact: true }).click();
  const sources = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await sources.getByLabel('Connection name', { exact: true }).fill('Existing saved source');
  await sources.getByRole('button', { name: 'Apply', exact: true }).click();
  await sources.getByRole('button', { name: 'Cancel', exact: true }).click();
  await editorText(page, 'SELECT 62;');
  await page.keyboard.press('Meta+Enter');
  const picker = page.getByRole('menu', { name: 'Data source selector', exact: true });
  await expect(picker).toBeVisible();
  await picker.getByRole('menuitem', { name: 'Data Sources…', exact: true }).click();
  await expect(sources).toBeVisible();
  await expect(picker).toHaveCount(0);
  await sources
    .getByLabel('Connection name', { exact: true })
    .fill('Connection created from picker');
  await sources.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(sources).not.toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const state = (
          window as unknown as {
            __fieldworkTest: { connected: { name: string }[]; executed: string[] };
          }
        ).__fieldworkTest;
        return { names: state.connected.map((config) => config.name), executed: state.executed };
      }),
    )
    .toEqual({ names: ['Connection created from picker'], executed: ['SELECT 62;'] });
  await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).toHaveText(
    'SELECT 62;',
  );
});

test('canceling first-source setup abandons queued SQL before a later manual connection', async ({
  page,
}) => {
  await editorText(page, 'SELECT 63;');
  await page.keyboard.press('Meta+Enter');
  const sources = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await expect(sources).toBeVisible();
  await sources.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Data source properties', exact: true }).click();
  await sources
    .getByLabel('Connection name', { exact: true })
    .fill('Manual connection after cancel');
  await sources.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(sources).not.toBeVisible();
  await expect(page.getByText('Connected to postgres', { exact: true })).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest.executed,
    ),
  ).toEqual([]);
  await page.keyboard.press('Meta+Enter');
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest
            .executed,
      ),
    )
    .toEqual(['SELECT 63;']);
});

test('a freshly created source keeps live pins when native serialization adds null defaults and reorders configuration keys', async ({
  page,
}) => {
  await installGridFixture(page);
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
    };
    const invoke = host.__TAURI_INTERNALS__.invoke;
    const serializedConfig = (config: ConnectionConfig): ConnectionConfig => ({
      name: config.name,
      host: config.host,
      port: config.port,
      database: config.database,
      user: config.user,
      password: config.password,
      tls: config.tls,
      searchPath: config.searchPath ?? null,
      sslRootCert: config.sslRootCert ?? null,
      ssh: config.ssh ?? null,
    });
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'save_workspace') {
        const workspace = structuredClone(args?.workspace) as WorkspaceState;
        workspace.projects.forEach((project) => {
          project.profiles = project.profiles.map((profile) => ({
            ...profile,
            config: serializedConfig(profile.config),
          }));
        });
        return invoke(command, { ...args, workspace });
      }
      const response = await invoke(command, args);
      return command === 'save_profiles'
        ? (response as ImportedSource[]).map((profile) => ({
            ...profile,
            config: serializedConfig(profile.config),
          }))
        : response;
    };
  });
  await editorText(page, 'SELECT id, display_name, email FROM public.customers;');
  await page.keyboard.press('Meta+Enter');
  const sources = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await expect(sources).toBeVisible();
  await sources.getByLabel('Connection name', { exact: true }).fill('Native serialized source');
  await sources.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await pinResult(page, 0);
  await editorText(page, 'SELECT id, display_name, email FROM public.customers WHERE id = 2;');
  await page.keyboard.press('Meta+Enter');
  await expect(resultTabs(page)).toHaveCount(2);
  await expect(gridCell(page, 0, 0)).toHaveText('2');
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: { connected: unknown[] } }).__fieldworkTest
          .connected.length,
    ),
  ).toBe(1);
  await resultTabs(page).first().click();
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await expect(page.getByRole('button', { name: 'Add row', exact: true })).toBeEnabled();
  expect((await gridSnapshot(page)).executions).toEqual([
    'SELECT id, display_name, email FROM public.customers;',
    'SELECT id, display_name, email FROM public.customers WHERE id = 2;',
  ]);
});
