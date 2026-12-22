import { expect, test } from './fixture';

test('Data Sources supports mTLS fields, Custom command secret, local discovery, and external client import', async ({
  page,
}) => {
  await page.evaluate(() => {
    const native = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const original = native.invoke;
    native.invoke = async (command, args) => {
      if (command === 'discover_local_postgres') {
        return [
          {
            label: 'Postgres.app 17 (localhost:5432)',
            source: 'postgres-app',
            host: 'localhost',
            port: 5432,
            database: 'postgres',
            user: 'tester',
          },
        ];
      }
      if (command === 'import_client_text' || command === 'import_client_file') {
        return {
          sources: [
            {
              id: 'pgservice:reporting',
              config: {
                name: 'reporting',
                host: 'rep.example.test',
                port: 5434,
                database: 'rep',
                user: 'bi',
                password: '',
                tls: 'verifyca',
              },
              sourcePath: null,
              sourceId: 'reporting',
              warnings: [],
              requiresPassword: true,
            },
          ],
          warnings: [],
        };
      }
      return original(command, args);
    };
  });

  await page.getByRole('menuitem', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Data Sources…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await expect(dialog).toBeVisible();

  await dialog.getByLabel('Password source', { exact: true }).selectOption('command');
  await dialog
    .getByLabel('Password command executable', { exact: true })
    .fill('/opt/homebrew/bin/aws');
  await dialog
    .getByLabel('Password command arguments', { exact: true })
    .fill('rds\ngenerate-db-auth-token');

  await dialog.getByText('Advanced connection settings', { exact: true }).click();
  await dialog.getByLabel('Client certificate (mTLS)', { exact: true }).fill('/certs/client.crt');
  await dialog.getByLabel('Client private key (mTLS)', { exact: true }).fill('/certs/client.key');
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(dialog.getByRole('status')).toContainText('Data source saved.');

  await dialog.getByRole('button', { name: 'Import DataGrip', exact: true }).click();
  await dialog.getByText(/Local PostgreSQL discovery/).click();
  await dialog.getByRole('button', { name: 'Scan local PostgreSQL', exact: true }).click();
  await expect(dialog.getByLabel('Discovered local PostgreSQL', { exact: true })).toContainText(
    'Postgres.app 17',
  );
  await dialog
    .getByLabel('Discovered local PostgreSQL', { exact: true })
    .locator('button')
    .first()
    .click();
  await expect(dialog).toContainText('Postgres.app 17');

  await dialog.getByText(/Import from TablePlus/).click();
  await dialog.getByLabel('External client format', { exact: true }).selectOption('pgservice');
  await dialog.getByRole('button', { name: 'Choose client file…', exact: true }).click();
  await dialog
    .getByLabel('External client configuration', { exact: true })
    .fill('[reporting]\nhost=rep.example.test\nport=5434\ndbname=rep\nuser=bi');
  await dialog.getByRole('button', { name: 'Preview client import', exact: true }).click();
  await expect(dialog).toContainText('reporting');
  await expect(dialog).toContainText('bi@rep.example.test:5434/rep');
});
