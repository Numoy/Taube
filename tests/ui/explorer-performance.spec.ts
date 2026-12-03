import type { Page } from '@playwright/test';
import type { SchemaInfo } from '../../src/shared/types';
import { expect, test } from './fixture';

async function setup(page: Page, count = 5000) {
  await page.evaluate((count) => {
    const profile = {
      id: 'large',
      config: {
        name: 'Large catalog',
        host: 'localhost',
        port: 5432,
        database: 'synthetic',
        user: 'postgres',
        password: '',
        tls: 'prefer',
        searchPath: 'public',
        ssh: null,
      },
      sourcePath: null,
      sourceId: null,
      warnings: [],
      requiresPassword: false,
    };
    const metadata: SchemaInfo = {
      schemas: ['public'],
      searchPath: ['public'],
      routines: [],
      tables: Array.from({ length: count }, (_, index) => ({
        schema: 'public',
        name: `table_${String(index).padStart(5, '0')}`,
        kind: 'table',
        columns: [{ name: 'id', dataType: 'integer', nullable: false, primaryKey: true }],
      })),
    };
    localStorage.setItem(
      'test-workspace',
      JSON.stringify({
        version: 1,
        activeProjectId: 'large',
        projects: [
          {
            id: 'large',
            name: 'Large catalog',
            profiles: [profile],
            schemaCache: {
              large: { target: JSON.stringify({ ...profile.config, name: '' }), schema: metadata },
            },
            tabs: [
              {
                id: 'query',
                name: 'Query 1',
                sql: 'SELECT 1;',
                savedSql: 'SELECT 1;',
                path: null,
                dataSourceId: 'large',
              },
            ],
            activeTabId: 'query',
            history: [],
          },
        ],
      }),
    );
  }, count);
  await page.reload();
  const source = page.getByRole('treeitem', { name: 'Large catalog', exact: true });
  await source.getByRole('button', { name: 'Expand Large catalog' }).click();
  await expect(page.getByRole('treeitem', { name: 'table_00000', exact: true })).toBeVisible();
}

async function traffic(page: Page) {
  return page.evaluate(() => {
    const fixture = (
      window as unknown as {
        __fieldworkTest: { connected: unknown[]; introspected: unknown[]; executed: unknown[] };
      }
    ).__fieldworkTest;
    return [fixture.connected.length, fixture.introspected.length, fixture.executed.length];
  });
}

test('large catalogs render a bounded window and keyboard navigation reaches offscreen tables and columns', async ({
  page,
}) => {
  await setup(page);
  await expect.poll(() => page.getByRole('treeitem').count()).toBeLessThan(80);
  const source = page.getByRole('treeitem', { name: 'Large catalog', exact: true });
  await source.focus();
  await page.keyboard.press('End');
  await expect(page.getByRole('treeitem', { name: 'routines', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  const last = page.getByRole('treeitem', { name: 'table_04999', exact: true });
  await expect(last).toBeFocused();
  await expect(last).toHaveAttribute('aria-posinset', '5000');
  await expect(last).toHaveAttribute('aria-setsize', '5000');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('treeitem', { name: 'id', exact: true })).toBeFocused();
  await page.keyboard.press('Meta+c');
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { __fieldworkTest: { copied: string[] } }).__fieldworkTest.copied.at(
          -1,
        ),
      ),
    )
    .toBe('"public"."table_04999"."id"');
  await expect.poll(() => page.getByRole('treeitem').count()).toBeLessThan(80);
  expect(await traffic(page)).toEqual([0, 0, 0]);
});

test('search finds any cached object and dismissing the search restores its offscreen path', async ({
  page,
}) => {
  await setup(page);
  await page.getByRole('treeitem', { name: 'Large catalog', exact: true }).focus();
  await page.keyboard.press('t');
  const search = page.getByRole('textbox', { name: 'Filter database objects' });
  await search.fill('table_04200');
  const target = page.getByRole('treeitem', { name: 'table_04200', exact: true });
  await target.click();
  await target.press('Escape');
  await expect(search).toHaveCount(0);
  await expect(target).toBeFocused();
  await expect(target).toBeInViewport();
  await expect(target).toHaveAttribute('aria-selected', 'true');
  await expect.poll(() => page.getByRole('treeitem').count()).toBeLessThan(80);
  expect(await traffic(page)).toEqual([0, 0, 0]);
});

test('expanded paths, selected object and scroll survive restarting without database traffic', async ({
  page,
}) => {
  await setup(page);
  await page.getByRole('treeitem', { name: 'Large catalog', exact: true }).focus();
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('treeitem', { name: 'id', exact: true })).toBeFocused();
  await page.reload();
  const selected = page.getByRole('treeitem', { name: 'id', exact: true });
  await expect(selected).toHaveAttribute('aria-selected', 'true');
  await expect(selected).toBeInViewport();
  await expect(page.getByRole('treeitem', { name: 'table_04999', exact: true })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  await expect.poll(() => page.getByRole('treeitem').count()).toBeLessThan(80);
  expect(await traffic(page)).toEqual([0, 0, 0]);
});

test('refreshing an offscreen object keeps its expansion and selection while updating only its columns', async ({
  page,
}) => {
  await setup(page);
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
      command === 'introspect_table'
        ? Promise.resolve({
            schema: 'public',
            name: 'table_04999',
            kind: 'table',
            columns: [{ name: 'refreshed', dataType: 'text', nullable: true, primaryKey: false }],
          })
        : invoke(command, args);
  });
  await page.getByRole('treeitem', { name: 'Large catalog', exact: true }).focus();
  await page.keyboard.press('End');
  await expect(page.getByRole('treeitem', { name: 'routines', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  const target = page.getByRole('treeitem', { name: 'table_04999', exact: true });
  await expect(target).toBeFocused();
  await target.press('ArrowRight');
  await expect(target).toHaveAttribute('aria-expanded', 'true');
  await target.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Refresh Selected Object', exact: true }).click();
  await expect(page.getByRole('treeitem', { name: 'refreshed', exact: true })).toBeVisible();
  await expect(target).toHaveAttribute('aria-selected', 'true');
  await expect(target).toHaveAttribute('aria-expanded', 'true');
  await expect(target).toBeInViewport();
  await expect.poll(() => page.getByRole('treeitem').count()).toBeLessThan(80);
  expect(await traffic(page)).toEqual([0, 0, 0]);
});

test('manual scrolling is flushed before a reload even when its debounced save is pending', async ({
  page,
}) => {
  await setup(page);
  await page.locator('.explorer-tree').evaluate((element) => {
    element.scrollTop = 42000;
  });
  await page.reload();
  await expect
    .poll(() => page.locator('.explorer-tree').evaluate((element) => element.scrollTop))
    .toBe(42000);
  await expect(page.getByRole('treeitem', { name: 'table_01750', exact: true })).toBeInViewport();
  expect(await traffic(page)).toEqual([0, 0, 0]);
});
