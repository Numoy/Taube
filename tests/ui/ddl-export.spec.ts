import type { Page } from '@playwright/test';
import type { DdlExportOptions } from '../../src/shared/types';
import { editGridCell, gridCell, gridSnapshot, installGridFixture } from './gridSupport';
import { editorText, connect, expect, test } from './fixture';
interface ExportHost {
  __TAURI_INTERNALS__: {
    invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
  };
  __fieldworkTest: { emitMenuAction(id: string): void; executed: string[]; connected: unknown[] };
  ddlRequests: { options: DdlExportOptions; config: { name: string; database: string } }[];
  ddlMode: 'success' | 'cancel' | 'error' | 'hold';
  releaseDdl(): void;
}
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Export DDL', exact: true });
async function openFileExport(page: Page) {
  await page.getByRole('menuitem', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Export DDL…', exact: true }).click();
}
async function requests(page: Page) {
  return page.evaluate(() => (window as unknown as ExportHost).ddlRequests);
}

test.beforeEach(async ({ page }) => {
  await connect(page);
  await page.evaluate(() => {
    const host = window as unknown as ExportHost;
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.ddlRequests = [];
    host.ddlMode = 'success';
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command !== 'export_ddl') return invoke(command, args);
      host.ddlRequests.push(structuredClone(args) as unknown as ExportHost['ddlRequests'][number]);
      if (host.ddlMode === 'hold')
        await new Promise<void>((resolve) => {
          host.releaseDdl = resolve;
        });
      if (host.ddlMode === 'cancel') return null;
      if (host.ddlMode === 'error')
        throw { message: 'pg_dump server version mismatch. Use a newer client.' };
      return { path: '/fixture/exported-schema.sql', bytes: 2468, warnings: '' };
    };
  });
});

test('File export writes only the captured database structure and never executes SQL', async ({
  page,
}) => {
  await openFileExport(page);
  await expect(dialog(page).getByLabel('Export scope')).toHaveValue('database');
  await expect(dialog(page).getByLabel('Include ownership')).not.toBeChecked();
  await expect(dialog(page).getByLabel('Include grants and privileges')).not.toBeChecked();
  expect(await requests(page)).toEqual([]);
  await dialog(page).getByRole('button', { name: 'Export…', exact: true }).click();
  await expect(dialog(page).getByRole('status')).toContainText('/fixture/exported-schema.sql');
  expect(await requests(page)).toMatchObject([
    {
      config: { name: 'Verification workspace', database: 'postgres' },
      options: {
        scope: { kind: 'database' },
        includeOwner: false,
        includePrivileges: false,
        pgDumpPath: null,
      },
    },
  ]);
  expect(
    await page.evaluate(() => (window as unknown as ExportHost).__fieldworkTest.executed),
  ).toEqual([]);
  expect(
    await page.evaluate(() => (window as unknown as ExportHost).__fieldworkTest.connected.length),
  ).toBe(1);
  await dialog(page).getByRole('button', { name: 'Done', exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
});

test('table context export preserves the exact table scope and optional owners grants and tool path', async ({
  page,
}) => {
  await page.getByRole('treeitem', { name: 'customers', exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Export DDL…', exact: true }).click();
  await expect(dialog(page).getByLabel('Export scope')).toHaveValue('table');
  await expect(dialog(page).getByLabel('Schema', { exact: true })).toHaveValue('public');
  await expect(dialog(page).getByLabel('Table or view', { exact: true })).toHaveValue('customers');
  await dialog(page).getByLabel('Include ownership').check();
  await dialog(page).getByLabel('Include grants and privileges').check();
  await dialog(page).getByText('PostgreSQL client tools', { exact: true }).click();
  await dialog(page)
    .getByLabel('pg_dump path (optional)')
    .fill('/opt/homebrew/opt/libpq/bin/pg_dump');
  await dialog(page).getByRole('button', { name: 'Export…', exact: true }).click();
  await expect(dialog(page).getByRole('status')).toContainText('DDL exported');
  expect((await requests(page))[0].options).toEqual({
    scope: { kind: 'table', schema: 'public', table: 'customers' },
    includeOwner: true,
    includePrivileges: true,
    pgDumpPath: '/opt/homebrew/opt/libpq/bin/pg_dump',
  });
});

test('schema and source context menus select their own export scope', async ({ page }) => {
  await page.getByRole('treeitem', { name: 'public', exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Export DDL…', exact: true }).click();
  await expect(dialog(page).getByLabel('Export scope')).toHaveValue('schema');
  await expect(dialog(page).getByLabel('Schema', { exact: true })).toHaveValue('public');
  await page.keyboard.press('Escape');
  await page
    .getByRole('treeitem', { name: 'Verification workspace', exact: true })
    .click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Export DDL…', exact: true }).click();
  await expect(dialog(page).getByLabel('Export scope')).toHaveValue('database');
});

test('save chooser cancellation and version errors preserve options for a successful retry', async ({
  page,
}) => {
  await openFileExport(page);
  await dialog(page).getByLabel('Export scope').selectOption('schema');
  await dialog(page).getByLabel('Schema', { exact: true }).fill('odd.*');
  await page.evaluate(() => {
    (window as unknown as ExportHost).ddlMode = 'cancel';
  });
  await dialog(page).getByRole('button', { name: 'Export…', exact: true }).click();
  await expect(dialog(page).getByRole('button', { name: 'Export…', exact: true })).toBeEnabled();
  await expect(dialog(page).getByRole('status')).toHaveCount(0);
  await page.evaluate(() => {
    (window as unknown as ExportHost).ddlMode = 'error';
  });
  await dialog(page).getByRole('button', { name: 'Export…', exact: true }).click();
  await expect(dialog(page).getByRole('alert')).toContainText('version mismatch');
  await expect(dialog(page).getByLabel('Schema', { exact: true })).toHaveValue('odd.*');
  await page.evaluate(() => {
    (window as unknown as ExportHost).ddlMode = 'success';
  });
  await dialog(page).getByRole('button', { name: 'Export…', exact: true }).click();
  await expect(dialog(page).getByRole('status')).toContainText('DDL exported');
  expect(await requests(page)).toHaveLength(3);
});

test('pending exports prevent duplicate submissions and native execution or tab switching', async ({
  page,
}) => {
  await openFileExport(page);
  await page.evaluate(() => {
    (window as unknown as ExportHost).ddlMode = 'hold';
  });
  await dialog(page).getByRole('button', { name: 'Export…', exact: true }).click();
  await expect.poll(async () => (await requests(page)).length).toBe(1);
  await expect(
    dialog(page).getByRole('button', { name: 'Exporting…', exact: true }),
  ).toBeDisabled();
  await expect(dialog(page).getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();
  await expect(dialog(page).getByLabel('Export scope')).toBeDisabled();
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    const host = window as unknown as ExportHost;
    for (const action of ['file.exportDdl', 'run.statement', 'file.newQuery', 'navigate.nextTab'])
      host.__fieldworkTest.emitMenuAction(action);
  });
  await expect(dialog(page)).toBeVisible();
  expect(
    await page.evaluate(() => (window as unknown as ExportHost).__fieldworkTest.executed),
  ).toEqual([]);
  expect(await requests(page)).toHaveLength(1);
  await page.evaluate(() => (window as unknown as ExportHost).releaseDdl());
  await expect(dialog(page).getByRole('status')).toContainText('DDL exported');
});

test('DDL export remains available with grid drafts and an open transaction without submitting or finishing either', async ({
  page,
}) => {
  await installGridFixture(page);
  await editorText(page, 'SELECT id, display_name, email FROM public.customers;');
  await page.getByRole('button', { name: 'Run query', exact: false }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await editGridCell(page, 0, 1, 'display_name', 'Pending export edit');
  await openFileExport(page);
  await dialog(page).getByRole('button', { name: 'Export…', exact: true }).click();
  await expect(dialog(page).getByRole('status')).toContainText('DDL exported');
  expect((await gridSnapshot(page)).submits).toEqual([]);
  expect((await gridSnapshot(page)).finishes).toEqual([]);
  await dialog(page).getByRole('button', { name: 'Done', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Pending export edit');
  await page.getByRole('button', { name: 'Submit changes', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Commit transaction', exact: true })).toBeEnabled();
  const before = await gridSnapshot(page);
  await openFileExport(page);
  await dialog(page).getByRole('button', { name: 'Export…', exact: true }).click();
  await expect(dialog(page).getByRole('status')).toContainText('DDL exported');
  const after = await gridSnapshot(page);
  expect(after.submits).toEqual(before.submits);
  expect(after.finishes).toEqual([]);
});
