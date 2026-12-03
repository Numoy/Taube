import type { Page } from '@playwright/test';
import type {
  PortableProject,
  ProjectSqlFile,
  ProjectWorkspace,
  WorkspaceState,
} from '../../src/shared/types';
import { editorText, expect, test } from './fixture';

interface TransferHost {
  __TAURI_INTERNALS__: {
    invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
  };
  __fieldworkTest: {
    executed: string[];
    connected: unknown[];
    credentialSaves: unknown[];
    credentialLoads: unknown[];
    openedWindows: string[];
  };
  projectTransfers: { command: string; args?: Record<string, unknown> }[];
}

function packageFixture(): PortableProject {
  return {
    format: 'birdsql-project',
    version: 1,
    preferences: {
      theme: 'light',
      editorFontSize: 19,
      density: 'comfortable',
      defaultPageSize: 1000,
      executionBehavior: 'script',
    },
    project: {
      id: 'default',
      name: 'Default',
      activeTabId: 'query-two',
      profiles: [
        {
          id: 'source-original',
          config: {
            name: 'Imported staging',
            host: 'synthetic.invalid',
            port: 5432,
            database: 'postgres',
            user: 'tester',
            password: 'synthetic-database-secret',
            tls: 'require',
            environment: 'staging',
            readOnly: true,
            credentialSources: {
              databasePassword: { provider: 'environment', variable: 'STAGING_DATABASE_PASSWORD' },
            },
            ssh: {
              enabled: true,
              host: 'synthetic-ssh.invalid',
              port: 22,
              user: 'tunnel',
              auth: 'password',
              privateKey: null,
              password: 'synthetic-ssh-secret',
              passphrase: 'synthetic-key-secret',
              knownHostsPath: null,
              hostKeyFingerprint: null,
            },
          },
          sourceId: 'datagrip-original',
          sourcePath: '/synthetic/datagrip.xml',
          sshCredentialReference: {
            id: 'synthetic-reference',
            host: 'synthetic-ssh.invalid',
            port: '22',
          },
          warnings: [],
          requiresPassword: true,
        },
      ],
      tabs: [
        {
          id: 'default-query',
          name: 'First',
          sql: 'SELECT 41;',
          savedSql: '',
          path: '/synthetic/first.sql',
          dataSourceId: 'source-original',
          databaseSessionId: 'session-original',
          transactionInterrupted: true,
        },
        {
          id: 'query-two',
          name: 'Second',
          sql: 'SELECT 42;',
          savedSql: 'SELECT 40;',
          path: '/synthetic/second.sql',
          dataSourceId: 'source-original',
          databaseSessionId: 'session-original',
          selectedPinnedResultId: 'result-original',
        },
      ],
      history: [{ sql: 'SELECT synthetic_private_history;', time: 'now', duration: 1 }],
      schemaCache: {},
    },
  };
}

async function installTransferMock(
  page: Page,
  value: PortableProject,
  files: ProjectSqlFile[] = [],
  projectId = 'default',
  aliases: Record<string, string> = {},
) {
  await page.evaluate(
    ({ value, files, projectId, aliases }) => {
      const host = window as unknown as TransferHost;
      const invoke = host.__TAURI_INTERNALS__.invoke;
      host.projectTransfers = [];
      host.__TAURI_INTERNALS__.invoke = async (command, args) => {
        if (
          [
            'export_project_package',
            'import_project_package',
            'create_project',
            'project_sql_files',
          ].includes(command)
        )
          host.projectTransfers.push({ command, args: structuredClone(args) });
        if (command === 'import_project_package') return structuredClone(value);
        if (command === 'export_project_package') return true;
        if (command === 'project_sql_files')
          return { projectId, roots: [], files, aliases, warnings: [], truncated: false };
        return invoke(command, args);
      };
    },
    { value, files, projectId, aliases },
  );
}

async function openTransfer(page: Page, mode: 'Import' | 'Export') {
  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  await page.getByRole('menuitem', { name: `${mode} Project…`, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: `${mode} project`, exact: true });
  await expect(dialog).toBeVisible();
  if (mode === 'Import')
    await dialog.getByRole('button', { name: 'Choose project file…', exact: true }).click();
  return dialog;
}

test('importing through Projects remaps every identity and opens drafts without credentials or SQL replay', async ({
  page,
}) => {
  const value = packageFixture();
  await installTransferMock(page, value);
  const dialog = await openTransfer(page, 'Import');
  await expect(dialog.getByLabel('Imported project name')).toHaveValue('Default (2)');
  await expect(
    dialog.getByLabel('Apply included application preferences on this Mac'),
  ).not.toBeChecked();
  await dialog.getByRole('button', { name: 'Import as new project', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toContainText(
    'Default (2)',
  );
  const created = await page.evaluate(
    () =>
      (window as unknown as TransferHost).projectTransfers.find(
        (call) => call.command === 'create_project',
      )!.args!.project as ProjectWorkspace,
  );
  expect(created.id).not.toBe(value.project.id);
  expect(created.profiles[0].id).not.toBe('source-original');
  expect(new Set(created.tabs.map((tab) => tab.id)).size).toBe(2);
  expect(
    created.tabs.every((tab) => !value.project.tabs.some((original) => original.id === tab.id)),
  ).toBe(true);
  expect(created.tabs.map((tab) => tab.dataSourceId)).toEqual([
    created.profiles[0].id,
    created.profiles[0].id,
  ]);
  expect(created.tabs[0].databaseSessionId).toBe(created.tabs[1].databaseSessionId);
  expect(created.tabs[0].databaseSessionId).not.toBe('session-original');
  expect(created.activeTabId).toBe(created.tabs[1].id);
  expect(created.tabs.map((tab) => tab.sql)).toEqual(['SELECT 41;', 'SELECT 42;']);
  expect(
    created.tabs.every(
      (tab) =>
        tab.path === null &&
        tab.transactionInterrupted === false &&
        tab.recoveredEdits?.length === 0 &&
        tab.pinnedResultRecipes?.length === 0 &&
        tab.selectedPinnedResultId === null,
    ),
  ).toBe(true);
  expect(created.profiles[0]).toMatchObject({
    sourceId: null,
    sourcePath: null,
    sshCredentialReference: null,
    config: {
      password: '',
      readOnly: true,
      environment: 'staging',
      credentialSources: {
        databasePassword: { provider: 'environment', variable: 'STAGING_DATABASE_PASSWORD' },
      },
      ssh: { password: '', passphrase: '' },
    },
  });
  expect(created.history).toEqual([]);
  expect(created.schemaCache).toEqual({});
  const trace = await page.evaluate(() => {
    const host = window as unknown as TransferHost;
    return {
      executed: host.__fieldworkTest.executed,
      connected: host.__fieldworkTest.connected,
      credentialSaves: host.__fieldworkTest.credentialSaves,
      credentialLoads: host.__fieldworkTest.credentialLoads,
      workspace: JSON.parse(localStorage.getItem('test-workspace')!) as WorkspaceState,
    };
  });
  expect(trace.executed).toEqual([]);
  expect(trace.connected).toEqual([]);
  expect(trace.credentialSaves).toEqual([]);
  expect(trace.credentialLoads).toEqual([]);
  expect(trace.workspace.projects.find((project) => project.id === 'default')?.tabs[0].sql).toBe(
    'SELECT current_database(), current_user;\n',
  );
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText('SELECT 42;');
});

test('imported preferences require opt-in and a separate project window preserves this workspace', async ({
  page,
}) => {
  await installTransferMock(page, packageFixture());
  const dialog = await openTransfer(page, 'Import');
  await dialog.getByLabel('Open in a new window').check();
  await dialog.getByLabel('Apply included application preferences on this Mac').check();
  await dialog.getByRole('button', { name: 'Import as new project', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toContainText(
    'Default',
  );
  const result = await page.evaluate(() => {
    const host = window as unknown as TransferHost;
    return {
      created: host.projectTransfers.find((call) => call.command === 'create_project')!.args!,
      windows: host.__fieldworkTest.openedWindows,
      preferences: JSON.parse(localStorage.getItem('birdsql-preferences')!),
      workspace: JSON.parse(localStorage.getItem('test-workspace')!) as WorkspaceState,
      executed: host.__fieldworkTest.executed,
    };
  });
  expect(result.created.separateWindow).toBe(true);
  expect(result.windows).toEqual([(result.created.project as ProjectWorkspace).id]);
  expect(result.workspace.activeProjectId).toBe('default');
  expect(result.workspace.projects).toHaveLength(2);
  expect(result.preferences).toMatchObject({
    theme: 'light',
    editorFontSize: 19,
    defaultPageSize: 1000,
    executionBehavior: 'script',
  });
  expect(result.executed).toEqual([]);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

test('a persisted import closes successfully when its new window fails and opens the saved drafts on recovery', async ({
  page,
}) => {
  await installTransferMock(page, packageFixture());
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { setFailProjectWindow(value: boolean): void } }
    ).__fieldworkTest.setFailProjectWindow(true),
  );
  const dialog = await openTransfer(page, 'Import');
  await dialog.getByLabel('Open in a new window').check();
  await dialog.getByLabel('Apply included application preferences on this Mac').check();
  await dialog.getByRole('button', { name: 'Import as new project', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  const warning = page.getByRole('status', { name: 'Project saved', exact: true });
  await expect(warning).toContainText('“Default (2)” was saved.');
  await warning.getByRole('button', { name: 'Open saved project', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toContainText(
    'Default (2)',
  );
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText('SELECT 42;');
  await expect(warning).not.toBeVisible();
  const result = await page.evaluate(() => {
    const host = window as unknown as TransferHost;
    return {
      creates: host.projectTransfers.filter((call) => call.command === 'create_project').length,
      workspace: JSON.parse(localStorage.getItem('test-workspace')!) as WorkspaceState,
      executed: host.__fieldworkTest.executed,
    };
  });
  expect(result.creates).toBe(1);
  expect(result.workspace.projects).toHaveLength(2);
  expect(result.workspace.projects[1].tabs.map((tab) => tab.sql)).toEqual([
    'SELECT 41;',
    'SELECT 42;',
  ]);
  expect(result.executed).toEqual([]);
});

test('export captures unsaved SQL and attached files while excluding private state and optional preferences', async ({
  page,
}) => {
  const value = packageFixture();
  value.project.tabs.forEach((tab) => {
    tab.transactionInterrupted = false;
    tab.selectedPinnedResultId = null;
  });
  await page.evaluate(
    (project) =>
      localStorage.setItem(
        'test-workspace',
        JSON.stringify({ version: 1, activeProjectId: project.id, projects: [project] }),
      ),
    value.project,
  );
  await page.reload();
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toBeEnabled();
  await editorText(page, 'SELECT unsaved_current_document;');
  await installTransferMock(
    page,
    value,
    [
      { path: '/canonical/second.sql', name: 'second.sql', sql: 'SELECT stale_disk_copy;' },
      { path: '/synthetic/extra.sql', name: 'extra.sql', sql: 'SELECT attached_document;' },
    ],
    'default',
    { '/synthetic/second.sql': '/canonical/second.sql' },
  );
  const dialog = await openTransfer(page, 'Export');
  await dialog.getByLabel('Include application preferences').uncheck();
  await dialog.getByLabel('Include SQL files from attached project folders').check();
  await expect(dialog).toContainText('2 folder files found');
  await dialog.getByRole('button', { name: 'Export project…', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const result = await page.evaluate(
    () =>
      (window as unknown as TransferHost).projectTransfers.find(
        (call) => call.command === 'export_project_package',
      )!.args!.package as PortableProject,
  );
  expect(result.project.id).toBe('default');
  expect(result.project.tabs.map((tab) => tab.sql)).toEqual([
    'SELECT 41;',
    'SELECT unsaved_current_document;',
    'SELECT attached_document;',
  ]);
  expect(result.preferences).toEqual({});
  expect(result.project.profiles[0].config.credentialSources?.databasePassword).toEqual({
    provider: 'environment',
    variable: 'STAGING_DATABASE_PASSWORD',
  });
  const serialized = JSON.stringify(result);
  for (const excluded of [
    'synthetic-database-secret',
    'synthetic-ssh-secret',
    'synthetic-key-secret',
    'synthetic_private_history',
    'stale_disk_copy',
    '/synthetic/',
  ])
    expect(serialized).not.toContain(excluded);
});

test('attached file export rejects a response from a different project and retains the captured project', async ({
  page,
}) => {
  await editorText(page, 'SELECT captured_origin;');
  await installTransferMock(
    page,
    packageFixture(),
    [{ path: '/other-project/private.sql', name: 'private.sql', sql: 'SELECT wrong_project;' }],
    'another-project',
  );
  const dialog = await openTransfer(page, 'Export');
  await dialog.getByLabel('Include SQL files from attached project folders').click();
  await expect(dialog.getByRole('alert')).toContainText(
    'Some SQL files could not be read completely',
  );
  await expect(
    dialog.getByLabel('Include SQL files from attached project folders'),
  ).not.toBeChecked();
  await dialog.getByRole('button', { name: 'Export project…', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const result = await page.evaluate(
    () =>
      (window as unknown as TransferHost).projectTransfers.find(
        (call) => call.command === 'export_project_package',
      )!.args!.package as PortableProject,
  );
  expect(result.project.id).toBe('default');
  expect(result.project.tabs.map((tab) => tab.sql)).toEqual(['SELECT captured_origin;']);
  expect(result.preferences.theme).toBe('dark');
  expect(JSON.stringify(result)).not.toContain('wrong_project');
});
