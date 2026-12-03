import type { GridColumn, QueryResult, SchemaInfo } from '../../src/shared/types';
import { connect, editorText, expect, test } from './fixture';
import { gridCell, gridSnapshot, installGridFixture, openEditableGrid } from './gridSupport';

test('record inspector shares drafts, follows rows, and restores cell focus after closing', async ({
  page,
}) => {
  await openEditableGrid(page);
  await gridCell(page, 0, 1).click();
  await page.keyboard.press('Alt+Meta+I');
  const inspector = page.getByRole('complementary', { name: 'Record inspector' });
  await expect(inspector.getByLabel('display_name value', { exact: true })).toHaveValue(
    'Ada Lovelace',
  );
  await inspector
    .getByRole('button', { name: 'Edit display_name in inspector', exact: true })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Edit display_name value' });
  await dialog.getByLabel('Edit display_name', { exact: true }).fill('Inspector draft');
  await dialog.getByRole('button', { name: 'Apply value', exact: true }).click();
  await expect(
    inspector.getByRole('button', { name: 'Edit display_name in inspector', exact: true }),
  ).toBeFocused();
  await expect(gridCell(page, 0, 1)).toHaveText('Inspector draft');
  await expect(inspector.getByLabel('display_name value', { exact: true })).toHaveValue(
    'Inspector draft',
  );
  expect((await gridSnapshot(page)).submits).toHaveLength(0);
  await inspector.getByRole('button', { name: 'Inspect next row' }).click();
  await expect(inspector.getByLabel('display_name value', { exact: true })).toHaveValue(
    'Grace Hopper',
  );
  await page.keyboard.press('Alt+ArrowUp');
  await expect(inspector.getByLabel('display_name value', { exact: true })).toHaveValue(
    'Inspector draft',
  );
  await page.keyboard.press('Escape');
  await expect(inspector).toHaveCount(0);
  await expect(gridCell(page, 0, 1)).toBeFocused();
  await page.getByRole('button', { name: 'Commit transaction', exact: true }).click();
  expect((await gridSnapshot(page)).committed[0][1]).toBe('Inspector draft');
});

test('inspector edits hidden fields without losing grid selection and distinguishes NULL from text', async ({
  page,
}) => {
  await openEditableGrid(page);
  await gridCell(page, 0, 0).click();
  await page.getByRole('button', { name: 'Sort by email', exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Hide Column', exact: true }).click();
  await expect(gridCell(page, 0, 2)).toHaveCount(0);
  await page.getByRole('button', { name: 'Record inspector', exact: true }).click();
  const inspector = page.getByRole('complementary', { name: 'Record inspector' });
  await inspector.getByRole('button', { name: 'Edit email in inspector', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit email value' });
  await dialog.getByLabel('Cell value kind', { exact: true }).selectOption('null');
  await dialog.getByRole('button', { name: 'Apply value', exact: true }).click();
  await expect(inspector.getByLabel('email value', { exact: true })).toHaveValue('NULL');
  await expect(inspector.getByLabel('email value', { exact: true })).toHaveClass(/sentinel/);
  await expect(gridCell(page, 0, 0)).toHaveAttribute('aria-selected', 'true');
  await inspector.getByRole('button', { name: 'Edit email in inspector', exact: true }).click();
  await dialog.getByLabel('Cell value kind', { exact: true }).selectOption('value');
  await dialog.getByLabel('Edit email', { exact: true }).fill('NULL');
  await dialog.getByRole('button', { name: 'Apply value', exact: true }).click();
  await expect(inspector.getByLabel('email value', { exact: true })).not.toHaveClass(/sentinel/);
  await inspector.getByRole('button', { name: 'Close record inspector' }).click();
  await expect(gridCell(page, 0, 0)).toBeFocused();
  await page.getByRole('button', { name: 'Commit transaction', exact: true }).click();
  expect((await gridSnapshot(page)).committed[0][2]).toBe('NULL');
});

test('inspector uses typed validation and canceled edits leave the existing draft intact', async ({
  page,
}) => {
  await installGridFixture(page);
  await page.evaluate(() => {
    const native = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const original = native.invoke;
    native.invoke = async (command, args) => {
      const result = await original(command, args);
      if (command !== 'execute_query') return result;
      const query = result as QueryResult;
      query.statements[0].columns = ['id', 'payload', 'email'].map((name) => ({
        name,
        dataTypeId: 25,
      }));
      query.statements[0].rows = [['1', '{"valid":true}', null]];
      query.statements[0].edit!.columns = ['id', 'payload', 'email'].map(
        (name, index): GridColumn => ({
          name,
          nullable: true,
          generated: index === 0,
          hasDefault: false,
          primaryKey: index === 0,
          dataType: index === 1 ? 'jsonb' : 'text',
        }),
      );
      return query;
    };
  });
  await connect(page);
  await editorText(page, 'SELECT * FROM public.customers;');
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await gridCell(page, 0, 1).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Inspect Row', exact: true }).click();
  const inspector = page.getByRole('complementary', { name: 'Record inspector' });
  await expect(
    inspector.getByRole('button', { name: 'Edit id in inspector', exact: true }),
  ).toBeDisabled();
  await inspector.getByRole('button', { name: 'Edit payload in inspector', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit payload value' });
  await dialog.getByLabel('Edit payload', { exact: true }).fill('{broken');
  await dialog.getByRole('button', { name: 'Apply value', exact: true }).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await dialog.getByLabel('Edit payload', { exact: true }).fill('{"changed":true}');
  await dialog.getByRole('button', { name: 'Apply value', exact: true }).click();
  await expect(inspector.getByLabel('payload value', { exact: true })).toHaveValue(
    '{"changed":true}',
  );
  await inspector.getByRole('button', { name: 'Edit payload in inspector', exact: true }).click();
  await dialog.getByLabel('Edit payload', { exact: true }).fill('{"canceled":true}');
  await page.keyboard.press('Escape');
  await expect(inspector.getByLabel('payload value', { exact: true })).toHaveValue(
    '{"changed":true}',
  );
  expect((await gridSnapshot(page)).submits).toHaveLength(0);
});

test('read-only results remain inspectable and explain why row editing and relationships are unavailable', async ({
  page,
}) => {
  await installGridFixture(page);
  await page.evaluate(() => {
    const native = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const original = native.invoke;
    native.invoke = async (command, args) => {
      const result = await original(command, args);
      if (command === 'execute_query') {
        const query = result as QueryResult;
        query.statements[0].edit = null;
        query.statements[0].readOnlyReason = 'The joined result has no unique row identity.';
      }
      return result;
    };
  });
  await connect(page);
  await editorText(page, 'SELECT * FROM public.customers;');
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await page.getByRole('button', { name: 'Record inspector', exact: true }).click();
  const inspector = page.getByRole('complementary', { name: 'Record inspector' });
  await expect(
    inspector.getByText('The joined result has no unique row identity.', { exact: true }),
  ).toBeVisible();
  await expect(
    inspector.getByRole('button', { name: 'Edit display_name in inspector', exact: true }),
  ).toBeDisabled();
  await inspector.getByRole('button', { name: 'Copy display_name value', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { __fieldworkTest: { copied: string[] } }).__fieldworkTest.copied.at(
          -1,
        ),
      ),
    )
    .toBe('Ada Lovelace');
  await expect(inspector.getByText(/Relationships require a live result/)).toBeVisible();
  await inspector.getByRole('button', { name: 'Inspect next row' }).click();
  await expect(inspector.getByLabel('display_name value', { exact: true })).toHaveValue(
    'Grace Hopper',
  );
});

test('a read-only source preserves relationship metadata and row identity while every staging action stays blocked', async ({
  page,
}) => {
  await installGridFixture(page);
  await page.evaluate(() => {
    const native = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const original = native.invoke;
    native.invoke = async (command, args) => {
      const result = await original(command, args);
      if (command === 'get_schema')
        return {
          ...(result as SchemaInfo),
          foreignKeys: [
            {
              schema: 'public',
              table: 'orders',
              columns: ['customer_id'],
              referencedSchema: 'public',
              referencedTable: 'customers',
              referencedColumns: ['id'],
            },
          ],
        };
      if (command === 'execute_query') {
        const query = result as QueryResult;
        query.statements[0].edit!.readOnly = true;
        query.statements[0].readOnlyReason = 'This data source is read-only.';
      }
      return result;
    };
  });
  await connect(page);
  await editorText(page, 'SELECT * FROM public.customers;');
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await gridCell(page, 0, 1).click();
  await expect(page.getByRole('button', { name: 'Add row', exact: true })).toBeDisabled();
  await expect(
    page.getByRole('button', { name: 'Delete selected rows', exact: true }),
  ).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Import data', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Submit changes', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Record inspector', exact: true }).click();
  const inspector = page.getByRole('complementary', { name: 'Record inspector' });
  await expect(
    inspector.getByText('This data source is read-only.', { exact: true }),
  ).toBeVisible();
  await expect(
    inspector.getByRole('button', { name: 'Edit display_name in inspector', exact: true }),
  ).toBeDisabled();
  await expect(inspector.getByRole('button', { name: /public.orders/ })).toBeEnabled();
  await inspector.getByRole('button', { name: 'Close record inspector' }).click();
  await page.keyboard.press('Meta+N');
  await expect(page.locator('.grid-row-added')).toHaveCount(0);
  expect((await gridSnapshot(page)).submits).toHaveLength(0);
});
