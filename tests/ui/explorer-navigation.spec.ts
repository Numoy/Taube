import type { SchemaInfo, WorkspaceState } from '../../src/shared/types';
import { editorText, expect, test } from './fixture';
import { gridSnapshot, installGridFixture } from './gridSupport';
import type { Page } from '@playwright/test';

const metadata: SchemaInfo = {
  schemas: ['public'],
  searchPath: ['public'],
  routines: [],
  tables: [
    {
      schema: 'public',
      name: 'customers',
      kind: 'table',
      columns: [
        { name: 'id', dataType: 'integer', nullable: false, primaryKey: true },
        { name: 'display_name', dataType: 'text', nullable: true, primaryKey: false },
      ],
    },
  ],
};

async function savedSources(page: Page, cached = true, host?: string) {
  await page.evaluate(
    ({ metadata, cached, host }) => {
      const source = (id: string, name: string, database: string) => ({
        id,
        config: {
          name,
          host: host ?? `${id}.test`,
          port: 5432,
          database,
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
      });
      const profiles = [
        source('alpha', 'Alpha', 'alpha_database'),
        source('beta', 'Beta', 'beta_database'),
      ];
      const schemaCache = cached
        ? Object.fromEntries(
            profiles.map((profile) => [
              profile.id,
              {
                target: JSON.stringify({ ...profile.config, name: '', password: '', ssh: null }),
                schema: metadata,
              },
            ]),
          )
        : {};
      const workspace: WorkspaceState = {
        version: 1,
        activeProjectId: 'explorer',
        projects: [
          {
            id: 'explorer',
            name: 'Explorer parity',
            profiles,
            schemaCache,
            tabs: [
              {
                id: 'query',
                name: 'Query 1',
                sql: 'SELECT 1;',
                savedSql: 'SELECT 1;',
                path: null,
                dataSourceId: 'alpha',
              },
            ],
            activeTabId: 'query',
            history: [],
          },
        ],
      };
      localStorage.setItem('test-workspace', JSON.stringify(workspace));
    },
    { metadata, cached, host },
  );
  await page.reload();
  await expect(
    page.getByRole('treeitem', { name: host ? 'alpha_database' : 'Alpha', exact: true }),
  ).toBeVisible();
  await page.evaluate((metadata) => {
    const internal = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const invoke = internal.invoke;
    const introspected: Record<string, unknown>[] = [];
    const objects: Record<string, unknown>[] = [];
    Object.defineProperty(window, '__explorerTest', { value: { introspected, objects } });
    internal.invoke = (command, args) => {
      if (command === 'introspect_source') {
        introspected.push(args?.config as Record<string, unknown>);
        return Promise.resolve(metadata);
      }
      if (command === 'introspect_table') {
        objects.push(args ?? {});
        return Promise.resolve(
          metadata.tables.find(
            (table) => table.schema === args?.schema && table.name === args?.table,
          ) ?? null,
        );
      }
      return invoke(command, args);
    };
  }, metadata);
}

async function counters(page: Page) {
  return page.evaluate(() => ({
    connected: (window as unknown as { __fieldworkTest: { connected: Record<string, unknown>[] } })
      .__fieldworkTest.connected,
    executed: (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest
      .executed,
    introspected: (
      window as unknown as { __explorerTest: { introspected: Record<string, unknown>[] } }
    ).__explorerTest.introspected,
    objects: (window as unknown as { __explorerTest: { objects: Record<string, unknown>[] } })
      .__explorerTest.objects,
  }));
}

const source = (page: Page, id: string) =>
  page.locator(`.explorer-source[data-key="source:${id}"]`);
const table = (page: Page, id: string) =>
  page.locator(`.explorer-table[data-key="${id}:table:%5B%22public%22%2C%22customers%22%5D"]`);

test('cached disconnected sources expand together and preserve separate hierarchy state without connecting', async ({
  page,
}) => {
  await savedSources(page);
  await source(page, 'alpha').getByRole('button', { name: 'Expand Alpha' }).click();
  await source(page, 'beta').getByRole('button', { name: 'Expand Beta' }).click();
  await expect(table(page, 'alpha')).toBeVisible();
  await expect(table(page, 'beta')).toBeVisible();
  await table(page, 'alpha').getByRole('button', { name: 'Expand public.customers' }).click();
  await expect(
    page.locator(
      '.explorer-column[data-key="alpha:column:%5B%22public%22%2C%22customers%22%2C%22id%22%5D"]',
    ),
  ).toBeVisible();
  await expect(
    page.locator(
      '.explorer-column[data-key="beta:column:%5B%22public%22%2C%22customers%22%2C%22id%22%5D"]',
    ),
  ).toHaveCount(0);
  await source(page, 'alpha').getByRole('button', { name: 'Collapse Alpha' }).click();
  await expect(table(page, 'alpha')).toHaveCount(0);
  await expect(table(page, 'beta')).toBeVisible();
  await source(page, 'alpha').getByRole('button', { name: 'Expand Alpha' }).click();
  await expect(
    page.locator(
      '.explorer-column[data-key="alpha:column:%5B%22public%22%2C%22customers%22%2C%22id%22%5D"]',
    ),
  ).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Data Sources', exact: true })).toHaveCount(0);
  expect(await counters(page)).toEqual({
    connected: [],
    executed: [],
    introspected: [],
    objects: [],
  });
});

test('source double click and keyboard expand the tree while explicit Properties opens configuration', async ({
  page,
}) => {
  await savedSources(page);
  await source(page, 'alpha').getByRole('button', { name: 'Alpha', exact: true }).dblclick();
  await expect(table(page, 'alpha')).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Data Sources', exact: true })).toHaveCount(0);
  await source(page, 'alpha').focus();
  await page.keyboard.press('Enter');
  await expect(table(page, 'alpha')).toHaveCount(0);
  await page.keyboard.press('ArrowRight');
  await expect(table(page, 'alpha')).toBeVisible();
  await source(page, 'alpha').getByRole('button', { name: 'Properties for Alpha' }).click();
  await expect(page.getByRole('dialog', { name: 'Data Sources', exact: true })).toBeVisible();
  expect((await counters(page)).connected).toHaveLength(0);
});

test('offline table SQL scripts and Edit Data retain the clicked source even when the console targets another', async ({
  page,
}) => {
  await savedSources(page);
  await source(page, 'beta').getByRole('button', { name: 'Expand Beta' }).click();
  await table(page, 'beta').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'SQL Scripts', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('menuitem', { name: 'SELECT Statement', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Choose data source' })).toContainText('Beta');
  expect((await counters(page)).executed).toHaveLength(0);
  await table(page, 'beta').dblclick();
  await expect
    .poll(async () => (await counters(page)).connected.at(-1)?.database)
    .toBe('beta_database');
  await expect.poll(async () => (await counters(page)).executed.length).toBe(1);
  await expect(page.getByRole('dialog', { name: 'Data Sources', exact: true })).toHaveCount(0);
});

test('source Refresh introspects the selected source directly and source menus omit standalone Connect', async ({
  page,
}) => {
  await savedSources(page);
  await source(page, 'beta').focus();
  await page.keyboard.press('Shift+F10');
  const menu = page.getByRole('menu', { name: 'Data source actions', exact: true });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Properties', exact: true })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: /^Connect/ })).toHaveCount(0);
  await expect(menu.getByRole('menuitem', { name: 'Deactivate', exact: true })).toHaveCount(0);
  await menu.getByRole('menuitem', { name: 'Refresh', exact: true }).click();
  await expect
    .poll(async () => (await counters(page)).introspected.at(-1)?.database)
    .toBe('beta_database');
  expect((await counters(page)).connected).toHaveLength(0);
  await expect(page.getByRole('dialog', { name: 'Data Sources', exact: true })).toHaveCount(0);
  await source(page, 'beta').getByRole('button', { name: 'Expand Beta' }).click();
  await table(page, 'beta').click({ button: 'right' });
  const objectMenu = page.getByRole('menu', { name: 'Database object actions', exact: true });
  await expect(objectMenu.getByRole('menuitem', { name: 'Properties', exact: true })).toHaveCount(
    0,
  );
  await expect(
    objectMenu.getByRole('menuitem', { name: 'Refresh Selected Object', exact: true }),
  ).toBeVisible();
  await objectMenu.getByRole('menuitem', { name: 'Refresh Selected Object', exact: true }).click();
  await expect.poll(async () => (await counters(page)).objects.length).toBe(1);
  expect((await counters(page)).objects[0]).toMatchObject({
    schema: 'public',
    table: 'customers',
    config: { database: 'beta_database' },
  });
  expect((await counters(page)).introspected).toHaveLength(1);
});

test('uncached source expansion lazily introspects once and subsequent folding reuses metadata', async ({
  page,
}) => {
  await savedSources(page, false);
  await source(page, 'alpha').getByRole('button', { name: 'Expand Alpha' }).click();
  await expect(table(page, 'alpha')).toBeVisible();
  expect((await counters(page)).introspected.map((config) => config.database)).toEqual([
    'alpha_database',
  ]);
  await source(page, 'alpha').getByRole('button', { name: 'Collapse Alpha' }).click();
  await source(page, 'alpha').getByRole('button', { name: 'Expand Alpha' }).click();
  await expect(table(page, 'alpha')).toBeVisible();
  expect((await counters(page)).introspected).toHaveLength(1);
  expect((await counters(page)).connected).toHaveLength(0);
});

test('cached structure remains available after restart with no credentials or database traffic', async ({
  page,
}) => {
  await savedSources(page);
  await source(page, 'beta').getByRole('button', { name: 'Expand Beta' }).click();
  await expect(table(page, 'beta')).toBeVisible();
  await page.reload();
  await expect(source(page, 'beta')).toHaveAttribute('aria-expanded', 'true');
  await expect(table(page, 'beta')).toBeVisible();
  const traffic = await page.evaluate(() => {
    const fixture = (
      window as unknown as {
        __fieldworkTest: { connected: unknown[]; introspected: unknown[]; executed: unknown[] };
      }
    ).__fieldworkTest;
    return {
      connected: fixture.connected.length,
      introspected: fixture.introspected.length,
      executed: fixture.executed.length,
    };
  });
  expect(traffic).toEqual({ connected: 0, introspected: 0, executed: 0 });
  await expect(page.getByRole('dialog', { name: 'Data Sources', exact: true })).toHaveCount(0);
});

test('cold navigation requests only a database password and cancel preserves folded source state without executing', async ({
  page,
}) => {
  await savedSources(page, false);
  await page.evaluate(() => {
    const internal = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const invoke = internal.invoke;
    internal.invoke = (command, args) =>
      command === 'introspect_source'
        ? Promise.reject({ message: 'password authentication failed', code: '28P01' })
        : invoke(command, args);
  });
  await source(page, 'beta').getByRole('button', { name: 'Expand Beta' }).click();
  const password = page.getByRole('dialog', { name: 'Password for Beta', exact: true });
  await expect(password).toBeVisible();
  await expect(password.getByRole('textbox', { name: 'Host' })).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: 'Data Sources', exact: true })).toHaveCount(0);
  await password.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(password).toHaveCount(0);
  await expect(source(page, 'beta')).toHaveAttribute('aria-expanded', 'true');
  expect((await counters(page)).executed).toHaveLength(0);
  expect((await counters(page)).connected).toHaveLength(0);
});

test('navigation password retry resumes source introspection and reuses the typed password for Edit Data', async ({
  page,
}) => {
  await savedSources(page, false);
  await page.evaluate((metadata) => {
    const internal = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const invoke = internal.invoke;
    internal.invoke = (command, args) => {
      if (
        command === 'introspect_source' &&
        (args?.config as { password: string }).password !== 'synthetic-password'
      )
        return Promise.reject({ message: 'password authentication failed', code: '28P01' });
      if (command === 'introspect_source') return Promise.resolve(metadata);
      return invoke(command, args);
    };
  }, metadata);
  await source(page, 'beta').getByRole('button', { name: 'Expand Beta' }).click();
  const password = page.getByRole('dialog', { name: 'Password for Beta', exact: true });
  await password.getByLabel('Database password', { exact: true }).fill('synthetic-password');
  await password.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(password).toHaveCount(0);
  await expect(table(page, 'beta')).toBeVisible();
  await table(page, 'beta').dblclick();
  await expect
    .poll(async () => (await counters(page)).connected.at(-1)?.password)
    .toBe('synthetic-password');
  await expect.poll(async () => (await counters(page)).executed.length).toBe(1);
  await expect(page.getByRole('dialog', { name: 'Data Sources', exact: true })).toHaveCount(0);
});

test('introspecting another source leaves the active source transaction open and does not reconnect it', async ({
  page,
}) => {
  await savedSources(page, false);
  await installGridFixture(page);
  await editorText(page, 'BEGIN;');
  await page.getByRole('button', { name: 'Run query', exact: false }).click();
  await expect(
    page.locator('.transaction-session-bar').getByText('Transaction open', { exact: true }),
  ).toBeVisible();
  const before = await counters(page);
  await source(page, 'beta').getByRole('button', { name: 'Expand Beta' }).click();
  await expect(table(page, 'beta')).toBeVisible();
  const after = await counters(page);
  expect(after.connected).toEqual(before.connected);
  expect(after.introspected.map((config) => config.database)).toEqual(['beta_database']);
  expect((await gridSnapshot(page)).executions).toEqual(['BEGIN;']);
  await expect(
    page.locator('.transaction-session-bar').getByText('Transaction open', { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Roll Back', exact: true })).toBeEnabled();
});

test('a failed source refresh retains cached tables and reports the source error without opening configuration', async ({
  page,
}) => {
  await savedSources(page);
  await source(page, 'beta').getByRole('button', { name: 'Expand Beta' }).click();
  await expect(table(page, 'beta')).toBeVisible();
  await page.evaluate(() => {
    const internal = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const invoke = internal.invoke;
    internal.invoke = (command, args) =>
      command === 'introspect_source'
        ? Promise.reject({ message: 'Synthetic database is unavailable', code: '08006' })
        : invoke(command, args);
  });
  await source(page, 'beta').click({ button: 'right' });
  await page
    .getByRole('menu', { name: 'Data source actions', exact: true })
    .getByRole('menuitem', { name: 'Refresh', exact: true })
    .click();
  await expect(page.locator('.explorer-source-error')).toContainText(
    'Synthetic database is unavailable',
  );
  await expect(table(page, 'beta')).toBeVisible();
  await expect(source(page, 'beta')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('dialog', { name: 'Data Sources', exact: true })).toHaveCount(0);
  expect((await counters(page)).executed).toHaveLength(0);
});

test('sources on one server appear as databases of one entry that folds them together', async ({
  page,
}) => {
  await savedSources(page, true, 'shared.test');
  const server = page.getByRole('treeitem', { name: 'shared.test', exact: true });
  await expect(server).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('treeitem', { name: 'Alpha', exact: true })).toHaveCount(0);
  await source(page, 'beta').getByRole('button', { name: 'Expand beta_database' }).click();
  await expect(page.locator('.explorer-table')).toHaveCount(1);
  await expect(page.locator('.explorer-database')).toHaveCount(0);
  await server.getByRole('button', { name: 'Collapse shared.test' }).click();
  await expect(page.locator('.explorer-source')).toHaveCount(0);
  await page.getByRole('button', { name: 'Database view options', exact: true }).click();
  await page
    .getByRole('menuitemcheckbox', { name: 'Group Data Sources by Server', exact: true })
    .click();
  await expect(page.getByRole('treeitem', { name: 'Alpha', exact: true })).toBeVisible();
  await expect(server).toHaveCount(0);
  expect((await counters(page)).connected).toHaveLength(0);
});

test('source Duplicate preserves its cached tree and leaves the current console attachment untouched', async ({
  page,
}) => {
  await savedSources(page);
  await source(page, 'beta').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Copy/Paste', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('menuitem', { name: 'Duplicate', exact: true }).click();
  const duplicate = page.getByRole('treeitem', { name: 'Beta copy', exact: true });
  await expect(duplicate).toBeVisible();
  await duplicate.getByRole('button', { name: 'Expand Beta copy' }).click();
  await expect(page.locator('.explorer-table')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'customers', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Choose data source' })).toContainText('Alpha');
  expect((await counters(page)).connected).toHaveLength(0);
  expect((await counters(page)).introspected).toHaveLength(0);
});

test('Refresh Selected Object updates the connected source tree without masking its new columns or replacing unrelated tables', async ({
  page,
}) => {
  await savedSources(page);
  await page.getByRole('button', { name: 'Run query', exact: false }).click();
  await expect.poll(async () => (await counters(page)).connected.length).toBe(1);
  await source(page, 'alpha').getByRole('button', { name: 'Expand Alpha' }).click();
  await table(page, 'alpha').getByRole('button', { name: 'Expand public.customers' }).click();
  await page.evaluate((metadata) => {
    const internal = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const invoke = internal.invoke;
    internal.invoke = (command, args) =>
      command === 'introspect_table'
        ? Promise.resolve({
            ...metadata.tables[0],
            columns: [
              ...metadata.tables[0].columns,
              { name: 'new_column', dataType: 'bigint', nullable: true, primaryKey: false },
            ],
          })
        : invoke(command, args);
  }, metadata);
  await table(page, 'alpha').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Refresh Selected Object', exact: true }).click();
  await expect(page.getByRole('button', { name: 'new_column: bigint', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'orders', exact: true })).toBeVisible();
  expect((await counters(page)).connected).toHaveLength(1);
});

test('unavailable table server reports its real error without opening configuration or dropping cached structure', async ({
  page,
}) => {
  await savedSources(page);
  await page.evaluate(() => {
    const internal = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const invoke = internal.invoke;
    internal.invoke = (command, args) =>
      command === 'connect_database'
        ? Promise.reject({
            message: 'Owned database server is unavailable.',
            code: 'CONNECT_FAILED',
          })
        : invoke(command, args);
  });
  await source(page, 'alpha').getByRole('button', { name: 'Expand Alpha' }).click();
  await table(page, 'alpha').dblclick();
  await expect(page.locator('.query-error')).toContainText('Owned database server is unavailable.');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(table(page, 'alpha')).toBeVisible();
  expect((await counters(page)).executed).toHaveLength(0);
});

test('cached table completion works while disconnected without asking to connect', async ({
  page,
}) => {
  await savedSources(page);
  await editorText(page, 'SELECT * FROM cust');
  await page.getByRole('button', { name: 'Autocomplete', exact: true }).click();
  await expect(page.locator('.cm-tooltip-autocomplete')).toContainText('customers');
  await expect(page.locator('.editor-hint')).toHaveCount(0);
  expect((await counters(page)).connected).toHaveLength(0);
  expect((await counters(page)).introspected).toHaveLength(0);
});
