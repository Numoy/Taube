import type { Page } from '@playwright/test';
import { expect, test } from './fixture';

const sourceRow = (page: Page) => page.locator('.explorer-source[data-key="source:review"]');
const staleTable = (page: Page) =>
  page.locator(
    '.explorer-table[data-key="review:table:%5B%22public%22%2C%22old_server_table%22%5D"]',
  );
const metadata = {
  schemas: ['public'],
  searchPath: ['public'],
  routines: [],
  tables: [
    {
      schema: 'public',
      name: 'old_server_table',
      kind: 'table',
      columns: [{ name: 'id', dataType: 'integer', nullable: false, primaryKey: true }],
    },
  ],
};

async function setup(page: Page) {
  await page.evaluate(() => {
    const profile = {
      id: 'review',
      config: {
        name: 'Review source',
        host: 'old.example.test',
        port: 5432,
        database: 'review_database',
        user: 'postgres',
        password: '',
        tls: 'prefer',
        searchPath: 'public',
        ssh: null,
      },
      sourcePath: null,
      sourceId: null,
      warnings: [],
      requiresPassword: true,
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
            profiles: [profile],
            tabs: [
              {
                id: 'review-query',
                name: 'Query 1',
                sql: 'SELECT 1;',
                savedSql: 'SELECT 1;',
                path: null,
                dataSourceId: 'review',
              },
            ],
            activeTabId: 'review-query',
            history: [],
          },
        ],
      }),
    );
  });
  await page.reload();
  await expect(sourceRow(page)).toBeVisible();
}

async function navigationFailures(page: Page, codes: string[]) {
  await page.evaluate(
    ({ codes, metadata }) => {
      const internal = (
        window as unknown as {
          __TAURI_INTERNALS__: {
            invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
          };
        }
      ).__TAURI_INTERNALS__;
      const invoke = internal.invoke;
      let attempt = 0;
      internal.invoke = (command, args) => {
        if (command !== 'introspect_source') return invoke(command, args);
        const code = codes[attempt++];
        return code
          ? Promise.reject({
              message:
                code === '28P01' ? 'Password authentication failed.' : 'SSH authentication failed.',
              code,
            })
          : Promise.resolve(metadata);
      };
    },
    { codes, metadata },
  );
}

test('delayed introspection cannot attach old server metadata after editing its source target', async ({
  page,
}) => {
  await setup(page);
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
      command === 'introspect_source'
        ? new Promise((resolve) => {
            Object.defineProperty(window, '__releaseReviewMetadata', {
              value: () => resolve(metadata),
            });
          })
        : invoke(command, args);
  }, metadata);
  await sourceRow(page).getByRole('button', { name: 'Expand Review source' }).click();
  await expect(sourceRow(page)).toHaveAttribute('aria-busy', 'true');
  await sourceRow(page).getByRole('button', { name: 'Properties for Review source' }).click();
  await page.getByLabel('Host', { exact: true }).fill('new.example.test');
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(
    page.getByRole('dialog', { name: 'Data Sources', exact: true }).getByRole('status'),
  ).toContainText('Data source saved.');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.evaluate(() =>
    (window as unknown as { __releaseReviewMetadata(): void }).__releaseReviewMetadata(),
  );
  await expect(sourceRow(page)).not.toHaveAttribute('aria-busy', 'true');
  await expect(staleTable(page)).toHaveCount(0);
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const workspace = JSON.parse(localStorage.getItem('test-workspace') ?? '{}') as {
          projects: {
            profiles: { config: { host: string } }[];
            schemaCache?: Record<string, unknown>;
          }[];
        };
        const project = workspace.projects[0];
        return {
          host: project.profiles[0].config.host,
          cache: project.schemaCache?.review ?? null,
        };
      }),
    )
    .toEqual({ host: 'new.example.test', cache: null });
});

test('database password retry that exposes an SSH failure transitions to one settings dialog', async ({
  page,
}) => {
  await setup(page);
  await navigationFailures(page, ['28P01', 'SSH_AUTH_FAILED']);
  await sourceRow(page).getByRole('button', { name: 'Expand Review source' }).click();
  await expect(page.getByRole('dialog', { name: 'Password for Review source' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Database password' }).fill('fixture-password');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Data Sources', exact: true })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(staleTable(page)).toBeVisible();
});

test('SSH settings retry that exposes a database password failure transitions to one credential dialog', async ({
  page,
}) => {
  await setup(page);
  await navigationFailures(page, ['SSH_AUTH_FAILED', '28P01']);
  await sourceRow(page).getByRole('button', { name: 'Expand Review source' }).click();
  await expect(page.getByRole('dialog', { name: 'Data Sources', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Password for Review source' })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await page.getByRole('textbox', { name: 'Database password' }).fill('fixture-password');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(staleTable(page)).toBeVisible();
});

test('editing a connected source target cannot route old session table metadata to its replacement server', async ({
  page,
}) => {
  await setup(page);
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
      command === 'get_schema' ? Promise.resolve(metadata) : invoke(command, args);
  }, metadata);
  await page.getByRole('button', { name: /^Run query/ }).click();
  await expect
    .poll(async () =>
      page.evaluate(
        () =>
          (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest
            .executed.length,
      ),
    )
    .toBe(1);
  await expect(staleTable(page)).toBeVisible();
  await sourceRow(page).getByRole('button', { name: 'Properties for Review source' }).click();
  await page.getByLabel('Host', { exact: true }).fill('new.example.test');
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(
    page.getByRole('dialog', { name: 'Data Sources', exact: true }).getByRole('status'),
  ).toContainText('Data source saved.');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(staleTable(page)).toHaveCount(0);
  const sessionTable = page.locator(
    '.explorer-table[data-key="session:table:%5B%22public%22%2C%22old_server_table%22%5D"]',
  );
  if (await sessionTable.count()) await sessionTable.dblclick();
  await page.clock.install();
  await page.clock.runFor(350);
  expect(
    await page.evaluate(() =>
      (
        window as unknown as { __fieldworkTest: { connected: { host: string }[] } }
      ).__fieldworkTest.connected.map((item) => item.host),
    ),
  ).toEqual(['old.example.test']);
});
