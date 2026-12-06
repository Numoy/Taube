import { editorText, expect, test } from './fixture';

test('Go to Line keeps focus inside and returns typing to the editor', async ({ page }) => {
  const editor = page.getByRole('textbox', { name: 'SQL editor', exact: true });
  await editor.click();
  await page.keyboard.press('Meta+l');
  const dialog = page.getByRole('dialog', { name: 'Go to Line:Column', exact: true });
  const input = dialog.getByRole('textbox', { name: 'Line:Column', exact: true });
  await expect(input).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: 'Go', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(input).toBeFocused();
  await expect(page.locator('.titlebar')).toHaveAttribute('inert', '');
  await page.keyboard.press('Escape');
  await expect(editor).toBeFocused();
  await expect(page.locator('.titlebar')).not.toHaveAttribute('inert', '');
});

test('Find Action wraps keyboard focus and closing restores the focused opener', async ({
  page,
}) => {
  const opener = page.getByRole('button', { name: 'Find Action', exact: true });
  await opener.focus();
  await opener.click();
  const dialog = page.getByRole('dialog', { name: 'Find Action', exact: true });
  await expect(dialog.getByRole('textbox', { name: 'Search actions' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('option', { disabled: false }).last()).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('textbox', { name: 'Search actions' })).toBeFocused();
  await dialog.getByRole('button', { name: 'Close Find Action' }).click();
  await expect(opener).toBeFocused();
});

test('unsaved changes start on Cancel and keep destructive choices inside the dialog', async ({
  page,
}) => {
  await editorText(page, 'SELECT 42;');
  await page.getByRole('button', { name: 'Close Query 1', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Unsaved SQL changes', exact: true });
  await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText('SELECT 42;');
  await expect(dialog).toHaveCount(0);
});

test('About and completion settings isolate the workspace and toolbar', async ({ page }) => {
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
    ).__fieldworkTest.emitMenuAction('help.about'),
  );
  const about = page.getByRole('dialog', { name: 'About BirdSQL', exact: true });
  const close = about.getByRole('button', { name: 'Close about' });
  await expect(close).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  await expect(page.locator('.workspace-body')).toHaveAttribute('inert', '');
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
    ).__fieldworkTest.emitMenuAction('file.newQuery'),
  );
  await expect(page.locator('.query-tab')).toHaveCount(1);
  await expect(about).toBeVisible();
  await page.keyboard.press('Escape');
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
    ).__fieldworkTest.emitMenuAction('code.completionSettings'),
  );
  await expect(
    page.getByRole('dialog', { name: 'SQL Completion Settings', exact: true }),
  ).toBeVisible();
  await expect(page.locator('.titlebar')).toHaveAttribute('inert', '');
  await expect(page.locator('.workspace-body')).toHaveAttribute('inert', '');
});

test('saving a closing SQL file keeps Tab inside while all actions are disabled', async ({
  page,
}) => {
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      __releaseSqlSave(): void;
    };
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = (command, args) =>
      command === 'save_sql_file'
        ? new Promise((resolve) => {
            host.__releaseSqlSave = () =>
              resolve({ path: '/fixture/saved.sql', name: 'saved.sql' });
          })
        : invoke(command, args);
  });
  await editorText(page, 'SELECT 42;');
  await page.getByRole('button', { name: 'Close Query 1', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Unsaved SQL changes', exact: true });
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  await page.keyboard.press('Tab');
  await expect(dialog).toBeFocused();
  await page.evaluate(() => (window as unknown as { __releaseSqlSave(): void }).__releaseSqlSave());
  await expect(dialog).toHaveCount(0);
});

test('updates and completion settings restore the focused opener', async ({ page }) => {
  const editor = page.getByRole('textbox', { name: 'SQL editor', exact: true });
  for (const command of ['help.checkUpdates', 'code.completionSettings']) {
    await editor.click();
    await page.evaluate(
      (id) =>
        (
          window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
        ).__fieldworkTest.emitMenuAction(id),
      command,
    );
    await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
    await expect(editor).toBeFocused();
  }
});

test('initially-open modal opened from toolbar button restores focus to that trigger on Escape', async ({
  page,
}) => {
  const trigger = page.getByRole('button', { name: 'AI completion status', exact: true });
  await trigger.focus();
  await trigger.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'AI settings', exact: true });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test('failed lazy dialog can close after retry and restore the workspace', async ({ page }) => {
  let rejectedRequests = 0;
  await page.route('**/assistant/AiSettings.tsx*', (route) => {
    rejectedRequests++;
    return route.abort();
  });
  await editorText(page, 'SELECT 42;');
  const trigger = page.getByRole('button', { name: 'AI completion status', exact: true });
  await trigger.focus();
  await trigger.press('Enter');
  await expect.poll(() => rejectedRequests).toBe(1);
  const dialog = page.getByRole('alertdialog', { name: 'Dialog error', exact: true });
  const close = dialog.getByRole('button', { name: 'Close', exact: true });
  const retry = dialog.getByRole('button', { name: 'Retry', exact: true });
  await expect(close).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(retry).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  await retry.click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(page.locator('.workspace-body')).not.toHaveAttribute('inert', '');
  await trigger.press('Enter');
  await close.click();
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText('SELECT 42;');
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
    ).__fieldworkTest.emitMenuAction('file.newQuery'),
  );
  await expect(page.locator('.query-tab')).toHaveCount(2);
  expect(rejectedRequests).toBe(1);
});

test('inline dialogs validate, dismiss on backdrop or close button, and duplicate tabs cleanly', async ({
  page,
}) => {
  await page.keyboard.press('Meta+l');
  const gotoDialog = page.getByRole('dialog', { name: 'Go to Line:Column', exact: true });
  await gotoDialog.getByRole('textbox', { name: 'Line:Column', exact: true }).fill('0:1');
  await gotoDialog.getByRole('button', { name: 'Go', exact: true }).click();
  await expect(gotoDialog).toBeVisible();
  await gotoDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(gotoDialog).toHaveCount(0);

  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
    ).__fieldworkTest.emitMenuAction('help.about'),
  );
  const about = page.getByRole('dialog', { name: 'About BirdSQL', exact: true });
  await expect(about).toBeVisible();
  await page.locator('.modal-backdrop').click({ position: { x: 8, y: 8 } });
  await expect(about).toHaveCount(0);

  await page.getByRole('button', { name: 'Keyboard shortcuts', exact: true }).click();
  await expect(page.getByText('At your fingertips', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Close shortcuts', exact: true }).click();
  await expect(page.getByText('At your fingertips', { exact: true })).toHaveCount(0);

  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
    ).__fieldworkTest.emitMenuAction('code.completionSettings'),
  );
  const completionDialog = page.getByRole('dialog', {
    name: 'SQL Completion Settings',
    exact: true,
  });
  await completionDialog
    .getByRole('button', { name: 'Reset learned completions', exact: true })
    .click();
  await page.keyboard.press('Escape');
  await expect(completionDialog).toHaveCount(0);

  await editorText(page, 'SELECT 7;');
  await page.getByRole('tab', { name: 'Query 1.sql', exact: true }).click({ button: 'right' });
  await page
    .getByRole('menu', { name: 'Editor tab actions', exact: true })
    .getByRole('menuitem', { name: 'Duplicate with Independent Session', exact: true })
    .click();
  await expect(
    page.getByRole('tablist', { name: 'SQL files', exact: true }).getByRole('tab'),
  ).toHaveCount(2);
});
