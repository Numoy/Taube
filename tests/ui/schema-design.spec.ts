import { connect, editorText, expect, test } from './fixture';

test.beforeEach(async ({ page }) => {
  await page.evaluate(() => {
    const host = window as unknown as {
      schemaRequests: { schema: string; config: { name: string } }[];
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
    };
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.schemaRequests = [];
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command !== 'schema_structure') return invoke(command, args);
      const schema = String(args?.schema);
      host.schemaRequests.push(structuredClone(args) as (typeof host.schemaRequests)[number]);
      if (schema === 'missing')
        throw { message: 'This schema does not exist or is not accessible.' };
      const column = (name: string, dataType = 'integer') => ({
        name,
        dataType,
        nullable: true,
        defaultExpression: null,
        identity: '',
        identityOptions: null,
        generated: '',
        collation: null,
      });
      const snapshot = {
        schema,
        database: 'postgres',
        serverVersion: '14',
        capturedAt: '2026-11-13 08:00:00+01',
        warnings: ['Privileges, triggers and data are not compared.'],
        tables: [
          {
            schema,
            name: 'customers',
            kind: 'r',
            columns: [
              column('id'),
              column('display_name', 'text'),
              column(
                schema === 'desired' ? 'active' : 'obsolete',
                schema === 'desired' ? 'boolean' : 'integer',
              ),
            ],
            constraints: [],
            indexes:
              schema === 'desired'
                ? [
                    {
                      name: 'customers_active',
                      unique: false,
                      method: 'btree',
                      columns: ['active'],
                      definition: '',
                      predicate: null,
                      supported: true,
                    },
                  ]
                : [],
            warnings: [],
          },
          {
            schema,
            name: 'parents',
            kind: 'r',
            columns: [column('id')],
            constraints: [],
            indexes: [],
            warnings: [],
          },
        ],
      };
      if (schema === 'empty') snapshot.tables = [];
      return snapshot;
    };
  });
});

test('table context stages columns, index and foreign key as reviewed SQL without execution', async ({
  page,
}) => {
  await connect(page);
  await page.getByRole('treeitem', { name: 'customers', exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Modify Table…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Table designer', exact: true });
  await expect(dialog.getByLabel('Design table')).toHaveValue('customers');
  await dialog.getByLabel('Column 2 default', { exact: true }).fill("'friendly'");
  await dialog.getByLabel('Column 2 nullable', { exact: true }).uncheck();
  await dialog.getByRole('button', { name: 'Add column', exact: true }).click();
  await dialog.getByLabel('Column 4 name', { exact: true }).fill('note');
  await dialog.getByRole('tab', { name: 'Indexes', exact: true }).click();
  await dialog.getByLabel('New index name', { exact: true }).fill('customers_note');
  await dialog.getByLabel('New index columns', { exact: true }).selectOption(['note']);
  await dialog.getByRole('button', { name: 'Add pending index', exact: true }).click();
  await dialog.getByRole('tab', { name: 'Keys & constraints', exact: true }).click();
  await dialog.getByLabel('Foreign key name', { exact: true }).fill('customers_parent');
  await dialog.getByLabel('Foreign key column', { exact: true }).selectOption('id');
  await dialog.getByLabel('Referenced table', { exact: true }).fill('parents');
  await dialog.getByLabel('Referenced column', { exact: true }).fill('id');
  await dialog.getByRole('button', { name: 'Add pending foreign key', exact: true }).click();
  await dialog.getByRole('button', { name: 'Review SQL', exact: true }).click();
  const sql = await dialog.getByLabel('Table change SQL').inputValue();
  expect(sql).toContain(
    'ALTER TABLE "public"."customers" ALTER COLUMN "display_name" SET DEFAULT \'friendly\'',
  );
  expect(sql).toContain('ADD COLUMN "note" text');
  expect(sql).toContain('CREATE INDEX "customers_note"');
  expect(sql).toContain('REFERENCES "public"."parents" ("id")');
  await dialog.getByRole('button', { name: 'Open changes in console', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect
    .poll(async () => (await page.locator('.cm-content .cm-line').allTextContents()).join('\n'))
    .toBe(sql);
  expect(
    await page.evaluate(
      () => (window as unknown as { __taubeTest: { executed: string[] } }).__taubeTest.executed,
    ),
  ).toEqual([]);
  expect(
    await page.evaluate(() => (window as unknown as { schemaRequests: unknown[] }).schemaRequests),
  ).toMatchObject([{ schema: 'public', config: { name: 'Verification workspace' } }]);
});

test('comparison requires column dependencies and explicit destructive review before opening target SQL', async ({
  page,
}) => {
  await connect(page);
  await page.getByRole('menuitem', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Compare Schemas…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Compare schemas', exact: true });
  await dialog.getByLabel('Desired schema', { exact: true }).fill('desired');
  await dialog.getByRole('button', { name: 'Compare', exact: true }).click();
  await expect(dialog).toContainText('3 differences');
  await expect(
    dialog.getByLabel('remove column customers.obsolete', { exact: true }),
  ).not.toBeChecked();
  await dialog.getByLabel('add column customers.active', { exact: true }).uncheck();
  await dialog.getByRole('button', { name: 'Review selected SQL', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('required column change');
  await expect(
    dialog.getByRole('button', { name: 'Open migration in console', exact: true }),
  ).toBeDisabled();
  await dialog.getByRole('button', { name: 'Choose changes', exact: true }).click();
  await dialog.getByLabel('add column customers.active', { exact: true }).check();
  await dialog.getByLabel('remove column customers.obsolete', { exact: true }).check();
  await dialog.getByRole('button', { name: 'Review selected SQL', exact: true }).click();
  await expect(
    dialog.getByRole('button', { name: 'Open migration in console', exact: true }),
  ).toBeDisabled();
  await dialog
    .getByLabel('I reviewed the destructive changes and validation requirements.')
    .check();
  const sql = await dialog.getByLabel('Schema migration SQL').inputValue();
  expect(sql).toContain('ALTER TABLE "public"."customers" ADD COLUMN "active" boolean');
  expect(sql).toContain('DROP COLUMN "obsolete"');
  expect(sql).not.toContain('"desired"."customers"');
  await dialog.getByRole('button', { name: 'Open migration in console', exact: true }).click();
  await expect
    .poll(async () => (await page.locator('.cm-content .cm-line').allTextContents()).join('\n'))
    .toBe(sql);
  expect(
    await page.evaluate(
      () => (window as unknown as { __taubeTest: { executed: string[] } }).__taubeTest.executed,
    ),
  ).toEqual([]);
});

test('read-only targets retain inspection and SQL preview but cannot open executable changes', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Connect database', exact: true }).click();
  await page.getByLabel('Connection name', { exact: true }).fill('Read-only fixture');
  await page.getByLabel('Read-only connection', { exact: true }).check();
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.getByRole('menuitem', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Table Designer…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Table designer', exact: true });
  await expect(dialog).toContainText('This data source is read-only.');
  await dialog.getByLabel('Column 2 default', { exact: true }).fill("'preview'");
  await dialog.getByRole('button', { name: 'Review SQL', exact: true }).click();
  await expect(dialog.getByLabel('Table change SQL')).toContainText('SET DEFAULT');
  await expect(
    dialog.getByRole('button', { name: 'Open changes in console', exact: true }),
  ).toBeDisabled();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(
    await page.evaluate(
      () => (window as unknown as { __taubeTest: { executed: string[] } }).__taubeTest.executed,
    ),
  ).toEqual([]);
});

test('fresh catalog failures remain reviewable and changing source scope invalidates prior SQL', async ({
  page,
}) => {
  await connect(page);
  await page.getByRole('menuitem', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Compare Schemas…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Compare schemas', exact: true });
  await dialog.getByLabel('Desired schema', { exact: true }).fill('missing');
  await dialog.getByRole('button', { name: 'Compare', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('Source: This schema does not exist');
  await dialog.getByLabel('Desired schema', { exact: true }).fill('desired');
  await dialog.getByRole('button', { name: 'Compare', exact: true }).click();
  await expect(dialog).toContainText('3 differences');
  await dialog.getByLabel('Target schema', { exact: true }).fill('another');
  await expect(
    dialog.getByRole('button', { name: 'Review selected SQL', exact: true }),
  ).toBeDisabled();
  await expect(dialog.getByText('3 differences')).toHaveCount(0);
});

const databaseActions = [
  { id: 'tools.tableDesigner', label: 'Table Designer…', dialog: 'Table designer' },
  { id: 'tools.compareSchemas', label: 'Compare Schemas…', dialog: 'Compare schemas' },
  { id: 'file.exportDdl', label: 'Export DDL…', dialog: 'Export DDL' },
  { id: 'file.backupDatabase', label: 'Back Up Database…', dialog: 'Back Up Database' },
  { id: 'file.restoreDatabase', label: 'Restore Database…', dialog: 'Restore Database' },
];

for (const action of databaseActions)
  test(`Find Action opens ${action.label} with Enter while native actions stay guarded by dialogs`, async ({
    page,
  }) => {
    await connect(page);
    await page.getByRole('button', { name: 'Find Action', exact: true }).click();
    const palette = page.getByRole('dialog', { name: 'Find Action', exact: true });
    const search = palette.getByRole('textbox', { name: 'Search actions', exact: true });
    await search.fill(action.label);
    const selected = palette.getByRole('option', { selected: true });
    await expect(selected).toContainText(action.label);
    await expect(selected).toBeEnabled();
    await expect(search).toHaveAttribute('aria-activedescendant', `action-option-${action.id}`);
    await page.evaluate((actions) => {
      const host = window as unknown as { __taubeTest: { emitMenuAction(id: string): void } };
      for (const action of actions) host.__taubeTest.emitMenuAction(action.id);
    }, databaseActions);
    await expect(page.getByRole('dialog')).toHaveCount(1);
    await expect(palette).toBeVisible();
    await search.press('Enter');
    const dialog = page.getByRole('dialog', { name: action.dialog, exact: true });
    await expect(dialog).toBeVisible();
    await expect(palette).toHaveCount(0);
    await expect(dialog).toContainText('Verification workspace');
    await page.evaluate((actions) => {
      const host = window as unknown as { __taubeTest: { emitMenuAction(id: string): void } };
      for (const action of [...actions, { id: 'navigate.findAction' }, { id: 'run.statement' }])
        host.__taubeTest.emitMenuAction(action.id);
    }, databaseActions);
    await expect(page.getByRole('dialog')).toHaveCount(1);
    await expect(dialog).toBeVisible();
    expect(
      await page.evaluate(
        () => (window as unknown as { __taubeTest: { executed: string[] } }).__taubeTest.executed,
      ),
    ).toEqual([]);
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toHaveCount(0);
  });

test('Find Action keeps database tools disabled without a data source', async ({ page }) => {
  await page.getByRole('button', { name: 'Find Action', exact: true }).click();
  const palette = page.getByRole('dialog', { name: 'Find Action', exact: true });
  const search = palette.getByRole('textbox', { name: 'Search actions', exact: true });
  for (const action of databaseActions) {
    await search.fill(action.label);
    await expect(palette.getByRole('option')).toBeDisabled();
    await expect(search).not.toHaveAttribute('aria-activedescendant');
    await search.press('Enter');
    await expect(palette).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(1);
  }
});

test('Find Action keeps database tools disabled until a running query finishes', async ({
  page,
}) => {
  await connect(page);
  await page.evaluate(() => {
    const host = window as unknown as {
      releaseActionQuery(): void;
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
    };
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'execute_query')
        await new Promise<void>((resolve) => {
          host.releaseActionQuery = resolve;
        });
      return invoke(command, args);
    };
  });
  await editorText(page, 'SELECT 1;');
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect(page.getByText('Running your query…', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Find Action', exact: true }).click();
  const palette = page.getByRole('dialog', { name: 'Find Action', exact: true });
  const search = palette.getByRole('textbox', { name: 'Search actions', exact: true });
  for (const action of databaseActions) {
    await search.fill(action.label);
    await expect(palette.getByRole('option')).toBeDisabled();
    await expect(search).not.toHaveAttribute('aria-activedescendant');
    await search.press('Enter');
    await expect(page.getByRole('dialog')).toHaveCount(1);
  }
  await page.evaluate(() =>
    (window as unknown as { releaseActionQuery(): void }).releaseActionQuery(),
  );
  await expect(palette.getByRole('option', { selected: true })).toBeEnabled();
  await search.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Restore Database', exact: true })).toBeVisible();
});

test('table data compares visible keyed rows on demand, paginates changes and invalidates on a scope change', async ({
  page,
}) => {
  await connect(page);
  await page.evaluate(() => {
    const api = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const next = api.invoke;
    api.invoke = async (command, args) => {
      if (command !== 'table_comparison_rows') return next(command, args);
      if (args?.table === 'parents') throw { message: 'Permission denied on parents' };
      const source = args?.schema === 'desired';
      const rows = Array.from({ length: 27 }, (_, i) => [String(i), source ? null : '']);
      rows.push([source ? '28' : '29', 'Same name']);
      return {
        command: 'SELECT',
        columns: ['id', 'display_name'].map((name) => ({ name, dataTypeId: 0 })),
        rows,
        rowCount: rows.length,
        truncated: false,
      };
    };
  });
  await page.getByRole('menuitem', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Compare Schemas…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Compare schemas' });
  await dialog.getByLabel('Desired schema', { exact: true }).fill('desired');
  await dialog.getByRole('button', { name: 'Compare', exact: true }).click();
  await dialog.getByRole('button', { name: 'Table data' }).click();
  const panel = dialog.getByRole('region', { name: 'Compare table data' });
  await expect(panel.getByRole('status')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Compare rows' }).click();
  await expect(panel.getByRole('status')).toContainText('29 differing rows');
  await panel.locator('summary').first().click();
  await expect(panel.getByRole('cell', { name: 'NULL' }).first()).toBeVisible();
  await expect(panel.getByRole('cell', { name: 'Empty string' }).first()).toBeVisible();
  await expect(panel.getByText('Source only')).toBeVisible();
  await expect(panel.getByText('Target only')).toBeVisible();
  await panel.locator('summary input[type="checkbox"]').first().check();
  await panel.locator('summary input[type="checkbox"]').first().uncheck();
  await panel.getByRole('button', { name: 'Select inserts & updates', exact: true }).click();
  await panel.getByRole('button', { name: 'Clear selection', exact: true }).click();
  await panel.getByRole('button', { name: 'Select all', exact: true }).click();
  await panel.getByRole('button', { name: /Preview sync SQL/, exact: false }).click();
  const syncSql = panel.getByLabel('Row sync SQL', { exact: true });
  await expect(syncSql).toHaveValue(
    /UPDATE "public"\."customers"[\s\S]*DELETE FROM "public"\."customers"/,
  );
  await panel.getByLabel(/I reviewed the DELETE statements/, { exact: false }).check();
  await panel.getByRole('button', { name: 'Hide sync SQL', exact: true }).click();
  await panel.getByRole('button', { name: 'Next' }).click();
  await expect(panel.locator('summary')).toHaveCount(4);
  await panel.getByRole('button', { name: 'Previous' }).click();
  await panel.getByLabel('Unique key').selectOption({ label: 'display_name' });
  await expect(panel.locator('summary')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Compare rows' }).click();
  await expect(panel.getByRole('alert')).toContainText('NULL key');
  await panel.getByRole('combobox', { name: 'Table', exact: true }).selectOption('parents');
  await panel.getByRole('button', { name: 'Compare rows' }).click();
  await expect(panel.getByRole('alert')).toContainText('Source: Permission denied');
  await dialog.getByRole('button', { name: 'Structure', exact: true }).click();
  await expect(dialog.getByText('3 differences')).toBeVisible();
  await dialog.getByLabel('Target schema', { exact: true }).fill('other');
  await expect(dialog.getByRole('button', { name: 'Table data' })).toHaveCount(0);
  await dialog.getByLabel('Target schema', { exact: true }).fill('empty');
  await dialog.getByRole('button', { name: 'Compare', exact: true }).click();
  await dialog.getByRole('button', { name: 'Table data' }).click();
  await expect(dialog.getByText('No tables with matching names in these schemas.')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Compare rows' })).toHaveCount(0);
});
