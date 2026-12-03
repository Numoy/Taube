import { chooseExplorerEntry, test, expect, connect } from './fixture';

test('1Password chooser saves a reference and connects without copying a password', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Connect database', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await dialog.getByLabel('Password source', { exact: true }).selectOption('onepassword');
  await expect(dialog.getByLabel('Password', { exact: true })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Choose from 1Password…', exact: true }).click();
  await dialog.getByRole('button', { name: 'Owned vault', exact: true }).click();
  await dialog.getByRole('button', { name: 'Owned database', exact: true }).click();
  await dialog.getByRole('button', { name: 'Database password', exact: true }).click();
  await expect(dialog.getByLabel('Password 1Password reference', { exact: true })).toHaveValue(
    'op://ownedvault/owneditem/password',
  );
  await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  const configs = await page.evaluate(
    () =>
      (window as unknown as { __fieldworkTest: { connected: Record<string, unknown>[] } })
        .__fieldworkTest.connected,
  );
  expect(configs.at(-1)?.password).toBe('');
  expect(configs.at(-1)?.credentialSources).toEqual({
    databasePassword: {
      provider: 'onepassword',
      reference: 'op://ownedvault/owneditem/password',
      account: '',
    },
  });
  await chooseExplorerEntry(page, 'Data Sources…');
  await expect(dialog.getByLabel('Password source', { exact: true })).toHaveValue('onepassword');
  await expect(dialog.getByLabel('Password 1Password reference', { exact: true })).toHaveValue(
    'op://ownedvault/owneditem/password',
  );
});

test('invalid and denied 1Password references keep settings editable without a manual fallback', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Connect database', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await dialog.getByLabel('Password source', { exact: true }).selectOption('onepassword');
  await dialog.getByRole('button', { name: 'Test Connection', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('secret reference');
  await dialog.getByLabel('Password 1Password account', { exact: true }).fill('denied');
  await dialog.getByRole('button', { name: 'Choose from 1Password…', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('authorization was canceled');
  await expect(dialog.getByLabel('Password source', { exact: true })).toHaveValue('onepassword');
  await expect(dialog.getByLabel('Password', { exact: true })).toHaveCount(0);
});

test('1Password chooser keeps its location, restores search on Back and explains empty matches', async ({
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
  await dialog.getByLabel('Password source', { exact: true }).selectOption('onepassword');
  await dialog.getByRole('button', { name: 'Choose from 1Password…', exact: true }).click();
  await expect(dialog.getByLabel('Search 1Password vaults', { exact: true })).toBeFocused();
  await dialog.getByLabel('Search 1Password vaults', { exact: true }).fill('missing');
  await expect(dialog.getByRole('status').filter({ hasText: 'No matching vaults.' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Clear search', exact: true }).click();
  await expect(dialog.getByLabel('Search 1Password vaults', { exact: true })).toHaveValue('');
  await expect(dialog.getByLabel('Search 1Password vaults', { exact: true })).toBeFocused();
  await dialog.getByLabel('Search 1Password vaults', { exact: true }).fill('Owned');
  await dialog.getByRole('button', { name: 'Owned vault', exact: true }).click();
  await expect(dialog.getByLabel('1Password location', { exact: true })).toContainText(
    'Owned vault',
  );
  await expect(dialog.getByLabel('Search 1Password items', { exact: true })).toBeFocused();
  await dialog.getByRole('button', { name: 'Owned database', exact: true }).click();
  await expect(dialog.getByLabel('1Password location', { exact: true })).toContainText(
    'Owned database',
  );
  await expect(dialog.getByLabel('Search 1Password fields', { exact: true })).toBeFocused();
  await dialog.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(dialog.getByLabel('Search 1Password items', { exact: true })).toBeFocused();
  await expect(dialog.getByLabel('1Password location', { exact: true })).not.toContainText(
    'Owned database',
  );
  await dialog.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(dialog.getByLabel('Search 1Password vaults', { exact: true })).toHaveValue('Owned');
  await expect(dialog.getByRole('button', { name: 'Back', exact: true })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Close chooser', exact: true }).click();
  await expect(
    dialog.getByRole('button', { name: 'Choose from 1Password…', exact: true }),
  ).toBeFocused();
  await expect(dialog.getByLabel('Password 1Password reference', { exact: true })).toHaveValue('');
});

test('SSH supports the 1Password agent and linked passwords or passphrases at minimum size', async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 650 });
  await connect(page);
  await chooseExplorerEntry(page, 'Data Sources…');
  const dialog = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await dialog.getByRole('button', { name: 'SSH/SSL', exact: true }).click();
  await dialog.getByLabel('Use SSH tunnel', { exact: true }).check();
  await dialog.getByLabel('SSH host', { exact: true }).fill('bastion.example.test');
  await dialog.getByLabel('SSH username', { exact: true }).fill('owned');
  await dialog.getByLabel('SSH agent provider', { exact: true }).selectOption('onepassword');
  await expect(dialog.getByLabel('SSH agent socket', { exact: true })).toHaveValue(
    '~/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock',
  );
  await dialog.getByLabel('SSH authentication', { exact: true }).selectOption('password');
  await dialog.getByLabel('SSH password source', { exact: true }).selectOption('onepassword');
  await dialog
    .getByLabel('SSH password 1Password reference', { exact: true })
    .fill('op://vault/bastion/password');
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(dialog.getByText('Data source saved.', { exact: false })).toBeVisible();
  await dialog.getByLabel('SSH authentication', { exact: true }).selectOption('key');
  await dialog.getByLabel('Private key file', { exact: true }).fill('~/.ssh/owned');
  await dialog.getByLabel('Key passphrase source', { exact: true }).selectOption('environment');
  await dialog
    .getByLabel('Key passphrase environment variable', { exact: true })
    .fill('OWNED_KEY_PASSPHRASE');
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Connect', exact: true })).toBeInViewport();
});

test('linking 1Password preserves the previous manual Keychain credential for switching back', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Connect database', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await dialog.getByLabel('Password', { exact: true }).fill('owned prior manual password');
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  await dialog.getByLabel('Password source', { exact: true }).selectOption('onepassword');
  await dialog
    .getByLabel('Password 1Password reference', { exact: true })
    .fill('op://vault/item/password');
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  await dialog.getByLabel('Password source', { exact: true }).selectOption('keychain');
  await expect(dialog.getByLabel('Password', { exact: true })).toHaveValue(
    'owned prior manual password',
  );
});

test('switching away from an unfinished SSH provider does not leave a hidden validation failure', async ({
  page,
}) => {
  await connect(page);
  await chooseExplorerEntry(page, 'Data Sources…');
  const dialog = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await dialog.getByRole('button', { name: 'SSH/SSL', exact: true }).click();
  await dialog.getByLabel('Use SSH tunnel', { exact: true }).check();
  await dialog.getByLabel('SSH host', { exact: true }).fill('owned.example.test');
  await dialog.getByLabel('SSH username', { exact: true }).fill('owned');
  await dialog.getByLabel('SSH authentication', { exact: true }).selectOption('password');
  await dialog.getByLabel('SSH password source', { exact: true }).selectOption('onepassword');
  await dialog.getByLabel('SSH authentication', { exact: true }).selectOption('agent');
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await expect(dialog.getByText('Data source saved.', { exact: false })).toBeVisible();
});
