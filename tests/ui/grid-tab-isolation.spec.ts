import { connect, editorText, expect, test } from './fixture';
import {
  editGridCell,
  gridCell,
  gridMode,
  gridSnapshot,
  installGridFixture,
  menuAction,
  openEditableGrid,
} from './gridSupport';
import type { Page } from '@playwright/test';
import type { QueryResult } from '../../src/shared/types';

const queryTab = (page: Page, name: string) =>
  page
    .getByRole('tablist', { name: 'SQL files', exact: true })
    .getByRole('tab', { name, exact: true });

async function secondQuery(page: Page) {
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await editorText(page, 'SELECT id, display_name, email FROM public.customers ORDER BY id;');
  await menuAction(page, 'run.all');
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
}

test('two query tabs retain separate drafts, filters and selected cells when switching away and back', async ({
  page,
}) => {
  await openEditableGrid(page, true);
  await secondQuery(page);
  await queryTab(page, 'Query 1.sql').click();
  await editGridCell(page, 0, 1, 'display_name', 'First tab draft');
  await page.getByRole('textbox', { name: 'Filter result rows', exact: true }).fill('First');
  await gridCell(page, 0, 1).click();
  await queryTab(page, 'Query 2.sql').click();
  await editGridCell(page, 1, 1, 'display_name', 'Second tab draft');
  await page.getByRole('textbox', { name: 'Filter result rows', exact: true }).fill('Second');
  await gridCell(page, 1, 1).click();
  await queryTab(page, 'Query 1.sql').click();
  await expect(page.getByRole('textbox', { name: 'Filter result rows', exact: true })).toHaveValue(
    'First',
  );
  await expect(gridCell(page, 0, 1)).toHaveText('First tab draft');
  await expect(gridCell(page, 0, 1)).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('1 pending row', { exact: true })).toBeVisible();
  await gridCell(page, 0, 1).focus();
  await menuAction(page, 'edit.copy');
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { __fieldworkTest: { copied: string[] } }).__fieldworkTest.copied.at(
          -1,
        ),
      ),
    )
    .toBe('First tab draft');
  await queryTab(page, 'Query 2.sql').click();
  await expect(page.getByRole('textbox', { name: 'Filter result rows', exact: true })).toHaveValue(
    'Second',
  );
  await expect(gridCell(page, 1, 1)).toHaveText('Second tab draft');
  await expect(gridCell(page, 1, 1)).toHaveAttribute('aria-selected', 'true');
  expect((await gridSnapshot(page)).submits).toEqual([]);
});

test('a delayed page response stays with its original tab without restoring selection onto different database rows', async ({
  page,
}) => {
  await openEditableGrid(page, false, 520);
  await secondQuery(page);
  await queryTab(page, 'Query 1.sql').click();
  await gridCell(page, 0, 1).click();
  await gridMode(page, 'holdPage');
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await queryTab(page, 'Query 2.sql').click();
  await page.evaluate(() =>
    (window as unknown as { __gridTest: { releasePage(): void } }).__gridTest.releasePage(),
  );
  await expect(page.getByRole('button', { name: 'Cancel operation', exact: true })).toHaveCount(0);
  await expect(gridCell(page, 0, 0)).toHaveText('1');
  await queryTab(page, 'Query 1.sql').click();
  await expect(gridCell(page, 0, 0)).toHaveText('501');
  await expect(page.locator('.editable-grid td[aria-selected="true"]')).toHaveCount(0);
  await queryTab(page, 'Query 2.sql').click();
  await expect(gridCell(page, 0, 0)).toHaveText('1');
  expect((await gridSnapshot(page)).executions).toHaveLength(2);
});

test('same-server consoles with different schema contexts keep both live results without reconnecting', async ({
  page,
}) => {
  await installGridFixture(page);
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      schemaSwitches: (string | null)[];
      connectionCount: number;
    };
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.schemaSwitches = [];
    host.connectionCount = 0;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'connect_database') host.connectionCount++;
      if (command === 'set_search_path') {
        host.schemaSwitches.push(args?.searchPath as string | null);
        return args?.searchPath ? [String(args.searchPath).replaceAll('"', '')] : ['public'];
      }
      const result = await invoke(command, args);
      if (command === 'get_schema')
        return { ...(result as object), schemas: ['public', 'reporting'] };
      return result;
    };
  });
  await connect(page);
  await editorText(page, 'SELECT id, display_name, email FROM public.customers;');
  await menuAction(page, 'run.all');
  await secondQuery(page);
  await page.getByRole('button', { name: 'Choose schema', exact: true }).click();
  await page
    .getByRole('menu', { name: 'Schema selector', exact: true })
    .getByRole('menuitemcheckbox', { name: 'reporting', exact: true })
    .click();
  await menuAction(page, 'run.all');
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await queryTab(page, 'Query 1.sql').click();
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await menuAction(page, 'run.all');
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await queryTab(page, 'Query 2.sql').click();
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  expect(
    await page.evaluate(() => (window as unknown as { connectionCount: number }).connectionCount),
  ).toBe(1);
  expect(
    await page.evaluate(() => (window as unknown as { schemaSwitches: unknown[] }).schemaSwitches),
  ).toEqual(['"reporting"', null]);
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      releaseSchema?(): void;
    };
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'set_search_path')
        await new Promise<void>((resolve) => {
          host.releaseSchema = resolve;
        });
      return invoke(command, args);
    };
  });
  await menuAction(page, 'run.all');
  await expect
    .poll(() =>
      page.evaluate(() => !!(window as unknown as { releaseSchema?: unknown }).releaseSchema),
    )
    .toBe(true);
  await queryTab(page, 'Query 1.sql').click();
  await page.evaluate(() => (window as unknown as { releaseSchema(): void }).releaseSchema());
  await expect.poll(async () => (await gridSnapshot(page)).executions).toHaveLength(5);
  await expect(queryTab(page, 'Query 1.sql')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).toContainText(
    'FROM public.customers;',
  );
  expect((await gridSnapshot(page)).executions.at(-1)).toBe(
    'SELECT id, display_name, email FROM public.customers ORDER BY id;',
  );
});

test('customers and orders table tabs preserve independent results and the current cell input when leaving without Enter', async ({
  page,
}) => {
  await installGridFixture(page, true);
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
    };
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      const result = await invoke(command, args);
      if (command !== 'open_table') return result;
      const response = result as QueryResult;
      const table = String(args?.table);
      return {
        ...response,
        statements: response.statements.map((statement) => ({
          ...statement,
          edit: statement.edit ? { ...statement.edit, table } : null,
          rows: statement.rows.map((row, index) => [row[0], `${table} row ${index + 1}`, row[2]]),
        })),
      };
    };
  });
  await connect(page);
  await page.getByRole('button', { name: 'customers', exact: true }).dblclick();
  await expect(gridCell(page, 0, 1)).toHaveText('customers row 1');
  await page.getByRole('button', { name: 'orders', exact: true }).dblclick();
  await expect(gridCell(page, 0, 1)).toHaveText('orders row 1');
  await queryTab(page, 'customers.sql').click();
  await gridCell(page, 0, 1).dblclick();
  await page
    .getByRole('textbox', { name: 'Edit display_name', exact: true })
    .fill('Customers unsent value');
  await queryTab(page, 'orders.sql').click();
  await expect(gridCell(page, 0, 1)).toHaveText('orders row 1');
  await editGridCell(page, 1, 1, 'display_name', 'Orders separate draft');
  await queryTab(page, 'customers.sql').click();
  await expect(gridCell(page, 0, 1)).toHaveText('Customers unsent value');
  await expect(page.getByText('1 pending row', { exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).toContainText(
    '"public"."customers"',
  );
  await queryTab(page, 'orders.sql').click();
  await expect(gridCell(page, 1, 1)).toHaveText('Orders separate draft');
  await expect(page.getByText('1 pending row', { exact: true })).toBeVisible();
  expect((await gridSnapshot(page)).submits).toEqual([]);
});

test('each result restores its own local sorting, page, hidden columns and scroll without reloading SQL', async ({
  page,
}) => {
  await openEditableGrid(page, true, 240);
  await secondQuery(page);
  await queryTab(page, 'Query 1.sql').click();
  await page
    .getByRole('combobox', { name: 'Loaded result page size', exact: true })
    .selectOption('100');
  await page.getByRole('button', { name: 'Sort by id', exact: true }).click();
  await page.getByRole('button', { name: 'Sort by id', exact: true }).click();
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(page.locator('.editable-grid tbody tr').first()).toContainText('140');
  await page.getByRole('button', { name: 'Sort by email', exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Hide Column', exact: true }).click();
  const viewport = page.locator('.result-grid.editable-grid');
  await viewport.evaluate((element) => {
    element.scrollTop = 320;
  });
  await expect.poll(() => viewport.evaluate((element) => element.scrollTop)).toBe(320);
  await queryTab(page, 'Query 2.sql').click();
  await expect(page.getByRole('button', { name: 'Sort by email', exact: true })).toBeVisible();
  await expect(page.locator('.editable-grid tbody tr').first()).toContainText('Ada Lovelace');
  await page
    .getByRole('combobox', { name: 'Loaded result page size', exact: true })
    .selectOption('10');
  await queryTab(page, 'Query 1.sql').click();
  await expect(
    page.getByRole('combobox', { name: 'Loaded result page size', exact: true }),
  ).toHaveValue('100');
  await expect(page.getByRole('columnheader', { name: 'Sort by id', exact: true })).toHaveAttribute(
    'aria-sort',
    'descending',
  );
  await expect(page.getByRole('button', { name: 'Sort by email', exact: true })).toHaveCount(0);
  await expect(page.locator('.editable-grid tbody tr').first()).toContainText('140');
  await expect.poll(() => viewport.evaluate((element) => element.scrollTop)).toBe(320);
  expect((await gridSnapshot(page)).executions).toHaveLength(2);
});

test('rerunning one result starts a fresh view without borrowing its old filter or another tab draft', async ({
  page,
}) => {
  await openEditableGrid(page, true);
  await secondQuery(page);
  await page.getByRole('textbox', { name: 'Filter result rows', exact: true }).fill('Grace');
  await menuAction(page, 'run.all');
  await expect(page.getByRole('textbox', { name: 'Filter result rows', exact: true })).toHaveValue(
    '',
  );
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await queryTab(page, 'Query 1.sql').click();
  await editGridCell(page, 0, 1, 'display_name', 'Original table edit');
  await queryTab(page, 'Query 2.sql').click();
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await expect(page.getByText('1 pending row', { exact: true })).toHaveCount(0);
  await queryTab(page, 'Query 1.sql').click();
  await expect(gridCell(page, 0, 1)).toHaveText('Original table edit');
  await page.getByRole('button', { name: 'Submit changes', exact: true }).click();
  expect((await gridSnapshot(page)).submits.at(-1)).toEqual([
    {
      kind: 'update',
      row: 0,
      values: [{ column: 1, value: { kind: 'value', value: 'Original table edit' } }],
    },
  ]);
  await page.getByRole('button', { name: 'Rollback transaction', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
});

test('automatic execution on another source preserves both live sessions and their result handles', async ({
  page,
}) => {
  await page.evaluate(() => {
    const profiles = ['First database', 'Second database'].map((name, index) => ({
      id: `source-${index}`,
      config: {
        name,
        host: 'localhost',
        port: 5432,
        database: index ? 'other_database' : 'postgres',
        user: 'postgres',
        password: '',
        tls: 'prefer',
      },
      sourceId: null,
      sourcePath: null,
      warnings: [],
      requiresPassword: false,
    }));
    const tabs = profiles.map((profile, index) => ({
      id: `console-${index}`,
      name: `Query ${index + 1}`,
      sql: 'SELECT id, display_name, email FROM public.customers;',
      savedSql: 'SELECT id, display_name, email FROM public.customers;',
      path: null,
      dataSourceId: profile.id,
      schemaName: null,
    }));
    localStorage.setItem(
      'test-workspace',
      JSON.stringify({
        version: 1,
        activeProjectId: 'default',
        projects: [
          { id: 'default', name: 'Default', profiles, tabs, activeTabId: 'console-0', history: [] },
        ],
      }),
    );
  });
  await page.reload();
  await installGridFixture(page);
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toBeEnabled();
  await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).toHaveText(
    'SELECT id, display_name, email FROM public.customers;',
  );
  await menuAction(page, 'run.all');
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  const managedBeforeSwitch = (await gridSnapshot(page)).managed.length;
  await queryTab(page, 'Query 2.sql').click();
  await menuAction(page, 'run.all');
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await queryTab(page, 'Query 1.sql').click();
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await expect(
    page.getByText(
      'This result belongs to a previous connection. Run this query again to edit, sort, or page.',
      { exact: true },
    ),
  ).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add row', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Reload result', exact: true })).toBeEnabled();
  await gridCell(page, 0, 1).click();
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
  expect(
    (await gridSnapshot(page)).managed
      .slice(managedBeforeSwitch)
      .flatMap((item) => [...item.retain, ...item.release]),
  ).not.toContain('result-browse-1');
  await page.getByRole('button', { name: 'Reload result', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Add row', exact: true })).toBeEnabled();
  await queryTab(page, 'Query 2.sql').click();
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await expect(
    page.getByText(
      'This result belongs to a previous connection. Run this query again to edit, sort, or page.',
      { exact: true },
    ),
  ).toHaveCount(0);
  await menuAction(page, 'tools.disconnect');
  await expect(page.getByRole('grid', { name: 'Query result', exact: true })).toHaveCount(0);
});
