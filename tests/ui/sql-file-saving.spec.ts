import { editorText, expect, test } from './fixture';

test('typing during a SQL file save keeps the new draft and advances its disk baseline', async ({
  page,
}) => {
  const fileMenu = page.getByRole('menuitem', { name: 'File', exact: true });
  const tab = page.getByRole('tab', { name: 'loaded.sql' });
  const editor = page.getByRole('textbox', { name: 'SQL editor' });
  await fileMenu.click();
  await page.getByRole('menuitem', { name: 'Open…', exact: true }).click();
  await expect(editor).toContainText('SELECT 7;');
  await editorText(page, 'SELECT 8;');
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      finishSqlSave?: () => void;
    };
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'save_sql_file') {
        host.__TAURI_INTERNALS__.invoke = invoke;
        await new Promise<void>((resolve) => {
          host.finishSqlSave = resolve;
        });
      }
      return invoke(command, args);
    };
  });
  await fileMenu.click();
  await page.getByRole('menuitem', { name: 'Save', exact: true }).click();
  await page.waitForFunction(
    () => typeof (window as unknown as { finishSqlSave?: () => void }).finishSqlSave === 'function',
  );
  await editorText(page, 'SELECT 9;');
  await page.evaluate(() => (window as unknown as { finishSqlSave(): void }).finishSqlSave());
  const savedFiles = () =>
    page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: { savedFiles: unknown[] } }).__fieldworkTest
          .savedFiles,
    );
  const path = '/fixture/loaded.sql';
  const firstSave = { path, sql: 'SELECT 8;', baseline: { path, sql: 'SELECT 7;\n' } };
  await expect.poll(savedFiles).toEqual([firstSave]);
  await expect(tab.getByTitle('Unsaved changes')).toBeVisible();
  await expect(editor).toContainText('SELECT 9;');

  await page.getByRole('button', { name: 'Close loaded', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Unsaved SQL changes' })
    .getByRole('button', { name: 'Save', exact: true })
    .click();
  await expect(tab).toHaveCount(0);
  expect(await savedFiles()).toEqual([
    firstSave,
    { path, sql: 'SELECT 9;', baseline: { path, sql: 'SELECT 8;' } },
  ]);
});
