import { chooseExplorerEntry, connect, editorText, expect, test } from './fixture';

test('SQL snippets save, search, insert, and query history supports starring and metadata', async ({
  page,
}) => {
  await connect(page);
  await editorText(page, 'SELECT 101;');
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await editorText(page, 'SELECT 202;');
  await page.getByRole('button', { name: 'Run query', exact: true }).click();

  await chooseExplorerEntry(page, 'Query History');
  await expect(page.locator('.history-item')).toHaveCount(2);
  await page.getByRole('button', { name: 'Star history entry', exact: true }).first().click();
  await page.getByRole('button', { name: 'Starred queries only', exact: true }).click();
  await expect(page.locator('.history-item')).toHaveCount(1);
  await expect(page.locator('.history-item').first()).toContainText('SELECT 202;');

  await page.getByRole('tab', { name: /^Snippets/, exact: false }).click();
  await page.getByRole('button', { name: 'New SQL snippet', exact: true }).click();
  await page.getByLabel('Snippet name', { exact: true }).fill('Top customers');
  await page.getByLabel('Snippet tags', { exact: true }).fill('billing, vip');
  await page.getByLabel('Snippet description', { exact: true }).fill('VIP customer lookup');
  await page
    .getByLabel('Snippet SQL', { exact: true })
    .fill('SELECT * FROM customers WHERE id = :customer_id;');
  await page.getByRole('button', { name: 'Save snippet', exact: true }).click();

  const pane = page.getByLabel('SQL snippets', { exact: true });
  await expect(pane).toContainText('Top customers');
  await expect(pane).toContainText('billing');
  await pane.getByLabel('Search SQL snippets', { exact: true }).fill('vip');
  await expect(pane).toContainText('Top customers');
  await pane.getByLabel('Search SQL snippets', { exact: true }).fill('nonexistent');
  await expect(pane).toContainText('No matching snippets.');
  await pane.getByRole('button', { name: 'Clear search', exact: true }).click();
  await pane.getByText('Top customers', { exact: true }).click();
  await expect(pane.getByLabel('Edit SQL snippet', { exact: true })).toBeVisible();
  await pane.getByRole('button', { name: 'Cancel', exact: true }).click();
  await pane.getByRole('button', { name: 'Insert', exact: true }).click();
  await pane.getByRole('button', { name: 'Open Top customers in new tab', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText(
    'SELECT * FROM customers WHERE id = :customer_id;',
  );
  await pane.getByRole('button', { name: 'Delete Top customers', exact: true }).click();
  await expect(pane).toContainText('No saved snippets.');
});

test('Bulk COPY import dialog previews a chosen file and runs a dry run or commit', async ({
  page,
}) => {
  await connect(page);
  await page.evaluate(() => {
    const native = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const original = native.invoke;
    let chooseCalls = 0;
    let importCalls = 0;
    native.invoke = async (command, args) => {
      if (command === 'choose_bulk_import_file') {
        chooseCalls += 1;
        if (chooseCalls === 1) throw { message: 'Could not open file' };
        return {
          path: '/tmp/orders.csv',
          name: 'orders.csv',
          bytes: 4096,
          suggestedFormat: 'csv',
          headers: ['id', 'total'],
          sampleLines: ['id,total', '1,99.50', '2,42.00'],
        };
      }
      if (command === 'bulk_import_table') {
        importCalls += 1;
        if (importCalls === 1) throw { message: 'Type mismatch on row 2' };
        const options = args?.options as { dryRun?: boolean; table?: string };
        return {
          rows: 2,
          bytes: 4096,
          durationMs: 14.2,
          rolledBack: !!options?.dryRun,
        };
      }
      return original(command, args);
    };
  });

  await page.getByRole('menuitem', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Bulk Import (COPY)…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Bulk COPY import', exact: true });
  await expect(dialog).toBeVisible();
  await dialog
    .getByRole('button', { name: 'Choose CSV / TSV / NDJSON file…', exact: true })
    .click();
  await expect(dialog.getByRole('alert')).toContainText('Could not open file');
  await dialog
    .getByRole('button', { name: 'Choose CSV / TSV / NDJSON file…', exact: true })
    .click();
  await expect(dialog.getByLabel('File sample preview', { exact: true })).toContainText('id,total');
  await expect(dialog.getByLabel('Bulk import target columns', { exact: true })).toHaveValue(
    'id, total',
  );
  await dialog.getByLabel('Bulk import schema', { exact: true }).fill('public');
  await dialog.getByLabel('Bulk import table', { exact: true }).fill('orders');
  await dialog.getByLabel('Bulk import format', { exact: true }).selectOption('tsv');
  await dialog.getByLabel('Bulk import format', { exact: true }).selectOption('ndjson');
  await dialog.getByLabel('Bulk import format', { exact: true }).selectOption('csv');
  await dialog.getByLabel('CSV delimiter', { exact: true }).fill(';');
  await dialog.getByLabel('Bulk import target columns', { exact: true }).fill('id, total');
  await dialog.getByLabel('Bulk import NULL marker', { exact: true }).fill('\\N');
  await dialog.getByLabel('First row is a header', { exact: true }).uncheck();
  await dialog.getByLabel('First row is a header', { exact: true }).check();
  await dialog.getByRole('button', { name: 'Validate dry run', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('Type mismatch on row 2');
  await dialog.getByRole('button', { name: 'Validate dry run', exact: true }).click();
  await expect(dialog.getByRole('status')).toContainText('Dry run succeeded (rolled back): 2 rows');
  await dialog.getByLabel(/Dry run/, { exact: false }).uncheck();
  await dialog.getByRole('button', { name: 'Import & commit', exact: true }).click();
  await expect(dialog.getByRole('status')).toContainText('Committed: 2 rows');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(dialog).toHaveCount(0);
});
