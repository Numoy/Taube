import { connect, editorText, expect, newProject, switchProject, test } from './fixture';

test('pinned console survives closing unpinned tabs, project switching and restart with its SQL', async ({
  page,
}) => {
  await editorText(page, "SELECT 'keep my draft';");
  await page.getByRole('tab', { name: 'Query 1.sql', exact: true }).click({ button: 'right' });
  await page.getByRole('menuitemcheckbox', { name: 'Pin Active Tab', exact: true }).click();
  await expect(page.locator('.query-tab.pinned')).toHaveCount(1);
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await page.getByRole('tab', { name: 'Query 2.sql', exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Close All but Pinned', exact: true }).click();
  await expect(
    page.getByRole('tablist', { name: 'SQL files', exact: true }).getByRole('tab'),
  ).toHaveCount(1);
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText('keep my draft');
  await newProject(page, 'Other project');
  await switchProject(page, 'Default');
  await expect(page.locator('.query-tab.pinned')).toHaveCount(1);
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText('keep my draft');
  await page.reload();
  await expect(page.locator('.query-tab.pinned')).toHaveCount(1);
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText('keep my draft');
  await page.getByRole('tab', { name: 'Query 1.sql', exact: true }).click({ button: 'right' });
  await expect(
    page.getByRole('menuitem', { name: 'Close All but Pinned', exact: true }),
  ).toBeDisabled();
  await page.getByRole('menuitemcheckbox', { name: 'Pin Active Tab', exact: true }).click();
  await expect(page.locator('.query-tab.pinned')).toHaveCount(0);
});

test('native pin and close commands target the active console while context pin targets the clicked console', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await page.getByRole('tab', { name: 'Query 1.sql', exact: true }).click({ button: 'right' });
  await page.getByRole('menuitemcheckbox', { name: 'Pin Active Tab', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Query 2.sql', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
    ).__fieldworkTest.emitMenuAction('file.closeUnpinnedTabs'),
  );
  await expect(page.getByRole('tab', { name: 'Query 2.sql', exact: true })).toHaveCount(0);
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
    ).__fieldworkTest.emitMenuAction('file.pinTab'),
  );
  await expect(page.locator('.query-tab.pinned')).toHaveCount(0);
});

test('folding and line-column navigation preserve SQL and never execute statements', async ({
  page,
}) => {
  const sql = 'SELECT (\n  SELECT 1\n) AS nested;\nSELECT 2;';
  await editorText(page, sql, 0);
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
    ).__fieldworkTest.emitMenuAction('code.foldAll'),
  );
  await expect(page.locator('.cm-foldPlaceholder')).toHaveCount(1);
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
    ).__fieldworkTest.emitMenuAction('code.unfoldAll'),
  );
  await expect(page.locator('.cm-foldPlaceholder')).toHaveCount(0);
  await page.keyboard.press('Meta+l');
  const line = page.getByLabel('Line:Column', { exact: true });
  await expect(line).toBeFocused();
  await line.fill('4:3');
  await line.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Go to Line:Column', exact: true })).toHaveCount(0);
  await expect(page.locator('.statusbar')).toContainText('Ln 4, Col 3');
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText('SELECT 2;');
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest.executed,
    ),
  ).toEqual([]);
});

test('HTML Edit menu cuts and pastes the Explorer search field without changing SQL', async ({
  page,
}) => {
  await connect(page);
  await editorText(page, "SELECT 'untouched SQL';");
  await page.getByRole('button', { name: 'Database view options', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Show Search Field', exact: true }).click();
  const input = page.getByRole('textbox', { name: 'Filter database objects', exact: true });
  await input.fill('customer');
  await input.evaluate((element: HTMLInputElement) => element.setSelectionRange(0, 4));
  await page.getByRole('menubar').getByRole('menuitem', { name: 'Edit', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Cut', exact: true }).click();
  await expect(input).toHaveValue('omer');
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText('untouched SQL');
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
    };
    const original = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = (command, args) =>
      command === 'read_text' ? Promise.resolve('new') : original(command, args);
  });
  await input.focus();
  await input.evaluate((element: HTMLInputElement) => element.setSelectionRange(0, 0));
  await page.getByRole('menubar').getByRole('menuitem', { name: 'Edit', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Paste', exact: true }).click();
  await expect(input).toHaveValue('newomer');
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText('untouched SQL');
  await input.focus();
  await page.getByRole('menubar').getByRole('menuitem', { name: 'Edit', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Undo', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText('untouched SQL');
});

test('a delayed clipboard paste cannot insert into a SQL document changed during the read', async ({
  page,
}) => {
  await editorText(page, 'SELECT 1;');
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      __releasePaste(): void;
      __fieldworkTest: { emitMenuAction(id: string): void };
    };
    const original = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = (command, args) =>
      command === 'read_text'
        ? new Promise((resolve) => {
            host.__releasePaste = () => resolve('stale clipboard');
          })
        : original(command, args);
    host.__fieldworkTest.emitMenuAction('edit.paste');
  });
  await page.keyboard.insertText(' -- latest');
  await page.evaluate(() => (window as unknown as { __releasePaste(): void }).__releasePaste());
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText('latest');
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).not.toContainText(
    'stale clipboard',
  );
});

test('Find Action restores the SQL selection before Copy and Go-to Cancel restores typing focus', async ({
  page,
}) => {
  await editorText(page, "SELECT 'selected SQL';");
  await page.keyboard.press('Meta+a');
  await page.getByRole('button', { name: 'Find Action', exact: true }).click();
  await page.getByRole('textbox', { name: 'Search actions', exact: true }).fill('Copy');
  await page.getByRole('option', { name: /^Copy/ }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { __fieldworkTest: { copied: string[] } }).__fieldworkTest.copied.at(
          -1,
        ),
      ),
    )
    .toBe("SELECT 'selected SQL';");
  await page.getByRole('textbox', { name: 'SQL editor' }).click();
  await page.keyboard.press('Meta+l');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.insertText(' -- typing resumed');
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText('typing resumed');
});
