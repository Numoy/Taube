import { chooseRightPane, chooseExplorerEntry, connect, editorText, expect, test } from './fixture';

test('connects through the form, renders metadata and results, and preserves query tabs', async ({
  page,
}) => {
  await expect(page.getByText('Not connected', { exact: true })).toBeVisible();
  await connect(page);
  await page.getByRole('button', { name: 'Expand public.customers' }).click();
  await expect(page.getByRole('button', { name: 'display_name: text' })).toBeVisible();
  await editorText(page, 'SELECT id, display_name, email\nFROM public.customers\nORDER BY id;');
  await page.getByRole('button', { name: 'Run query' }).click();
  await expect(page.getByRole('gridcell', { name: 'Ada Lovelace', exact: true })).toBeVisible();
  await expect(page.getByRole('gridcell', { name: 'NULL', exact: true })).toBeVisible();
  await page.screenshot({ path: 'BirdSQL-preview.png' });
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await expect(page.getByRole('tab', { name: /^Query 2/ })).toBeVisible();
  await page.getByRole('tab', { name: /^Query 1/ }).click();
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText(
    'FROM public.customers',
  );
  await chooseExplorerEntry(page, 'Query History');
  await expect(page.locator('.history-item')).toHaveCount(1);
});

test('suggests real schema table names and alias-qualified columns in the editor', async ({
  page,
}) => {
  await connect(page);
  await editorText(page, 'SELECT * FROM cust');
  await page.getByRole('button', { name: 'Autocomplete', exact: true }).click();
  await expect(page.locator('.cm-tooltip-autocomplete')).toContainText('customers');
  await page.keyboard.press('Escape');
  const query = 'SELECT c. FROM public.customers AS c;';
  await editorText(page, query, query.indexOf('.') + 1);
  await page.getByRole('button', { name: 'Autocomplete', exact: true }).click();
  await expect(page.locator('.cm-tooltip-autocomplete')).toContainText('display_name');
  await page.locator('.cm-tooltip-autocomplete li').filter({ hasText: 'display_name' }).click();
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText('c.display_name');
});

test('shows actionable query errors and allows query cancellation', async ({ page }) => {
  await connect(page);
  await editorText(page, 'SELECT invalid');
  await page.getByRole('button', { name: 'Run query' }).click();
  await expect(page.getByRole('alert')).toContainText('syntax error');
  await editorText(page, 'SELECT pg_sleep(30)');
  await page.getByRole('button', { name: 'Run query' }).click();
  await expect(page.getByText('Running your query…', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Query canceled');
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await expect(page.getByText('Not connected', { exact: true })).toBeVisible();
});

test('explains PostgreSQL authentication failures and preserves the entered password on retry', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Connect database' }).click();
  await page.getByLabel('User', { exact: true }).fill('bad');
  const password = ' exact-password:$@/ with spaces ';
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('password authentication failed');
  await expect(page.getByRole('alert')).toContainText(
    'A database password was supplied for this attempt.',
  );
  await expect(page.getByRole('alert')).toContainText('An SSH password is separate');
  await expect(page.getByLabel('Password', { exact: true })).toHaveValue(password);
  await page.getByLabel('User', { exact: true }).fill('postgres');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByText('Connected to postgres', { exact: true })).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        (
          window as unknown as { __fieldworkTest: { connected: { password: string }[] } }
        ).__fieldworkTest.connected.at(-1)?.password,
    ),
  ).toBe(password);
  expect(await page.evaluate(() => localStorage.getItem('test-workspace'))).not.toContain(password);
});

test('imports DataGrip XML, saves a password-free profile, and reuses it after reload', async ({
  page,
}) => {
  await chooseExplorerEntry(page, 'Data Sources…');
  await page.getByRole('button', { name: 'Import DataGrip', exact: true }).click();
  await page.getByRole('button', { name: 'Find DataGrip configurations' }).click();
  await expect(page.getByText('/fixture/.idea/dataSources.xml', { exact: true })).toBeVisible();
  await page
    .getByRole('textbox', { name: 'DataGrip XML' })
    .fill(
      '<data-sources><data-source name="Imported PostgreSQL" uuid="fixture"><jdbc-url>jdbc:postgresql://localhost:5432/postgres</jdbc-url></data-source></data-sources>',
    );
  await page.getByRole('button', { name: 'Preview copied XML' }).click();
  await expect(page.getByText('Choose data sources to import')).toBeVisible();
  await page.getByRole('button', { name: 'Import selected (1)' }).click();
  await expect(page.getByLabel('Search path', { exact: true })).toHaveValue('public');
  await expect(page.getByLabel('TLS', { exact: true })).toHaveValue('prefer');
  await page.getByLabel('Password', { exact: true }).fill('owned-keychain-password');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByText('Connected to postgres', { exact: true })).toBeVisible();
  const stored = await page.evaluate(() => localStorage.getItem('test-profiles'));
  expect(stored).not.toContain('owned-keychain-password');
  await page.reload();
  await page.getByRole('button', { name: 'Properties for Imported PostgreSQL' }).click();
  await expect(page.getByLabel('Connection name', { exact: true })).toHaveValue(
    'Imported PostgreSQL',
  );
  await expect(page.getByLabel('Password', { exact: true })).toHaveValue('owned-keychain-password');
  await expect(
    page.getByText(
      'DataGrip’s saved database password was not imported. Enter it above if your server requires one.',
      { exact: true },
    ),
  ).not.toBeVisible();
  await expect(page.getByRole('button', { name: 'Reload from DataGrip' })).toBeVisible();
  await page.screenshot({ path: 'BirdSQL-import.png' });
});

test('runs the cursor statement separately from Run all and opens table data on double-click', async ({
  page,
}) => {
  await connect(page);
  const sql = "SELECT 'first';\nSELECT 'second';";
  await editorText(page, sql);
  await page.getByRole('button', { name: 'Run query' }).click();
  await page
    .getByRole('dialog', { name: 'Statements', exact: true })
    .getByRole('option', { name: /^Enclosing statement/ })
    .click();
  await expect(page.getByRole('gridcell', { name: 'Ada Lovelace', exact: true })).toBeVisible();
  expect(
    await page.evaluate(() =>
      (
        window as unknown as { __fieldworkTest: { executed: string[] } }
      ).__fieldworkTest.executed.at(-1),
    ),
  ).toBe("SELECT 'second';");
  await page.getByRole('button', { name: 'Run all statements' }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as unknown as { __fieldworkTest: { executed: string[] } }
        ).__fieldworkTest.executed.at(-1),
      ),
    )
    .toBe(sql);
  await page.getByRole('button', { name: 'customers', exact: true }).dblclick();
  await expect(page.getByRole('tab', { name: /^customers\.sql/ })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __fieldworkTest: { openedTables: unknown[] } }).__fieldworkTest
            .openedTables,
      ),
    )
    .toEqual([{ schema: 'public', table: 'customers' }]);
  await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).not.toContainText(
    'LIMIT 100',
  );
  const explorerSplitter = page.getByRole('separator', { name: 'Resize database explorer' });
  const initialWidth = Number(await explorerSplitter.getAttribute('aria-valuenow'));
  await explorerSplitter.focus();
  await page.keyboard.press('ArrowRight');
  await expect(explorerSplitter).toHaveAttribute('aria-valuenow', String(initialWidth + 20));
  await page.getByRole('button', { name: 'Switch to light theme' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

test('configures key SSH, requires fingerprint approval, and keeps passphrases outside profile JSON', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Connect database' }).click();
  await page.getByLabel('Connection name', { exact: true }).fill('SSH verification');
  await page.getByRole('button', { name: 'SSH/SSL', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Use SSH tunnel' }).check();
  await page.getByLabel('SSH host', { exact: true }).fill('bastion.example.test');
  await page.getByLabel('SSH username', { exact: true }).fill('tunnel_user');
  await page.getByRole('combobox', { name: 'SSH authentication', exact: true }).selectOption('key');
  await page.getByRole('button', { name: 'Choose SSH private key' }).click();
  await expect(page.getByRole('textbox', { name: 'Private key file', exact: true })).toHaveValue(
    '/fixture/id_ed25519',
  );
  await page.getByLabel('Key passphrase', { exact: true }).fill('session-key-passphrase');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('region', { name: 'SSH host verification' })).toContainText(
    'SHA256:Zml4dHVyZWhvc3RrZXk',
  );
  await expect(page.getByRole('button', { name: 'Trust fingerprint and connect' })).toBeDisabled();
  await page
    .getByRole('checkbox', { name: 'I verified this fingerprint with the server administrator.' })
    .check();
  await page.screenshot({ path: 'BirdSQL-ssh.png' });
  await page.getByRole('button', { name: 'Trust fingerprint and connect' }).click();
  await expect(page.getByText('Connected to postgres', { exact: true })).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        (
          window as unknown as { __fieldworkTest: { connected: { ssh: { passphrase: string } }[] } }
        ).__fieldworkTest.connected.at(-1)?.ssh.passphrase,
    ),
  ).toBe('session-key-passphrase');
  const stored = await page.evaluate(() => localStorage.getItem('test-profiles'));
  expect(stored).not.toContain('session-key-passphrase');
  expect(stored).toContain('SHA256:Zml4dHVyZWhvc3RrZXk');
  await page.getByRole('button', { name: 'Data source properties' }).click();
  await page.getByRole('button', { name: 'SSH/SSL', exact: true }).click();
  await expect(page.getByLabel('Key passphrase', { exact: true })).toHaveValue(
    'session-key-passphrase',
  );
  await page.reload();
  await page.getByRole('button', { name: 'Properties for SSH verification' }).click();
  await page.getByRole('button', { name: 'SSH/SSL', exact: true }).click();
  await expect(page.getByLabel('Key passphrase', { exact: true })).toHaveValue(
    'session-key-passphrase',
  );
});

test('blocks a changed SSH server key and keeps the working database connected', async ({
  page,
}) => {
  await connect(page);
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { setChangedHost(): void } }
    ).__fieldworkTest.setChangedHost(),
  );
  await page.getByRole('button', { name: 'Data source properties' }).click();
  await page.getByRole('button', { name: 'SSH/SSL', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Use SSH tunnel' }).check();
  await page.getByLabel('SSH host', { exact: true }).fill('bastion.example.test');
  await page.getByLabel('SSH username', { exact: true }).fill('tunnel_user');
  await page
    .getByRole('combobox', { name: 'SSH authentication', exact: true })
    .selectOption('password');
  await page.getByLabel('SSH password', { exact: true }).fill('session-ssh-password');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('SSH server key changed');
  await expect(page.getByRole('button', { name: 'Trust fingerprint and connect' })).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('test-profiles'))).not.toContain(
    'session-ssh-password',
  );
  await page.getByRole('button', { name: 'Close connection dialog' }).click();
  await expect(page.getByText('Connected to postgres', { exact: true })).toBeVisible();
});

test('imports DataGrip SSH settings into the editable SSH tab', async ({ page }) => {
  await chooseExplorerEntry(page, 'Data Sources…');
  await page.getByRole('button', { name: 'Import DataGrip', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'DataGrip XML' })
    .fill(
      '<data-sources><data-source uuid="fixture"><ssh-properties><enabled>true</enabled></ssh-properties></data-source></data-sources>',
    );
  await page.getByRole('button', { name: 'Preview copied XML' }).click();
  await page.getByRole('button', { name: 'Import selected (1)' }).click();
  await page.getByRole('button', { name: 'SSH/SSL', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: 'Use SSH tunnel' })).toBeChecked();
  await expect(page.getByLabel('SSH host', { exact: true })).toHaveValue('bastion.example.test');
  await expect(page.getByLabel('SSH username', { exact: true })).toHaveValue('tunnel_user');
  await expect(page.getByRole('combobox', { name: 'SSH authentication', exact: true })).toHaveValue(
    'key',
  );
  await expect(page.getByRole('textbox', { name: 'Private key file', exact: true })).toHaveValue(
    '/fixture/imported_key',
  );
});

test('saves a custom SSH agent socket and reuses it with agent authentication', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Connect database' }).click();
  await page.getByLabel('Connection name', { exact: true }).fill('Custom agent');
  await page.getByRole('button', { name: 'SSH/SSL', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Use SSH tunnel' }).check();
  await page.getByLabel('SSH host', { exact: true }).fill('bastion.example.test');
  await page.getByLabel('SSH username', { exact: true }).fill('tunnel_user');
  await page.getByLabel('SSH agent socket', { exact: true }).fill('/fixture/custom-agent.sock');
  await page.getByText('Host verification', { exact: true }).click();
  await page
    .getByLabel('Trusted host key fingerprint', { exact: true })
    .fill('SHA256:Zml4dHVyZWhvc3RrZXk');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByText('Connected to postgres', { exact: true })).toBeVisible();
  await expect(page.getByText('SSH tunnel', { exact: true })).toBeVisible();
  const configured = await page.evaluate(
    () =>
      (
        window as unknown as {
          __fieldworkTest: { connected: { ssh: { auth: string; agentSocketPath: string } }[] };
        }
      ).__fieldworkTest.connected.at(-1)?.ssh,
  );
  expect(configured).toMatchObject({
    auth: 'agent',
    agentSocketPath: '/fixture/custom-agent.sock',
  });
  await page.reload();
  await page.getByRole('button', { name: 'Properties for Custom agent' }).click();
  await page.getByRole('button', { name: 'SSH/SSL', exact: true }).click();
  await expect(page.getByLabel('SSH agent socket', { exact: true })).toHaveValue(
    '/fixture/custom-agent.sock',
  );
});

test('File menus open and save SQL and protect modified tabs from accidental close', async ({
  page,
}) => {
  await page.getByRole('menuitem', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Open…', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText('SELECT 7;');
  await editorText(page, 'SELECT 8;');
  await page.getByRole('button', { name: 'Close loaded', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Unsaved SQL changes' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText('SELECT 8;');
  await page.getByRole('menuitem', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Save', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as unknown as { __fieldworkTest: { savedFiles: unknown[] } }
        ).__fieldworkTest.savedFiles.at(-1),
      ),
    )
    .toEqual({
      path: '/fixture/loaded.sql',
      sql: 'SELECT 8;',
      baseline: { path: '/fixture/loaded.sql', sql: 'SELECT 7;\n' },
    });
  await page.getByRole('button', { name: 'Close loaded', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Unsaved SQL changes' })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: /^loaded\.sql/ })).toHaveCount(0);
});

test('a conflicting file can be saved under a new name while closing modified tabs', async ({
  page,
}) => {
  const fileMenu = page.getByRole('menuitem', { name: 'File', exact: true });
  const editor = page.getByRole('textbox', { name: 'SQL editor' });
  const dialog = page.getByRole('dialog', { name: 'Unsaved SQL changes' });
  await fileMenu.click();
  await page.getByRole('menuitem', { name: 'Open…', exact: true }).click();
  await expect(editor).toContainText('SELECT 7;');
  await editorText(page, 'SELECT 8;');

  await page.evaluate(() => {
    const native = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke(name: string, args?: Record<string, unknown>): Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const invoke = native.invoke;
    let canceledOnce = false;
    native.invoke = async (command, args) => {
      if (command === 'save_sql_file') {
        if (args?.path === '/fixture/loaded.sql')
          throw new Error(
            'The SQL file changed or was removed since it was opened or last saved. Use Save As with a different name to keep your draft.',
          );
        if (!canceledOnce) {
          canceledOnce = true;
          return null;
        }
      }
      return invoke(command, args);
    };
  });
  await fileMenu.click();
  await page.getByRole('menuitem', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('SQL file changed');
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await editorText(page, 'SELECT 9;');
  await page.getByRole('tab', { name: 'loaded.sql' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Close All Tabs', exact: true }).click();
  await expect(dialog.getByRole('heading')).toHaveText('Save changes to loaded.sql?');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('SQL file changed');
  const saveAs = dialog.getByRole('button', { name: 'Save As…', exact: true });
  await saveAs.click();
  await expect(dialog.getByRole('alert')).toContainText('SQL file changed');
  await expect(page.getByRole('tab', { name: 'loaded.sql' })).toHaveCount(1);
  await saveAs.click();
  await expect(dialog.getByRole('heading')).toHaveText(/Save changes to Query \d+\.sql\?/);
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await expect(saveAs).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(editor).toContainText('SELECT 9;');
  await expect(page.getByRole('tab', { name: 'loaded.sql' })).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
  const files = await page.evaluate(
    () =>
      (window as unknown as { __fieldworkTest: { savedFiles: unknown[] } }).__fieldworkTest
        .savedFiles,
  );
  expect(files).toEqual([
    { path: null, sql: 'SELECT 8;', baseline: { path: '/fixture/loaded.sql', sql: 'SELECT 7;\n' } },
  ]);
});

test('editor, tab and cell context menus act on their respective targets', async ({ page }) => {
  await connect(page);
  await editorText(page, 'select id,display_name from public.customers where id=1;');
  await page.getByRole('textbox', { name: 'SQL editor' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Reformat Code' }).click();
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText('SELECT');
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText('FROM');
  await page.getByRole('menuitem', { name: 'Run', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Execute', exact: true }).click();
  await expect(page.getByRole('gridcell', { name: 'Ada Lovelace', exact: true })).toBeVisible();
  await page
    .getByRole('gridcell', { name: 'Ada Lovelace', exact: true })
    .click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Copy', exact: true }).click();
  expect(
    await page.evaluate(() =>
      (window as unknown as { __fieldworkTest: { copied: string[] } }).__fieldworkTest.copied.at(
        -1,
      ),
    ),
  ).toBe('Ada Lovelace');
  await page.getByRole('tab', { name: /^Query 1/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Duplicate Console' }).click();
  await expect(page.getByRole('tab', { name: /^Query 2/ })).toBeVisible();
  await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Find…', exact: true }).click();
  await expect(page.locator('.cm-search')).toBeVisible();
});

test('View menus, Files and Structure work, and native menu events share the same actions', async ({
  page,
}) => {
  await expect(page.locator('.results-panel')).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'View', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Services', exact: true }).click();
  await expect(page.locator('.results-panel')).toBeVisible();
  await page.getByRole('menuitem', { name: 'View', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Services', exact: true }).click();
  await expect(page.locator('.results-panel')).toHaveCount(0);
  await chooseRightPane(page, 'Files');
  await expect(page.getByRole('complementary', { name: 'Files tool window' })).toBeVisible();
  await chooseRightPane(page, 'Structure');
  await expect(page.getByRole('complementary', { name: 'Structure tool window' })).toContainText(
    'SELECT current_database()',
  );
  await page.getByRole('button', { name: 'Hide right tool window' }).click();
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
    ).__fieldworkTest.emitMenuAction('file.newQuery'),
  );
  await expect(page.getByRole('tab', { name: /^Query 2/ })).toBeVisible();
  await page.getByRole('menuitem', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: 'New', exact: true }).hover();
  await page.getByRole('menuitem', { name: 'Table', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText(
    'CREATE TABLE public.new_table',
  );
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest.executed,
    ),
  ).toEqual([]);
  await page.getByRole('menuitem', { name: 'File', exact: true }).click();
  await page.screenshot({ path: 'BirdSQL-menus.png' });
});
