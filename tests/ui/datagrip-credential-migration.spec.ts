import type { Page } from '@playwright/test';
import type { ConnectionConfig, ImportResult } from '../../src/shared/types';
import { connect, editorText, expect, test } from './fixture';

const manager = (page: Page) => page.getByRole('dialog', { name: 'Data Sources', exact: true });
const state = (page: Page) =>
  page.evaluate(
    () =>
      (
        window as unknown as {
          __fieldworkTest: {
            dataGripCredentialImports: string[][];
            connected: ConnectionConfig[];
            executed: string[];
            getDisconnects(): number;
          };
        }
      ).__fieldworkTest,
  );

async function mode(page: Page, value: 'missing' | 'database' | 'all' | 'denied' | 'unresolved') {
  await page.evaluate(
    (value) =>
      (
        window as unknown as { __fieldworkTest: { setDataGripCredentialMode(value: string): void } }
      ).__fieldworkTest.setDataGripCredentialMode(value),
    value,
  );
}
async function preview(
  page: Page,
  auth: 'key' | 'password' = 'password',
  multiple = false,
  copiedXml = false,
) {
  const source = {
    id: 'datagrip:fixture',
    sourceId: 'fixture',
    sourcePath: copiedXml ? null : '/fixture/.idea/dataSources.xml',
    sshImportState: 'configured' as const,
    sshCredentialReference: { id: 'ssh-fixture', host: 'bastion.example.test', port: '22' },
    requiresPassword: true,
    warnings: [],
    config: {
      name: 'Imported PostgreSQL',
      host: 'localhost',
      port: 5432,
      database: 'postgres',
      user: 'postgres',
      password: '',
      tls: 'prefer' as const,
      ssh: {
        enabled: true,
        host: 'bastion.example.test',
        port: 22,
        user: 'tunnel_user',
        auth,
        privateKey: auth === 'key' ? '/fixture/id_ed25519' : null,
        password: '',
        passphrase: '',
        knownHostsPath: null,
        hostKeyFingerprint: 'SHA256:Zml4dHVyZWhvc3RrZXk',
      },
    },
  };
  const result: ImportResult = {
    sources: multiple
      ? [
          source,
          {
            ...source,
            id: 'datagrip:other',
            sourceId: 'other',
            config: { ...source.config, name: 'Other DataGrip source' },
          },
        ]
      : [source],
    warnings: [],
  };
  await page.evaluate(
    (value) =>
      (
        window as unknown as { __fieldworkTest: { setImportPreview(value: ImportResult): void } }
      ).__fieldworkTest.setImportPreview(value),
    result,
  );
  await manager(page).getByRole('button', { name: 'Import DataGrip', exact: true }).click();
  await manager(page).getByLabel('DataGrip XML', { exact: true }).fill('<data-sources />');
  await manager(page).getByRole('button', { name: 'Preview copied XML', exact: true }).click();
}

for (const auth of ['password', 'key'] as const) {
  test(`full import copies database and SSH ${auth === 'key' ? 'passphrase' : 'password'} and restores them after restart`, async ({
    page,
  }) => {
    await mode(page, 'all');
    await page.getByRole('button', { name: 'Data source properties', exact: true }).click();
    await preview(page, auth);
    await expect(
      manager(page).getByRole('checkbox', {
        name: 'Include saved passwords from DataGrip',
        exact: true,
      }),
    ).toBeChecked();
    await manager(page).getByRole('button', { name: 'Import selected (1)', exact: true }).click();
    await expect(
      manager(page).getByRole('status', { name: 'Saved password import results' }),
    ).toContainText(
      `Copied: database password, SSH ${auth === 'key' ? 'key passphrase' : 'password'}.`,
    );
    await expect(manager(page).getByLabel('Password', { exact: true })).toHaveValue(
      'owned migrated database password',
    );
    await manager(page).getByRole('button', { name: 'SSH/SSL', exact: true }).click();
    await expect(
      manager(page).getByLabel(auth === 'key' ? 'Key passphrase' : 'SSH password', { exact: true }),
    ).toHaveValue(`owned migrated SSH ${auth === 'key' ? 'passphrase' : 'password'}`);
    expect((await state(page)).dataGripCredentialImports).toEqual([['datagrip:fixture']]);
    expect((await state(page)).connected).toHaveLength(0);
    expect(await page.evaluate(() => localStorage.getItem('test-workspace'))).not.toContain(
      'owned migrated',
    );
    await manager(page)
      .getByRole('button', { name: 'Close connection dialog', exact: true })
      .click();
    await page.reload();
    await page
      .getByRole('button', { name: 'Properties for Imported PostgreSQL', exact: true })
      .click();
    await expect(manager(page).getByLabel('Password', { exact: true })).toHaveValue(
      'owned migrated database password',
    );
    await manager(page).getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(manager(page)).not.toBeVisible();
    const calls = (await state(page)).connected;
    expect(calls).toHaveLength(1);
    expect(calls[0].password).toBe('owned migrated database password');
    expect(auth === 'key' ? calls[0].ssh?.passphrase : calls[0].ssh?.password).toBe(
      `owned migrated SSH ${auth === 'key' ? 'passphrase' : 'password'}`,
    );
  });
}

test('password opt-out and selected-source scope are honored', async ({ page }) => {
  await mode(page, 'all');
  await page.getByRole('button', { name: 'Data source properties', exact: true }).click();
  await preview(page, 'password', true);
  await manager(page).getByRole('checkbox', { name: 'Other DataGrip source' }).uncheck();
  await manager(page)
    .getByRole('checkbox', { name: 'Include saved passwords from DataGrip', exact: true })
    .uncheck();
  await manager(page).getByRole('button', { name: 'Import selected (1)', exact: true }).click();
  await expect(manager(page).getByLabel('Password', { exact: true })).toHaveValue('');
  expect((await state(page)).dataGripCredentialImports).toEqual([]);
  await manager(page)
    .getByRole('button', { name: 'Import saved passwords from DataGrip', exact: true })
    .click();
  await expect(manager(page).getByLabel('Password', { exact: true })).toHaveValue(
    'owned migrated database password',
  );
  expect((await state(page)).dataGripCredentialImports).toEqual([['datagrip:fixture']]);
});

test('partial migration names copied credentials and keeps existing SSH password', async ({
  page,
}) => {
  await mode(page, 'all');
  await page.getByRole('button', { name: 'Data source properties', exact: true }).click();
  await preview(page);
  await manager(page).getByRole('button', { name: 'Import selected (1)', exact: true }).click();
  await mode(page, 'database');
  await manager(page)
    .getByRole('button', { name: 'Import saved passwords from DataGrip', exact: true })
    .click();
  const result = manager(page).getByRole('status', { name: 'Saved password import results' });
  await expect(result).toContainText('Copied: database password.');
  await expect(result).toContainText('No matching saved SSH credential was found.');
  await manager(page).getByRole('button', { name: 'SSH/SSL', exact: true }).click();
  await expect(manager(page).getByLabel('SSH password', { exact: true })).toHaveValue(
    'owned migrated SSH password',
  );
  await mode(page, 'missing');
  await manager(page)
    .getByRole('button', { name: 'Import saved passwords from DataGrip', exact: true })
    .click();
  await expect(result).toContainText('No saved passwords were copied.');
  await expect(manager(page).getByLabel('Password', { exact: true })).toHaveValue(
    'owned migrated database password',
  );
});

test('denied DataGrip Keychain access preserves imported settings and allows explicit retry', async ({
  page,
}) => {
  await mode(page, 'denied');
  await page.getByRole('button', { name: 'Data source properties', exact: true }).click();
  await preview(page);
  await manager(page).getByRole('button', { name: 'Import selected (1)', exact: true }).click();
  await expect(manager(page).getByRole('alert')).toContainText(
    'Settings imported. Saved passwords could not be copied: macOS Keychain access was denied.',
  );
  await expect(
    manager(page).getByRole('button', { name: 'Imported PostgreSQL', exact: true }),
  ).toBeVisible();
  await expect(manager(page).getByLabel('Host', { exact: true })).toHaveValue('localhost');
  await mode(page, 'all');
  await manager(page)
    .getByRole('button', { name: 'Import saved passwords from DataGrip', exact: true })
    .click();
  await expect(manager(page).getByLabel('Password', { exact: true })).toHaveValue(
    'owned migrated database password',
  );
  await expect(manager(page).getByRole('alert')).not.toBeVisible();
});

test('migration preserves active SQL session and query draft without executing it', async ({
  page,
}) => {
  await connect(page);
  await editorText(page, 'SELECT 99;');
  const before = await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { connected: unknown[]; getDisconnects(): number } }
    ).__fieldworkTest.getDisconnects(),
  );
  await mode(page, 'all');
  await page.getByRole('button', { name: 'Data source properties', exact: true }).click();
  await preview(page);
  await manager(page).getByRole('button', { name: 'Import selected (1)', exact: true }).click();
  await expect(manager(page).getByLabel('Password', { exact: true })).toHaveValue(
    'owned migrated database password',
  );
  await manager(page).getByRole('button', { name: 'Close connection dialog', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toHaveText('SELECT 99;');
  expect((await state(page)).connected).toHaveLength(1);
  expect((await state(page)).executed).toEqual([]);
  expect(
    await page.evaluate(() =>
      (
        window as unknown as { __fieldworkTest: { getDisconnects(): number } }
      ).__fieldworkTest.getDisconnects(),
    ),
  ).toBe(before);
});

test('copied XML imports saved credentials without a file path and supports retry after restart', async ({
  page,
}) => {
  await mode(page, 'all');
  await page.getByRole('button', { name: 'Data source properties', exact: true }).click();
  await preview(page, 'password', false, true);
  await manager(page).getByRole('button', { name: 'Import selected (1)', exact: true }).click();
  await expect(manager(page).getByLabel('Password', { exact: true })).toHaveValue(
    'owned migrated database password',
  );
  await expect(
    manager(page).getByText('DataGrip source: Copied XML · fixture', { exact: true }),
  ).toBeVisible();
  await expect(
    manager(page).getByRole('button', { name: 'Reload from DataGrip', exact: true }),
  ).not.toBeVisible();
  expect((await state(page)).dataGripCredentialImports).toEqual([['datagrip:fixture']]);
  expect(
    await page.evaluate(
      () => JSON.parse(localStorage.getItem('test-workspace')!).projects[0].profiles[0].sourcePath,
    ),
  ).toBeNull();
  await manager(page).getByRole('button', { name: 'Close connection dialog', exact: true }).click();
  await page.reload();
  await mode(page, 'all');
  await page
    .getByRole('button', { name: 'Properties for Imported PostgreSQL', exact: true })
    .click();
  await manager(page)
    .getByRole('button', { name: 'Import saved passwords from DataGrip', exact: true })
    .click();
  await expect(
    manager(page).getByRole('status', { name: 'Saved password import results' }),
  ).toContainText('Copied: database password, SSH password.');
  expect((await state(page)).dataGripCredentialImports).toEqual([['datagrip:fixture']]);
  expect((await state(page)).connected).toHaveLength(0);
});

test('copied XML unmatched origin reports no copied credentials and retains settings for retry', async ({
  page,
}) => {
  await mode(page, 'unresolved');
  await page.getByRole('button', { name: 'Data source properties', exact: true }).click();
  await preview(page, 'password', false, true);
  await manager(page).getByRole('button', { name: 'Import selected (1)', exact: true }).click();
  const result = manager(page).getByRole('status', { name: 'Saved password import results' });
  await expect(result).toContainText('No saved passwords were copied.');
  await expect(result).toContainText(
    'The original DataGrip source could not be matched by ID and connection settings.',
  );
  await expect(result).not.toContainText('Copied:');
  await expect(manager(page).getByLabel('Password', { exact: true })).toHaveValue('');
  await expect(
    manager(page).getByRole('button', { name: 'Imported PostgreSQL', exact: true }),
  ).toBeVisible();
  expect((await state(page)).dataGripCredentialImports).toEqual([['datagrip:fixture']]);
  expect((await state(page)).connected).toHaveLength(0);
  await mode(page, 'all');
  await manager(page)
    .getByRole('button', { name: 'Import saved passwords from DataGrip', exact: true })
    .click();
  await expect(manager(page).getByLabel('Password', { exact: true })).toHaveValue(
    'owned migrated database password',
  );
});
