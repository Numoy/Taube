import type { BackupOptions, RestoreOptions } from '../../src/shared/types';
import { editGridCell, gridCell, gridSnapshot, installGridFixture } from './gridSupport';
import { connect, editorText, expect, test } from './fixture';

interface ToolHost {
  __TAURI_INTERNALS__: {
    invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
  };
  __fieldworkTest: { emitMenuAction(id: string): void; executed: string[] };
  pgRequests: {
    command: string;
    args?: {
      requestId: string;
      options: BackupOptions | RestoreOptions;
      config: { name: string; database: string };
    };
  }[];
  pgMode: 'success' | 'hold' | 'error' | 'cancel';
  fileFormat: 'plain' | 'custom';
  stopTool(): void;
}

const backupDialog = (page: import('@playwright/test').Page) =>
  page.getByRole('dialog', { name: 'Back Up Database', exact: true });
const restoreDialog = (page: import('@playwright/test').Page) =>
  page.getByRole('dialog', { name: 'Restore Database', exact: true });
async function open(page: import('@playwright/test').Page, label: string) {
  await page.getByRole('menuitem', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: label, exact: true }).click();
}
async function requests(page: import('@playwright/test').Page) {
  return page.evaluate(() => (window as unknown as ToolHost).pgRequests);
}

test.beforeEach(async ({ page }) => {
  await connect(page);
  await page.evaluate(() => {
    const host = window as unknown as ToolHost;
    host.pgRequests = [];
    host.pgMode = 'success';
    host.fileFormat = 'custom';
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (
        ![
          'backup_database',
          'choose_backup_file',
          'choose_backup_directory',
          'list_backup_contents',
          'restore_database',
          'cancel_database_tool',
          'disconnect_database',
        ].includes(command)
      )
        return invoke(command, args);
      host.pgRequests.push({
        command,
        args: structuredClone(args) as ToolHost['pgRequests'][number]['args'],
      });
      if (command === 'disconnect_database') return invoke(command, args);
      if (command === 'choose_backup_file')
        return host.pgMode === 'cancel'
          ? null
          : {
              path: `/fixture/backup.${host.fileFormat === 'plain' ? 'sql' : 'dump'}`,
              format: host.fileFormat,
              bytes: 9876,
            };
      if (command === 'choose_backup_directory')
        return { path: '/fixture/archive', format: 'directory', bytes: 512 };
      if (command === 'list_backup_contents')
        return [
          { id: 215, label: 'TABLE public birds owner' },
          { id: 3301, label: 'TABLE DATA public birds owner' },
          { id: 216, label: 'TABLE public nests owner' },
        ];
      if (command === 'cancel_database_tool') {
        host.stopTool();
        return true;
      }
      if (host.pgMode === 'hold') {
        await new Promise<void>((resolve) => {
          host.stopTool = resolve;
        });
        throw { message: 'PostgreSQL operation cancelled.' };
      }
      if (host.pgMode === 'error') throw { message: 'pg_restore: incompatible archive version' };
      if (command === 'backup_database')
        return host.pgMode === 'cancel'
          ? null
          : { path: '/fixture/backup.dump', bytes: 9876, warnings: '' };
      return { warnings: '' };
    };
  });
});

test('backup supports all contents and formats with exact context scopes and keeps SQL untouched', async ({
  page,
}) => {
  await page.getByRole('treeitem', { name: 'customers', exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Back Up…', exact: true }).click();
  const dialog = backupDialog(page);
  await expect(dialog.getByLabel('Backup scope')).toHaveValue('table');
  await expect(dialog.getByLabel('Schema', { exact: true })).toHaveValue('public');
  await expect(dialog.getByLabel('Table or view')).toHaveValue('customers');
  for (const format of ['custom', 'plain', 'tar']) {
    await dialog.getByLabel('Format', { exact: true }).selectOption(format);
    await dialog.getByLabel('Contents').selectOption(format === 'plain' ? 'data' : 'all');
    await dialog.getByRole('button', { name: 'Back Up…', exact: true }).click();
    await expect(dialog.getByRole('status')).toContainText('Backup saved');
  }
  const calls = (await requests(page)).filter((item) => item.command === 'backup_database');
  expect(calls.map((item) => (item.args?.options as BackupOptions).format)).toEqual([
    'custom',
    'plain',
    'tar',
  ]);
  expect(calls[0].args).toMatchObject({
    config: { database: 'postgres' },
    options: { scope: { kind: 'table', schema: 'public', table: 'customers' }, content: 'all' },
  });
  expect(
    await page.evaluate(() => (window as unknown as ToolHost).__fieldworkTest.executed),
  ).toEqual([]);
  expect((await requests(page)).some((item) => item.command === 'disconnect_database')).toBe(false);
});

test('restore requires choosing a file and explicit target approval before disconnecting and running', async ({
  page,
}) => {
  await open(page, 'Restore Database…');
  const dialog = restoreDialog(page);
  const restore = dialog.getByRole('button', { name: 'Restore', exact: true });
  await expect(dialog).toContainText('postgres @ localhost:5432');
  await expect(restore).toBeDisabled();
  await dialog.getByRole('button', { name: 'Choose backup file…' }).click();
  await expect(dialog).toContainText('/fixture/backup.dump');
  await expect(restore).toBeDisabled();
  await dialog.getByLabel('I trust this backup', { exact: false }).check();
  await dialog.getByLabel('Drop matching objects before restoring').check();
  await expect(restore).toBeDisabled();
  await dialog.getByLabel('I trust this backup', { exact: false }).check();
  await restore.click();
  await expect(dialog.getByRole('status')).toContainText('Database restored');
  expect((await requests(page)).map((item) => item.command)).toEqual([
    'choose_backup_file',
    'disconnect_database',
    'restore_database',
  ]);
  expect((await requests(page))[2].args).toMatchObject({
    config: { database: 'postgres' },
    options: { clean: true, includeOwner: false, includePrivileges: false, content: 'all' },
  });
  await expect(restore).toBeDisabled();
});

test('plain SQL uses psql and has no misleading archive options', async ({ page }) => {
  await page.evaluate(() => {
    (window as unknown as ToolHost).fileFormat = 'plain';
  });
  await open(page, 'Restore Database…');
  const dialog = restoreDialog(page);
  await dialog.getByRole('button', { name: 'Choose backup file…' }).click();
  await expect(dialog.getByLabel('Contents')).toBeDisabled();
  await expect(dialog.getByLabel('Drop matching objects before restoring')).toHaveCount(0);
  await dialog.getByText('PostgreSQL client tools', { exact: true }).click();
  await dialog.getByLabel('psql path (optional)').fill('/opt/homebrew/bin/psql');
  await dialog.getByLabel('I trust this backup', { exact: false }).check();
  await dialog.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(dialog.getByRole('status')).toContainText('Database restored');
  expect(
    (await requests(page)).find((item) => item.command === 'restore_database')?.args?.options,
  ).toMatchObject({
    file: { format: 'plain' },
    toolPath: '/opt/homebrew/bin/psql',
    clean: false,
    content: 'all',
  });
});

test('pending tools block duplicate and native actions and can be cancelled', async ({ page }) => {
  await open(page, 'Back Up Database…');
  await page.evaluate(() => {
    (window as unknown as ToolHost).pgMode = 'hold';
  });
  const dialog = backupDialog(page);
  await dialog.getByRole('button', { name: 'Back Up…', exact: true }).click();
  await expect(dialog.getByLabel('Format', { exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    for (const action of ['run.statement', 'file.restoreDatabase', 'file.newQuery'])
      (window as unknown as ToolHost).__fieldworkTest.emitMenuAction(action);
  });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel operation' }).click();
  await expect(dialog.getByRole('alert')).toContainText('cancelled');
  await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeEnabled();
  const calls = await requests(page);
  expect(calls.map((item) => item.command)).toEqual(['backup_database', 'cancel_database_tool']);
  expect(calls[0].args?.requestId).toBe(calls[1].args?.requestId);
  expect(
    await page.evaluate(() => (window as unknown as ToolHost).__fieldworkTest.executed),
  ).toEqual([]);
});

test('chooser cancellation and restore errors retain selection without automatic retries', async ({
  page,
}) => {
  await open(page, 'Restore Database…');
  const dialog = restoreDialog(page);
  await page.evaluate(() => {
    (window as unknown as ToolHost).pgMode = 'cancel';
  });
  await dialog.getByRole('button', { name: 'Choose backup file…' }).click();
  await expect(dialog.getByRole('button', { name: 'Restore', exact: true })).toBeDisabled();
  await page.evaluate(() => {
    (window as unknown as ToolHost).pgMode = 'error';
  });
  await dialog.getByRole('button', { name: 'Choose backup file…' }).click();
  await dialog.getByLabel('I trust this backup', { exact: false }).check();
  await dialog.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('incompatible archive version');
  await expect(dialog).toContainText('/fixture/backup.dump');
  await expect(dialog.getByLabel('I trust this backup', { exact: false })).not.toBeChecked();
  expect((await requests(page)).filter((item) => item.command === 'restore_database')).toHaveLength(
    1,
  );
});

test('pending grid drafts and transactions allow backups but block restores', async ({ page }) => {
  await installGridFixture(page);
  await editorText(page, 'SELECT id, display_name, email FROM public.customers;');
  await page.getByRole('button', { name: 'Run query', exact: false }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await editGridCell(page, 0, 1, 'display_name', 'Pending backup edit');
  await page.getByRole('menuitem', { name: 'File', exact: true }).click();
  await expect(
    page.getByRole('menuitem', { name: 'Restore Database…', exact: true }),
  ).toBeDisabled();
  await page.getByRole('menuitem', { name: 'Back Up Database…', exact: true }).click();
  await backupDialog(page).getByRole('button', { name: 'Back Up…', exact: true }).click();
  await expect(backupDialog(page).getByRole('status')).toContainText('Backup saved');
  expect((await gridSnapshot(page)).submits).toEqual([]);
  expect((await gridSnapshot(page)).finishes).toEqual([]);
  await backupDialog(page).getByRole('button', { name: 'Done', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Pending backup edit');
  await page.getByRole('button', { name: 'Submit changes', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Commit transaction', exact: true })).toBeEnabled();
  await page.getByRole('menuitem', { name: 'File', exact: true }).click();
  await expect(
    page.getByRole('menuitem', { name: 'Restore Database…', exact: true }),
  ).toBeDisabled();
  expect((await gridSnapshot(page)).finishes).toEqual([]);
});

test('restoring retains fetched rows as read-only snapshots until the query is rerun', async ({
  page,
}) => {
  await installGridFixture(page);
  await editorText(page, 'SELECT id, display_name, email FROM public.customers;');
  await page.getByRole('button', { name: 'Run query', exact: false }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await open(page, 'Restore Database…');
  const dialog = restoreDialog(page);
  await dialog.getByRole('button', { name: 'Choose backup file…' }).click();
  await dialog.getByLabel('I trust this backup', { exact: false }).check();
  await dialog.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(dialog.getByRole('status')).toContainText('Database restored');
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await expect(
    page.getByText(
      'This result belongs to a previous connection. Run this query again to edit, sort, or page.',
      { exact: true },
    ),
  ).toBeVisible();
  expect((await gridSnapshot(page)).submits).toEqual([]);
  expect((await gridSnapshot(page)).finishes).toEqual([]);
});

test('directory archives, parallel jobs, selected objects and cluster globals reach the native tools exactly', async ({
  page,
}) => {
  await open(page, 'Back Up Database…');
  const backup = backupDialog(page);
  await backup.getByLabel('Format', { exact: true }).selectOption('directory');
  await backup.getByLabel('Parallel jobs').fill('4');
  await backup.getByRole('button', { name: 'Back Up…', exact: true }).click();
  await expect(backup.getByRole('status')).toContainText('Backup saved');
  await backup.getByLabel('Backup scope').selectOption('globals');
  await expect(backup.getByLabel('Format', { exact: true })).toHaveCount(0);
  await expect(backup.getByLabel('pg_dumpall path (optional)')).toBeAttached();
  await backup.getByRole('button', { name: 'Back Up…', exact: true }).click();
  await expect(backup.getByRole('status')).toContainText('Backup saved');
  const backups = (await requests(page))
    .filter((item) => item.command === 'backup_database')
    .map((item) => item.args?.options);
  expect(backups[0]).toMatchObject({ format: 'directory', jobs: 4, scope: { kind: 'database' } });
  expect(backups[1]).toMatchObject({ format: 'plain', globals: true, content: 'all' });
  await backup.getByRole('button', { name: 'Done', exact: true }).click();

  await open(page, 'Restore Database…');
  const restore = restoreDialog(page);
  await restore.getByRole('button', { name: 'Choose backup folder…' }).click();
  await expect(restore.locator('.pg-tools-file')).toContainText('Directory archive');
  const confirm = restore.getByLabel(/I trust this backup/);
  await confirm.check();
  await restore.getByRole('button', { name: 'Select objects to restore…' }).click();
  await expect(confirm).not.toBeChecked();
  await confirm.check();
  await expect(restore.getByRole('button', { name: 'Restore', exact: true })).toBeDisabled();
  await restore.getByLabel('Filter backup objects').fill('birds');
  await expect(
    restore.getByRole('list', { name: 'Backup objects' }).getByRole('listitem'),
  ).toHaveCount(2);
  await restore.getByRole('button', { name: 'Select shown' }).click();
  await expect(confirm).not.toBeChecked();
  await restore.getByLabel('Parallel jobs').fill('2');
  await expect(restore).toContainText('not in one transaction');
  await confirm.check();
  await restore.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(restore.getByRole('status')).toContainText('Database restored');
  const restored = (await requests(page)).find((item) => item.command === 'restore_database')?.args
    ?.options as RestoreOptions;
  expect(restored).toMatchObject({ file: { format: 'directory' }, jobs: 2 });
  expect([...(restored.selected ?? [])].sort()).toEqual([215, 3301]);
});

test('SSH backups and restores use one job and explain why parallel jobs are unavailable', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Data source properties', exact: true }).click();
  const manager = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await manager.getByRole('button', { name: 'SSH/SSL', exact: true }).click();
  await manager.getByRole('checkbox', { name: 'Use SSH tunnel' }).check();
  await manager.getByLabel('SSH host', { exact: true }).fill('bastion.example.test');
  await manager.getByLabel('SSH username', { exact: true }).fill('tunnel_user');
  await manager.getByLabel('SSH authentication', { exact: true }).selectOption('password');
  await manager.getByLabel('SSH password', { exact: true }).fill('synthetic-password');
  await manager.getByText('Host verification', { exact: true }).click();
  await manager
    .getByLabel('Trusted host key fingerprint', { exact: true })
    .fill('SHA256:Zml4dHVyZWhvc3RrZXk');
  await manager.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(manager.getByRole('status').last()).toContainText('macOS Keychain');
  await manager.getByRole('button', { name: 'Cancel', exact: true }).click();
  await open(page, 'Back Up Database…');
  const backup = backupDialog(page);
  await backup.getByLabel('Format', { exact: true }).selectOption('directory');
  await expect(backup.getByLabel('Parallel jobs')).toBeDisabled();
  await expect(backup.getByLabel('Parallel jobs')).toHaveValue('1');
  await expect(backup).toContainText(
    'Parallel jobs are unavailable through an SSH tunnel. This operation uses one job.',
  );
  await backup.getByRole('button', { name: 'Back Up…', exact: true }).click();
  await expect(backup.getByRole('status')).toContainText('Backup saved');
  expect(
    (await requests(page)).find((item) => item.command === 'backup_database')?.args?.options,
  ).toMatchObject({ format: 'directory', jobs: null });
  await backup.getByRole('button', { name: 'Done', exact: true }).click();
  await open(page, 'Restore Database…');
  const restore = restoreDialog(page);
  await restore.getByRole('button', { name: 'Choose backup folder…' }).click();
  await expect(restore.getByLabel('Parallel jobs')).toBeDisabled();
  await expect(restore.getByLabel('Parallel jobs')).toHaveValue('1');
  await expect(restore).toContainText('Restores into this existing database in one transaction.');
  await expect(restore).not.toContainText('not in one transaction');
  await restore.getByLabel(/I trust this backup/).check();
  await restore.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(restore.getByRole('status')).toContainText('Database restored');
  expect(
    (await requests(page)).find((item) => item.command === 'restore_database')?.args?.options,
  ).toMatchObject({ file: { format: 'directory' }, jobs: null });
});
