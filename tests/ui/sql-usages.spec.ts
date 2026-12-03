import type { Page } from '@playwright/test';
import type { ObjectDefinitionTarget, SchemaInfo, WorkspaceState } from '../../src/shared/types';
import { editorText, expect, test } from './fixture';
const schema: SchemaInfo = {
  schemas: ['public'],
  searchPath: ['public'],
  tables: [
    {
      schema: 'public',
      name: 'customers',
      kind: 'table',
      columns: [
        { name: 'id', dataType: 'integer', primaryKey: true, nullable: false },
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
      ],
    },
  ],
  routines: [
    { schema: 'public', name: 'customer_label', arguments: 'key integer', returnType: 'text' },
  ],
  types: [{ schema: 'public', name: 'status', kind: 'enum', values: ['active'] }],
};
const originalSql = 'SELECT c.id FROM public.customers c;';
const editor = (page: Page) => page.getByRole('textbox', { name: 'SQL editor', exact: true });
const usages = (page: Page) => page.getByRole('dialog', { name: 'Find Usages', exact: true });
async function caret(page: Page, marked: string) {
  await editorText(page, marked.replace('|', ''), marked.indexOf('|'));
}
async function native(page: Page, id: string) {
  await page.evaluate(
    (command) =>
      (
        window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
      ).__fieldworkTest.emitMenuAction(command),
    id,
  );
}
async function requests(page: Page, kind?: string) {
  return page.evaluate(
    (filter) =>
      (
        window as unknown as {
          definitionRequests: { command: string; target: ObjectDefinitionTarget; source: string }[];
        }
      ).definitionRequests.filter((request) => !filter || request.command === filter),
    kind,
  );
}
async function noSqlExecution(page: Page) {
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest.executed,
    ),
  ).toEqual([]);
}
async function copied(page: Page, text: string) {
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
test.beforeEach(async ({ page }) => {
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('test-workspace')))
    .not.toBeNull();
  await page.evaluate(
    ({ metadata, query }) => {
      const profiles = ['alpha', 'beta'].map((id) => ({
        id,
        config: {
          name: id === 'alpha' ? 'Alpha' : 'Beta',
          host: 'localhost',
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
      const queries = [
        query,
        'SELECT id FROM public.customers WHERE id > 0;',
        'SELECT id FROM public.customers;',
      ];
      const workspace: WorkspaceState = {
        version: 1,
        activeProjectId: 'usages',
        projects: [
          {
            id: 'usages',
            name: 'Usage verification',
            profiles,
            schemaCache: Object.fromEntries(
              profiles.map((profile) => [
                profile.id,
                { target: JSON.stringify(profile.config), schema: metadata },
              ]),
            ),
            tabs: queries.map((sql, at) => ({
              id: `query-${at + 1}`,
              name: `Query ${at + 1}`,
              sql,
              savedSql: sql,
              path: null,
              dataSourceId: at === 2 ? 'beta' : 'alpha',
            })),
            activeTabId: 'query-1',
            history: [],
          },
        ],
      };
      localStorage.setItem('test-workspace', JSON.stringify(workspace));
    },
    { metadata: schema, query: originalSql },
  );
  await page.reload();
  await expect(page.getByRole('tab', { name: 'Query 1.sql', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      definitionRequests: { command: string; target: ObjectDefinitionTarget; source: string }[];
      failDefinition: boolean;
      failUsages: boolean;
      holdDefinition: boolean;
      resumeDefinition(): void;
      holdUsages: boolean;
      resumeUsages(): void;
    };
    host.definitionRequests = [];
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (!['get_object_definition', 'get_object_usages'].includes(command))
        return invoke(command, args);
      const target = args!.target as ObjectDefinitionTarget;
      host.definitionRequests.push({
        command,
        target: structuredClone(target),
        source: (args!.config as { name: string }).name,
      });
      if (command === 'get_object_usages') {
        if (host.holdUsages)
          await new Promise<void>((resolve) => {
            host.resumeUsages = resolve;
          });
        if (host.failUsages)
          throw {
            code: '42501',
            message: 'Catalog access denied',
            detail: 'Dependency access is unavailable.',
          };
        return {
          target,
          entries: [
            {
              target: { kind: 'table', schema: 'public', name: 'customer_report' },
              label: 'public.customer_report',
              kind: 'view',
              description: 'View depends on public.customers.id',
            },
          ],
          warnings: ['Dynamic SQL references are outside the catalog dependency scope.'],
        };
      }
      if (host.holdDefinition)
        await new Promise<void>((resolve) => {
          host.resumeDefinition = resolve;
        });
      if (host.failDefinition)
        throw {
          code: '42P01',
          message: 'Object was removed',
          detail: 'No matching catalog object remains.',
        };
      const name = target.kind === 'column' ? target.table! : target.name;
      const sql =
        target.kind === 'routine'
          ? `CREATE FUNCTION "${target.schema}"."${name}"(key integer) RETURNS text LANGUAGE sql AS $$ SELECT key::text $$;`
          : target.kind === 'type'
            ? `CREATE TYPE "${target.schema}"."${name}" AS ENUM ('active');`
            : name === 'customer_report'
              ? 'CREATE VIEW "public"."customer_report" AS SELECT id FROM public.customers;'
              : `CREATE TABLE "${target.schema}"."${name}" (\n  "id" integer NOT NULL,\n  "email" text\n);`;
      const from =
        target.kind === 'column'
          ? sql.indexOf(`"${target.name}"`, sql.indexOf('('))
          : sql.indexOf(`"${name}"`);
      const range = {
        from,
        to: from + `"${target.kind === 'column' ? target.name : name}"`.length,
      };
      const tableTarget = { kind: 'table', schema: target.schema, name };
      const declarations =
        target.kind === 'table' || target.kind === 'column'
          ? [
              {
                target: tableTarget,
                from: sql.indexOf(`"${name}"`),
                to: sql.indexOf(`"${name}"`) + name.length + 2,
              },
              ...['id', 'email']
                .filter((column) => sql.includes(`"${column}"`))
                .map((column) => ({
                  target: { kind: 'column', schema: target.schema, table: name, name: column },
                  from: sql.indexOf(`"${column}"`, sql.indexOf('(')),
                  to: sql.indexOf(`"${column}"`, sql.indexOf('(')) + column.length + 2,
                })),
            ]
          : [{ target, ...range }];
      return {
        target,
        title: `${target.schema}.${name} DDL`,
        sql,
        range,
        declarations,
        origin: name === 'customer_report' || target.kind === 'routine' ? 'server' : 'catalog',
        warnings: ['Definition fixture from the requested catalog identity.'],
      };
    };
  });
});

test('Go to Declaration opens exact read-only DDL and Back and Forward restore the SQL owner and selection', async ({
  page,
}) => {
  await caret(page, 'SELECT c.i|d FROM public.customers c;');
  await page.keyboard.press('Meta+b');
  await expect(
    page.getByRole('tab', { name: 'public.customers DDL.sql', exact: true }),
  ).toHaveAttribute('aria-selected', 'true');
  await expect(editor(page)).toHaveAttribute('aria-readonly', 'true');
  await expect(editor(page)).toContainText('CREATE TABLE "public"."customers"');
  await expect(editor(page)).toBeFocused();
  await copied(page, '"id"');
  await expect(page.locator('.statusbar')).toContainText('Ln 2, Col 7');
  const ddl = await editor(page).textContent();
  await page.keyboard.insertText('DROP TABLE customers;');
  await native(page, 'run.query');
  for (const command of [
    'edit.cut',
    'edit.paste',
    'edit.undo',
    'edit.redo',
    'code.format',
    'code.toggleComment',
  ])
    await native(page, command);
  await expect(editor(page)).toHaveText(ddl!);
  await expect(page.getByRole('button', { name: /^Run (query|selection)$/ })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Navigate back', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Navigate forward', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Navigate back', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Query 1.sql', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(editor(page)).toHaveAttribute('aria-readonly', 'false');
  await expect(editor(page)).toHaveText(originalSql);
  await page.keyboard.press('Meta+]');
  await expect(editor(page)).toHaveAttribute('aria-readonly', 'true');
  await expect(editor(page)).toBeFocused();
  await copied(page, '"id"');
  await page.getByRole('tab', { name: 'Query 2.sql', exact: true }).click();
  await expect(editor(page)).toBeFocused();
  await copied(page, 'SELECT id FROM public.customers WHERE id > 0;\n');
  for (let at = 0; at < 7; at++) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
  await copied(page, 'id');
  await page.getByRole('tab', { name: 'public.customers DDL.sql', exact: true }).click();
  await expect(editor(page)).toBeFocused();
  await copied(page, '"id"');
  await page.getByRole('tab', { name: 'Query 2.sql', exact: true }).click();
  await expect(editor(page)).toBeFocused();
  await copied(page, 'id');
  await expect(editor(page)).toHaveText('SELECT id FROM public.customers WHERE id > 0;');
  expect(await requests(page, 'get_object_definition')).toEqual([
    {
      command: 'get_object_definition',
      target: { kind: 'column', schema: 'public', table: 'customers', name: 'id' },
      source: 'Alpha',
    },
  ]);
  await noSqlExecution(page);
});

test('Quick Documentation Go to Declaration retrieves its exact catalog target while Select in Explorer stays cache-only', async ({
  page,
}) => {
  await caret(page, 'SELECT * FROM public.cust|omers;');
  await page.keyboard.press('F1');
  await page
    .getByRole('dialog', { name: 'Quick Documentation', exact: true })
    .getByRole('button', { name: 'Go to Declaration', exact: true })
    .click();
  await expect(editor(page)).toHaveAttribute('aria-readonly', 'true');
  expect((await requests(page))[0].target).toEqual({
    kind: 'table',
    schema: 'public',
    name: 'customers',
  });
  await native(page, 'navigate.back');
  await expect(editor(page)).toHaveAttribute('aria-readonly', 'false');
  await expect(editor(page)).toBeFocused();
  await page.keyboard.press('Alt+Shift+b');
  await expect(page.getByRole('treeitem', { name: 'customers', exact: true })).toBeFocused();
  expect(await requests(page)).toHaveLength(1);
  await noSqlExecution(page);
});

test('Select in Explorer reveals the database tool when AI chat fills a narrow window', async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 650 });
  await caret(page, 'SELECT * FROM public.cust|omers;');
  await expect(page.getByRole('region', { name: 'AI chat', exact: true })).toBeVisible();
  await page.keyboard.press('Alt+Shift+b');
  await expect(page.getByRole('treeitem', { name: 'customers', exact: true })).toBeFocused();
  await expect(page.getByRole('button', { name: 'Explorer', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.getByRole('region', { name: 'AI chat', exact: true })).toBeHidden();
  await noSqlExecution(page);
});

test('Find Usages from a DDL declaration lists source-bound project references and navigates exact ranges with the keyboard', async ({
  page,
}) => {
  await caret(page, 'SELECT c.i|d FROM public.customers c;');
  await page.keyboard.press('Meta+b');
  await expect(editor(page)).toHaveAttribute('aria-readonly', 'true');
  await expect(editor(page)).toBeFocused();
  await expect(page.locator('.statusbar')).toContainText('Ln 2, Col 7');
  await page.keyboard.press('Meta+b');
  const dialog = usages(page);
  await expect(
    dialog.getByRole('listbox', { name: 'SQL usages', exact: true }).getByRole('option'),
  ).toHaveCount(3);
  await expect(dialog).toContainText('3 usages');
  await expect(dialog).not.toContainText('Query 3.sql');
  const first = dialog
    .getByRole('listbox', { name: 'SQL usages', exact: true })
    .getByRole('option')
    .first();
  await expect(first).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(dialog).not.toBeVisible();
  await expect(page.getByRole('tab', { name: 'Query 2.sql', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(editor(page)).toBeFocused();
  await copied(page, 'id');
  await noSqlExecution(page);
});

test('local alias Find Usages excludes shadowed aliases and declarations and never reads a database catalog', async ({
  page,
}) => {
  await caret(
    page,
    'SELECT |c.id, (SELECT c.id FROM public.orders c) FROM public.customers c WHERE c.id > 0;',
  );
  await page.keyboard.press('Alt+F7');
  const dialog = usages(page);
  await expect(
    dialog.getByRole('listbox', { name: 'SQL usages', exact: true }).getByRole('option'),
  ).toHaveCount(2);
  await expect(
    dialog.getByRole('region', { name: 'Database dependencies', exact: true }),
  ).toHaveCount(0);
  expect(await requests(page)).toEqual([]);
  for (let at = 0; at < 8; at++) {
    await page.keyboard.press(at % 2 ? 'Shift+Tab' : 'Tab');
    expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(editor(page)).toBeFocused();
  await noSqlExecution(page);
});

test('catalog dependencies retain real object identities and open actual view DDL', async ({
  page,
}) => {
  await caret(page, 'SELECT c.i|d FROM public.customers c;');
  await native(page, 'navigate.findUsages');
  const catalog = usages(page).getByRole('listbox', { name: 'Catalog usages', exact: true });
  await expect(catalog.getByRole('option')).toContainText('public.customer_report');
  await expect(usages(page)).toContainText(
    'Dynamic SQL references are outside the catalog dependency scope.',
  );
  await catalog.getByRole('option').click();
  await expect(editor(page)).toHaveText(
    'CREATE VIEW "public"."customer_report" AS SELECT id FROM public.customers;',
  );
  expect((await requests(page, 'get_object_definition'))[0].target).toEqual({
    kind: 'table',
    schema: 'public',
    name: 'customer_report',
  });
  await noSqlExecution(page);
});

test('catalog access failure keeps local usages and empty scope explains its limits without inventing references', async ({
  page,
}) => {
  await page.evaluate(() => {
    (window as unknown as { failUsages: boolean }).failUsages = true;
  });
  await caret(page, 'SELECT c.i|d FROM public.customers c;');
  await page.keyboard.press('Alt+F7');
  await expect(usages(page).getByRole('alert')).toContainText('Catalog access denied');
  await expect(
    usages(page).getByRole('listbox', { name: 'SQL usages', exact: true }).getByRole('option'),
  ).toHaveCount(3);
  await usages(page).getByRole('button', { name: 'Close', exact: true }).click();
  await expect(editor(page)).toBeFocused();
  await caret(page, 'SELECT 1 AS unused_k|ey;');
  await page.keyboard.press('Alt+F7');
  await expect(usages(page)).toContainText('No usages found in the searched SQL documents.');
  await expect(usages(page).locator('.find-usages-summary')).toBeFocused();
  await expect(usages(page)).toContainText(
    'Current project SQL documents with the same data source.',
  );
  await noSqlExecution(page);
});

test('a delayed definition cannot replace a SQL owner that changed while its catalog read was pending', async ({
  page,
}) => {
  await page.evaluate(() => {
    (window as unknown as { holdDefinition: boolean }).holdDefinition = true;
  });
  await caret(page, 'SELECT c.i|d FROM public.customers c;');
  await page.keyboard.press('Meta+b');
  await expect.poll(async () => (await requests(page, 'get_object_definition')).length).toBe(1);
  await page.getByRole('tab', { name: 'Query 2.sql', exact: true }).click();
  await page.evaluate(() => (window as unknown as { resumeDefinition(): void }).resumeDefinition());
  await expect(page.getByRole('tab', { name: 'Query 2.sql', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(editor(page)).toHaveText('SELECT id FROM public.customers WHERE id > 0;');
  await expect(
    page.getByRole('tab', { name: 'public.customers DDL.sql', exact: true }),
  ).toHaveCount(0);
  await noSqlExecution(page);
});

test('closing Find Usages invalidates a delayed catalog response without reopening its modal', async ({
  page,
}) => {
  await page.evaluate(() => {
    (window as unknown as { holdUsages: boolean }).holdUsages = true;
  });
  await caret(page, 'SELECT c.i|d FROM public.customers c;');
  await page.keyboard.press('Alt+F7');
  await expect(usages(page).getByRole('status')).toHaveText('Loading database dependencies…');
  await expect(
    usages(page).getByRole('listbox', { name: 'SQL usages', exact: true }).getByRole('option'),
  ).toHaveCount(3);
  await page.keyboard.press('Escape');
  await expect(editor(page)).toBeFocused();
  await page.evaluate(() => (window as unknown as { resumeUsages(): void }).resumeUsages());
  await expect(usages(page)).not.toBeVisible();
  await expect(editor(page)).toHaveText(originalSql);
  await noSqlExecution(page);
});

test('new documentation or local usage intent invalidates an older definition response on the same SQL owner', async ({
  page,
}) => {
  await page.evaluate(() => {
    (window as unknown as { holdDefinition: boolean }).holdDefinition = true;
  });
  await caret(page, 'SELECT c.i|d FROM public.customers c;');
  await page.keyboard.press('Meta+b');
  await expect.poll(async () => (await requests(page, 'get_object_definition')).length).toBe(1);
  await page.keyboard.press('F1');
  const documentation = page.getByRole('dialog', { name: 'Quick Documentation', exact: true });
  await expect(documentation).toBeVisible();
  await page.evaluate(() => (window as unknown as { resumeDefinition(): void }).resumeDefinition());
  await expect(documentation).toBeVisible();
  await expect(
    page.getByRole('tab', { name: 'public.customers DDL.sql', exact: true }),
  ).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(editor(page)).toBeFocused();
  await caret(page, 'SELECT c.i|d FROM public.customers c;');
  await page.keyboard.press('Meta+b');
  await expect.poll(async () => (await requests(page, 'get_object_definition')).length).toBe(2);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Alt+F7');
  await expect(usages(page)).toBeVisible();
  await expect(
    usages(page).getByRole('listbox', { name: 'SQL usages', exact: true }).getByRole('option'),
  ).toHaveCount(1);
  await page.evaluate(() => (window as unknown as { resumeDefinition(): void }).resumeDefinition());
  await expect(usages(page)).toBeVisible();
  await expect(
    page.getByRole('tab', { name: 'public.customers DDL.sql', exact: true }),
  ).toHaveCount(0);
  expect(await requests(page, 'get_object_usages')).toHaveLength(0);
  await page.keyboard.press('Escape');
  await expect(editor(page)).toBeFocused();
  await expect(editor(page)).toHaveText(originalSql);
  await noSqlExecution(page);
});
