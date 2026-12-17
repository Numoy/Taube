import { editorText, expect, test } from './fixture';
import {
  editGridCell,
  gridCell,
  installGridFixture,
  menuAction,
  openEditableGrid,
} from './gridSupport';
import type { Page } from '@playwright/test';

const queryTab = (page: Page, name: string) =>
  page
    .getByRole('tablist', { name: 'SQL files', exact: true })
    .getByRole('tab', { name, exact: true });

async function independentConsole(page: Page) {
  await menuAction(page, 'file.newSession');
  await expect(queryTab(page, 'Query 2.sql')).toHaveAttribute('aria-selected', 'true');
  await editorText(page, 'SELECT id, display_name, email FROM public.customers;');
  await menuAction(page, 'run.all');
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await expect(page.getByRole('button', { name: 'Run query', exact: true })).toBeEnabled();
}

async function recordCalls(page: Page) {
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      __sessionCalls: { command: string; session: string; sql?: string }[];
    };
    const original = host.__TAURI_INTERNALS__.invoke;
    host.__sessionCalls = [];
    host.__TAURI_INTERNALS__.invoke = (command, args) => {
      if (
        [
          'execute_query',
          'finish_transaction',
          'connect_database',
          'cancel_query',
          'submit_grid',
          'grid_page',
        ].includes(command)
      )
        host.__sessionCalls.push({
          command,
          session: String(args?.sessionId ?? ''),
          sql: typeof args?.sql === 'string' ? args.sql : undefined,
        });
      return original(command, args);
    };
  });
}

async function calls(page: Page) {
  return page.evaluate(
    () =>
      (
        window as unknown as {
          __sessionCalls: { command: string; session: string; sql?: string }[];
        }
      ).__sessionCalls,
  );
}

test('an independent console executes and commits without finishing the original console transaction', async ({
  page,
}) => {
  await openEditableGrid(page);
  await recordCalls(page);
  await editorText(page, 'BEGIN;');
  await menuAction(page, 'run.all');
  await expect(
    page.locator('.transaction-session-bar').getByText('Transaction open', { exact: true }),
  ).toBeVisible();
  await independentConsole(page);
  await expect(
    page.getByText('Another session has pending changes.', { exact: true }),
  ).toBeVisible();
  await editGridCell(page, 0, 1, 'display_name', 'Independent edit');
  await page.getByRole('button', { name: 'Commit transaction', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Independent edit');
  await expect
    .poll(
      async () =>
        (await calls(page)).filter((call) => call.command === 'finish_transaction').length,
    )
    .toBe(1);
  const before = await calls(page);
  const owner = before.find(
    (call) => call.command === 'execute_query' && call.sql?.includes('FROM public.customers'),
  )!.session;
  expect(owner).not.toBe('');
  expect(
    before.filter((call) => call.command === 'finish_transaction').map((call) => call.session),
  ).toEqual([owner]);
  await queryTab(page, 'Query 1.sql').click();
  await expect(
    page.locator('.transaction-session-bar').getByText('Transaction open', { exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Roll Back', exact: true }).click();
  await expect
    .poll(async () =>
      (await calls(page))
        .filter((call) => call.command === 'finish_transaction')
        .map((call) => call.session),
    )
    .toEqual([owner, '']);
  await queryTab(page, 'Query 2.sql').click();
  await expect(gridCell(page, 0, 1)).toHaveText('Independent edit');
  await expect(page.getByRole('button', { name: 'Add row', exact: true })).toBeEnabled();
});

test('canceling a delayed independent grid submission targets its owning session', async ({
  page,
}) => {
  await openEditableGrid(page);
  await recordCalls(page);
  await independentConsole(page);
  const owner = (await calls(page)).find((call) => call.command === 'execute_query')!.session;
  expect(owner).not.toBe('');
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
    };
    const original = host.__TAURI_INTERNALS__.invoke;
    let pending: { session: string; reject(reason: unknown): void } | null = null;
    let attempts = 0;
    host.__TAURI_INTERNALS__.invoke = (command, args) => {
      if (command === 'submit_grid')
        return new Promise((_resolve, reject) => {
          pending = { session: String(args?.sessionId ?? ''), reject };
        });
      if (
        command === 'cancel_query' &&
        pending &&
        pending.session === String(args?.sessionId ?? '')
      ) {
        if (++attempts === 1) return Promise.resolve(false);
        pending.reject({ message: 'Synthetic query canceled', code: '57014' });
        pending = null;
      }
      return original(command, args);
    };
  });
  await editGridCell(page, 0, 1, 'display_name', 'Pending independent edit');
  await page.getByRole('button', { name: 'Submit changes', exact: true }).click();
  const cancel = page.getByRole('button', { name: 'Cancel operation', exact: true });
  await cancel.click();
  await expect(page.locator('.status-error')).toHaveAttribute(
    'title',
    /Cancellation was not confirmed/,
  );
  await expect(cancel).toBeEnabled();
  await cancel.click();
  await expect(cancel).toHaveCount(0);
  await expect(page.getByText(/Cancellation was not confirmed/)).toHaveCount(0);
  await expect
    .poll(async () =>
      (await calls(page))
        .filter((call) => call.command === 'cancel_query')
        .map((call) => call.session),
    )
    .toEqual([owner]);
  await expect(gridCell(page, 0, 1)).toHaveText('Pending independent edit');
  await expect(page.getByText('1 pending row', { exact: true })).toBeVisible();
  await queryTab(page, 'Query 1.sql').click();
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
});

test('Cancel operation stops the page load even after switching back to a running query', async ({
  page,
}) => {
  await openEditableGrid(page);
  await recordCalls(page);
  await independentConsole(page);
  const owner = (await calls(page)).find((call) => call.command === 'execute_query')!.session;
  expect(owner).not.toBe('');
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
    };
    const original = host.__TAURI_INTERNALS__.invoke;
    const pending = new Map<string, (reason: unknown) => void>();
    host.__TAURI_INTERNALS__.invoke = (command, args) => {
      const session = String(args?.sessionId ?? '');
      if (command === 'grid_page' || command === 'execute_query')
        return new Promise((_resolve, reject) => pending.set(session, reject));
      if (command === 'cancel_query') {
        pending.get(session)?.({ message: 'Synthetic cancellation', code: '57014' });
        pending.delete(session);
      }
      return original(command, args);
    };
  });
  await queryTab(page, 'Query 1.sql').click();
  await editorText(page, 'SELECT pg_sleep(60)');
  await menuAction(page, 'run.all');
  const activity = page.getByRole('group', { name: 'Query activity' });
  await expect(activity).toContainText('Running query');
  await queryTab(page, 'Query 2.sql').click();
  await page.getByRole('button', { name: 'Sort by id', exact: true }).click();
  const stop = page.getByRole('button', { name: 'Cancel operation', exact: true });
  await expect(stop).toBeVisible();
  await queryTab(page, 'Query 1.sql').click();
  await stop.click();
  await expect(stop).toHaveCount(0);
  await expect(activity).toContainText('Running query');
  const canceled = async () =>
    (await calls(page))
      .filter((call) => call.command === 'cancel_query')
      .map((call) => call.session);
  expect(await canceled()).toEqual([owner]);
  await activity.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(activity).toHaveCount(0);
  expect(await canceled()).toEqual([owner, '']);
});

type ConnectionFault = 'health' | 'statement' | 'ambiguous';
type ConnectionCall = { command: string; session: string; sql?: string };

async function installConnectionFault(page: Page, owner: string, fault: ConnectionFault) {
  await page.evaluate(
    ({ owner, fault }) => {
      const host = window as unknown as {
        __TAURI_INTERNALS__: {
          invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
        };
        __connectionFault: { calls: ConnectionCall[]; losses: number };
      };
      const original = host.__TAURI_INTERNALS__.invoke;
      host.__connectionFault = { calls: [], losses: 0 };
      let healthLoss = fault === 'health';
      let failedExecute = false;
      host.__TAURI_INTERNALS__.invoke = async (command, args) => {
        const session = String(args?.sessionId ?? '');
        if (
          ['transaction_status', 'execute_query', 'connect_database', 'grid_page'].includes(command)
        )
          host.__connectionFault.calls.push({
            command,
            session,
            sql: typeof args?.sql === 'string' ? args.sql : undefined,
          });
        if (
          session === owner &&
          command === 'transaction_status' &&
          (healthLoss || (fault === 'ambiguous' && failedExecute))
        ) {
          healthLoss = false;
          host.__connectionFault.losses++;
          return { state: 'idle', gridPending: false, connectionLost: true };
        }
        if (session === owner && command === 'execute_query' && fault !== 'health') {
          failedExecute = true;
          if (fault === 'ambiguous') await original(command, args);
          throw {
            message:
              fault === 'ambiguous'
                ? 'Synthetic connection closed after sending the write; its outcome is unknown.'
                : 'Synthetic database rejected the SQL statement.',
            code: fault === 'ambiguous' ? '08006' : '42601',
          };
        }
        return original(command, args);
      };
    },
    { owner, fault },
  );
}

async function connectionFault(page: Page) {
  return page.evaluate(
    () =>
      (window as unknown as { __connectionFault: { calls: ConnectionCall[]; losses: number } })
        .__connectionFault,
  );
}

async function verifyOtherSessionLive(page: Page) {
  await queryTab(page, 'Query 1.sql').click();
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await expect(page.getByRole('button', { name: 'Add row', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Sort by id', exact: true }).click();
  await expect
    .poll(
      async () =>
        (await connectionFault(page)).calls.filter(
          (call) => call.command === 'grid_page' && call.session === '',
        ).length,
    )
    .toBe(1);
  await expect(page.getByRole('button', { name: 'Cancel operation', exact: true })).toHaveCount(0);
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await queryTab(page, 'Query 2.sql').click();
}

test('an idle session lost before execution reconnects and sends the requested SQL exactly once', async ({
  page,
}) => {
  await openEditableGrid(page);
  await recordCalls(page);
  await independentConsole(page);
  const owner = (await calls(page)).find((call) => call.command === 'execute_query')!.session;
  const requested = 'SELECT id, display_name, email FROM public.customers WHERE id = 2;';
  await editorText(page, requested);
  await installConnectionFault(page, owner, 'health');
  await menuAction(page, 'run.all');
  await expect(gridCell(page, 0, 1)).toHaveText('Grace Hopper');
  await expect(page.getByRole('button', { name: 'Run query', exact: true })).toBeEnabled();
  await verifyOtherSessionLive(page);
  await expect(gridCell(page, 0, 1)).toHaveText('Grace Hopper');
  const fault = await connectionFault(page);
  expect(fault.losses).toBe(1);
  expect(fault.calls.filter((call) => call.command === 'connect_database')).toEqual([
    { command: 'connect_database', session: owner },
  ]);
  expect(fault.calls.filter((call) => call.command === 'execute_query')).toEqual([
    { command: 'execute_query', session: owner, sql: requested },
  ]);
});

test('losing an open transaction stops the new request and retains an interruption warning', async ({
  page,
}) => {
  await openEditableGrid(page);
  await recordCalls(page);
  await independentConsole(page);
  const owner = (await calls(page)).find((call) => call.command === 'execute_query')!.session;
  await editorText(page, 'BEGIN;');
  await menuAction(page, 'run.all');
  await expect(
    page.locator('.transaction-session-bar').getByText('Transaction open', { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Run query', exact: true })).toBeEnabled();
  const requested = "UPDATE public.customers SET display_name = 'Should not be sent' WHERE id = 1;";
  await editorText(page, requested);
  await installConnectionFault(page, owner, 'health');
  await menuAction(page, 'run.all');
  const warning = page.getByText(
    'This console’s previous transaction ended with its connection. Verify any uncertain commit before running SQL again.',
    { exact: true },
  );
  await expect(warning).toBeVisible();
  await expect(page.locator('.status-error')).toContainText('SQL was not executed');
  await verifyOtherSessionLive(page);
  await expect(warning).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).toContainText(
    requested,
  );
  const fault = await connectionFault(page);
  expect(fault.losses).toBe(1);
  expect(
    fault.calls.filter((call) => ['connect_database', 'execute_query'].includes(call.command)),
  ).toEqual([]);
  await page.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(warning).not.toBeVisible();
});

for (const fault of ['statement', 'ambiguous'] as const) {
  test(`${fault === 'ambiguous' ? 'a write with an unknown outcome' : 'a rejected SQL statement'} is never retried automatically`, async ({
    page,
  }) => {
    await openEditableGrid(page);
    await recordCalls(page);
    await independentConsole(page);
    const owner = (await calls(page)).find((call) => call.command === 'execute_query')!.session;
    const requested = "UPDATE public.customers SET display_name = 'One attempt only' WHERE id = 1;";
    await editorText(page, requested);
    await installConnectionFault(page, owner, fault);
    await menuAction(page, 'run.all');
    await expect(page.locator('.query-error')).toContainText(
      fault === 'ambiguous' ? 'outcome is unknown' : 'rejected the SQL statement',
    );
    await expect(page.getByRole('button', { name: 'Run query', exact: true })).toBeEnabled();
    await verifyOtherSessionLive(page);
    await expect(page.locator('.query-error')).toContainText(
      fault === 'ambiguous' ? 'outcome is unknown' : 'rejected the SQL statement',
    );
    const observed = await connectionFault(page);
    expect(observed.calls.filter((call) => call.command === 'connect_database')).toEqual([]);
    expect(observed.calls.filter((call) => call.command === 'execute_query')).toEqual([
      { command: 'execute_query', session: owner, sql: requested },
    ]);
    expect(observed.losses).toBe(fault === 'ambiguous' ? 1 : 0);
  });
}

test('a pending execution health check locks the selected source and cannot reroute the query', async ({
  page,
}) => {
  const initial = 'SELECT id, display_name, email FROM public.customers;';
  await page.evaluate((sql) => {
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
    const tab = {
      id: 'held-console',
      name: 'Query 1',
      sql,
      savedSql: sql,
      path: null,
      dataSourceId: 'source-0',
      schemaName: null,
    };
    localStorage.setItem(
      'test-workspace',
      JSON.stringify({
        version: 1,
        activeProjectId: 'default',
        projects: [
          {
            id: 'default',
            name: 'Default',
            profiles,
            tabs: [tab],
            activeTabId: tab.id,
            history: [],
          },
        ],
      }),
    );
  }, initial);
  await page.reload();
  await installGridFixture(page);
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toBeEnabled();
  await menuAction(page, 'run.all');
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await expect(page.getByRole('button', { name: 'Run query', exact: true })).toBeEnabled();
  await recordCalls(page);
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      __heldHealth: { waiting: boolean; release(): void };
    };
    const original = host.__TAURI_INTERNALS__.invoke;
    let armed = true;
    host.__heldHealth = { waiting: false, release: () => {} };
    host.__TAURI_INTERNALS__.invoke = (command, args) => {
      if (command === 'transaction_status' && armed) {
        armed = false;
        host.__heldHealth.waiting = true;
        return new Promise((resolve, reject) => {
          host.__heldHealth.release = () => {
            host.__heldHealth.waiting = false;
            void original(command, args).then(resolve, reject);
          };
        });
      }
      return original(command, args);
    };
  });
  const requested = 'SELECT id, display_name, email FROM public.customers WHERE id = 2;';
  await editorText(page, requested);
  await menuAction(page, 'run.all');
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __heldHealth: { waiting: boolean } }).__heldHealth.waiting,
      ),
    )
    .toBe(true);
  await expect(
    page.getByRole('button', { name: 'Choose data source', exact: true }),
  ).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Choose data source', exact: true })).toContainText(
    'First database',
  );
  await page.evaluate(() =>
    (window as unknown as { __heldHealth: { release(): void } }).__heldHealth.release(),
  );
  await expect(gridCell(page, 0, 1)).toHaveText('Grace Hopper');
  await expect(page.getByRole('button', { name: 'Run query', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Choose data source', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Choose data source', exact: true })).toContainText(
    'First database',
  );
  expect((await calls(page)).filter((call) => call.command === 'connect_database')).toEqual([]);
  expect((await calls(page)).filter((call) => call.command === 'execute_query')).toEqual([
    { command: 'execute_query', session: '', sql: requested },
  ]);
});

test('saving a new source target freezes old grids while preserving the working session', async ({
  page,
}) => {
  await openEditableGrid(page);
  await recordCalls(page);
  await page.getByRole('button', { name: 'Data source properties', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await dialog.getByLabel('Host', { exact: true }).fill('replacement.example.test');
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(dialog.getByRole('status')).toContainText('Data source saved.');
  await dialog.getByRole('button', { name: 'Close connection dialog', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await expect(page.getByRole('button', { name: 'Add row', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Reload result', exact: true })).toBeDisabled();
  await expect(page.getByText('Connected to postgres', { exact: true })).toBeVisible();
  expect(
    (await calls(page)).filter((call) =>
      ['connect_database', 'submit_grid', 'finish_transaction'].includes(call.command),
    ),
  ).toEqual([]);
});

test('native pending work blocks source-target changes even when cached transaction status was idle', async ({
  page,
}) => {
  await openEditableGrid(page);
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
    };
    const original = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = (command, args) =>
      command === 'database_session_statuses'
        ? Promise.resolve([
            { sessionId: null, transaction: { state: 'transaction', gridPending: false } },
          ])
        : original(command, args);
  });
  await page.getByRole('button', { name: 'Data source properties', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await dialog.getByLabel('Host', { exact: true }).fill('replacement.example.test');
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('Finish pending work in every console');
  expect(await page.evaluate(() => localStorage.getItem('test-profiles'))).not.toContain(
    'replacement.example.test',
  );
});

test('independent consoles run concurrently and cancel only their own query', async ({ page }) => {
  await openEditableGrid(page);
  await recordCalls(page);
  await independentConsole(page);
  const owner = (await calls(page)).find((call) => call.command === 'execute_query')!.session;
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      __parallelQueries: { pending: string[]; canceled: string[]; release(owner: string): void };
    };
    const original = host.__TAURI_INTERNALS__.invoke;
    const pending = new Map<string, { release(): void; reject(error: unknown): void }>();
    const update = () => {
      host.__parallelQueries.pending = [...pending.keys()];
    };
    host.__parallelQueries = {
      pending: [],
      canceled: [],
      release: (owner) => {
        const held = pending.get(owner);
        pending.delete(owner);
        update();
        held?.release();
      },
    };
    host.__TAURI_INTERNALS__.invoke = (command, args) => {
      const owner = String(args?.sessionId ?? '');
      if (command === 'execute_query')
        return new Promise((resolve, reject) => {
          pending.set(owner, {
            release: () => {
              void original(command, args).then(resolve, reject);
            },
            reject,
          });
          update();
        });
      if (command === 'cancel_query' && pending.has(owner)) {
        pending
          .get(owner)!
          .reject({ message: 'Query canceled in its owning session', code: '57014' });
        pending.delete(owner);
        update();
        host.__parallelQueries.canceled.push(owner);
      }
      return original(command, args);
    };
  });
  await queryTab(page, 'Query 1.sql').click();
  await editorText(page, 'SELECT id, display_name, email FROM public.customers WHERE id = 1;');
  await menuAction(page, 'run.all');
  await expect(page.getByText('Running your query…', { exact: true })).toBeVisible();
  await queryTab(page, 'Query 2.sql').click();
  await expect(page.getByRole('button', { name: 'Run query', exact: true })).toBeEnabled();
  await editorText(page, 'SELECT id, display_name, email FROM public.customers WHERE id = 2;');
  await menuAction(page, 'run.all');
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __parallelQueries: { pending: string[] } }).__parallelQueries
            .pending,
      ),
    )
    .toEqual(['', owner]);
  await expect(page.getByRole('button', { name: 'Close Query 1', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Close Query 2', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toBeDisabled();
  await queryTab(page, 'Query 1.sql').click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.locator('.query-error')).toContainText('Query canceled in its owning session');
  await queryTab(page, 'Query 2.sql').click();
  await expect(page.getByText('Running your query…', { exact: true })).toBeVisible();
  await page.evaluate(
    (owner) =>
      (
        window as unknown as { __parallelQueries: { release(owner: string): void } }
      ).__parallelQueries.release(owner),
    owner,
  );
  await expect(gridCell(page, 0, 1)).toHaveText('Grace Hopper');
  await expect(page.getByRole('button', { name: 'Run query', exact: true })).toBeEnabled();
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __parallelQueries: { canceled: string[] } }).__parallelQueries
          .canceled,
    ),
  ).toEqual(['']);
  await queryTab(page, 'Query 1.sql').click();
  await expect(page.locator('.query-error')).toContainText('Query canceled in its owning session');
});
