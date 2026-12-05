import { editorText, expect, test } from './fixture';
import {
  editGridCell,
  gridCell,
  gridSnapshot,
  menuAction,
  openEditableGrid,
  pinResult,
  resultTabs,
} from './gridSupport';
import type { Page } from '@playwright/test';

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
