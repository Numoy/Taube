import type { Page } from '@playwright/test';
import type { CatalogLoadRequest, SchemaInfo } from '../../src/shared/types';
import { editorText, expect, test } from './fixture';
import { menuAction } from './gridSupport';

type CatalogFixture = {
  requests: CatalogLoadRequest[];
  hold: boolean;
  column: string;
  waiting: number;
  release(): void;
};

async function setupCatalog(page: Page) {
  await page.evaluate(() => {
    const profile = {
      id: 'catalog',
      config: {
        name: 'Incremental catalog',
        host: 'localhost',
        port: 5432,
        database: 'postgres',
        user: 'postgres',
        password: '',
        tls: 'prefer',
      },
      sourcePath: null,
      sourceId: null,
      warnings: [],
      requiresPassword: false,
    };
    const tab = {
      id: 'query',
      name: 'Query 1',
      sql: 'SELECT 1;',
      savedSql: 'SELECT 1;',
      path: null,
      dataSourceId: 'catalog',
    };
    localStorage.setItem(
      'test-workspace',
      JSON.stringify({
        version: 1,
        activeProjectId: 'catalog',
        projects: [
          {
            id: 'catalog',
            name: 'Catalog',
            profiles: [profile],
            tabs: [tab],
            activeTabId: 'query',
            history: [],
          },
        ],
      }),
    );
  });
  await page.reload();
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      __catalog: CatalogFixture;
    };
    const original = host.__TAURI_INTERNALS__.invoke;
    const waiting: (() => void)[] = [];
    host.__catalog = {
      requests: [],
      hold: false,
      column: 'loaded_name',
      waiting: 0,
      release: () => {
        waiting.splice(0).forEach((resolve) => resolve());
        host.__catalog.waiting = 0;
      },
    };
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command !== 'get_schema' && command !== 'introspect_source')
        return original(command, args);
      const request = (args?.request ?? { mode: 'full' }) as CatalogLoadRequest;
      host.__catalog.requests.push(request);
      const full: SchemaInfo = {
        schemas: ['public'],
        searchPath: ['public'],
        routines: [],
        tables: ['customers', 'orders', 'unrelated'].map((name) => ({
          schema: 'public',
          name,
          kind: 'table',
          columns: [
            { name: host.__catalog.column, dataType: 'text', nullable: true, primaryKey: false },
          ],
        })),
      };
      if (request.mode === 'full') return full;
      if (request.mode === 'summary')
        return {
          ...full,
          tables: full.tables.map((table) => ({ ...table, columns: [] })),
          catalog: { complete: false, loadedTables: [], loadedSchemas: [] },
        };
      const response = {
        ...full,
        schemas: [],
        searchPath: [],
        tables: full.tables.filter((table) =>
          request.tables.some(
            (selected) => selected.schema === table.schema && selected.name === table.name,
          ),
        ),
        catalog: {
          complete: false,
          loadedTables: request.tables.map((table) => JSON.stringify([table.schema, table.name])),
          loadedSchemas: request.schemas,
        },
      };
      if (request.tables.length && host.__catalog.hold) {
        host.__catalog.waiting++;
        await new Promise<void>((resolve) => waiting.push(resolve));
      }
      return response;
    };
  });
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Expand Incremental catalog', exact: true }).click();
  await expect(page.getByRole('treeitem', { name: 'customers', exact: true })).toBeVisible();
}

const catalog = (page: Page) =>
  page.evaluate(() => ({
    ...(window as unknown as { __catalog: CatalogFixture }).__catalog,
    release: undefined,
  }));

test('opening a database loads names, expanding one table loads only its columns', async ({
  page,
}) => {
  await setupCatalog(page);
  await expect
    .poll(
      async () =>
        (await catalog(page)).requests.filter((request) => request.mode === 'details').length,
    )
    .toBeGreaterThan(0);
  expect((await catalog(page)).requests.filter((request) => request.mode === 'full')).toHaveLength(
    0,
  );
  expect(
    (await catalog(page)).requests.flatMap((request) =>
      request.mode === 'details' ? request.tables : [],
    ),
  ).toEqual([]);
  await page.evaluate(() => {
    (window as unknown as { __catalog: CatalogFixture }).__catalog.hold = true;
  });
  await page.getByRole('button', { name: 'Expand public.customers', exact: true }).click();
  await expect(page.getByRole('treeitem', { name: 'customers', exact: true })).toHaveAttribute(
    'aria-busy',
    'true',
  );
  await expect(page.getByRole('treeitem', { name: 'loaded_name', exact: true })).toHaveCount(0);
  await expect.poll(async () => (await catalog(page)).waiting).toBe(1);
  await page.evaluate(() =>
    (window as unknown as { __catalog: CatalogFixture }).__catalog.release(),
  );
  await expect(page.getByRole('treeitem', { name: 'loaded_name', exact: true })).toBeVisible();
  expect(
    (await catalog(page)).requests.flatMap((request) =>
      request.mode === 'details' ? request.tables.map((table) => table.name) : [],
    ),
  ).toEqual(['customers']);
});

test('SQL references fetch missing table details and expose the loaded columns in completion', async ({
  page,
}) => {
  await setupCatalog(page);
  await editorText(page, 'SELECT o. FROM public.orders o;', 9);
  await expect
    .poll(async () =>
      (await catalog(page)).requests.flatMap((request) =>
        request.mode === 'details' ? request.tables.map((table) => table.name) : [],
      ),
    )
    .toContain('orders');
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          JSON.parse(
            localStorage.getItem('test-workspace') ?? '{}',
          ).projects?.[0]?.schemaCache?.catalog?.schema?.tables?.find(
            (table: { name: string }) => table.name === 'orders',
          )?.columns?.length,
      ),
    )
    .toBe(1);
  await page.keyboard.press('Control+Space');
  await expect(page.getByRole('option').filter({ hasText: 'loaded_name' }).first()).toBeVisible();
  expect(
    (await catalog(page)).requests.flatMap((request) =>
      request.mode === 'details' ? request.tables.map((table) => table.name) : [],
    ),
  ).not.toContain('unrelated');
});

test('an old column response cannot overwrite details loaded after refreshing the source', async ({
  page,
}) => {
  await setupCatalog(page);
  await page.evaluate(() => {
    (window as unknown as { __catalog: CatalogFixture }).__catalog.hold = true;
  });
  await page.getByRole('button', { name: 'Expand public.customers', exact: true }).click();
  await expect.poll(async () => (await catalog(page)).waiting).toBe(1);
  await page.evaluate(() => {
    const fixture = (window as unknown as { __catalog: CatalogFixture }).__catalog;
    fixture.hold = false;
    fixture.column = 'new_column';
  });
  await page.getByRole('button', { name: 'Refresh schema', exact: true }).click();
  await expect(page.getByRole('treeitem', { name: 'new_column', exact: true })).toBeVisible();
  await page.evaluate(() =>
    (window as unknown as { __catalog: CatalogFixture }).__catalog.release(),
  );
  await expect(page.getByRole('treeitem', { name: 'new_column', exact: true })).toBeVisible();
  await expect(page.getByRole('treeitem', { name: 'loaded_name', exact: true })).toHaveCount(0);
});

test('opening the assistant on a connected partial catalog explicitly loads complete metadata', async ({
  page,
}) => {
  await setupCatalog(page);
  await menuAction(page, 'run.all');
  await expect(page.getByText('Connected to postgres', { exact: true })).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Build query with local AI', exact: true }),
  ).toBeEnabled();
  await page.getByRole('button', { name: 'Build query with local AI', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Build Query with Local AI' })).toBeVisible();
  expect((await catalog(page)).requests.filter((request) => request.mode === 'full')).toHaveLength(
    1,
  );
});

test('a completion request receives columns when pending metadata arrives without another shortcut', async ({
  page,
}) => {
  await setupCatalog(page);
  await page.evaluate(() => {
    (window as unknown as { __catalog: CatalogFixture }).__catalog.hold = true;
  });
  await editorText(page, 'SELECT o. FROM public.orders o;', 9);
  await expect.poll(async () => (await catalog(page)).waiting).toBe(1);
  await page.keyboard.press('Control+Space');
  await page.evaluate(() => {
    const fixture = (window as unknown as { __catalog: CatalogFixture }).__catalog;
    fixture.hold = false;
    fixture.release();
  });
  await expect(page.getByRole('option').filter({ hasText: 'loaded_name' }).first()).toBeVisible();
});

test('Escape cancels completion while catalog details are pending', async ({ page }) => {
  await setupCatalog(page);
  await page.evaluate(() => {
    (window as unknown as { __catalog: CatalogFixture }).__catalog.hold = true;
  });
  await editorText(page, 'SELECT o. FROM public.orders o;', 9);
  await expect.poll(async () => (await catalog(page)).waiting).toBe(1);
  await page.keyboard.press('Control+Space');
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    const fixture = (window as unknown as { __catalog: CatalogFixture }).__catalog;
    fixture.hold = false;
    fixture.release();
  });
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          JSON.parse(
            localStorage.getItem('test-workspace') ?? '{}',
          ).projects?.[0]?.schemaCache?.catalog?.schema?.tables?.find(
            (table: { name: string }) => table.name === 'orders',
          )?.columns?.length,
      ),
    )
    .toBe(1);
  await expect(page.getByRole('option')).toHaveCount(0);
});
