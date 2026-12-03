import type { Page } from '@playwright/test';
import type { ConnectionConfig, CredentialSecrets } from '../../src/shared/types';
import { editorText, expect, newProject, switchProject, test } from './fixture';

const databasePassword = '  Ω owned database password \\ $"  ';
const sshPassword = '  owned SSH password Ω \\  ';
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Data Sources', exact: true });
const state = (page: Page) =>
  page.evaluate(
    () =>
      (
        window as unknown as {
          __fieldworkTest: {
            connected: ConnectionConfig[];
            executed: string[];
            credentialSaves: { secrets: CredentialSecrets }[];
            credentialDeletes: string[];
          };
        }
      ).__fieldworkTest,
  );

async function importSource(page: Page, xml = '<data-sources><data-source /></data-sources>') {
  const manager = dialog(page);
  await manager.getByRole('button', { name: 'Import DataGrip', exact: true }).click();
  await manager.getByLabel('DataGrip XML', { exact: true }).fill(xml);
  await manager.getByRole('button', { name: 'Preview copied XML', exact: true }).click();
  await manager.getByRole('button', { name: 'Import selected (1)', exact: true }).click();
}

async function saveSshSource(page: Page, key = false) {
  await page.getByRole('button', { name: 'Data source properties', exact: true }).click();
  await importSource(page);
  const manager = dialog(page);
  await manager.getByLabel('Password', { exact: true }).fill(databasePassword);
  await manager.getByRole('button', { name: 'SSH/SSL', exact: true }).click();
  await manager.getByRole('checkbox', { name: 'Use SSH tunnel' }).check();
  await manager.getByLabel('SSH host', { exact: true }).fill('bastion.example.test');
  await manager.getByLabel('SSH username', { exact: true }).fill('tunnel_user');
  await manager
    .getByLabel('SSH authentication', { exact: true })
    .selectOption(key ? 'key' : 'password');
  if (key) {
    await manager.getByLabel('Private key file', { exact: true }).fill('/fixture/id_ed25519');
    await manager.getByLabel('Key passphrase', { exact: true }).fill(sshPassword);
  } else await manager.getByLabel('SSH password', { exact: true }).fill(sshPassword);
  await manager.getByText('Host verification', { exact: true }).click();
  await manager
    .getByLabel('Trusted host key fingerprint', { exact: true })
    .fill('SHA256:Zml4dHVyZWhvc3RrZXk');
  await manager.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(manager.getByRole('status').last()).toContainText('macOS Keychain');
}

test('database and SSH passwords restore after restart and lazy execution waits for Keychain', async ({
  page,
}) => {
  await saveSshSource(page);
  await dialog(page).getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(dialog(page)).not.toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () => JSON.parse(localStorage.getItem('test-workspace')!).projects[0].tabs[0].dataSourceId,
      ),
    )
    .toBe('datagrip:fixture');
  await page.reload();
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { holdCredentialLoads(): void } }
    ).__fieldworkTest.holdCredentialLoads(),
  );
  await editorText(page, 'SELECT 19;');
  await page.getByRole('button', { name: 'Run query', exact: false }).click();
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toBeDisabled();
  expect((await state(page)).connected).toHaveLength(0);
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { releaseCredentialLoads(): void } }
    ).__fieldworkTest.releaseCredentialLoads(),
  );
  await expect.poll(async () => (await state(page)).connected.length).toBe(1);
  const connected = (await state(page)).connected[0];
  expect(connected.password).toBe(databasePassword);
  expect(connected.ssh?.password).toBe(sshPassword);
  expect(await page.evaluate(() => localStorage.getItem('test-workspace'))).not.toContain(
    databasePassword,
  );
  expect(await page.evaluate(() => localStorage.getItem('test-workspace'))).not.toContain(
    sshPassword,
  );
});

test('reimport missing SSH metadata preserves manually configured tunnel and target-bound credentials', async ({
  page,
}) => {
  await saveSshSource(page);
  await dialog(page).getByRole('button', { name: 'General', exact: true }).click();
  await dialog(page).getByRole('button', { name: 'Reload from DataGrip', exact: true }).click();
  await dialog(page).getByRole('button', { name: 'Import selected (1)', exact: true }).click();
  await expect(dialog(page).getByLabel('Password', { exact: true })).toHaveValue(databasePassword);
  await dialog(page).getByRole('button', { name: 'SSH/SSL', exact: true }).click();
  await expect(dialog(page).getByRole('checkbox', { name: 'Use SSH tunnel' })).toBeChecked();
  await expect(dialog(page).getByLabel('SSH host', { exact: true })).toHaveValue(
    'bastion.example.test',
  );
  await expect(dialog(page).getByLabel('SSH password', { exact: true })).toHaveValue(sshPassword);
  await dialog(page).getByRole('button', { name: 'Close connection dialog', exact: true }).click();
  await page.reload();
  await page
    .getByRole('button', { name: 'Properties for Imported PostgreSQL', exact: true })
    .click();
  await expect(dialog(page).getByLabel('Password', { exact: true })).toHaveValue(databasePassword);
  await dialog(page).getByRole('button', { name: 'SSH/SSL', exact: true }).click();
  await expect(dialog(page).getByLabel('SSH password', { exact: true })).toHaveValue(sshPassword);
});

test('SSH private key passphrases restore after restart and explicit empty Apply removes saved passphrase', async ({
  page,
}) => {
  await saveSshSource(page, true);
  await dialog(page).getByRole('button', { name: 'Close connection dialog', exact: true }).click();
  await page.reload();
  await page
    .getByRole('button', { name: 'Properties for Imported PostgreSQL', exact: true })
    .click();
  await dialog(page).getByRole('button', { name: 'SSH/SSL', exact: true }).click();
  await expect(dialog(page).getByLabel('Key passphrase', { exact: true })).toHaveValue(sshPassword);
  await dialog(page).getByLabel('Key passphrase', { exact: true }).fill('');
  await dialog(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await dialog(page).getByRole('button', { name: 'Close connection dialog', exact: true }).click();
  await page.reload();
  await page
    .getByRole('button', { name: 'Properties for Imported PostgreSQL', exact: true })
    .click();
  await dialog(page).getByRole('button', { name: 'SSH/SSL', exact: true }).click();
  await expect(dialog(page).getByLabel('Key passphrase', { exact: true })).toHaveValue('');
});

test('Keychain save failure blocks Connect and retains exact draft passwords for retry', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Data source properties', exact: true }).click();
  await dialog(page).getByLabel('Connection name', { exact: true }).fill('Owned failure');
  await dialog(page).getByLabel('Password', { exact: true }).fill(databasePassword);
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { setFailCredentials(value: boolean): void } }
    ).__fieldworkTest.setFailCredentials(true),
  );
  await dialog(page).getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(dialog(page).getByRole('alert')).toContainText('Keychain is locked');
  await expect(dialog(page).getByLabel('Password', { exact: true })).toHaveValue(databasePassword);
  expect((await state(page)).connected).toHaveLength(0);
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { setFailCredentials(value: boolean): void } }
    ).__fieldworkTest.setFailCredentials(false),
  );
  await dialog(page).getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(dialog(page)).not.toBeVisible();
  expect((await state(page)).connected[0].password).toBe(databasePassword);
});

test('project switch clears window memory and restores only current project Keychain credentials', async ({
  page,
}) => {
  await saveSshSource(page);
  await dialog(page).getByRole('button', { name: 'Close connection dialog', exact: true }).click();
  await newProject(page, 'Isolated');
  await page.getByRole('button', { name: 'Data source properties', exact: true }).click();
  await importSource(page);
  await expect(dialog(page).getByLabel('Password', { exact: true })).toHaveValue('');
  await dialog(page).getByRole('button', { name: 'Close connection dialog', exact: true }).click();
  await switchProject(page, 'Default');
  await page
    .getByRole('button', { name: 'Properties for Imported PostgreSQL', exact: true })
    .click();
  await expect(dialog(page).getByLabel('Password', { exact: true })).toHaveValue(databasePassword);
  await dialog(page).getByRole('button', { name: 'SSH/SSL', exact: true }).click();
  await expect(dialog(page).getByLabel('SSH password', { exact: true })).toHaveValue(sshPassword);
});

test('removing a source deletes its Keychain entry and reimport starts with empty credentials', async ({
  page,
}) => {
  await saveSshSource(page);
  await dialog(page).getByRole('button', { name: 'Remove saved data source', exact: true }).click();
  await dialog(page).getByRole('button', { name: 'Remove', exact: true }).click();
  await expect.poll(async () => (await state(page)).credentialDeletes.length).toBe(1);
  await importSource(page);
  await expect(dialog(page).getByLabel('Password', { exact: true })).toHaveValue('');
});

test('explicitly disabled imported SSH clears the tunnel and does not transfer routed credentials to direct connection', async ({
  page,
}) => {
  await saveSshSource(page);
  await importSource(
    page,
    '<data-sources><data-source><ssh-properties><enabled>false</enabled></ssh-properties></data-source></data-sources>',
  );
  await expect(dialog(page).getByLabel('Password', { exact: true })).toHaveValue('');
  await dialog(page).getByRole('button', { name: 'SSH/SSL', exact: true }).click();
  await expect(dialog(page).getByRole('checkbox', { name: 'Use SSH tunnel' })).not.toBeChecked();
});

test('reimport changes database target without transferring its saved password and retains independently matched SSH credentials', async ({
  page,
}) => {
  await saveSshSource(page);
  await dialog(page).getByRole('button', { name: 'General', exact: true }).click();
  await dialog(page).getByLabel('Host', { exact: true }).fill('different.example.test');
  await dialog(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await dialog(page).getByRole('button', { name: 'Reload from DataGrip', exact: true }).click();
  await dialog(page).getByRole('button', { name: 'Import selected (1)', exact: true }).click();
  await expect(dialog(page).getByLabel('Host', { exact: true })).toHaveValue('localhost');
  await expect(dialog(page).getByLabel('Password', { exact: true })).toHaveValue('');
  await dialog(page).getByRole('button', { name: 'SSH/SSL', exact: true }).click();
  await expect(dialog(page).getByLabel('SSH password', { exact: true })).toHaveValue(sshPassword);
});

test('failed Keychain load leaves stored passwords intact and Properties requires a successful retry before editing', async ({
  page,
}) => {
  await saveSshSource(page);
  await dialog(page).getByRole('button', { name: 'Close connection dialog', exact: true }).click();
  await page.reload();
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { setFailCredentials(value: boolean): void } }
    ).__fieldworkTest.setFailCredentials(true),
  );
  await page
    .getByRole('button', { name: 'Properties for Imported PostgreSQL', exact: true })
    .click();
  await expect(dialog(page)).not.toBeVisible();
  await expect(
    page.getByText(
      'macOS Keychain is locked or access was denied. Unlock your login keychain and retry.',
      { exact: true },
    ),
  ).toBeVisible();
  expect((await state(page)).credentialSaves).toHaveLength(0);
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { setFailCredentials(value: boolean): void } }
    ).__fieldworkTest.setFailCredentials(false),
  );
  await page
    .getByRole('button', { name: 'Properties for Imported PostgreSQL', exact: true })
    .click();
  await expect(dialog(page).getByLabel('Password', { exact: true })).toHaveValue(databasePassword);
  await dialog(page).getByRole('button', { name: 'SSH/SSL', exact: true }).click();
  await expect(dialog(page).getByLabel('SSH password', { exact: true })).toHaveValue(sshPassword);
});

async function unresolvedSource(page: Page) {
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('test-workspace')))
    .not.toBeNull();
  await page.evaluate(() => {
    const workspace = JSON.parse(localStorage.getItem('test-workspace')!);
    workspace.projects[0].profiles = [
      {
        id: 'datagrip:fixture',
        config: {
          name: 'Unresolved tunnel',
          host: 'localhost',
          port: 5432,
          database: 'postgres',
          user: 'postgres',
          password: '',
          tls: 'prefer',
          ssh: null,
        },
        sourcePath: '/fixture/dataSources.xml',
        sourceId: 'fixture',
        sshImportState: 'unresolved',
        warnings: ['Blocking: The referenced DataGrip SSH configuration could not be resolved.'],
        requiresPassword: true,
      },
    ];
    workspace.projects[0].tabs[0].dataSourceId = 'datagrip:fixture';
    localStorage.setItem('test-workspace', JSON.stringify(workspace));
  });
  await page.reload();
}

test('unresolved SSH import blocks lazy execute until explicitly reviewed and corrected, then executes once through SSH', async ({
  page,
}) => {
  await unresolvedSource(page);
  await editorText(page, 'SELECT 21;');
  await page.getByRole('button', { name: 'Run query', exact: false }).click();
  await expect(dialog(page)).toBeVisible();
  expect((await state(page)).connected).toHaveLength(0);
  await dialog(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Run query', exact: false }).click();
  await expect(dialog(page)).toBeVisible();
  expect((await state(page)).connected).toHaveLength(0);
  await dialog(page).getByRole('button', { name: 'SSH/SSL', exact: true }).click();
  await dialog(page).getByRole('checkbox', { name: 'Use SSH tunnel' }).check();
  await dialog(page).getByLabel('SSH host', { exact: true }).fill('bastion.example.test');
  await dialog(page).getByLabel('SSH username', { exact: true }).fill('tunnel_user');
  await dialog(page).getByText('Host verification', { exact: true }).click();
  await dialog(page)
    .getByLabel('Trusted host key fingerprint', { exact: true })
    .fill('SHA256:Zml4dHVyZWhvc3RrZXk');
  await dialog(page)
    .getByRole('checkbox', {
      name: 'I have adjusted this connection and handled unsupported settings separately.',
    })
    .check();
  await dialog(page).getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(dialog(page)).not.toBeVisible();
  expect((await state(page)).connected).toHaveLength(1);
  expect((await state(page)).connected[0].ssh?.enabled).toBe(true);
  await expect.poll(async () => (await state(page)).executed).toEqual(['SELECT 21;']);
});

test('unresolved SSH import expansion requests settings and never introspects through a direct connection', async ({
  page,
}) => {
  await unresolvedSource(page);
  await page.getByRole('button', { name: 'Expand Unresolved tunnel', exact: true }).click();
  await expect(dialog(page)).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: { introspected: unknown[] } }).__fieldworkTest
          .introspected.length,
    ),
  ).toBe(0);
  expect((await state(page)).connected).toHaveLength(0);
  await dialog(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Collapse Unresolved tunnel', exact: true }).click();
  await page.getByRole('button', { name: 'Expand Unresolved tunnel', exact: true }).click();
  await expect(dialog(page)).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: { introspected: unknown[] } }).__fieldworkTest
          .introspected.length,
    ),
  ).toBe(0);
});

test('failed project persistence during source removal restores the deleted Keychain entry', async ({
  page,
}) => {
  await saveSshSource(page);
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { setFailWorkspaceSave(value: boolean): void } }
    ).__fieldworkTest.setFailWorkspaceSave(true),
  );
  await dialog(page).getByRole('button', { name: 'Remove saved data source', exact: true }).click();
  await dialog(page).getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(dialog(page).getByRole('alert')).toContainText('Disk is full');
  await expect
    .poll(async () => (await state(page)).credentialSaves.at(-1)?.secrets.password)
    .toBe(databasePassword);
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { setFailWorkspaceSave(value: boolean): void } }
    ).__fieldworkTest.setFailWorkspaceSave(false),
  );
  await dialog(page).getByRole('button', { name: 'Close connection dialog', exact: true }).click();
  await page.reload();
  await page
    .getByRole('button', { name: 'Properties for Imported PostgreSQL', exact: true })
    .click();
  await expect(dialog(page).getByLabel('Password', { exact: true })).toHaveValue(databasePassword);
  await dialog(page).getByRole('button', { name: 'SSH/SSL', exact: true }).click();
  await expect(dialog(page).getByLabel('SSH password', { exact: true })).toHaveValue(sshPassword);
});

test('duplicated sources retain independent Keychain credentials after original source deletion and restart', async ({
  page,
}) => {
  await saveSshSource(page);
  await dialog(page).getByRole('button', { name: 'Duplicate data source', exact: true }).click();
  await dialog(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await dialog(page).getByRole('button', { name: 'Imported PostgreSQL', exact: true }).click();
  await dialog(page).getByRole('button', { name: 'Remove saved data source', exact: true }).click();
  await dialog(page).getByRole('button', { name: 'Remove', exact: true }).click();
  await expect.poll(async () => (await state(page)).credentialDeletes.length).toBe(1);
  await dialog(page).getByRole('button', { name: 'Close connection dialog', exact: true }).click();
  await page.reload();
  await page
    .getByRole('button', { name: 'Properties for Imported PostgreSQL copy', exact: true })
    .click();
  await expect(dialog(page).getByLabel('Password', { exact: true })).toHaveValue(databasePassword);
  await dialog(page).getByRole('button', { name: 'SSH/SSL', exact: true }).click();
  await expect(dialog(page).getByLabel('SSH password', { exact: true })).toHaveValue(sshPassword);
});

test('lazy SSH host-key failure retains its fingerprint and approval retries only introspection', async ({
  page,
}) => {
  await unresolvedSource(page);
  await page.evaluate(() => {
    const workspace = JSON.parse(localStorage.getItem('test-workspace')!);
    const source = workspace.projects[0].profiles[0];
    source.sshImportState = 'configured';
    source.warnings = [];
    source.config.ssh = {
      enabled: true,
      host: 'bastion.example.test',
      port: 22,
      user: 'tunnel_user',
      auth: 'agent',
      privateKey: null,
      password: '',
      passphrase: '',
      knownHostsPath: null,
      hostKeyFingerprint: null,
    };
    localStorage.setItem('test-workspace', JSON.stringify(workspace));
  });
  await page.reload();
  await page.evaluate(() => {
    const internal = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const invoke = internal.invoke;
    internal.invoke = (command, args) =>
      command === 'introspect_source' && !(args?.config as ConnectionConfig).ssh?.hostKeyFingerprint
        ? Promise.reject({
            message: 'SSH server key has not been trusted.',
            code: 'SSH_HOST_KEY_UNKNOWN',
            detail: 'SHA256:Zml4dHVyZWhvc3RrZXk',
          })
        : invoke(command, args);
  });
  await page.getByRole('button', { name: 'Expand Unresolved tunnel', exact: true }).click();
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page).getByRole('alert')).toContainText(
    'SSH server key has not been trusted',
  );
  await expect(
    dialog(page).getByRole('region', { name: 'SSH host verification', exact: true }),
  ).toContainText('SHA256:Zml4dHVyZWhvc3RrZXk');
  await dialog(page)
    .getByRole('checkbox', { name: 'I verified this fingerprint with the server administrator.' })
    .check();
  await dialog(page)
    .getByRole('button', { name: 'Trust fingerprint and connect', exact: true })
    .click();
  await expect(dialog(page)).not.toBeVisible();
  expect((await state(page)).connected).toHaveLength(0);
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: { introspected: unknown[] } }).__fieldworkTest
          .introspected.length,
    ),
  ).toBe(1);
});
