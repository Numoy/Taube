import type { Page } from '@playwright/test';
import type { SchemaInfo, WorkspaceState } from '../../src/shared/types';
import { editorText, expect, test } from './fixture';
import { gridCell, installGridFixture } from './gridSupport';

const metadata: SchemaInfo = {
  schemas: ['public', 'audit trail', 'a', 'a.b'],
  searchPath: ['public'],
  tables: [
    {
      schema: 'public',
      name: 'customers',
      kind: 'table',
      columns: [
        { name: 'id', dataType: 'integer', primaryKey: true, nullable: false },
        { name: 'display_name', dataType: 'text', primaryKey: false, nullable: false },
        { name: 'email', dataType: 'text', primaryKey: false, nullable: true },
      ],
    },
    {
      schema: 'public',
      name: 'orders',
      kind: 'table',
      columns: [
        { name: 'id', dataType: 'bigint', primaryKey: true, nullable: false },
        { name: 'customer_id', dataType: 'integer', primaryKey: false, nullable: false },
        { name: 'total', dataType: 'numeric', primaryKey: false, nullable: false },
      ],
    },
    {
      schema: 'a',
      name: 'b.c',
      kind: 'table',
      columns: [{ name: 'id', dataType: 'integer', primaryKey: true, nullable: false }],
    },
    {
      schema: 'a.b',
      name: 'c',
      kind: 'table',
      columns: [{ name: 'id', dataType: 'text', primaryKey: false, nullable: true }],
    },
    {
      schema: 'audit trail',
      name: 'event log',
      kind: 'view',
      columns: [{ name: 'event id', dataType: 'integer', primaryKey: false, nullable: true }],
    },
  ],
  routines: [
    { schema: 'public', name: 'customer_label', arguments: 'key bigint', returnType: 'text' },
    { schema: 'public', name: 'customer_label', arguments: 'key numeric', returnType: 'numeric' },
    { schema: 'pg_catalog', name: 'lower', arguments: 'text', returnType: 'text' },
  ],
  types: [
    { schema: 'public', name: 'status', kind: 'enum', values: ['active', 'paused'] },
    { schema: 'pg_catalog', name: 'int4', kind: 'base', values: [] },
  ],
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
const editor = (page: Page) => page.getByRole('textbox', { name: 'SQL editor', exact: true });
const documentation = (page: Page) =>
  page.getByRole('dialog', { name: 'Quick Documentation', exact: true });
const sourceRow = (page: Page, id: string) =>
  page.locator(`.explorer-source[data-key="source:${id}"]`);
const tableRow = (page: Page, source: string, name: string, schema = 'public') =>
  page.locator(
    `.explorer-table[data-key="${source}:table:${encodeURIComponent(JSON.stringify([schema, name]))}"]`,
  );
const columnRow = (page: Page, source: string, table: string, column: string, schema = 'public') =>
  page.locator(
    `.explorer-column[data-key="${source}:column:${encodeURIComponent(JSON.stringify([schema, table, column]))}"]`,
  );
async function caret(page: Page, marked: string) {
  const sql = marked.replace('|', '');
  await editorText(page, sql, marked.indexOf('|'));
  return sql;
}
async function native(page: Page, command: string) {
  await page.evaluate(
    (id) =>
      (
        window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
      ).__fieldworkTest.emitMenuAction(id),
    command,
  );
}
async function noDatabaseTraffic(page: Page) {
  expect(
    await page.evaluate(() => {
      const fixture = (
        window as unknown as {
          __fieldworkTest: {
            connected: unknown[];
            executed: unknown[];
            introspected: unknown[];
            introspectedObjects: unknown[];
            openedTables: unknown[];
          };
        }
      ).__fieldworkTest;
      return [
        fixture.connected,
        fixture.executed,
        fixture.introspected,
        fixture.introspectedObjects,
        fixture.openedTables,
      ];
    }),
  ).toEqual([[], [], [], [], []]);
}
async function copySelection(page: Page, text: string) {
  await native(page, 'edit.copy');
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { __fieldworkTest: { copied: string[] } }).__fieldworkTest.copied.at(
          -1,
        ),
      ),
    )
    .toBe(text);
}
async function selectSql(page: Page, marked: string) {
  const from = marked.indexOf('|'),
    to = marked.lastIndexOf('|') - 1,
    sql = marked.replaceAll('|', '');
  await editorText(page, sql, from);
  for (let index = from; index < to; index++) await page.keyboard.press('Shift+ArrowRight');
  return sql;
}

test.beforeEach(async ({ page }) => {
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('test-workspace')))
    .not.toBeNull();
  await page.evaluate((info) => {
    const profiles = ['alpha', 'beta'].map((id) => ({
      id,
      config: {
        name: id === 'alpha' ? 'Alpha' : 'Beta',
        host: `${id}.test`,
        port: 5432,
        database: `${id}_database`,
        user: 'postgres',
        password: '',
        tls: 'prefer' as const,
        searchPath: 'public',
        ssh: null,
      },
      sourcePath: null,
      sourceId: null,
      warnings: [],
      requiresPassword: false,
    }));
    const beta = structuredClone(info);
    beta.tables[0].columns[0].dataType = 'bigint';
    const workspace: WorkspaceState = {
      version: 1,
      activeProjectId: 'navigation',
      projects: [
        {
          id: 'navigation',
          name: 'SQL navigation',
          profiles,
          schemaCache: Object.fromEntries(
            profiles.map((profile) => [
              profile.id,
              {
                target: JSON.stringify(profile.config),
                schema: profile.id === 'alpha' ? info : beta,
              },
            ]),
          ),
          tabs: [
            {
              id: 'navigation-query',
              name: 'Query 1',
              sql: 'SELECT 1;',
              savedSql: 'SELECT 1;',
              path: null,
              dataSourceId: 'alpha',
            },
          ],
          activeTabId: 'navigation-query',
          history: [],
        },
      ],
    };
    localStorage.setItem('test-workspace', JSON.stringify(workspace));
  }, metadata);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Choose data source', exact: true })).toContainText(
    'Alpha',
  );
  await expect(page.locator('.workspace-body')).not.toHaveAttribute('inert', '');
});

test('Select in Database Explorer reveals a cached column, clears speed search and preserves other expanded paths', async ({
  page,
}) => {
  await sourceRow(page, 'beta').getByRole('button', { name: 'Expand Beta', exact: true }).click();
  await tableRow(page, 'beta', 'customers')
    .getByRole('button', { name: 'Expand public.customers', exact: true })
    .click();
  await page.getByRole('button', { name: 'Database view options', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Show Search Field', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'Filter database objects', exact: true })
    .fill('unrelated missing object');
  const sql = await caret(page, 'SELECT c.i|d FROM public.customers c;');
  await page.keyboard.press('Alt+Shift+b');
  await expect(columnRow(page, 'alpha', 'customers', 'id')).toBeFocused();
  await expect(columnRow(page, 'alpha', 'customers', 'id')).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(columnRow(page, 'beta', 'customers', 'email')).toBeVisible();
  await expect(
    page.getByRole('textbox', { name: 'Filter database objects', exact: true }),
  ).not.toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(columnRow(page, 'alpha', 'customers', 'display_name')).toBeFocused();
  await expect(editor(page)).toHaveText(sql);
  await noDatabaseTraffic(page);
});

test('Select in Database Explorer uses the selected cached source with grouping disabled and the tool window hidden', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Database view options', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Group Schema Objects', exact: true }).click();
  await page.getByRole('button', { name: 'Choose data source', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: /^Beta / }).click();
  await page.getByRole('button', { name: 'Hide Database Explorer', exact: true }).click();
  const sql = await caret(page, 'SELECT c.i|d FROM public.customers c;');
  await page.keyboard.press('Alt+Shift+b');
  await expect(columnRow(page, 'beta', 'customers', 'id')).toBeFocused();
  await expect(columnRow(page, 'alpha', 'customers', 'id')).toHaveCount(0);
  await expect(page.locator('.explorer-folder')).toHaveCount(0);
  await expect(editor(page)).toHaveText(sql);
  await noDatabaseTraffic(page);
});

test('F1 and Control-J show actual column flags and foreign keys, trap focus and restore the SQL caret on Escape', async ({
  page,
}) => {
  const sql = await caret(page, 'SELECT c.i|d FROM public.customers c;');
  for (const key of ['F1', 'Control+j']) {
    await page.keyboard.press(key);
    const dialog = documentation(page);
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByRole('heading', { name: 'public.customers.id', exact: true }),
    ).toBeVisible();
    await expect(dialog.locator('.sql-symbol-properties')).toContainText('integer');
    await expect(dialog.locator('.sql-symbol-properties')).toContainText('NullableNo');
    await expect(dialog.locator('.sql-symbol-properties')).toContainText('Primary keyYes');
    await expect(dialog.getByRole('list', { name: 'Foreign keys', exact: true })).toContainText(
      'public.orders (customer_id) → public.customers (id)',
    );
    await expect(page.locator('.cm-tooltip-autocomplete')).not.toBeVisible();
    await page.keyboard.press('Meta+Enter');
    await page.keyboard.press('Meta+n');
    for (let index = 0; index < 8; index++) {
      await page.keyboard.press(index % 2 ? 'Shift+Tab' : 'Tab');
      expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(
        true,
      );
    }
    await expect(
      page.getByRole('tablist', { name: 'SQL files', exact: true }).getByRole('tab'),
    ).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();
    await expect(editor(page)).toBeFocused();
    await expect(editor(page)).toHaveText(sql);
  }
  await noDatabaseTraffic(page);
});

test('native Quick Documentation and the editor context action show table metadata and navigate to the cached table', async ({
  page,
}) => {
  const sql = await selectSql(page, 'SELECT * FROM |public.customers|;');
  await native(page, 'code.documentation');
  await expect(
    documentation(page).getByRole('table', { name: 'Columns of public.customers', exact: true }),
  ).toContainText('display_name');
  await documentation(page).getByRole('button', { name: 'Close', exact: true }).click();
  await expect(editor(page)).toBeFocused();
  await page
    .locator('.cm-line')
    .first()
    .click({ button: 'right', position: { x: 170, y: 8 } });
  await page
    .getByRole('menu', { name: 'SQL editor actions', exact: true })
    .getByRole('menuitem', { name: 'Quick Documentation', exact: true })
    .click();
  await expect(documentation(page)).toBeVisible();
  await documentation(page).getByRole('button', { name: 'Close', exact: true }).click();
  await expect(editor(page)).toBeFocused();
  await page.keyboard.press('Alt+Shift+b');
  await expect(tableRow(page, 'alpha', 'customers')).toBeFocused();
  await expect(documentation(page)).not.toBeVisible();
  await expect(editor(page)).toHaveText(sql);
  await noDatabaseTraffic(page);
});

test('ambiguous column navigation chooses an actual declaration from the keyboard without executing SQL', async ({
  page,
}) => {
  const sql = await caret(
    page,
    'SELECT i|d FROM public.customers c JOIN public.orders o ON o.customer_id = c.id;',
  );
  await page.keyboard.press('Alt+Shift+b');
  const chooser = page.getByRole('dialog', { name: 'Choose Declaration', exact: true });
  await expect(chooser.getByRole('option')).toHaveCount(2);
  await expect(chooser.getByRole('option').nth(0)).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(chooser.getByRole('option').nth(1)).toBeFocused();
  await expect(chooser.locator('.sql-symbol-documentation')).toContainText('public.orders.id');
  await page.keyboard.press('Enter');
  await expect(chooser).not.toBeVisible();
  await expect(columnRow(page, 'alpha', 'orders', 'id')).toBeFocused();
  await expect(editor(page)).toHaveText(sql);
  await noDatabaseTraffic(page);
});

test('routine overload documentation retains signatures and reveals only the chosen overload', async ({
  page,
}) => {
  const sql = await caret(page, 'SELECT customer_la|bel(id) FROM public.customers;');
  await page.keyboard.press('Control+j');
  const dialog = documentation(page);
  await expect(dialog.getByRole('option')).toHaveCount(2);
  await expect(dialog.getByRole('option').nth(0)).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(dialog.getByLabel('Routine signature', { exact: true })).toHaveText(
    'public.customer_label(key numeric) → numeric',
  );
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(editor(page)).toBeFocused();
  await page.keyboard.press('Alt+Shift+b');
  await expect(
    page
      .getByRole('dialog', { name: 'Choose Declaration', exact: true })
      .getByRole('option')
      .nth(0),
  ).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(
    page.getByRole('treeitem', { name: 'customer_label(key numeric)', exact: true }),
  ).toBeFocused();
  await expect(
    page.getByRole('treeitem', { name: 'customer_label(key bigint)', exact: true }),
  ).toHaveAttribute('aria-selected', 'false');
  await expect(editor(page)).toHaveText(sql);
  await noDatabaseTraffic(page);
});

test('local aliases and projected CTE columns navigate to their SQL declaration ranges and preserve the document', async ({
  page,
}) => {
  let sql = await caret(page, 'SELECT |c.id FROM public.customers AS c;');
  await page.keyboard.press('Meta+b');
  await expect(editor(page)).toBeFocused();
  await expect(page.locator('.statusbar')).toContainText(`Ln 1, Col ${sql.lastIndexOf('c;') + 2}`);
  await copySelection(page, 'c');
  await expect(editor(page)).toHaveText(sql);
  sql = await caret(
    page,
    'WITH named AS (SELECT id::text AS customer_key FROM public.customers) SELECT n.customer_k|ey FROM named n;',
  );
  await page.keyboard.press('F1');
  await expect(documentation(page)).toContainText('text');
  await expect(documentation(page)).toContainText('Defined in this SQL console.');
  await documentation(page).getByRole('button', { name: 'Go to Declaration', exact: true }).click();
  await expect(editor(page)).toBeFocused();
  await expect(page.locator('.statusbar')).toContainText(
    `Ln 1, Col ${sql.indexOf('customer_key') + 'customer_key'.length + 1}`,
  );
  await copySelection(page, 'customer_key');
  await expect(editor(page)).toHaveText(sql);
  await noDatabaseTraffic(page);
});

test('enum documentation shows actual values and type navigation expands its cached Types folder', async ({
  page,
}) => {
  await sourceRow(page, 'alpha').getByRole('button', { name: 'Expand Alpha', exact: true }).click();
  const folder = page
    .locator('.explorer-folder')
    .filter({ has: page.getByRole('button', { name: 'types', exact: true }) });
  await expect(folder).toHaveAttribute('aria-expanded', 'false');
  const sql = await caret(page, "SELECT 'active'::sta|tus;");
  await page.keyboard.press('F1');
  await expect(
    documentation(page).getByRole('list', { name: 'Enum values', exact: true }).locator('li'),
  ).toContainText(['active', 'paused']);
  await documentation(page).getByRole('button', { name: 'Close', exact: true }).click();
  await expect(editor(page)).toBeFocused();
  await page.keyboard.press('Alt+Shift+b');
  await expect(page.getByRole('treeitem', { name: 'status', exact: true })).toBeFocused();
  await expect(folder).toHaveAttribute('aria-expanded', 'true');
  await copySelection(page, '"public"."status"');
  await expect(editor(page)).toHaveText(sql);
  await noDatabaseTraffic(page);
});

test('strings, comments, unknown names, arbitrary selections and non-editor focus never resolve a database object', async ({
  page,
}) => {
  for (const marked of [
    "SELECT 'cust|omers';",
    'SELECT 1; -- cust|omers',
    'SELECT unknown.i|d FROM public.customers;',
    'SELECT miss|ing FROM public.customers;',
    'SELECT * FROM pub|lic.customers;',
    'SELECT pub|lic.customer_label(1);',
  ]) {
    const sql = await caret(page, marked);
    await page.keyboard.press('Meta+b');
    await expect(
      page.getByText('No cached SQL declaration was found at the caret.', { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('dialog')).not.toBeVisible();
    await expect(editor(page)).toHaveText(sql);
  }
  const sql = await selectSql(page, 'SELECT |c.id + c.email| FROM public.customers c;');
  await page.keyboard.press('F1');
  await expect(documentation(page)).not.toBeVisible();
  await expect(editor(page)).toHaveText(sql);
  await caret(page, 'SELECT c.i|d FROM public.customers c;');
  await page.getByRole('button', { name: 'Database view options', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Show Search Field', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'Filter database objects', exact: true })
    .fill('customers');
  await native(page, 'code.documentation');
  await expect(documentation(page)).not.toBeVisible();
  await noDatabaseTraffic(page);
});

test('Quick Documentation remains visible and keyboard-contained at minimum size in both themes', async ({
  page,
}) => {
  await page.setViewportSize({ width: 980, height: 640 });
  for (const theme of ['dark', 'light']) {
    if (theme === 'light')
      await page.getByRole('button', { name: 'Switch to light theme', exact: true }).click();
    const sql = await caret(page, 'SELECT c.em|ail FROM public.customers c;');
    await page.keyboard.press('F1');
    const dialog = documentation(page);
    await expect(dialog).toBeVisible();
    const bounds = await dialog.boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.y).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(980);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(640);
    expect(await dialog.evaluate((element) => getComputedStyle(element).backgroundColor)).toBe(
      await page
        .locator('.titlebar')
        .evaluate((element) => getComputedStyle(element).backgroundColor),
    );
    await expect(
      dialog.getByRole('button', { name: 'Go to Declaration', exact: true }),
    ).toBeVisible();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    await page.keyboard.press('Escape');
    await expect(editor(page)).toBeFocused();
    await expect(editor(page)).toHaveText(sql);
  }
  await noDatabaseTraffic(page);
});

test('quoted dotted object names reveal distinct tables and columns without identity collisions', async ({
  page,
}) => {
  for (const target of [
    { schema: 'a', table: 'b.c' },
    { schema: 'a.b', table: 'c' },
  ]) {
    const sql = await caret(page, `SELECT t.i|d FROM "${target.schema}"."${target.table}" t;`);
    await page.keyboard.press('Alt+Shift+b');
    await expect(columnRow(page, 'alpha', target.table, 'id', target.schema)).toBeFocused();
    await expect(columnRow(page, 'alpha', target.table, 'id', target.schema)).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await copySelection(page, `"${target.schema}"."${target.table}"."id"`);
    await expect(editor(page)).toHaveText(sql);
  }
  await expect(tableRow(page, 'alpha', 'b.c', 'a')).toBeVisible();
  await expect(tableRow(page, 'alpha', 'c', 'a.b')).toBeVisible();
  await noDatabaseTraffic(page);
});

test('Find Action keeps the SQL symbol owner and renamed physical columns document their original identity', async ({
  page,
}) => {
  await native(page, 'file.newQuery');
  await page.getByRole('tab', { name: 'Query 1.sql', exact: true }).click();
  const sql = await caret(
    page,
    'SELECT d.client_k|ey FROM public.customers AS d(client_key, display_name, email);',
  );
  await page.getByRole('button', { name: 'Find Action', exact: true }).click();
  const palette = page.getByRole('dialog', { name: 'Find Action', exact: true });
  await expect(palette).toBeVisible();
  for (const command of ['file.newQuery', 'navigate.nextTab']) await native(page, command);
  await expect(palette).toBeVisible();
  await expect(
    page.getByRole('tablist', { name: 'SQL files', exact: true }).getByRole('tab'),
  ).toHaveCount(2);
  await expect(page.getByRole('tab', { name: 'Query 1.sql', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(editor(page)).toHaveText(sql);
  await page
    .getByRole('textbox', { name: 'Search actions', exact: true })
    .fill('Quick Documentation');
  await editor(page).evaluate((element) => {
    window.getSelection()?.collapse(element.firstChild, 0);
  });
  await page.getByRole('option', { name: /^Quick Documentation/ }).click();
  await expect(
    documentation(page).getByRole('heading', { name: 'public.customers.id', exact: true }),
  ).toBeVisible();
  await expect(documentation(page).locator('.sql-symbol-properties')).toContainText(
    'Referenceclient_key',
  );
  await documentation(page).getByRole('button', { name: 'Close', exact: true }).click();
  await expect(editor(page)).toBeFocused();
  await expect(page.locator('.statusbar')).toContainText(
    `Ln 1, Col ${sql.indexOf('client_key') + 'client_k'.length + 1}`,
  );
  await page.keyboard.press('Alt+Shift+b');
  await expect(columnRow(page, 'alpha', 'customers', 'id')).toBeFocused();
  await expect(editor(page)).toHaveText(sql);
  await caret(page, 'SELECT c.i|d FROM public.customers c;');
  await page.getByRole('button', { name: 'Find Action', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'Search actions', exact: true })
    .fill('Quick Documentation');
  await page.getByRole('option', { name: /^Quick Documentation/ }).evaluate((element) => {
    const original = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback) => {
      window.requestAnimationFrame = original;
      Object.assign(window, { resumeNavigationFrame: () => callback(performance.now()) });
      return -1;
    };
    (element as HTMLButtonElement).click();
  });
  await expect(palette).not.toBeVisible();
  await native(page, 'file.newQuery');
  await expect(
    page.getByRole('tablist', { name: 'SQL files', exact: true }).getByRole('tab'),
  ).toHaveCount(3);
  await expect(editor(page)).toHaveText('SELECT current_database(), current_user;');
  await page.evaluate(() =>
    (window as unknown as { resumeNavigationFrame(): void }).resumeNavigationFrame(),
  );
  await expect(documentation(page)).not.toBeVisible();
  await expect(page.getByRole('tab', { name: 'Query 3.sql', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(editor(page)).toHaveText('SELECT current_database(), current_user;');
  await noDatabaseTraffic(page);
});

test('native SQL navigation commands preserve focused result cells without resolving the remembered editor caret', async ({
  page,
}) => {
  await installGridFixture(page);
  await editorText(page, 'SELECT id, display_name, email FROM public.customers;');
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  const sql = await caret(page, 'SELECT c.i|d FROM public.customers c;');
  await gridCell(page, 0, 1).click();
  const before = await page.evaluate(
    () =>
      (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest.executed
        .length,
  );
  for (const command of [
    'code.documentation',
    'navigate.declaration',
    'navigate.selectInDatabase',
  ]) {
    await native(page, command);
    await expect(page.getByRole('dialog')).not.toBeVisible();
    await expect(gridCell(page, 0, 1)).toBeFocused();
  }
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest.executed
          .length,
    ),
  ).toBe(before);
  await expect(editor(page)).toHaveText(sql);
});
