import { editorText, expect, test } from './fixture';
import {
  editGridCell,
  gridCell,
  gridSnapshot,
  installGridFixture,
  menuAction,
  openEditableGrid,
  pinResult,
  resultTabs,
} from './gridSupport';
import type { ConnectionConfig, ImportedSource, WorkspaceState } from '../../src/shared/types';

test('an older live pinned result sorts and pages on its own handle and commits the original database row', async ({
  page,
}) => {
  await openEditableGrid(page, false, 1203);
  await pinResult(page, 0);
  await menuAction(page, 'run.all');
  await expect(resultTabs(page)).toHaveCount(2);
  await resultTabs(page).first().click();
  await page.getByRole('button', { name: 'Sort by id', exact: true }).click();
  await expect(page.locator('.editable-grid th[aria-sort="ascending"]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Sort by id', exact: true }).click();
  await expect(gridCell(page, 0, 0)).toHaveText('1203');
  await page.getByLabel('Result page size', { exact: true }).selectOption('10');
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(gridCell(page, 0, 0)).toHaveText('1193');
  await editGridCell(page, 0, 1, 'display_name', 'Pinned row 1193');
  await page.getByRole('button', { name: 'Commit transaction', exact: true }).click();
  await expect(gridCell(page, 0, 0)).toHaveText('1193');
  await expect(gridCell(page, 0, 1)).toHaveText('Pinned row 1193');
  await expect(resultTabs(page).first()).toHaveAttribute('aria-selected', 'true');
  await resultTabs(page).nth(1).click();
  await expect(gridCell(page, 0, 0)).toHaveText('1');
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  const snapshot = await gridSnapshot(page);
  expect(snapshot.committed[1192][1]).toBe('Pinned row 1193');
  expect(snapshot.pages.every((request) => request.token === 'browse-1')).toBe(true);
  expect(snapshot.refreshed).toEqual(
    expect.arrayContaining(['result-browse-1', 'result-browse-2']),
  );
  expect(snapshot.executions).toHaveLength(2);
});

test('multiple nonpaged pinned results retain original queries through Commit and SQL transaction boundaries', async ({
  page,
}) => {
  await openEditableGrid(page, true);
  await pinResult(page, 0);
  await editorText(page, 'SELECT id, display_name, email FROM public.customers WHERE id = 2;');
  await menuAction(page, 'run.all');
  await expect(gridCell(page, 0, 0)).toHaveText('2');
  await pinResult(page, 1);
  await editorText(page, 'SELECT id, display_name, email FROM public.customers WHERE id = 1;');
  await menuAction(page, 'run.all');
  await expect(resultTabs(page)).toHaveCount(3);
  await resultTabs(page).first().click();
  await editGridCell(page, 0, 1, 'display_name', 'First pinned committed');
  await resultTabs(page).nth(1).click();
  await editGridCell(page, 0, 1, 'display_name', 'Second pinned committed');
  await page.getByRole('button', { name: 'Commit transaction', exact: true }).click();
  await expect(gridCell(page, 0, 0)).toHaveText('2');
  await expect(gridCell(page, 0, 1)).toHaveText('Second pinned committed');
  await resultTabs(page).nth(2).click();
  await expect(gridCell(page, 0, 0)).toHaveText('1');
  await expect(gridCell(page, 0, 1)).toHaveText('First pinned committed');
  await editorText(page, 'BEGIN;');
  await menuAction(page, 'run.all');
  await expect(page.locator('.transaction-session-bar')).toContainText('Transaction open');
  await editorText(page, 'ROLLBACK;');
  await menuAction(page, 'run.all');
  await expect(resultTabs(page)).toHaveCount(3);
  await resultTabs(page).nth(1).click();
  await expect(gridCell(page, 0, 0)).toHaveText('2');
  await expect(gridCell(page, 0, 1)).toHaveText('Second pinned committed');
  await expect(page.getByRole('button', { name: 'Add row', exact: true })).toBeEnabled();
  const snapshot = await gridSnapshot(page);
  expect(snapshot.committed.map((row) => row[1])).toEqual([
    'First pinned committed',
    'Second pinned committed',
  ]);
  expect(snapshot.executions).toEqual([
    'SELECT id, display_name, email FROM public.customers;',
    'SELECT id, display_name, email FROM public.customers WHERE id = 2;',
    'SELECT id, display_name, email FROM public.customers WHERE id = 1;',
    'BEGIN;',
    'ROLLBACK;',
  ]);
  expect(snapshot.refreshed.filter((id) => id === 'result-browse-1').length).toBeGreaterThanOrEqual(
    2,
  );
  expect(snapshot.refreshed.filter((id) => id === 'result-browse-2').length).toBeGreaterThanOrEqual(
    2,
  );
});

test('refreshing an invalid pinned result leaves a valid sibling and its execution output usable', async ({
  page,
}) => {
  await openEditableGrid(page);
  await pinResult(page, 0);
  await menuAction(page, 'run.all');
  await expect(resultTabs(page)).toHaveCount(2);
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
    };
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = (command, args) =>
      command === 'refresh_grid_result' && args?.resultId === 'result-browse-1'
        ? Promise.reject({ message: 'Owned pinned table is unavailable', code: '42P01' })
        : invoke(command, args);
  });
  await editGridCell(page, 0, 1, 'display_name', 'Valid sibling committed');
  await page.getByRole('button', { name: 'Commit transaction', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Valid sibling committed');
  await expect(page.getByRole('button', { name: 'Add row', exact: true })).toBeEnabled();
  await expect(page.locator('.query-error')).toHaveCount(0);
  await page.getByRole('tab', { name: 'Query output', exact: true }).click();
  const output = page.getByRole('log', { name: 'Query output log', exact: true });
  await expect(output).toContainText('Completed in');
  await expect(output).not.toContainText('Owned pinned table is unavailable');
  await resultTabs(page).first().click();
  await expect(page.locator('.grid-readonly')).toContainText('Owned pinned table is unavailable');
  await expect(page.getByRole('button', { name: 'Add row', exact: true })).toBeDisabled();
  await resultTabs(page).nth(1).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Valid sibling committed');
  expect((await gridSnapshot(page)).committed[0][1]).toBe('Valid sibling committed');
});

test('Rollback reaches PostgreSQL when result-retention admission would fail', async ({ page }) => {
  await openEditableGrid(page);
  await pinResult(page, 0);
  await menuAction(page, 'run.all');
  await expect(resultTabs(page)).toHaveCount(2);
  await editGridCell(page, 0, 1, 'display_name', 'Submitted to roll back');
  await page.getByRole('button', { name: 'Submit changes', exact: true }).click();
  await expect(page.getByText('Uncommitted transaction', { exact: true })).toBeVisible();
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      __retentionAdmission: number;
    };
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.__retentionAdmission = 0;
    host.__TAURI_INTERNALS__.invoke = (command, args) => {
      if (command === 'manage_grid_results') {
        host.__retentionAdmission++;
        return Promise.reject({
          message: 'Owned retained-result capacity exceeded',
          code: 'GRID_LIMIT',
        });
      }
      return invoke(command, args);
    };
  });
  await page.getByRole('button', { name: 'Rollback transaction', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await expect(page.getByRole('button', { name: 'Sort by id', exact: true })).toBeEnabled();
  expect((await gridSnapshot(page)).finishes).toEqual([false]);
  expect((await gridSnapshot(page)).working[0][1]).toBe('Ada Lovelace');
  expect(
    await page.evaluate(
      () => (window as unknown as { __retentionAdmission: number }).__retentionAdmission,
    ),
  ).toBe(0);
});

test('pending edits protect live pinned tabs and closing siblings releases only their exact result handles', async ({
  page,
}) => {
  await openEditableGrid(page);
  await pinResult(page, 0);
  await menuAction(page, 'run.all');
  await expect(resultTabs(page)).toHaveCount(2);
  await pinResult(page, 1);
  await menuAction(page, 'run.all');
  await expect(resultTabs(page)).toHaveCount(3);
  await resultTabs(page).first().click();
  await editGridCell(page, 0, 1, 'display_name', 'Protected pinned draft');
  await page
    .locator('.result-tab')
    .first()
    .getByRole('button', { name: /^Close result / })
    .click();
  await expect(resultTabs(page)).toHaveCount(3);
  await expect(page.getByRole('alert')).toContainText('Submit or revert pending grid edits');
  await resultTabs(page).nth(1).click();
  await expect(page.getByRole('button', { name: 'Sort by id', exact: true })).toBeDisabled();
  await resultTabs(page).nth(1).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Close Others', exact: true }).click();
  await expect(resultTabs(page)).toHaveCount(3);
  expect(
    (await gridSnapshot(page)).managed.flatMap((operation) => operation.release),
  ).not.toContain('result-browse-1');
  await resultTabs(page).first().click();
  await page.getByRole('button', { name: 'Revert local changes', exact: true }).click();
  await resultTabs(page).nth(1).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Close Others', exact: true }).click();
  await expect(resultTabs(page)).toHaveCount(1);
  await expect
    .poll(async () => (await gridSnapshot(page)).managed.flatMap((operation) => operation.release))
    .toEqual(expect.arrayContaining(['result-browse-1', 'result-browse-3']));
  expect(
    (await gridSnapshot(page)).managed.flatMap((operation) => operation.release),
  ).not.toContain('result-browse-2');
  await editGridCell(page, 0, 1, 'display_name', 'Surviving pin still live');
  await page.getByRole('button', { name: 'Commit transaction', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Surviving pin still live');
  expect((await gridSnapshot(page)).executions).toHaveLength(3);
});

test('failed pre-execution retention leaves the old unpinned result editable and pageable without releasing it', async ({
  page,
}) => {
  await openEditableGrid(page, false, 1203);
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await editorText(page, 'SELECT id, display_name, email FROM public.customers;');
  await menuAction(page, 'run.all');
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await page.getByRole('tab', { name: 'Query 1.sql', exact: true }).click();
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      __failedPreflight: number;
    };
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.__failedPreflight = 0;
    host.__TAURI_INTERNALS__.invoke = (command, args) => {
      const retain = args?.retain as string[] | undefined;
      const release = args?.release as string[] | undefined;
      if (
        command === 'manage_grid_results' &&
        !host.__failedPreflight &&
        retain?.includes('result-browse-2') &&
        release?.includes('result-browse-1')
      ) {
        host.__failedPreflight++;
        return Promise.reject({ message: 'Owned preflight capacity failure', code: 'GRID_LIMIT' });
      }
      return invoke(command, args);
    };
  });
  await editorText(page, 'SELECT id, display_name, email FROM public.customers WHERE id = 2;');
  await menuAction(page, 'run.all');
  await expect(page.getByRole('alert')).toContainText('Owned preflight capacity failure');
  await expect(resultTabs(page)).toHaveCount(1);
  await expect(gridCell(page, 0, 0)).toHaveText('1');
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(gridCell(page, 0, 0)).toHaveText('501');
  await editGridCell(page, 0, 1, 'display_name', 'Original result survived admission failure');
  await page.getByRole('button', { name: 'Commit transaction', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Original result survived admission failure');
  const snapshot = await gridSnapshot(page);
  expect(snapshot.committed[500][1]).toBe('Original result survived admission failure');
  expect(snapshot.executions).toHaveLength(2);
  expect(snapshot.managed.flatMap((operation) => operation.release)).not.toContain(
    'result-browse-1',
  );
  expect(
    await page.evaluate(
      () => (window as unknown as { __failedPreflight: number }).__failedPreflight,
    ),
  ).toBe(1);
});

test('connecting another source clears old session handles before the resumed SQL is retained and executed once', async ({
  page,
}) => {
  await openEditableGrid(page);
  await pinResult(page, 0);
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await page.getByRole('button', { name: 'Data source properties', exact: true }).click();
  const sources = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await sources.getByRole('button', { name: 'Add data source', exact: true }).click();
  await sources.getByLabel('Connection name', { exact: true }).fill('Second owned source');
  await sources.getByRole('button', { name: 'Apply', exact: true }).click();
  await sources.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Choose data source', exact: true }).click();
  await page.getByRole('menuitemcheckbox').filter({ hasText: 'Second owned source' }).click();
  await editorText(page, 'SELECT id, display_name, email FROM public.customers WHERE id = 2;');
  const managedBeforeConnect = (await gridSnapshot(page)).managed.length;
  await menuAction(page, 'run.all');
  await expect(gridCell(page, 0, 0)).toHaveText('2');
  await expect(gridCell(page, 0, 1)).toHaveText('Grace Hopper');
  await expect(resultTabs(page)).toHaveCount(1);
  const snapshot = await gridSnapshot(page);
  expect(snapshot.executions).toEqual([
    'SELECT id, display_name, email FROM public.customers;',
    'SELECT id, display_name, email FROM public.customers WHERE id = 2;',
  ]);
  expect(
    snapshot.managed
      .slice(managedBeforeConnect)
      .flatMap((operation) => [...operation.retain, ...operation.release]),
  ).not.toContain('result-browse-1');
  await page.getByRole('tab', { name: 'Query 1.sql', exact: true }).click();
  await expect(resultTabs(page)).toHaveCount(1);
  await expect(page.locator('.pinned-result-placeholder')).toBeVisible();
  await expect(resultTabs(page).first().getByLabel('Pinned result', { exact: true })).toBeVisible();
  expect((await gridSnapshot(page)).restores).toEqual([]);
});

test('Run with no saved source resumes exactly once after creating its first connection', async ({
  page,
}) => {
  await editorText(page, 'SELECT 61;');
  await page.keyboard.press('Meta+Enter');
  const sources = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await expect(sources).toBeVisible();
  await expect(page.getByRole('menu', { name: 'Data source selector', exact: true })).toHaveCount(
    0,
  );
  await sources.getByLabel('Connection name', { exact: true }).fill('First queued connection');
  await sources.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(sources).not.toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const state = (
          window as unknown as {
            __fieldworkTest: { connected: { name: string }[]; executed: string[] };
          }
        ).__fieldworkTest;
        return { names: state.connected.map((config) => config.name), executed: state.executed };
      }),
    )
    .toEqual({ names: ['First queued connection'], executed: ['SELECT 61;'] });
  await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).toHaveText(
    'SELECT 61;',
  );
  await expect(page.getByRole('button', { name: 'Choose data source', exact: true })).toContainText(
    'First queued connection',
  );
});

test('the source picker transfers queued SQL to Data Sources without canceling it', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Data source properties', exact: true }).click();
  const sources = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await sources.getByLabel('Connection name', { exact: true }).fill('Existing saved source');
  await sources.getByRole('button', { name: 'Apply', exact: true }).click();
  await sources.getByRole('button', { name: 'Cancel', exact: true }).click();
  await editorText(page, 'SELECT 62;');
  await page.keyboard.press('Meta+Enter');
  const picker = page.getByRole('menu', { name: 'Data source selector', exact: true });
  await expect(picker).toBeVisible();
  await picker.getByRole('menuitem', { name: 'Data Sources…', exact: true }).click();
  await expect(sources).toBeVisible();
  await expect(picker).toHaveCount(0);
  await sources
    .getByLabel('Connection name', { exact: true })
    .fill('Connection created from picker');
  await sources.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(sources).not.toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const state = (
          window as unknown as {
            __fieldworkTest: { connected: { name: string }[]; executed: string[] };
          }
        ).__fieldworkTest;
        return { names: state.connected.map((config) => config.name), executed: state.executed };
      }),
    )
    .toEqual({ names: ['Connection created from picker'], executed: ['SELECT 62;'] });
  await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).toHaveText(
    'SELECT 62;',
  );
});

test('canceling first-source setup abandons queued SQL before a later manual connection', async ({
  page,
}) => {
  await editorText(page, 'SELECT 63;');
  await page.keyboard.press('Meta+Enter');
  const sources = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await expect(sources).toBeVisible();
  await sources.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Data source properties', exact: true }).click();
  await sources
    .getByLabel('Connection name', { exact: true })
    .fill('Manual connection after cancel');
  await sources.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(sources).not.toBeVisible();
  await expect(page.getByText('Connected to postgres', { exact: true })).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest.executed,
    ),
  ).toEqual([]);
  await page.keyboard.press('Meta+Enter');
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest
            .executed,
      ),
    )
    .toEqual(['SELECT 63;']);
});

test('a freshly created source keeps live pins when native serialization adds null defaults and reorders configuration keys', async ({
  page,
}) => {
  await installGridFixture(page);
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
    };
    const invoke = host.__TAURI_INTERNALS__.invoke;
    const serializedConfig = (config: ConnectionConfig): ConnectionConfig => ({
      name: config.name,
      host: config.host,
      port: config.port,
      database: config.database,
      user: config.user,
      password: config.password,
      tls: config.tls,
      searchPath: config.searchPath ?? null,
      sslRootCert: config.sslRootCert ?? null,
      ssh: config.ssh ?? null,
    });
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'save_workspace') {
        const workspace = structuredClone(args?.workspace) as WorkspaceState;
        workspace.projects.forEach((project) => {
          project.profiles = project.profiles.map((profile) => ({
            ...profile,
            config: serializedConfig(profile.config),
          }));
        });
        return invoke(command, { ...args, workspace });
      }
      const response = await invoke(command, args);
      return command === 'save_profiles'
        ? (response as ImportedSource[]).map((profile) => ({
            ...profile,
            config: serializedConfig(profile.config),
          }))
        : response;
    };
  });
  await editorText(page, 'SELECT id, display_name, email FROM public.customers;');
  await page.keyboard.press('Meta+Enter');
  const sources = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await expect(sources).toBeVisible();
  await sources.getByLabel('Connection name', { exact: true }).fill('Native serialized source');
  await sources.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await pinResult(page, 0);
  await editorText(page, 'SELECT id, display_name, email FROM public.customers WHERE id = 2;');
  await page.keyboard.press('Meta+Enter');
  await expect(resultTabs(page)).toHaveCount(2);
  await expect(gridCell(page, 0, 0)).toHaveText('2');
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: { connected: unknown[] } }).__fieldworkTest
          .connected.length,
    ),
  ).toBe(1);
  await resultTabs(page).first().click();
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await expect(page.getByRole('button', { name: 'Add row', exact: true })).toBeEnabled();
  expect((await gridSnapshot(page)).executions).toEqual([
    'SELECT id, display_name, email FROM public.customers;',
    'SELECT id, display_name, email FROM public.customers WHERE id = 2;',
  ]);
});
