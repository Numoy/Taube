import { expect, test } from './coverage';
import type { ConnectionConfig, CredentialSecrets } from '../../src/shared/types';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const profile = (id: string, name: string) => ({
      id,
      config: {
        name,
        host: `${id}.test`,
        port: 5432,
        database: 'postgres',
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
    });
    let workspace = {
      version: 1,
      activeProjectId: 'sidebar',
      projects: [
        {
          id: 'sidebar',
          name: 'Sidebar verification',
          profiles: [
            profile('first', 'Alpha'),
            profile('second', 'Middle'),
            profile('third', 'Zulu'),
          ],
          tabs: [
            { id: 'query', name: 'Query 1', sql: 'SELECT 1;', savedSql: 'SELECT 1;', path: null },
          ],
          activeTabId: 'query',
          history: [],
        },
      ],
    };
    const credentials = new Map<string, { config: ConnectionConfig; secrets: CredentialSecrets }>();
    const callbacks = new Map<number, (event: unknown) => void>();
    let nextCallback = 0;
    Object.defineProperty(window, '__TAURI_EVENT_PLUGIN_INTERNALS__', {
      value: { unregisterListener: () => undefined },
    });
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      value: {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
        transformCallback: (callback: (event: unknown) => void) => {
          const id = ++nextCallback;
          callbacks.set(id, callback);
          return id;
        },
        unregisterCallback: (id: number) => callbacks.delete(id),
        invoke: async (command: string, args?: Record<string, unknown>) => {
          if (command === 'plugin:event|listen') return 1;
          if (command === 'update_status')
            return {
              revision: 0,
              phase: 'idle',
              currentVersion: '0.0.0',
              availableVersion: null,
              notes: null,
              downloaded: 0,
              total: null,
              error: null,
              enabled: false,
            };
          if (command === 'assistant_status') return { models: [], busy: false, memoryGB: 16 };
          if (command === 'ai_cloud_status')
            return {
              config: {
                enabled: false,
                approvedForSqlSchema: false,
                baseUrl: '',
                model: '',
                inlineModel: '',
                secretSource: null,
              },
              sessionKeyPresent: false,
              revision: 0,
            };
          if (command === 'load_workspace') return workspace;
          if (['load_credentials', 'save_credentials', 'delete_credentials'].includes(command)) {
            const id = String(args?.profileId);
            if (
              !workspace.projects
                .find((project) => project.id === workspace.activeProjectId)
                ?.profiles.some((profile) => profile.id === id)
            )
              throw 'This data source does not belong to the current project.';
            const key = `${workspace.activeProjectId}:${id}`;
            if (command === 'delete_credentials') {
              credentials.delete(key);
              return undefined;
            }
            const config = args?.config as ConnectionConfig;
            if (command === 'save_credentials') {
              credentials.set(key, { config, secrets: args?.secrets as CredentialSecrets });
              return undefined;
            }
            const saved = credentials.get(key);
            const routing = (value: ConnectionConfig) =>
              value.ssh?.enabled ? [value.ssh.host, value.ssh.port, value.ssh.user] : null;
            const dbTarget = (value: ConnectionConfig) =>
              JSON.stringify([value.host, value.port, value.database, value.user, routing(value)]);
            const sshTarget = (value: ConnectionConfig) =>
              value.ssh?.enabled
                ? JSON.stringify([routing(value), value.ssh.auth, value.ssh.privateKey])
                : null;
            return {
              password:
                saved && dbTarget(saved.config) === dbTarget(config) ? saved.secrets.password : '',
              sshPassword:
                saved && sshTarget(saved.config) === sshTarget(config)
                  ? saved.secrets.sshPassword
                  : '',
              sshPassphrase:
                saved && sshTarget(saved.config) === sshTarget(config)
                  ? saved.secrets.sshPassphrase
                  : '',
            };
          }
          if (command === 'save_workspace') {
            workspace = args?.workspace as typeof workspace;
            return workspace;
          }
          if (command === 'connect_database') {
            const config = args?.config as Record<string, unknown>;
            return {
              name: config.name,
              database: 'postgres',
              user: 'postgres',
              host: 'localhost',
              port: 5432,
              serverVersion: '17',
            };
          }
          if (command === 'get_schema' || command === 'introspect_source')
            return {
              schemas: ['public'],
              searchPath: ['public'],
              routines: [
                { schema: 'public', name: 'total_orders', arguments: '', returnType: 'integer' },
              ],
              tables: [
                {
                  schema: 'public',
                  name: 'customers',
                  kind: 'table',
                  columns: [
                    { name: 'id', dataType: 'integer', primaryKey: true, nullable: false },
                    { name: 'display_name', dataType: 'text', primaryKey: false, nullable: true },
                  ],
                },
                {
                  schema: 'public',
                  name: 'orders',
                  kind: 'table',
                  columns: [{ name: 'id', dataType: 'integer', primaryKey: true, nullable: false }],
                },
              ],
            };
          if (command === 'execute_query' || command === 'open_table')
            return {
              statements: [
                { command: 'SELECT', columns: [], rows: [], rowCount: 0, truncated: false },
              ],
              durationMs: 1,
              notices: [],
            };
          return undefined;
        },
      },
    });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Properties for Middle' }).click();
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByText('Connected to postgres', { exact: true })).toBeVisible();
});

test('keeps sources in order and navigates the database hierarchy from the keyboard', async ({
  page,
}) => {
  const tree = page.getByRole('tree', { name: 'Sidebar verification database objects' });
  await expect(tree.locator('.explorer-source .explorer-node')).toHaveText([
    'Alpha',
    'Middle1',
    'Zulu',
  ]);
  await expect(page.getByLabel('Filter database objects')).toHaveCount(0);
  const source = tree.getByRole('treeitem', { name: 'Middle', exact: true });
  await source.focus();
  await page.keyboard.press('ArrowRight');
  await expect(tree.getByRole('treeitem', { name: 'postgres', exact: true })).toBeFocused();
  const unhandled = await page.evaluate(() => {
    const event = new CustomEvent('birdsql-explorer-command', {
      detail: { command: 'view.refresh', handled: false },
    });
    window.dispatchEvent(event);
    return (event.detail as { handled: boolean }).handled;
  });
  expect(unhandled).toBe(false);
  await page.keyboard.press('ArrowRight');
  await expect(tree.getByRole('treeitem', { name: 'public', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(tree.getByRole('treeitem', { name: 'tables', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(tree.getByRole('treeitem', { name: 'customers', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('button', { name: 'display_name: text' })).toBeVisible();
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('button', { name: 'display_name: text' })).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('tab', { name: /^customers\.sql/ })).toBeVisible();
  await page.getByRole('button', { name: 'Collapse all database objects' }).click();
  await expect(tree.getByRole('treeitem')).toHaveCount(3);
  await page.getByRole('button', { name: 'Expand all database objects' }).click();
  await expect(page.getByRole('button', { name: 'display_name: text' })).toHaveCount(3);
  await expect(page.getByRole('button', { name: 'display_name: text' }).first()).toBeVisible();
});

test('view options change grouping, column details, search, and toolbar visibility', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Expand public.customers' }).click();
  await expect(page.locator('.explorer-column-type')).toHaveText(['integer', 'text']);
  await page.getByRole('button', { name: 'Database view options' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Show Column Types' }).click();
  await expect(page.locator('.explorer-column-type')).toHaveCount(0);
  await page.getByRole('button', { name: 'Database view options' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Group Schema Objects' }).click();
  await expect(page.locator('.explorer-folder')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'customers', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Database view options' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Show Search Field' }).click();
  await page.getByLabel('Filter database objects').fill('orders');
  await expect(page.getByRole('button', { name: 'customers', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'orders', exact: true })).toBeVisible();
  await page.getByLabel('Filter database objects').press('Escape');
  await expect(page.getByLabel('Filter database objects')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'customers', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Database Explorer options' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Show Toolbar' }).click();
  await expect(page.getByRole('toolbar', { name: 'Database Explorer toolbar' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Database Explorer options' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Show Toolbar' }).click();
  await expect(page.getByRole('toolbar', { name: 'Database Explorer toolbar' })).toBeVisible();
  await page.getByRole('button', { name: 'Database view options' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Group Schema Objects' }).click();
  await page.getByRole('button', { name: 'Database view options' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Show Column Types' }).click();
  await page.screenshot({ path: 'BirdSQL-sidebar.png' });
});
