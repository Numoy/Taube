import type { WorkspaceState } from '../../src/shared/types';
import { connect, expect, test } from './fixture';

async function openSources(page: import('@playwright/test').Page) {
  await page.getByRole('button', { name: 'Data source properties', exact: true }).click();
  return page.getByRole('dialog', { name: 'Data Sources', exact: true });
}

test('source changes require an explicit apply or discard before switching', async ({ page }) => {
  const dialog = await openSources(page);
  await dialog.getByLabel('Connection name', { exact: true }).fill('First source');
  await dialog.getByLabel('Password', { exact: true }).fill('memory-only-secret');
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  await dialog.getByRole('button', { name: 'Add data source', exact: true }).click();
  await dialog.getByLabel('Connection name', { exact: true }).fill('Unsaved source');
  await dialog.getByRole('button', { name: 'First source', exact: true }).click();
  const confirmation = page.getByRole('alertdialog', {
    name: 'Unsaved data source changes',
    exact: true,
  });
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog.getByLabel('Connection name', { exact: true })).toHaveValue('Unsaved source');
  await dialog.getByRole('button', { name: 'First source', exact: true }).click();
  await confirmation.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(dialog.getByLabel('Connection name', { exact: true })).toHaveValue('First source');
  await expect(dialog.getByLabel('Password', { exact: true })).toHaveValue('memory-only-secret');
  const persisted = await page.evaluate(() => localStorage.getItem('test-workspace'));
  expect(persisted).not.toContain('memory-only-secret');
  expect(persisted).not.toContain('Unsaved source');
});

test('isolated Test Connection leaves the connected workspace and saved profiles unchanged', async ({
  page,
}) => {
  await connect(page);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const workspace = JSON.parse(
          localStorage.getItem('test-workspace') ?? 'null',
        ) as WorkspaceState | null;
        const project = workspace?.projects.find((item) => item.id === workspace.activeProjectId);
        const source = project?.tabs.find((item) => item.id === project.activeTabId)?.dataSourceId;
        return !!source && !!project?.schemaCache?.[source];
      }),
    )
    .toBe(true);
  const stored = await page.evaluate(() => localStorage.getItem('test-workspace'));
  const dialog = await openSources(page);
  await dialog.getByLabel('Connection name', { exact: true }).fill('Unsaved connection test');
  await dialog.getByLabel('Password', { exact: true }).fill('temporary-secret');
  await dialog.getByRole('button', { name: 'Test Connection', exact: true }).click();
  await expect(dialog.getByText(/Connection successful\. PostgreSQL/)).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('test-workspace'))).toBe(stored);
  const calls = await page.evaluate(() => {
    const fixture = (
      window as unknown as {
        __taubeTest: { connected: unknown[]; testedConnections: { password: string }[] };
      }
    ).__taubeTest;
    return { connected: fixture.connected.length, tested: fixture.testedConnections };
  });
  expect(calls.connected).toBe(1);
  expect(calls.tested).toHaveLength(1);
  expect(calls.tested[0].password).toBe('temporary-secret');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page
    .getByRole('alertdialog', { name: 'Unsaved data source changes' })
    .getByRole('button', { name: 'Discard', exact: true })
    .click();
  await expect(page.getByText('Connected to postgres', { exact: true })).toBeVisible();
});

test('failed tests retain SQLSTATE and credential guidance while blank passwords stay valid', async ({
  page,
}) => {
  const dialog = await openSources(page);
  await dialog.getByLabel('User', { exact: true }).fill('bad');
  await dialog.getByRole('button', { name: 'Test Connection', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('28P01');
  await expect(dialog.getByRole('alert')).toContainText('SSH password is separate');
  await expect(dialog.getByRole('alert')).toContainText(
    'No database password was supplied for this attempt.',
  );
  await dialog.getByLabel('User', { exact: true }).fill('postgres');
  await expect(dialog.getByRole('alert')).not.toBeVisible();
  await dialog.getByRole('button', { name: 'Test Connection', exact: true }).click();
  await expect(dialog.getByText(/Connection successful\. PostgreSQL/)).toBeVisible();
  await expect(dialog.getByLabel('Password', { exact: true })).toHaveValue('');
});

test('Apply preserves actual storage failures and prevents connection after a failed save', async ({
  page,
}) => {
  const dialog = await openSources(page);
  await dialog.getByLabel('Connection name', { exact: true }).fill('Failed save');
  await page.evaluate(() =>
    (
      window as unknown as { __taubeTest: { setFailWorkspaceSave(value: boolean): void } }
    ).__taubeTest.setFailWorkspaceSave(true),
  );
  await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('Disk is full');
  await expect(dialog.getByLabel('Connection name', { exact: true })).toHaveValue('Failed save');
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __taubeTest: { connected: unknown[] } }).__taubeTest.connected
          .length,
    ),
  ).toBe(0);
});

test('pending Apply locks configuration and Escape cannot close a busy dialog', async ({
  page,
}) => {
  const dialog = await openSources(page);
  await dialog.getByLabel('Connection name', { exact: true }).fill('Busy source');
  await page.evaluate(() =>
    (
      window as unknown as { __taubeTest: { holdWorkspaceSaves(): void } }
    ).__taubeTest.holdWorkspaceSaves(),
  );
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(dialog.getByLabel('Host', { exact: true })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'SSH/SSL', exact: true })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Close connection dialog' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await page.evaluate(() =>
    (
      window as unknown as { __taubeTest: { releaseWorkspaceSaves(): void } }
    ).__taubeTest.releaseWorkspaceSaves(),
  );
  await expect(dialog.getByLabel('Host', { exact: true })).toBeEnabled();
  await expect(dialog.getByRole('button', { name: 'Apply', exact: true })).toBeDisabled();
});

test('duplicate, filter, remove confirmation and keyboard focus remain within the dialog', async ({
  page,
}) => {
  const dialog = await openSources(page);
  await dialog.getByLabel('Connection name', { exact: true }).fill('Original');
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  await dialog.getByRole('button', { name: 'Duplicate data source', exact: true }).click();
  await expect(dialog.getByLabel('Connection name', { exact: true })).toHaveValue('Original copy');
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  await dialog.getByLabel('Find data source', { exact: true }).fill('copy');
  await expect(dialog.getByRole('button', { name: 'Original', exact: true })).not.toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Original copy', exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Remove saved data source', exact: true }).click();
  const confirmation = page.getByRole('alertdialog', { name: 'Remove data source', exact: true });
  await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Original copy', exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Remove saved data source', exact: true }).click();
  await confirmation.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(
    dialog.getByRole('button', { name: 'Original copy', exact: true }),
  ).not.toBeVisible();
  await dialog.getByRole('button', { name: 'Close connection dialog', exact: true }).focus();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: 'Connect', exact: true })).toBeFocused();
});

test('SSH test approval retries the probe without saving secrets or replacing the workspace session', async ({
  page,
}) => {
  await connect(page);
  const dialog = await openSources(page);
  await dialog.getByRole('button', { name: 'SSH/SSL', exact: true }).click();
  await dialog.getByLabel('Use SSH tunnel', { exact: true }).check();
  await dialog.getByLabel('SSH host', { exact: true }).fill('fixture.example.test');
  await dialog.getByLabel('SSH username', { exact: true }).fill('fixture_user');
  await dialog.getByRole('button', { name: 'Test Connection', exact: true }).click();
  const approval = dialog.getByRole('region', { name: 'SSH host verification', exact: true });
  await expect(approval).toBeVisible();
  await expect(
    approval.getByRole('button', { name: 'Trust fingerprint and test', exact: true }),
  ).toBeDisabled();
  await approval
    .getByLabel('I verified this fingerprint with the server administrator.', { exact: true })
    .check();
  await approval.getByRole('button', { name: 'Trust fingerprint and test', exact: true }).click();
  await expect(dialog.getByText(/Connection successful\. PostgreSQL/)).toBeVisible();
  await expect(approval).not.toBeVisible();
  const calls = await page.evaluate(() => {
    const fixture = (
      window as unknown as {
        __taubeTest: {
          connected: unknown[];
          testedConnections: { ssh: { hostKeyFingerprint: string } }[];
        };
      }
    ).__taubeTest;
    return { connected: fixture.connected.length, tested: fixture.testedConnections };
  });
  expect(calls.connected).toBe(1);
  expect(calls.tested).toHaveLength(2);
  expect(calls.tested[1].ssh.hostKeyFingerprint).toMatch(/^SHA256:/);
  expect(await page.evaluate(() => localStorage.getItem('test-workspace'))).not.toContain(
    'fixture.example.test',
  );
});

test('Escape protects dirty edits and keeps failed Apply details inside the confirmation', async ({
  page,
}) => {
  const dialog = await openSources(page);
  await dialog.getByLabel('Connection name', { exact: true }).fill('Pending changes');
  await page.keyboard.press('Escape');
  const confirmation = page.getByRole('alertdialog', {
    name: 'Unsaved data source changes',
    exact: true,
  });
  await expect(confirmation).toBeVisible();
  await page.evaluate(() =>
    (
      window as unknown as { __taubeTest: { setFailWorkspaceSave(value: boolean): void } }
    ).__taubeTest.setFailWorkspaceSave(true),
  );
  await confirmation.getByRole('button', { name: 'Apply changes', exact: true }).click();
  await expect(confirmation.getByRole('alert')).toContainText('Disk is full');
  await expect(confirmation).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(confirmation).not.toBeVisible();
  await expect(dialog.getByLabel('Connection name', { exact: true })).toHaveValue(
    'Pending changes',
  );
});

test('saved sources open with their endpoint and authentication in view at laptop size', async ({
  page,
}) => {
  await connect(page);
  await page.setViewportSize({ width: 900, height: 650 });
  await page.getByRole('menuitem', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Data Sources…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await expect(dialog.getByLabel('Host', { exact: true })).toBeInViewport();
  await expect(dialog.getByLabel('Password', { exact: true })).toBeInViewport();
  await dialog.getByRole('button', { name: 'Direct connection', exact: true }).click();
  await dialog.getByLabel('Use SSH tunnel', { exact: true }).check();
  await dialog.getByLabel('SSH host', { exact: true }).fill('staging-bastion.test');
  await dialog.getByRole('button', { name: 'General', exact: true }).click();
  await expect(
    dialog.getByRole('button', { name: 'SSH via staging-bastion.test', exact: true }),
  ).toBeInViewport();
});

test('manual setup goes directly from URL entry to the host field', async ({ page }) => {
  const dialog = await openSources(page);
  await dialog.getByRole('button', { name: 'Enter details', exact: true }).click();
  await expect(dialog.getByLabel('Connection URL', { exact: true })).toBeHidden();
  await expect(dialog.getByLabel('Host', { exact: true })).toBeFocused();
  await expect(dialog.getByRole('button', { name: 'Import DataGrip', exact: true })).toBeVisible();
});
