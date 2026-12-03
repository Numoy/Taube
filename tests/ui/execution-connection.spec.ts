import type { ImportedSource } from '../../src/shared/types';
import type { Page } from '@playwright/test';
import { editorText, expect, test } from './fixture';

function profile(id: string, name: string, requiresPassword = false): ImportedSource {
  return {
    id,
    config: {
      name,
      host: 'localhost',
      port: 5432,
      database: 'postgres',
      user: 'postgres',
      password: '',
      tls: 'prefer',
    },
    sourceId: null,
    sourcePath: requiresPassword ? '/fixture/dataSources.xml' : null,
    warnings: [],
    requiresPassword,
  };
}

async function seed(
  page: Page,
  profiles: ImportedSource[],
  sourceId: string | null = null,
  databaseSessionId: string | null = null,
) {
  await page.evaluate(
    ({ profiles, sourceId, databaseSessionId }) => {
      const sql = 'SELECT 1;';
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
              tabs: [
                {
                  id: 'execution-query',
                  name: 'Query 1',
                  sql,
                  savedSql: sql,
                  path: null,
                  dataSourceId: sourceId,
                  databaseSessionId,
                  schemaName: null,
                },
              ],
              activeTabId: 'execution-query',
              history: [],
            },
          ],
        }),
      );
    },
    { profiles, sourceId, databaseSessionId },
  );
  await page.reload();
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toBeEnabled();
}

async function calls(page: Page) {
  return page.evaluate(() => {
    const fixture = (
      window as unknown as {
        __fieldworkTest: { connected: { name: string; password: string }[]; executed: string[] };
      }
    ).__fieldworkTest;
    return { names: fixture.connected.map((config) => config.name), executed: fixture.executed };
  });
}

async function chooseSource(page: Page, name: string) {
  await page.getByRole('button', { name: 'Choose data source', exact: true }).click();
  await page
    .getByRole('menu', { name: 'Data source selector', exact: true })
    .getByRole('menuitemcheckbox', { name: new RegExp(`^${name} `) })
    .click();
}

async function requireProtectedPassword(page: Page) {
  await page.evaluate(() => {
    const internal = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      __fieldworkTest: { connected: Record<string, unknown>[] };
    };
    const original = internal.__TAURI_INTERNALS__.invoke;
    internal.__TAURI_INTERNALS__.invoke = async (command, args) => {
      const config = args?.config as Record<string, unknown> | undefined;
      if (
        command === 'connect_database' &&
        config?.name === 'Protected source' &&
        !config.password
      ) {
        internal.__fieldworkTest.connected.push(config);
        throw {
          message: 'password authentication failed for owned protected fixture',
          code: '28P01',
        };
      }
      return original(command, args);
    };
  });
}

test('Run reconnects a deactivated source with remembered credentials and executes exact SQL once', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Data source properties', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await dialog.getByLabel('Connection name', { exact: true }).fill('Remembered source');
  await dialog.getByLabel('Password', { exact: true }).fill('owned-reconnect-password');
  await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
    ).__fieldworkTest.emitMenuAction('tools.disconnect'),
  );
  await expect(page.getByText('Not connected', { exact: true })).toBeVisible();
  await editorText(page, 'SELECT 42;');
  await page.keyboard.press('Meta+Enter');
  await expect
    .poll(() => calls(page))
    .toEqual({ names: ['Remembered source', 'Remembered source'], executed: ['SELECT 42;'] });
  await expect(dialog).not.toBeVisible();
  expect(
    await page.evaluate(() =>
      (
        window as unknown as { __fieldworkTest: { connected: { password: string }[] } }
      ).__fieldworkTest.connected.every((config) => config.password === 'owned-reconnect-password'),
    ),
  ).toBe(true);
});

test('choosing an initial data source only binds the console; Run connects and executes', async ({
  page,
}) => {
  await seed(page, [profile('alpha', 'Alpha'), profile('beta', 'Beta')]);
  await chooseSource(page, 'Alpha');
  await expect(page.getByRole('button', { name: 'Choose data source', exact: true })).toContainText(
    'Alpha',
  );
  expect(await calls(page)).toEqual({ names: [], executed: [] });
  await page.getByRole('button', { name: /^Run query/ }).click();
  await expect.poll(() => calls(page)).toEqual({ names: ['Alpha'], executed: ['SELECT 1;'] });
});

test('each console retains its selected source and reconnects to that source when executed', async ({
  page,
}) => {
  await seed(page, [profile('alpha', 'Alpha'), profile('beta', 'Beta')]);
  await chooseSource(page, 'Alpha');
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await chooseSource(page, 'Beta');
  await editorText(page, 'SELECT 2;');
  await page.keyboard.press('Meta+Enter');
  await expect.poll(() => calls(page)).toEqual({ names: ['Beta'], executed: ['SELECT 2;'] });
  await page.getByRole('tab', { name: 'Query 1.sql', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Choose data source', exact: true })).toContainText(
    'Alpha',
  );
  await page.getByRole('button', { name: /^Run query/ }).click();
  await expect
    .poll(() => calls(page))
    .toEqual({ names: ['Beta', 'Alpha'], executed: ['SELECT 2;', 'SELECT 1;'] });
  await page.getByRole('tab', { name: 'Query 2.sql', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Choose data source', exact: true })).toContainText(
    'Beta',
  );
  await page.getByRole('button', { name: /^Run query/ }).click();
  await expect
    .poll(() => calls(page))
    .toEqual({
      names: ['Beta', 'Alpha', 'Beta'],
      executed: ['SELECT 2;', 'SELECT 1;', 'SELECT 2;'],
    });
  await expect
    .poll(() =>
      page.evaluate(() =>
        JSON.parse(localStorage.getItem('test-workspace')!).projects[0].tabs.map(
          (tab: { dataSourceId: string }) => tab.dataSourceId,
        ),
      ),
    )
    .toEqual(['alpha', 'beta']);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Choose data source', exact: true })).toContainText(
    'Beta',
  );
  await page.getByRole('tab', { name: 'Query 1.sql', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Choose data source', exact: true })).toContainText(
    'Alpha',
  );
});

test('nested SQL opens Statements with preview and cancellation never connects or executes', async ({
  page,
}) => {
  await seed(page, [profile('alpha', 'Alpha')], 'alpha');
  const sql = 'SELECT * FROM (SELECT 7 AS value) t;';
  await editorText(page, sql, sql.indexOf('SELECT 7') + 8);
  await page.keyboard.press('Meta+Enter');
  const chooser = page.getByRole('dialog', { name: 'Statements', exact: true });
  await expect(chooser).toBeVisible();
  await expect(page.locator('.cm-execution-preview')).toHaveText(sql);
  await expect(chooser.getByRole('option', { name: /^All statements/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  expect(await calls(page)).toEqual({ names: [], executed: [] });
  await page.keyboard.press('Escape');
  await expect(chooser).not.toBeVisible();
  await expect(page.locator('.cm-execution-preview')).toHaveCount(0);
  expect(await calls(page)).toEqual({ names: [], executed: [] });
  await page.keyboard.press('Meta+Enter');
  await chooser.getByRole('option', { name: /^Subquery/ }).click();
  await expect
    .poll(() => calls(page))
    .toEqual({ names: ['Alpha'], executed: ['SELECT 7 AS value'] });
});

test('blank SQL between statements runs nothing while explicit chooser can execute a chosen statement', async ({
  page,
}) => {
  await seed(page, [profile('alpha', 'Alpha')], 'alpha');
  await editorText(page, 'SELECT 1;\n\nSELECT 2;', 10);
  await page.keyboard.press('Meta+Enter');
  await expect(page.getByRole('alert')).toContainText('Nothing to run');
  expect(await calls(page)).toEqual({ names: [], executed: [] });
  await page.getByRole('button', { name: 'Choose statements to execute', exact: true }).click();
  const chooser = page.getByRole('dialog', { name: 'Statements', exact: true });
  await chooser.getByRole('option', { name: /^Statement 2/ }).click();
  await expect.poll(() => calls(page)).toEqual({ names: ['Alpha'], executed: ['SELECT 2;'] });
});

test('canceled credential prompts never resume later and saved passwords reconnect automatically after restart', async ({
  page,
}) => {
  await seed(page, [profile('protected', 'Protected source', true)], 'protected');
  await requireProtectedPassword(page);
  await editorText(page, 'SELECT 17;');
  await page.keyboard.press('Meta+Enter');
  const dialog = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await expect(dialog).toBeVisible();
  expect(await calls(page)).toEqual({ names: ['Protected source'], executed: [] });
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await page.getByRole('button', { name: 'Data source properties', exact: true }).click();
  await dialog.getByLabel('Password', { exact: true }).fill('owned-protected-password');
  await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect
    .poll(() => calls(page))
    .toEqual({ names: ['Protected source', 'Protected source'], executed: [] });
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
    ).__fieldworkTest.emitMenuAction('tools.disconnect'),
  );
  await expect(page.getByText('Not connected', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toBeEnabled();
  await requireProtectedPassword(page);
  await editorText(page, 'SELECT 23;');
  await page.keyboard.press('Meta+Enter');
  await expect(dialog).not.toBeVisible();
  await expect
    .poll(() => calls(page))
    .toEqual({ names: ['Protected source'], executed: ['SELECT 23;'] });
});

test('Run without a bound source resumes once after selecting a source in the picker', async ({
  page,
}) => {
  await seed(page, [profile('alpha', 'Alpha')]);
  await page.getByRole('button', { name: /^Run query/ }).click();
  const picker = page.getByRole('menu', { name: 'Data source selector', exact: true });
  await expect(picker).toBeVisible();
  expect(await calls(page)).toEqual({ names: [], executed: [] });
  await picker.getByRole('menuitemcheckbox', { name: /^Alpha / }).click();
  await expect.poll(() => calls(page)).toEqual({ names: ['Alpha'], executed: ['SELECT 1;'] });
});

test('selecting a source for queued execution retains the credential request and resumes exact SQL once', async ({
  page,
}) => {
  await seed(page, [profile('protected', 'Protected source', true)]);
  await requireProtectedPassword(page);
  await editorText(page, 'SELECT 37;');
  await page.keyboard.press('Meta+Enter');
  const picker = page.getByRole('menu', { name: 'Data source selector', exact: true });
  await expect(picker).toBeVisible();
  await picker.getByRole('menuitemcheckbox', { name: /^Protected source / }).click();
  const dialog = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await expect(dialog).toBeVisible();
  expect(await calls(page)).toEqual({ names: ['Protected source'], executed: [] });
  await dialog.getByLabel('Password', { exact: true }).fill('owned-picker-password');
  await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect
    .poll(() => calls(page))
    .toEqual({ names: ['Protected source', 'Protected source'], executed: ['SELECT 37;'] });
});

test('an imported missing-password flag does not block lazy connection to a passwordless server', async ({
  page,
}) => {
  await seed(page, [profile('trust', 'Imported passwordless source', true)], 'trust');
  await page.getByRole('button', { name: /^Run query/ }).click();
  await expect
    .poll(() => calls(page))
    .toEqual({ names: ['Imported passwordless source'], executed: ['SELECT 1;'] });
  await expect(page.getByRole('dialog', { name: 'Data Sources', exact: true })).not.toBeVisible();
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
    ).__fieldworkTest.emitMenuAction('tools.disconnect'),
  );
  await expect(page.getByText('Not connected', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: /^Run query/ }).click();
  await expect
    .poll(() => calls(page))
    .toEqual({
      names: ['Imported passwordless source', 'Imported passwordless source'],
      executed: ['SELECT 1;', 'SELECT 1;'],
    });
});

test('closing a console during its automatic connection prevents deferred SQL execution', async ({
  page,
}) => {
  await seed(page, [profile('alpha', 'Alpha')], 'alpha');
  await page.evaluate(() => {
    const state = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      __executionHold?: { pending: boolean; release(): void };
    };
    const original = state.__TAURI_INTERNALS__.invoke;
    state.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'connect_database')
        await new Promise<void>((resolve) => {
          state.__executionHold = { pending: true, release: resolve };
        });
      return original(command, args);
    };
  });
  await page.getByRole('button', { name: /^Run query/ }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __executionHold?: { pending: boolean } }).__executionHold
            ?.pending,
      ),
    )
    .toBe(true);
  await page.getByRole('button', { name: 'Close Query 1', exact: true }).click();
  await expect(
    page.getByRole('region', { name: 'No open query files', exact: true }),
  ).toBeVisible();
  await page.evaluate(() =>
    (window as unknown as { __executionHold: { release(): void } }).__executionHold.release(),
  );
  await expect(page.getByText('Connected to postgres', { exact: true })).toBeVisible();
  expect(await calls(page)).toEqual({ names: ['Alpha'], executed: [] });
});

for (const independent of [false, true]) {
  test(`closing and reopening a ${independent ? 'named' : 'shared'} console during connection never resumes its old request`, async ({
    page,
  }) => {
    await seed(
      page,
      [profile('alpha', 'Alpha')],
      'alpha',
      independent ? 'closing-independent' : null,
    );
    await page.evaluate(() => {
      const state = window as unknown as {
        __TAURI_INTERNALS__: {
          invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
        };
        __independentClose: {
          pending: boolean;
          release(): void;
          closed: string[];
          connected: string[];
        };
      };
      const original = state.__TAURI_INTERNALS__.invoke;
      state.__independentClose = { pending: false, release: () => {}, closed: [], connected: [] };
      state.__TAURI_INTERNALS__.invoke = async (command, args) => {
        if (command === 'close_database_session')
          state.__independentClose.closed.push(String(args?.sessionId));
        if (command === 'connect_database') {
          state.__independentClose.connected.push(String(args?.sessionId));
          if (state.__independentClose.connected.length === 1)
            await new Promise<void>((resolve) => {
              state.__independentClose.pending = true;
              state.__independentClose.release = resolve;
            });
        }
        return original(command, args);
      };
    });
    await page.getByRole('button', { name: /^Run query/ }).click();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as { __independentClose: { pending: boolean } }).__independentClose
              .pending,
        ),
      )
      .toBe(true);
    await page.getByRole('button', { name: 'Close Query 1', exact: true }).click();
    await expect(
      page.getByRole('region', { name: 'No open query files', exact: true }),
    ).toBeVisible();
    await page.keyboard.press('Meta+Shift+T');
    await expect(page.getByRole('tab', { name: 'Query 1.sql', exact: true })).toBeVisible();
    await page.evaluate(() =>
      (
        window as unknown as { __independentClose: { release(): void } }
      ).__independentClose.release(),
    );
    if (independent)
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (window as unknown as { __independentClose: { closed: string[] } }).__independentClose
                .closed,
          ),
        )
        .toEqual(['closing-independent']);
    await expect(page.getByRole('button', { name: /^Run query/ })).toBeEnabled();
    expect(await calls(page)).toEqual({ names: ['Alpha'], executed: [] });
    await page.getByRole('button', { name: /^Run query/ }).click();
    await expect
      .poll(() => calls(page))
      .toEqual({ names: independent ? ['Alpha', 'Alpha'] : ['Alpha'], executed: ['SELECT 1;'] });
    const connected = await page.evaluate(
      () =>
        (window as unknown as { __independentClose: { connected: string[] } }).__independentClose
          .connected,
    );
    expect(connected).toHaveLength(independent ? 2 : 1);
    if (independent) {
      expect(connected[1]).not.toBe('closing-independent');
      expect(connected[1]).not.toBe('undefined');
    }
  });
}
