import { chooseExplorerEntry, connect, editorText, expect, test } from './fixture';

test('preserves caret, selection and undo while switching consoles', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toBeEnabled();
  await editorText(page, 'SELECT 41;', 7);
  await page.keyboard.insertText('2');
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await editorText(page, 'SELECT 99;');
  await page.getByRole('tab', { name: 'Query 1.sql' }).click();
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toHaveText('SELECT 241;');
  await expect(page.getByText('Ln 1, Col 9', { exact: true })).toBeVisible();
  await page.keyboard.press('Meta+Z');
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toHaveText('SELECT 41;');
});

test('closes adjacent tabs with middle click and restores the closed console', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await page.getByRole('tab', { name: 'Query 3.sql' }).click({ button: 'middle' });
  await expect(page.getByRole('tab', { name: 'Query 2.sql' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.keyboard.press('Meta+Shift+T');
  await expect(page.getByRole('tab', { name: 'Query 3.sql' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.keyboard.press('Control+F4');
  await expect(page.getByRole('tab', { name: 'Query 3.sql' })).toHaveCount(0);
});

test('bulk close prompts for each changed console and cancellation keeps remaining drafts', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toBeEnabled();
  await editorText(page, 'SELECT 1;');
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await editorText(page, 'SELECT 2;');
  await page.getByRole('tab', { name: 'Query 2.sql' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Close All Tabs', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Unsaved SQL changes' })).toContainText(
    'Query 1.sql',
  );
  await page.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Unsaved SQL changes' })).toContainText(
    'Query 2.sql',
  );
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Query 1.sql' })).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toHaveText('SELECT 2;');
  await page.getByRole('tab', { name: 'Query 2.sql' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Close All Tabs', exact: true }).click();
  await page.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(page.getByRole('region', { name: 'No open query files' })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () => JSON.parse(localStorage.getItem('test-workspace') ?? '{}').projects?.[0]?.tabs.length,
      ),
    )
    .toBe(0);
  await page.reload();
  await expect(page.getByRole('region', { name: 'No open query files' })).toBeVisible();
});

test('find action searches real menu commands and opens files with keyboard', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toBeEnabled();
  await page.keyboard.press('Meta+Shift+A');
  await page.getByRole('textbox', { name: 'Search actions' }).fill('Open…');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('tab', { name: 'loaded.sql' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.keyboard.press('Meta+Shift+A');
  await page.getByRole('textbox', { name: 'Search actions' }).fill('Close All Tabs');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('region', { name: 'No open query files' })).toBeVisible();
});

test('executes current statement, selection and all without duplicate native shortcut actions', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toBeEnabled();
  await connect(page);
  const sql = 'SELECT 1;\nSELECT 2;';
  await editorText(page, sql, 3);
  await page.keyboard.press('Meta+Enter');
  const chooser = page.getByRole('dialog', { name: 'Statements', exact: true });
  await expect(chooser).toBeVisible();
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
    ).__fieldworkTest.emitMenuAction('run.statement'),
  );
  await chooser.getByRole('option', { name: /^Enclosing statement/ }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest
            .executed,
      ),
    )
    .toEqual(['SELECT 1;']);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest
            .executed.length,
      ),
    )
    .toBe(1);
  await page.keyboard.press('Meta+Shift+Enter');
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as unknown as { __fieldworkTest: { executed: string[] } }
        ).__fieldworkTest.executed.at(-1),
      ),
    )
    .toBe(sql);
  await page.keyboard.press('Meta+A');
  await page.keyboard.press('Meta+Enter');
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest
            .executed.length,
      ),
    )
    .toBe(3);
});

test('menus support keyboard submenus, horizontal navigation and Escape focus restoration', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toBeEnabled();
  await page.getByRole('menuitem', { name: 'File', exact: true }).focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'New Project…', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('menu', { name: 'Edit menu', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Preferences…', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'Undo', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menuitem', { name: 'Edit', exact: true })).toBeFocused();
  await page.getByRole('menuitem', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: 'New', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('menuitem', { name: 'Query Console', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('menuitem', { name: 'New', exact: true })).toBeFocused();
});

test('rapid repeated keyboard actions create distinct consoles', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toBeEnabled();
  await expect(
    page.getByRole('tablist', { name: 'SQL files', exact: true }).getByRole('tab'),
  ).toHaveCount(1);
  await page.keyboard.press('Meta+N');
  await page.keyboard.press('Meta+N');
  await expect(
    page.getByRole('tablist', { name: 'SQL files', exact: true }).getByRole('tab'),
  ).toHaveCount(3);
});

test('removing the active data source disconnects it and failure leaves its settings intact', async ({
  page,
}) => {
  await connect(page);
  await chooseExplorerEntry(page, 'Data Sources…');
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { setFailDisconnect(value: boolean): void } }
    ).__fieldworkTest.setFailDisconnect(true),
  );
  await page.getByRole('button', { name: 'Remove saved data source', exact: true }).click();
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText(['Disconnect failed']);
  await expect(page.locator('.manager-source-list button')).toHaveCount(1);
  await expect(page.getByText('Connected to postgres', { exact: true })).toBeVisible();
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { setFailDisconnect(value: boolean): void } }
    ).__fieldworkTest.setFailDisconnect(false),
  );
  await page.getByRole('button', { name: 'Remove saved data source', exact: true }).click();
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(page.locator('.manager-source-list button')).toHaveCount(0);
  await expect(page.getByText('Not connected', { exact: true })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as unknown as { __fieldworkTest: { getDisconnects(): number } }
        ).__fieldworkTest.getDisconnects(),
      ),
    )
    .toBe(1);
});

test('saving a closing draft preserves its file identity when reopened', async ({ page }) => {
  await editorText(page, 'SELECT 88;');
  await page.getByRole('button', { name: 'Close Query 1', exact: true }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('region', { name: 'No open query files' })).toBeVisible();
  await page.keyboard.press('Meta+Shift+T');
  await expect(page.getByRole('tab', { name: 'saved.sql', exact: true })).toHaveAttribute(
    'title',
    '/fixture/saved.sql',
  );
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toHaveText('SELECT 88;');
  await page.getByRole('button', { name: 'Close saved', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Unsaved SQL changes' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'No open query files' })).toBeVisible();
});

test('comment keyboard and native events toggle once while repeated keyboard input remains reversible', async ({
  page,
}) => {
  await editorText(page, 'SELECT 12;');
  await page.keyboard.press('Meta+/');
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
    ).__fieldworkTest.emitMenuAction('code.toggleComment'),
  );
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toHaveText('-- SELECT 12;');
  await page.keyboard.press('Meta+/');
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toHaveText('SELECT 12;');
  await page.keyboard.press('Meta+Z');
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toHaveText('-- SELECT 12;');
});

test('format, find, replace and completion use the shared native shortcut dispatch', async ({
  page,
}) => {
  await editorText(page, 'select 1;');
  await page.keyboard.press('Meta+Alt+L');
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
    ).__fieldworkTest.emitMenuAction('code.format'),
  );
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText('SELECT');
  await page.keyboard.press('Meta+Z');
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toHaveText('select 1;');
  await page.keyboard.press('Meta+F');
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
    ).__fieldworkTest.emitMenuAction('edit.find'),
  );
  await expect(page.locator('.cm-search input[name="search"]')).toBeFocused();
  await page.keyboard.press('Meta+Alt+F');
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
    ).__fieldworkTest.emitMenuAction('edit.replace'),
  );
  await expect(page.locator('.cm-search input[name="replace"]')).toBeFocused();
  await page.keyboard.press('Escape');
  await editorText(page, 'SEL');
  await page.keyboard.press('Control+Space');
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
    ).__fieldworkTest.emitMenuAction('code.complete'),
  );
  await expect(page.locator('.cm-tooltip-autocomplete')).toBeVisible();
  await page
    .locator('.cm-tooltip-autocomplete li')
    .filter({ hasText: /^SELECT$/ })
    .click();
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toHaveText('SELECT');
});

test('Explain rejects multiple statements and existing ANALYZE instead of sending executable writes', async ({
  page,
}) => {
  await connect(page);
  for (const selected of [
    'SELECT 1; DELETE FROM customers;',
    "SELECT ';'; /* ; */ INSERT INTO customers VALUES (3);",
    '-- leading comment\nEXPLAIN ANALYZE DELETE FROM customers;',
  ]) {
    await editorText(page, selected);
    await page.keyboard.press('Meta+A');
    await page.getByRole('button', { name: 'Explain current statement', exact: true }).click();
    await expect(page.locator('.status-error')).toBeVisible();
    expect(
      await page.evaluate(
        () =>
          (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest
            .executed,
      ),
    ).toEqual([]);
    await expect(
      page.getByRole('tablist', { name: 'SQL files', exact: true }).getByRole('tab'),
    ).toHaveCount(1);
  }
  const singleStatement = "SELECT ';' AS value /* semicolon ; */;";
  await editorText(page, singleStatement);
  await page.keyboard.press('Meta+A');
  const selectedSql = await page.evaluate(() => window.getSelection()?.toString());
  expect(selectedSql?.trimEnd()).toBe(singleStatement);
  await page.getByRole('button', { name: 'Explain current statement', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest
            .executed,
      ),
    )
    .toEqual([`EXPLAIN (FORMAT JSON) ${selectedSql}`]);
});

test('editor actions are disabled in Find Action when no console is open', async ({ page }) => {
  await page.getByRole('button', { name: 'Close Query 1', exact: true }).click();
  await page.getByRole('button', { name: 'Find Action', exact: true }).click();
  await page.getByRole('textbox', { name: 'Search actions' }).fill('Reformat');
  await expect(page.getByRole('option', { name: /Reformat Code/ })).toBeDisabled();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Find Action', exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: 'Search actions' }).fill('Query Console');
  await expect(page.getByRole('option', { name: /^Query Console File/ })).toBeEnabled();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toBeVisible();
});
