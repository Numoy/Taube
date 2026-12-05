import { connect, editorText, expect, test } from './fixture';
import { editGridCell, gridCell, gridSnapshot, menuAction, openEditableGrid } from './gridSupport';
import type { Page } from '@playwright/test';

async function setClipboard(page: Page, text: string) {
  await page.evaluate((text) => {
    const internal = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const original = internal.invoke;
    internal.invoke = (command, args) =>
      command === 'read_text' ? Promise.resolve(text) : original(command, args);
  }, text);
}

async function cellMenu(page: Page, row: number, column: number) {
  await gridCell(page, row, column).click({ button: 'right' });
  await expect(page.getByRole('menu', { name: 'Result cell actions', exact: true })).toBeVisible();
}

test('grid context actions edit, distinguish DEFAULT and NULL, revert and commit without SQL reruns', async ({
  page,
}) => {
  await openEditableGrid(page);
  await cellMenu(page, 0, 1);
  await page
    .getByRole('menu', { name: 'Result cell actions', exact: true })
    .getByRole('menuitem', { name: 'Edit', exact: true })
    .click();
  await page.getByRole('textbox', { name: 'Edit display_name', exact: true }).fill('Context edit');
  await page.keyboard.press('Enter');
  await expect(gridCell(page, 0, 1)).toHaveText('Context edit');
  await cellMenu(page, 0, 1);
  await page.getByRole('menuitem', { name: 'Revert Selected', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await cellMenu(page, 0, 1);
  await page.getByRole('menuitem', { name: 'Clear Field', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('');
  await expect(gridCell(page, 0, 1)).not.toHaveClass(/null-value/);
  await cellMenu(page, 0, 1);
  await page.getByRole('menuitem', { name: 'Set DEFAULT', exact: true }).click();
  await cellMenu(page, 0, 2);
  await page.getByRole('menuitem', { name: 'Set NULL', exact: true }).click();
  await cellMenu(page, 0, 2);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Commit transaction', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Unnamed customer');
  expect((await gridSnapshot(page)).committed[0][2]).toBeNull();
  expect((await gridSnapshot(page)).submits[0][0]).toMatchObject({
    kind: 'update',
    values: [
      { column: 1, value: { kind: 'default' } },
      { column: 2, value: { kind: 'null' } },
    ],
  });
});

test('right click preserves multi-row selection for copy and deleting rows while cloning resets defaulted keys', async ({
  page,
}) => {
  await openEditableGrid(page);
  await page.getByRole('button', { name: 'Select row 1', exact: true }).click();
  await page
    .getByRole('button', { name: 'Select row 2', exact: true })
    .click({ modifiers: ['Meta'] });
  await expect(page.locator('.editable-grid tr[aria-selected="true"]')).toHaveCount(2);
  await cellMenu(page, 0, 1);
  await expect(page.locator('.editable-grid tr[aria-selected="true"]')).toHaveCount(2);
  await page.getByRole('menuitem', { name: 'Copy', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { __fieldworkTest: { copied: string[] } }).__fieldworkTest.copied.at(
          -1,
        ),
      ),
    )
    .toBe('1\tAda Lovelace\tada@example.test\n2\tGrace Hopper\tNULL');
  await cellMenu(page, 0, 1);
  await page.getByRole('menuitem', { name: 'Delete Selected Rows', exact: true }).click();
  await expect(page.locator('.grid-row-deleted')).toHaveCount(2);
  await cellMenu(page, 0, 1);
  await page.getByRole('menuitem', { name: 'Revert Selected', exact: true }).click();
  await expect(page.locator('.grid-row-deleted')).toHaveCount(0);
  await cellMenu(page, 0, 1);
  await page.getByRole('menuitem', { name: 'Clone Row', exact: true }).click();
  await expect(page.locator('.grid-row-added')).toHaveCount(2);
  await expect(gridCell(page, 'new-1', 0)).toHaveText('DEFAULT');
  await expect(gridCell(page, 'new-1', 1)).toHaveText('Ada Lovelace');
  await expect(gridCell(page, 'new-2', 1)).toHaveText('Grace Hopper');
  expect((await gridSnapshot(page)).submits).toHaveLength(0);
});

test('Paste accepts quoted tabular text atomically and rejects overflowing rows without changing drafts', async ({
  page,
}) => {
  await openEditableGrid(page);
  await setClipboard(page, '"Ada\nquoted"\tnew@example.test\nGrace pasted\tNULL');
  await cellMenu(page, 0, 1);
  await page.getByRole('menuitem', { name: 'Paste', exact: true }).click();
  const preview = page.getByRole('dialog', { name: 'Import rows preview', exact: true });
  await expect(preview).toBeVisible();
  await expect(preview.getByLabel('Import destination', { exact: true })).toHaveValue('replace');
  await expect(preview.getByLabel('Map source column 1', { exact: true })).toHaveValue('1');
  await expect(preview.getByLabel('Map source column 2', { exact: true })).toHaveValue('2');
  await expect(preview.locator('tbody tr').first().locator('td').first()).toHaveText('Ada\nquoted');
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await expect(gridCell(page, 1, 1)).toHaveText('Grace Hopper');
  await preview.getByRole('button', { name: 'Stage 2 rows', exact: true }).click();
  await expect(preview).toHaveCount(0);
  await expect(gridCell(page, 0, 1)).toHaveText('Ada\nquoted');
  await expect(gridCell(page, 1, 1)).toHaveText('Grace pasted');
  await expect(gridCell(page, 1, 2)).toHaveText('NULL');
  await expect(gridCell(page, 1, 2)).not.toHaveClass(/null-value/);
  await setClipboard(page, 'overflow one\n overflow two');
  await cellMenu(page, 1, 1);
  await page.getByRole('menuitem', { name: 'Paste', exact: true }).click();
  await expect(preview.getByRole('alert')).toContainText(
    'Only 1 loaded rows are available from the selected cell',
  );
  await expect(preview.getByRole('button', { name: 'Stage 2 rows', exact: true })).toBeDisabled();
  await preview.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Ada\nquoted');
  await expect(gridCell(page, 1, 1)).toHaveText('Grace pasted');
  await expect(page.getByText('2 pending rows', { exact: true })).toBeVisible();
  expect((await gridSnapshot(page)).submits).toHaveLength(0);
});

test('context popup stays within the window and Escape restores its selected cell', async ({
  page,
}) => {
  await openEditableGrid(page);
  await page.setViewportSize({ width: 900, height: 680 });
  await gridCell(page, 0, 2).focus();
  await page.keyboard.press('Shift+F10');
  const menu = page.getByRole('menu', { name: 'Result cell actions', exact: true });
  await expect(menu).toBeVisible();
  const bounds = await menu.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.y).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(900);
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(680);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(gridCell(page, 0, 2)).toBeFocused();
});

test('data extractor context submenu changes the format used by Copy and supports keyboard navigation', async ({
  page,
}) => {
  await openEditableGrid(page);
  await page.getByRole('button', { name: 'Select row 1', exact: true }).click();
  await cellMenu(page, 0, 1);
  await page.getByRole('menuitem', { name: 'Change Data Extractor', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('menuitemcheckbox', { name: 'TSV', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await cellMenu(page, 0, 1);
  await page
    .getByRole('menuitem', { name: 'Copy Using Data Extractor (CSV)', exact: true })
    .click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { __fieldworkTest: { copied: string[] } }).__fieldworkTest.copied.at(
          -1,
        ),
      ),
    )
    .toBe('"1","Ada Lovelace","ada@example.test"');
});

test('table context menu groups object actions and generates SQL without executing it', async ({
  page,
}) => {
  await openEditableGrid(page);
  await page.getByRole('button', { name: 'customers', exact: true }).click({ button: 'right' });
  const menu = page.getByRole('menu', { name: 'Database object actions', exact: true });
  await expect(menu).toBeVisible();
  await expect(menu.locator(':scope > .menu-entry-wrap > button')).toHaveText([
    'New',
    'Copy/Paste',
    'Back Up…',
    'Export DDL…',
    'Edit DataF4',
    'Modify Table…',
    'Refresh',
    'Refresh Selected Object',
    'Deactivate',
    'SQL Scripts',
  ]);
  await page.getByRole('menuitem', { name: 'SQL Scripts', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('menuitem', { name: 'UPDATE Statement', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText(
    'UPDATE "public"."customers"',
  );
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText(
    'WHERE "id" = NULL;',
  );
  expect((await gridSnapshot(page)).executions).toHaveLength(1);
  expect((await gridSnapshot(page)).submits).toHaveLength(0);
});

test('table Copy/Paste submenu copies names and source Properties retains the working connection', async ({
  page,
}) => {
  await openEditableGrid(page);
  await page.getByRole('button', { name: 'customers', exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Copy/Paste', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('menuitem', { name: 'Copy Reference', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { __fieldworkTest: { copied: string[] } }).__fieldworkTest.copied.at(
          -1,
        ),
      ),
    )
    .toBe('"public"."customers"');
  await page
    .getByRole('button', { name: 'Verification workspace', exact: true })
    .click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Properties', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Data Sources', exact: true })).toBeVisible();
  await expect(page.getByText('Connected to postgres', { exact: true })).toBeVisible();
  expect((await gridSnapshot(page)).executions).toHaveLength(1);
});

test('read-only result context offers View inspection without enabling row writes', async ({
  page,
}) => {
  await connect(page);
  await editorText(page, 'SELECT 1;');
  await page.getByRole('button', { name: 'Run query', exact: false }).click();
  await cellMenu(page, 0, 1);
  await page
    .getByRole('menu', { name: 'Result cell actions', exact: true })
    .getByRole('menuitem', { name: 'View', exact: true })
    .click();
  await expect(page.getByRole('dialog', { name: 'View cell value', exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Cell value', exact: true })).toHaveValue(
    'Ada Lovelace',
  );
  await expect(page.getByRole('textbox', { name: 'Cell value', exact: true })).toHaveAttribute(
    'readonly',
    '',
  );
  await menuAction(page, 'edit.selectAll');
  await menuAction(page, 'edit.copy');
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { __fieldworkTest: { copied: string[] } }).__fieldworkTest.copied.at(
          -1,
        ),
      ),
    )
    .toBe('Ada Lovelace');
  await menuAction(page, 'edit.paste');
  await expect(page.getByRole('textbox', { name: 'Cell value', exact: true })).toHaveValue(
    'Ada Lovelace',
  );
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'View cell value', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add row', exact: true })).toBeDisabled();
  await expect(gridCell(page, 0, 1)).toBeFocused();
});

test('keyboard row ranges and clipboard Paste preserve target indices and stage literal NULL text', async ({
  page,
}) => {
  await openEditableGrid(page);
  await gridCell(page, 0, 1).click();
  await page.keyboard.press('Shift+ArrowDown');
  await expect(page.locator('.editable-grid tr[aria-selected="true"]')).toHaveCount(2);
  await cellMenu(page, 1, 1);
  await expect(page.locator('.editable-grid tr[aria-selected="true"]')).toHaveCount(2);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu', { name: 'Result cell actions', exact: true })).toHaveCount(0);
  await expect(gridCell(page, 1, 1)).toBeFocused();
  await gridCell(page, 0, 1).focus();
  await expect(gridCell(page, 0, 1)).toBeFocused();
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData('text/plain', 'Keyboard Ada\tNULL\nKeyboard Grace\tnew@example.test');
    document.activeElement?.dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }),
    );
  });
  const preview = page.getByRole('dialog', { name: 'Import rows preview', exact: true });
  await expect(preview.getByLabel('Import destination', { exact: true })).toHaveValue('replace');
  await expect(preview.getByLabel('Map source column 1', { exact: true })).toHaveValue('1');
  await expect(preview.getByLabel('Map source column 2', { exact: true })).toHaveValue('2');
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await expect(gridCell(page, 1, 1)).toHaveText('Grace Hopper');
  await preview.getByRole('button', { name: 'Stage 2 rows', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Keyboard Ada');
  await expect(gridCell(page, 1, 1)).toHaveText('Keyboard Grace');
  await expect(gridCell(page, 0, 2)).toHaveText('NULL');
  await expect(gridCell(page, 0, 2)).not.toHaveClass(/null-value/);
  await expect(page.getByText('2 pending rows', { exact: true })).toBeVisible();
  expect((await gridSnapshot(page)).submits).toHaveLength(0);
});

test('source New Query File binds the clicked source without executing or replacing another console binding', async ({
  page,
}) => {
  await openEditableGrid(page);
  await page.getByRole('button', { name: 'Data source properties', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await dialog.getByRole('button', { name: 'Add data source', exact: true }).click();
  await dialog.getByLabel('Connection name', { exact: true }).fill('Other workspace');
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Choose data source', exact: true }).click();
  await page.getByRole('menuitemcheckbox').filter({ hasText: 'Other workspace' }).click();
  await expect(page.getByRole('button', { name: 'Choose data source', exact: true })).toContainText(
    'Other workspace',
  );
  await page
    .getByRole('button', { name: 'Verification workspace', exact: true })
    .click({ button: 'right' });
  await page
    .getByRole('menu', { name: 'Data source actions', exact: true })
    .getByRole('menuitem', { name: 'New', exact: true })
    .focus();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('menuitem', { name: 'Query File', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Query 2.sql', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('button', { name: 'Choose data source', exact: true })).toContainText(
    'Verification workspace',
  );
  expect((await gridSnapshot(page)).executions).toHaveLength(1);
  await page.getByRole('tab', { name: 'Query 1.sql', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Choose data source', exact: true })).toContainText(
    'Other workspace',
  );
});

test('tabular paste cannot silently update rows hidden by the result filter', async ({ page }) => {
  await openEditableGrid(page);
  await page.getByRole('textbox', { name: 'Filter result rows', exact: true }).fill('Ada');
  await gridCell(page, 0, 1).focus();
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData('text/plain', 'Visible paste\nHidden paste');
    document.activeElement?.dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }),
    );
  });
  const preview = page.getByRole('dialog', { name: 'Import rows preview', exact: true });
  await expect(preview.getByLabel('Import destination', { exact: true })).toHaveValue('replace');
  await expect(preview.getByRole('alert')).toContainText(
    'Only 1 loaded rows are available from the selected cell',
  );
  await expect(preview.getByRole('button', { name: 'Stage 2 rows', exact: true })).toBeDisabled();
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await preview.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Submit changes', exact: true })).toBeDisabled();
  await page.getByRole('textbox', { name: 'Filter result rows', exact: true }).fill('');
  await expect(gridCell(page, 1, 1)).toHaveText('Grace Hopper');
  expect((await gridSnapshot(page)).submits).toHaveLength(0);
});

test('Run choosing a password-required source resumes the captured SQL after connecting exactly once', async ({
  page,
}) => {
  await openEditableGrid(page);
  await page.getByRole('button', { name: 'Data source properties', exact: true }).click();
  await page.getByRole('button', { name: 'Import DataGrip', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'DataGrip XML', exact: true })
    .fill(
      '<data-sources><data-source name="Imported PostgreSQL" uuid="fixture"><jdbc-url>jdbc:postgresql://localhost:5432/postgres</jdbc-url></data-source></data-sources>',
    );
  await page.getByRole('button', { name: 'Preview copied XML', exact: true }).click();
  await page.getByRole('button', { name: 'Import selected (1)', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Data Sources', exact: true })
    .getByRole('button', { name: 'Cancel', exact: true })
    .click();
  await page.getByRole('button', { name: 'Choose data source', exact: true }).click();
  await page.getByRole('menuitem', { name: 'No data source', exact: true }).click();
  await page.evaluate(() => {
    const internal = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const original = internal.invoke;
    internal.invoke = async (command, args) => {
      const config = args?.config as { name?: string; password?: string } | undefined;
      if (
        command === 'connect_database' &&
        config?.name === 'Imported PostgreSQL' &&
        !config.password
      )
        throw { message: 'password authentication failed for imported source', code: '28P01' };
      return original(command, args);
    };
  });
  await editorText(page, "SELECT 'source chooser snapshot';");
  await page.getByRole('button', { name: 'Run query', exact: false }).click();
  await page.getByRole('menuitemcheckbox').filter({ hasText: 'Imported PostgreSQL' }).click();
  const dialog = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Password', { exact: true }).fill('owned-clipboard-test-password');
  await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect
    .poll(async () => (await gridSnapshot(page)).executions)
    .toEqual([
      'SELECT id, display_name, email FROM public.customers;',
      "SELECT 'source chooser snapshot';",
    ]);
});

test('native Paste inserts into a cell editor selection and into the result filter without changing SQL', async ({
  page,
}) => {
  await openEditableGrid(page);
  await gridCell(page, 0, 1).dblclick();
  const input = page.getByRole('textbox', { name: 'Edit display_name', exact: true });
  await input.fill('before old after');
  await input.evaluate((element) => (element as HTMLInputElement).setSelectionRange(7, 10));
  await setClipboard(page, 'new');
  await menuAction(page, 'edit.paste');
  await expect(input).toHaveValue('before new after');
  await page.keyboard.press('Enter');
  const filter = page.getByRole('textbox', { name: 'Filter result rows', exact: true });
  await filter.fill('replace filter');
  await filter.evaluate((element) => (element as HTMLInputElement).select());
  await setClipboard(page, 'ada');
  await menuAction(page, 'edit.paste');
  await expect(filter).toHaveValue('ada');
  await expect(gridCell(page, 0, 1)).toHaveText('before new after');
  await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).toHaveText(
    'SELECT id, display_name, email FROM public.customers;',
  );
});

test('source Rename retains failed saves and preserves an open transaction without reconnecting', async ({
  page,
}) => {
  await openEditableGrid(page);
  await editGridCell(page, 0, 1, 'display_name', 'Pending transaction');
  await page.getByRole('button', { name: 'Submit changes', exact: true }).click();
  await expect(page.getByText('Uncommitted transaction', { exact: true })).toBeVisible();
  await page
    .getByRole('button', { name: 'Verification workspace', exact: true })
    .click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Rename Data Source', exact: true });
  await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill('Renamed workspace');
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { setFailWorkspaceSave(value: boolean): void } }
    ).__fieldworkTest.setFailWorkspaceSave(true),
  );
  await dialog.getByRole('button', { name: 'Rename', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('Disk is full');
  await expect(dialog).toBeVisible();
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { setFailWorkspaceSave(value: boolean): void } }
    ).__fieldworkTest.setFailWorkspaceSave(false),
  );
  await dialog.getByRole('button', { name: 'Rename', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Choose data source', exact: true })).toContainText(
    'Renamed workspace',
  );
  await expect(page.getByText('Uncommitted transaction', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Run query', exact: false }).click();
  await expect.poll(async () => (await gridSnapshot(page)).executions.length).toBe(2);
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: { connected: unknown[] } }).__fieldworkTest
          .connected.length,
    ),
  ).toBe(1);
  await page.getByRole('button', { name: 'Rollback transaction', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
});

test('a nonactive console can be renamed and duplicated with its own source binding and SQL', async ({
  page,
}) => {
  await openEditableGrid(page);
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await editorText(page, "SELECT 'second console';");
  await page.getByRole('tab', { name: 'Query 1.sql', exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Rename…', exact: true }).click();
  const rename = page.getByRole('dialog', { name: 'Rename Query Console', exact: true });
  await rename.getByRole('textbox', { name: 'Name', exact: true }).fill('Data review');
  await rename.getByRole('button', { name: 'Rename', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Data review.sql', exact: true })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Query 2.sql', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.getByRole('button', { name: 'Data source properties', exact: true }).click();
  const sources = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await sources.getByRole('button', { name: 'Add data source', exact: true }).click();
  await sources.getByLabel('Connection name', { exact: true }).fill('Duplicate target');
  await sources.getByRole('button', { name: 'Apply', exact: true }).click();
  await sources.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Choose data source', exact: true }).click();
  await page.getByRole('menuitemcheckbox').filter({ hasText: 'Duplicate target' }).click();
  await page.getByRole('tab', { name: 'Data review.sql', exact: true }).click();
  await page.getByRole('tab', { name: 'Query 2.sql', exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Duplicate Console', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Query 3.sql', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).toHaveText(
    "SELECT 'second console';",
  );
  await expect(page.getByRole('button', { name: 'Choose data source', exact: true })).toContainText(
    'Duplicate target',
  );
  expect((await gridSnapshot(page)).executions).toHaveLength(1);
  await expect
    .poll(() =>
      page.evaluate(() =>
        JSON.parse(localStorage.getItem('test-workspace') ?? '{}').projects?.[0]?.tabs.some(
          (tab: { name: string }) => tab.name === 'Data review',
        ),
      ),
    )
    .toBe(true);
});

test('result-tab Rename and Close protect pending grid edits and do not close the SQL console', async ({
  page,
}) => {
  await openEditableGrid(page);
  await page.locator('.result-tabs [role=tab]').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Rename Tab', exact: true }).click();
  const rename = page.getByRole('dialog', { name: /^Rename '.*' Tab$/ });
  await rename.getByRole('textbox', { name: 'Enter new name:', exact: true }).fill('Customer rows');
  await rename.getByRole('button', { name: 'Rename', exact: true }).click();
  await expect(page.locator('.result-tabs [role=tab]').first()).toContainText('Customer rows');
  await editGridCell(page, 0, 1, 'display_name', 'Protected result');
  await page.locator('.result-tabs [role=tab]').first().click({ button: 'right' });
  await page
    .getByRole('menu', { name: 'Result tab actions', exact: true })
    .getByRole('menuitem', { name: 'Close', exact: true })
    .click();
  await expect(page.getByRole('alert')).toContainText('Submit or revert pending grid edits');
  await expect(gridCell(page, 0, 1)).toHaveText('Protected result');
  await page.getByRole('button', { name: 'Revert local changes', exact: true }).click();
  await page.locator('.result-tabs [role=tab]').first().click({ button: 'right' });
  await page
    .getByRole('menu', { name: 'Result tab actions', exact: true })
    .getByRole('menuitem', { name: 'Close', exact: true })
    .click();
  await expect(page.locator('.result-tabs [role=tab]')).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Query 1.sql', exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).toHaveText(
    'SELECT id, display_name, email FROM public.customers;',
  );
});

test('failed clipboard Cut preserves the SQL document and reports the actual error', async ({
  page,
}) => {
  await editorText(page, "SELECT 'protected clipboard cut';");
  await page.keyboard.press('Meta+A');
  await page.evaluate(() => {
    const internal = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const original = internal.invoke;
    internal.invoke = async (command, args) => {
      if (command === 'copy_text') throw 'Clipboard unavailable';
      return original(command, args);
    };
  });
  await menuAction(page, 'edit.cut');
  await expect(page.getByRole('alert')).toContainText('Clipboard unavailable');
  await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).toHaveText(
    "SELECT 'protected clipboard cut';",
  );
});

test('a delayed successful clipboard Cut cannot delete SQL edited while the write was pending', async ({
  page,
}) => {
  await editorText(page, "SELECT 'original cut';");
  await page.keyboard.press('Meta+A');
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      __releaseCut(): void;
    };
    const original = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = (command, args) =>
      command === 'copy_text'
        ? new Promise((resolve) => {
            host.__releaseCut = () => resolve(undefined);
          })
        : original(command, args);
  });
  await menuAction(page, 'edit.cut');
  await expect
    .poll(() =>
      page.evaluate(() => typeof (window as unknown as { __releaseCut?: unknown }).__releaseCut),
    )
    .toBe('function');
  await editorText(page, "SELECT 'new SQL must survive';");
  await page.evaluate(() => (window as unknown as { __releaseCut(): void }).__releaseCut());
  await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).toHaveText(
    "SELECT 'new SQL must survive';",
  );
});

test('closing an execution target during connection prevents its captured SQL from running later', async ({
  page,
}) => {
  await openEditableGrid(page);
  await page.getByRole('button', { name: 'Data source properties', exact: true }).click();
  const sources = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await sources.getByRole('button', { name: 'Add data source', exact: true }).click();
  await sources.getByLabel('Connection name', { exact: true }).fill('Held connection target');
  await sources.getByRole('button', { name: 'Apply', exact: true }).click();
  await sources.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Choose data source', exact: true }).click();
  await page.getByRole('menuitemcheckbox').filter({ hasText: 'Held connection target' }).click();
  await editorText(page, "SELECT 'closed target must not execute';");
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      __releaseConnection(): void;
    };
    const original = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = (command, args) =>
      command === 'connect_database' &&
      (args?.config as { name?: string } | undefined)?.name === 'Held connection target'
        ? new Promise((resolve) => {
            host.__releaseConnection = () => {
              void original(command, args).then(resolve);
            };
          })
        : original(command, args);
  });
  await page.getByRole('button', { name: 'Run query', exact: false }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () => typeof (window as unknown as { __releaseConnection?: unknown }).__releaseConnection,
      ),
    )
    .toBe('function');
  await page.getByRole('button', { name: 'Close Query 1', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Unsaved SQL changes', exact: true })
    .getByRole('button', { name: 'Discard', exact: true })
    .click();
  await expect(page.locator('.query-tab')).toHaveCount(0);
  await page.evaluate(() =>
    (window as unknown as { __releaseConnection(): void }).__releaseConnection(),
  );
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toBeEnabled();
  expect((await gridSnapshot(page)).executions).toEqual([
    'SELECT id, display_name, email FROM public.customers;',
  ]);
});

test('context submenus open beside their parent menu without overlap and stay inside the viewport', async ({
  page,
}) => {
  await openEditableGrid(page);
  await page.getByRole('button', { name: 'customers', exact: true }).click({ button: 'right' });
  const objectMenu = page.getByRole('menu', { name: 'Database object actions', exact: true });
  await expect(objectMenu).toBeVisible();
  await objectMenu.getByRole('menuitem', { name: 'SQL Scripts', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  const scriptsSubmenu = objectMenu.getByRole('menu', { name: 'SQL Scripts', exact: true });
  await expect(scriptsSubmenu).toBeVisible();
  const objectBox = await objectMenu.boundingBox();
  const scriptsBox = await scriptsSubmenu.boundingBox();
  expect(objectBox).not.toBeNull();
  expect(scriptsBox).not.toBeNull();
  expect(
    scriptsBox!.x >= objectBox!.x + objectBox!.width ||
      scriptsBox!.x + scriptsBox!.width <= objectBox!.x,
  ).toBe(true);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  await cellMenu(page, 0, 1);
  const cellContext = page.getByRole('menu', { name: 'Result cell actions', exact: true });
  await cellContext.getByRole('menuitem', { name: 'Change Data Extractor', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  const extractorSubmenu = cellContext.getByRole('menu', {
    name: 'Change Data Extractor',
    exact: true,
  });
  await expect(extractorSubmenu).toBeVisible();
  const cellBox = await cellContext.boundingBox();
  const extractorBox = await extractorSubmenu.boundingBox();
  expect(cellBox).not.toBeNull();
  expect(extractorBox).not.toBeNull();
  expect(
    extractorBox!.x >= cellBox!.x + cellBox!.width ||
      extractorBox!.x + extractorBox!.width <= cellBox!.x,
  ).toBe(true);
  expect(extractorBox!.x).toBeGreaterThanOrEqual(0);
  expect(extractorBox!.y).toBeGreaterThanOrEqual(0);
  expect(extractorBox!.x + extractorBox!.width).toBeLessThanOrEqual(1380);
  expect(extractorBox!.y + extractorBox!.height).toBeLessThanOrEqual(850);
});

test('only one menu stays open when right-clicking across panes or inside an open action menu', async ({
  page,
}) => {
  await openEditableGrid(page);
  await page.getByRole('button', { name: 'Choose explorer view', exact: true }).click();
  const explorerMenu = page.getByRole('menu', { name: 'Choose explorer view', exact: true });
  await expect(explorerMenu).toBeVisible();
  await explorerMenu
    .getByRole('menuitemcheckbox', { name: 'Database Explorer', exact: true })
    .click({ button: 'right' });
  await expect(explorerMenu).toBeVisible();
  await expect(
    page.getByRole('menu', { name: 'Database Explorer options', exact: true }),
  ).toHaveCount(0);
  await expect(page.locator('[role="menu"]')).toHaveCount(1);

  await page.getByRole('button', { name: 'customers', exact: true }).click({ button: 'right' });
  await expect(
    page.getByRole('menu', { name: 'Database object actions', exact: true }),
  ).toBeVisible();
  await expect(page.locator('[role="menu"]')).toHaveCount(1);

  await page.getByRole('textbox', { name: 'SQL editor', exact: true }).click({ button: 'right' });
  await expect(page.getByRole('menu', { name: 'SQL editor actions', exact: true })).toBeVisible();
  await expect(page.locator('[role="menu"]')).toHaveCount(1);

  await cellMenu(page, 0, 1);
  await expect(page.locator('[role="menu"]')).toHaveCount(1);

  await page.getByRole('button', { name: 'Sort by id', exact: true }).click({ button: 'right' });
  await expect(
    page.getByRole('menu', { name: 'Result column actions', exact: true }),
  ).toBeVisible();
  await expect(page.locator('[role="menu"]')).toHaveCount(1);
});
