import { expect, test } from './fixture';

const password = '  Ω-p@ss:$\\%&"\' []{}  ';

test('Connect preserves exact entered credentials through import save, authentication failure, profile changes and retry', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Data source properties', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await dialog.getByRole('button', { name: 'Import DataGrip', exact: true }).click();
  await dialog
    .getByLabel('DataGrip XML', { exact: true })
    .fill('<data-sources><data-source /></data-sources>');
  await dialog.getByRole('button', { name: 'Preview copied XML', exact: true }).click();
  await dialog.getByRole('button', { name: 'Import selected (1)', exact: true }).click();
  await dialog.getByLabel('User', { exact: true }).fill('bad');
  await dialog.getByLabel('Password', { exact: true }).fill(password);
  await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('28P01');
  await expect(dialog.getByRole('alert')).toContainText(
    'A database password was supplied for this attempt.',
  );
  await expect(dialog.getByLabel('Password', { exact: true })).toHaveValue(password);
  expect(
    await page.evaluate((expected) => {
      const calls = (
        window as unknown as {
          __fieldworkTest: { connected: { user: string; password: string }[] };
        }
      ).__fieldworkTest.connected;
      return calls.length === 1 && calls[0].user === 'bad' && calls[0].password === expected;
    }, password),
  ).toBe(true);
  expect(
    await page.evaluate(() => {
      const workspace = JSON.parse(localStorage.getItem('test-workspace')!);
      return workspace.projects.every(
        (project: {
          profiles: {
            config: { password: string; ssh?: { password: string; passphrase: string } | null };
          }[];
        }) =>
          project.profiles.every(
            (profile) =>
              profile.config.password === '' &&
              (!profile.config.ssh ||
                (profile.config.ssh.password === '' && profile.config.ssh.passphrase === '')),
          ),
      );
    }),
  ).toBe(true);
  await dialog.getByRole('button', { name: 'Add data source', exact: true }).click();
  await dialog.getByLabel('Connection name', { exact: true }).fill('Other credentials');
  await dialog.getByLabel('Password', { exact: true }).fill('another-owned-fixture-password');
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  await dialog.getByRole('button', { name: 'Imported PostgreSQL', exact: true }).click();
  await expect(dialog.getByLabel('Password', { exact: true })).toHaveValue(password);
  await dialog.getByLabel('User', { exact: true }).fill('postgres');
  await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByText('Connected to postgres', { exact: true })).toBeVisible();
  expect(
    await page.evaluate((expected) => {
      const calls = (
        window as unknown as {
          __fieldworkTest: { connected: { user: string; password: string }[] };
        }
      ).__fieldworkTest.connected;
      return calls.length === 2 && calls[1].user === 'postgres' && calls[1].password === expected;
    }, password),
  ).toBe(true);
  await page.getByRole('button', { name: 'Data source properties', exact: true }).click();
  await expect(dialog.getByLabel('Password', { exact: true })).toHaveValue(password);
});

test('Connect uses the current password while profile persistence is pending', async ({ page }) => {
  await page.getByRole('button', { name: 'Data source properties', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await dialog.getByLabel('Connection name', { exact: true }).fill('Delayed credentials');
  await dialog.getByLabel('Password', { exact: true }).fill(password);
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { holdWorkspaceSaves(): void } }
    ).__fieldworkTest.holdWorkspaceSaves(),
  );
  await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(dialog.getByLabel('Password', { exact: true })).toBeDisabled();
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: { connected: unknown[] } }).__fieldworkTest
          .connected.length,
    ),
  ).toBe(0);
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { releaseWorkspaceSaves(): void } }
    ).__fieldworkTest.releaseWorkspaceSaves(),
  );
  await expect(dialog).not.toBeVisible();
  expect(
    await page.evaluate((expected) => {
      const calls = (
        window as unknown as { __fieldworkTest: { connected: { password: string }[] } }
      ).__fieldworkTest.connected;
      return calls.length === 1 && calls[0].password === expected;
    }, password),
  ).toBe(true);
});

test('Connect receives native input events and keeps the password after a failed keyboard submit', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Data source properties', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await dialog.getByLabel('User', { exact: true }).fill('bad');
  const field = dialog.getByLabel('Password', { exact: true });
  await field.evaluate((element, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, value);
    element.dispatchEvent(
      new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText', data: value }),
    );
  }, password);
  await field.focus();
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('alert')).toContainText('28P01');
  await expect(dialog.getByRole('alert')).toContainText(
    'A database password was supplied for this attempt.',
  );
  await expect(field).toHaveValue(password);
  expect(
    await page.evaluate((expected) => {
      const calls = (
        window as unknown as { __fieldworkTest: { connected: { password: string }[] } }
      ).__fieldworkTest.connected;
      return calls.length === 1 && calls[0].password === expected;
    }, password),
  ).toBe(true);
});
