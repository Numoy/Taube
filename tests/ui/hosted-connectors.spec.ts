import { chooseExplorerEntry, expect, test } from './fixture';
import type { ConnectionConfig } from '../../src/shared/types';

test('Supabase quick connect fills routing and asks for a placeholder password separately', async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 650 });
  await expect(page.getByRole('button', { name: 'Explorer', exact: true })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await page.getByRole('button', { name: 'Explorer', exact: true }).click();
  await page.getByRole('button', { name: 'Connect database', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await expect(dialog.getByLabel('Connection URL', { exact: true })).toBeFocused();
  await dialog.getByRole('button', { name: 'Supabase', exact: true }).click();
  await expect(dialog.getByText(/IPv4-only network/)).toBeVisible();
  await dialog
    .getByLabel('Connection URL', { exact: true })
    .fill(
      'postgres://postgres.owned:[YOUR-PASSWORD]@aws-0-eu-central-1.pooler.supabase.com:5432/postgres',
    );
  await expect(dialog.getByRole('button', { name: 'Connect', exact: true })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Test Connection', exact: true })).toBeDisabled();
  await dialog.getByLabel('Connection URL', { exact: true }).press('Enter');
  await expect(dialog.getByLabel('Host', { exact: true })).toHaveValue(
    'aws-0-eu-central-1.pooler.supabase.com',
  );
  await expect(dialog.getByLabel('User', { exact: true })).toHaveValue('postgres.owned');
  await expect(dialog.getByLabel('Password', { exact: true })).toBeFocused();
  await expect(dialog.getByLabel('Password', { exact: true })).toHaveValue('');
  await expect(dialog.getByLabel('TLS', { exact: true })).toHaveValue('verify');
  await dialog.getByLabel('Password source', { exact: true }).selectOption('onepassword');
  await dialog
    .getByLabel('Password 1Password reference', { exact: true })
    .fill('op://owned/supabase/password');
  await expect(dialog.getByRole('button', { name: 'Connect', exact: true })).toBeInViewport();
  await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  const config = await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { connected: ConnectionConfig[] } }
    ).__fieldworkTest.connected.at(-1),
  );
  expect(config).toMatchObject({
    host: 'aws-0-eu-central-1.pooler.supabase.com',
    user: 'postgres.owned',
    port: 5432,
    password: '',
    credentialSources: {
      databasePassword: { provider: 'onepassword', reference: 'op://owned/supabase/password' },
    },
  });
});

test('Neon auto-detection preserves TLS and required channel binding without saving a URL password in settings', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Connect database', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await dialog
    .getByLabel('Connection URL', { exact: true })
    .fill(
      "psql 'postgresql://owned:synthetic-neon-secret@ep-owned.eu-central-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require'",
    );
  await dialog.getByRole('button', { name: 'Use URL', exact: true }).click();
  await expect(dialog.getByLabel('Connection name', { exact: true })).toHaveValue('Neon · neondb');
  await dialog.getByText('Advanced connection settings', { exact: true }).click();
  await expect(dialog.getByLabel('Channel binding', { exact: true })).toHaveValue('require');
  await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
  const config = await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { connected: ConnectionConfig[] } }
    ).__fieldworkTest.connected.at(-1),
  );
  expect(config).toMatchObject({
    channelBinding: 'require',
    password: 'synthetic-neon-secret',
    tls: 'require',
  });
  expect(await page.evaluate(() => localStorage.getItem('test-workspace'))).not.toContain(
    'synthetic-neon-secret',
  );
  await chooseExplorerEntry(page, 'Data Sources…');
  await expect(dialog.getByLabel('Channel binding', { exact: true })).toHaveValue('require');
});

test('Railway accepts a public URL and retains its external proxy port', async ({ page }) => {
  await page.getByRole('button', { name: 'Connect database', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await dialog.getByRole('button', { name: 'Railway', exact: true }).click();
  await dialog
    .getByLabel('Connection URL', { exact: true })
    .fill(
      'DATABASE_PUBLIC_URL="postgres://owned:synthetic-secret@owned.proxy.rlwy.net:16789/railway"',
    );
  await dialog.getByRole('button', { name: 'Use URL', exact: true }).click();
  await expect(dialog.getByLabel('Port', { exact: true })).toHaveValue('16789');
  await dialog.getByRole('button', { name: 'Test Connection', exact: true }).click();
  await expect(dialog.getByText(/Connection successful/)).toBeVisible();
});

test('an unapplied URL cannot connect or save an unrelated target and can be cleared after confirmation', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Connect database', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await dialog.getByLabel('Connection name', { exact: true }).fill('Manual draft');
  await dialog
    .getByLabel('Connection URL', { exact: true })
    .fill('postgres://owned@db.example.test/other');
  await expect(dialog.getByRole('button', { name: 'Connect', exact: true })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  const confirmation = dialog.getByRole('alertdialog', {
    name: 'Unsaved data source changes',
    exact: true,
  });
  await confirmation.getByRole('button', { name: 'Apply changes', exact: true }).click();
  await expect(confirmation.getByRole('alert')).toContainText('Use or clear');
  await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click();
  await dialog.getByRole('button', { name: 'Quick connect Hide', exact: true }).click();
  await expect(
    dialog.getByText(
      'Expand Quick connect to use or clear the pasted connection string before connecting.',
      { exact: true },
    ),
  ).toBeVisible();
  await dialog
    .getByRole('button', { name: 'Quick connect Paste a connection string', exact: true })
    .click();
  await dialog.getByRole('button', { name: 'Clear connection URL', exact: true }).click();
  await expect(dialog.getByLabel('Connection URL', { exact: true })).toHaveValue('');
  await expect(dialog.getByLabel('Connection URL', { exact: true })).toBeFocused();
  await expect(dialog.getByRole('alert')).not.toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Connect', exact: true })).toBeEnabled();
  await expect(dialog.getByLabel('Connection name', { exact: true })).toHaveValue('Manual draft');
  await expect(dialog.getByLabel('Host', { exact: true })).toHaveValue('localhost');
});

test('incompatible service endpoints keep the previous configuration and never connect', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Connect database', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  for (const [url, guidance] of [
    ['postgres://owned:secret@db.owned.supabase.co:6543/postgres', 'Session pooler'],
    [
      'postgres://owned:secret@ep-owned-pooler.eu-central-1.aws.neon.tech/neondb',
      'Connection pooling off',
    ],
    ['postgres://owned:secret@postgres.railway.internal/railway', 'DATABASE_PUBLIC_URL'],
    ['https://owned.supabase.co', 'postgres://'],
  ]) {
    await dialog.getByLabel('Connection URL', { exact: true }).fill(url);
    await dialog.getByRole('button', { name: 'Use URL', exact: true }).click();
    await expect(dialog.getByRole('alert')).toContainText(guidance);
    await expect(dialog.getByLabel('Connection URL', { exact: true })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    await expect(dialog.getByLabel('Connection URL', { exact: true })).toBeFocused();
    await expect(dialog.getByLabel('Host', { exact: true })).toHaveValue('localhost');
  }
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: { connected: unknown[] } }).__fieldworkTest
          .connected,
    ),
  ).toEqual([]);
});

test('replacing a URL clears its old database credential source and retains SSH routing and passphrase source', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Connect database', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await dialog.getByLabel('Password source', { exact: true }).selectOption('onepassword');
  await dialog
    .getByLabel('Password 1Password reference', { exact: true })
    .fill('op://owned/old/password');
  await dialog.getByRole('button', { name: 'SSH/SSL', exact: true }).click();
  await dialog.getByLabel('Use SSH tunnel', { exact: true }).check();
  await dialog.getByLabel('SSH host', { exact: true }).fill('bastion.example.test');
  await dialog.getByLabel('SSH username', { exact: true }).fill('owned');
  await dialog.getByLabel('SSH authentication', { exact: true }).selectOption('key');
  await dialog.getByLabel('Private key file', { exact: true }).fill('~/.ssh/owned');
  await dialog.getByLabel('Key passphrase source', { exact: true }).selectOption('environment');
  await dialog
    .getByLabel('Key passphrase environment variable', { exact: true })
    .fill('OWNED_SSH_PASSPHRASE');
  await dialog.getByRole('button', { name: 'General', exact: true }).click();
  await dialog
    .getByLabel('Connection URL', { exact: true })
    .fill('postgres://owned:synthetic-new-secret@db.example.test/owned');
  await dialog.getByRole('button', { name: 'Use URL', exact: true }).click();
  await expect(dialog.getByLabel('Password source', { exact: true })).toHaveValue('keychain');
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  const workspace = await page.evaluate(() => JSON.parse(localStorage.getItem('test-workspace')!));
  expect(workspace.projects[0].profiles[0].config).toMatchObject({
    host: 'db.example.test',
    credentialSources: {
      sshPassphrase: { provider: 'environment', variable: 'OWNED_SSH_PASSPHRASE' },
    },
    ssh: { host: 'bastion.example.test', auth: 'key' },
  });
});
