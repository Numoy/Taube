import {
  chooseRightPane,
  chooseExplorerEntry,
  connect,
  editorText,
  expect,
  newProject,
  switchProject,
  test,
} from './fixture';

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

test('projects isolate data sources, preserve SQL drafts and history, and restore after restart', async ({
  page,
}) => {
  await connect(page);
  await editorText(page, "SELECT 'default project';");
  await page.getByRole('button', { name: 'Run query' }).click();
  await expect(page.getByRole('gridcell', { name: 'Ada Lovelace', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await editorText(page, "SELECT 'unsaved default draft';");
  await newProject(page, 'Analytics');
  await expect(page.getByText('Not connected', { exact: true })).toBeVisible();
  await expect(
    page.getByRole('tree', { name: 'Analytics database objects' }).getByRole('treeitem'),
  ).toHaveCount(0);
  await expect(page.locator('.query-tab')).toHaveCount(1);
  await editorText(page, "SELECT 'analytics draft';");
  await switchProject(page, 'Default');
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText(
    'unsaved default draft',
  );
  await expect(page.locator('.query-tab')).toHaveCount(2);
  await expect(
    page
      .getByRole('tree', { name: 'Default database objects' })
      .getByRole('treeitem', { name: 'Verification workspace', exact: true }),
  ).toBeVisible();
  await expect(page.getByText('Not connected', { exact: true })).toBeVisible();
  await chooseExplorerEntry(page, 'Query History');
  await expect(page.locator('.history-item')).toContainText('default project');
  await switchProject(page, 'Analytics');
  await expect(page.locator('.history-item')).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText('analytics draft');
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          JSON.parse(localStorage.getItem('test-workspace') ?? '{}').projects?.find(
            (project: { name: string }) => project.name === 'Analytics',
          )?.tabs[0].sql,
      ),
    )
    .toContain('analytics draft');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toContainText(
    'Analytics',
  );
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText('analytics draft');
  await chooseRightPane(page, 'Files');
  await expect(page.getByRole('complementary', { name: 'Files tool window' })).toContainText(
    'Analytics',
  );
  await page.screenshot({ path: 'BirdSQL-projects.png' });
  await switchProject(page, 'Default');
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
    ).__fieldworkTest.emitMenuAction('view.database'),
  );
  await page.getByRole('button', { name: 'Properties for Verification workspace' }).click();
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  await page.screenshot({ path: 'BirdSQL-sidebar-projects.png' });
});

test('failed save or disconnect keeps the current project and its SQL recoverable', async ({
  page,
}) => {
  await newProject(page, 'Staging');
  await switchProject(page, 'Default');
  await connect(page);
  await editorText(page, "SELECT 'keep this draft';");
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { setFailWorkspaceSave(value: boolean): void } }
    ).__fieldworkTest.setFailWorkspaceSave(true),
  );
  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Open project Staging', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Disk is full');
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toContainText(
    'Default',
  );
  await expect(page.getByText('Connected to postgres', { exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText('keep this draft');
  await page.evaluate(() => {
    const fixture = (
      window as unknown as {
        __fieldworkTest: {
          setFailWorkspaceSave(value: boolean): void;
          setFailDisconnect(value: boolean): void;
        };
      }
    ).__fieldworkTest;
    fixture.setFailWorkspaceSave(false);
    fixture.setFailDisconnect(true);
  });
  await page.getByRole('button', { name: 'Retry saving project' }).click();
  await expect(page.getByText('Disk is full', { exact: false })).not.toBeVisible();
  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Open project Staging', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Disconnect failed');
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toContainText(
    'Default',
  );
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText('keep this draft');
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { setFailDisconnect(value: boolean): void } }
    ).__fieldworkTest.setFailDisconnect(false),
  );
  await switchProject(page, 'Staging');
  await switchProject(page, 'Default');
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText('keep this draft');
});

test('project naming and removal work through the picker and native File actions', async ({
  page,
}) => {
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
    ).__fieldworkTest.emitMenuAction('file.newProject'),
  );
  await expect(page.getByRole('dialog', { name: 'New Project', exact: true })).toBeVisible();
  await page.getByLabel('Project name', { exact: true }).fill('Default');
  await expect(page.getByRole('alert')).toContainText('already exists');
  await expect(page.getByRole('button', { name: 'Create Project', exact: true })).toBeDisabled();
  await page.getByLabel('Project name', { exact: true }).fill('Scratch');
  await page.getByRole('button', { name: 'Create Project', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toContainText(
    'Scratch',
  );
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
    ).__fieldworkTest.emitMenuAction('file.renameProject'),
  );
  await page.getByLabel('Project name', { exact: true }).fill('Reporting');
  await page.getByRole('button', { name: 'Rename', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toContainText(
    'Reporting',
  );
  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Remove Project…', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Remove Project', exact: true })).toContainText(
    'SQL files on disk remain available',
  );
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toContainText(
    'Reporting',
  );
  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Remove Project…', exact: true }).click();
  await page.getByRole('button', { name: 'Remove Project', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toContainText(
    'Default',
  );
  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Remove Project…', exact: true })).toBeDisabled();
  await expect(
    page.getByRole('menuitem', { name: 'Open project Reporting', exact: true }),
  ).toHaveCount(0);
});

test('project switches are blocked while SQL executes even when the picker is already open', async ({
  page,
}) => {
  await newProject(page, 'Other');
  await switchProject(page, 'Default');
  await connect(page);
  await editorText(page, 'SELECT pg_sleep(30)');
  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
    ).__fieldworkTest.emitMenuAction('run.statement'),
  );
  await expect(page.getByText('Running your query…', { exact: true })).toBeVisible();
  await expect(
    page.getByRole('menuitem', { name: 'Open project Other', exact: true }),
  ).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Query canceled');
  await switchProject(page, 'Other');
});

test('delayed project saves freeze editing and keep the outgoing SQL intact', async ({ page }) => {
  await newProject(page, 'Other');
  await switchProject(page, 'Default');
  await editorText(page, "SELECT 'latest outgoing SQL';");
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { holdWorkspaceSaves(): void } }
    ).__fieldworkTest.holdWorkspaceSaves(),
  );
  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Open project Other', exact: true }).click();
  await expect(page.locator('.workspace-body')).toHaveAttribute('inert', '');
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as unknown as { __fieldworkTest: { pendingSaves(): number } }
        ).__fieldworkTest.pendingSaves(),
      ),
    )
    .toBeGreaterThan(0);
  await page.keyboard.press('Meta+N');
  await page.keyboard.insertText('do not leak this into either project');
  await expect(page.locator('.query-tab')).toHaveCount(1);
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { releaseWorkspaceSaves(): void } }
    ).__fieldworkTest.releaseWorkspaceSaves(),
  );
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toContainText('Other');
  await switchProject(page, 'Default');
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toHaveText(
    "SELECT 'latest outgoing SQL';",
  );
});

test('native close and Quit flush drafts before destruction and failed saves keep the window open', async ({
  page,
}) => {
  await editorText(page, "SELECT 'close draft';");
  await page.evaluate(() => {
    const fixture = (
      window as unknown as {
        __fieldworkTest: { setFailWorkspaceSave(value: boolean): void; emitClose(): void };
      }
    ).__fieldworkTest;
    fixture.setFailWorkspaceSave(true);
    fixture.emitClose();
  });
  await expect(page.getByRole('alert')).toContainText('Disk is full');
  expect(
    await page.evaluate(() =>
      (
        window as unknown as { __fieldworkTest: { getDestroyed(): number } }
      ).__fieldworkTest.getDestroyed(),
    ),
  ).toBe(0);
  await expect(page.locator('.workspace-body')).not.toHaveAttribute('inert', '');
  await editorText(page, "SELECT 'final close draft';");
  await page.evaluate(() => {
    const fixture = (
      window as unknown as {
        __fieldworkTest: {
          setFailWorkspaceSave(value: boolean): void;
          holdWorkspaceSaves(): void;
          emitMenuAction(id: string): void;
        };
      }
    ).__fieldworkTest;
    fixture.setFailWorkspaceSave(false);
    fixture.holdWorkspaceSaves();
    fixture.emitMenuAction('file.quit');
  });
  await expect(page.locator('.workspace-body')).toHaveAttribute('inert', '');
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as unknown as { __fieldworkTest: { pendingSaves(): number } }
        ).__fieldworkTest.pendingSaves(),
      ),
    )
    .toBeGreaterThan(0);
  await page.keyboard.press('Meta+N');
  await expect(page.locator('.query-tab')).toHaveCount(1);
  expect(
    await page.evaluate(() =>
      (
        window as unknown as { __fieldworkTest: { getDestroyed(): number } }
      ).__fieldworkTest.getDestroyed(),
    ),
  ).toBe(0);
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { releaseWorkspaceSaves(): void } }
    ).__fieldworkTest.releaseWorkspaceSaves(),
  );
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as unknown as { __fieldworkTest: { getDestroyed(): number } }
        ).__fieldworkTest.getDestroyed(),
      ),
    )
    .toBe(1);
  expect(
    await page.evaluate(
      () => JSON.parse(localStorage.getItem('test-workspace') ?? '{}').projects[0].tabs[0].sql,
    ),
  ).toBe("SELECT 'final close draft';");
});

test('closing the last query leaves an empty workspace through restart and can be reopened explicitly', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Close Query 1', exact: true }).click();
  await expect(page.locator('.query-tab')).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'No open query files' })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () => JSON.parse(localStorage.getItem('test-workspace') ?? '{}').projects?.[0]?.tabs.length,
      ),
    )
    .toBe(0);
  await page.reload();
  await expect(page.getByRole('region', { name: 'No open query files' })).toBeVisible();
  await expect(page.locator('.query-tab')).toHaveCount(0);
  await page.getByRole('button', { name: 'New Query', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toBeVisible();
  await editorText(page, "SELECT 'keep until confirmed';");
  await page.locator('.tab-close').click();
  await expect(page.getByRole('dialog', { name: 'Unsaved SQL changes' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText(
    'keep until confirmed',
  );
  await page.locator('.tab-close').click();
  await page.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(page.locator('.query-tab')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'No open query files' })).toBeVisible();
  await page.screenshot({ path: 'BirdSQL-empty-workspace.png' });
});

test('project windows preserve separate connections, menus, and simultaneous draft saves', async ({
  page,
  context,
}) => {
  await newProject(page, 'Analytics');
  await switchProject(page, 'Default');
  await connect(page);
  await editorText(page, "SELECT 'first window';");
  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  await page
    .getByRole('menuitem', { name: 'Open project Analytics in new window', exact: true })
    .click();
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toBeEnabled();
  await expect(page.getByText('Connected to postgres', { exact: true })).toBeVisible();
  const id = await page.evaluate(
    () =>
      JSON.parse(localStorage.getItem('test-workspace') ?? '{}').projects.find(
        (project: { name: string }) => project.name === 'Analytics',
      ).id as string,
  );
  const second = await context.newPage();
  await second.goto(`/?project=${encodeURIComponent(id)}`);
  await expect(second.getByRole('button', { name: 'Projects', exact: true })).toContainText(
    'Analytics',
  );
  await expect(second.getByText('Not connected', { exact: true })).toBeVisible();
  await expect(
    second.getByRole('tree', { name: 'Analytics database objects' }).getByRole('treeitem'),
  ).toHaveCount(0);
  await connect(second);
  await editorText(second, "SELECT 'second window';");
  await editorText(page, "SELECT 'latest first window';");
  await expect
    .poll(() =>
      page.evaluate(() =>
        JSON.parse(localStorage.getItem('test-workspace') ?? '{}').projects.map(
          (project: { tabs: { sql: string }[] }) => project.tabs[0].sql,
        ),
      ),
    )
    .toEqual(["SELECT 'latest first window';", "SELECT 'second window';"]);
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
    ).__fieldworkTest.emitMenuAction('file.newQuery'),
  );
  await expect(page.locator('.query-tab')).toHaveCount(2);
  await expect(second.locator('.query-tab')).toHaveCount(1);
  await second.getByRole('button', { name: 'Projects', exact: true }).click();
  await second.getByRole('menuitem', { name: 'Open project Default', exact: true }).click();
  await expect(second.getByRole('button', { name: 'Projects', exact: true })).toContainText(
    'Analytics',
  );
  await expect(second.getByText('Connected to postgres', { exact: true })).toBeVisible();
  await expect(page.getByText('Connected to postgres', { exact: true })).toBeVisible();
  await second.evaluate(() =>
    (window as unknown as { __fieldworkTest: { emitClose(): void } }).__fieldworkTest.emitClose(),
  );
  await expect
    .poll(() =>
      second.evaluate(() =>
        (
          window as unknown as { __fieldworkTest: { getDestroyed(): number } }
        ).__fieldworkTest.getDestroyed(),
      ),
    )
    .toBe(1);
  expect(
    await page.evaluate(() =>
      (
        window as unknown as { __fieldworkTest: { getDestroyed(): number } }
      ).__fieldworkTest.getDestroyed(),
    ),
  ).toBe(0);
  await expect(page.getByText('Connected to postgres', { exact: true })).toBeVisible();
  await second.close();
});

test('new-project window choice leaves the current project open and Quit waits for all windows', async ({
  page,
  context,
}) => {
  await editorText(page, "SELECT 'source draft';");
  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  await page.getByRole('menuitem', { name: 'New Project…', exact: true }).click();
  await page.getByLabel('Project name', { exact: true }).fill('Reporting');
  await page.getByRole('checkbox', { name: 'Open in a new window', exact: true }).check();
  await page.getByRole('button', { name: 'Create Project', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'New Project', exact: true })).not.toBeVisible();
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toContainText(
    'Default',
  );
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText('source draft');
  const id = await page.evaluate(
    () =>
      JSON.parse(localStorage.getItem('test-workspace') ?? '{}').projects.find(
        (project: { name: string }) => project.name === 'Reporting',
      ).id as string,
  );
  const second = await context.newPage();
  await second.goto(`/?project=${encodeURIComponent(id)}`);
  await expect(second.getByRole('button', { name: 'Projects', exact: true })).toContainText(
    'Reporting',
  );
  await editorText(second, "SELECT 'reporting draft';");
  await second.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { holdWorkspaceSaves(): void } }
    ).__fieldworkTest.holdWorkspaceSaves(),
  );
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
    ).__fieldworkTest.emitMenuAction('file.quit'),
  );
  await expect(page.locator('.workspace-body')).toHaveAttribute('inert', '');
  await expect(second.locator('.workspace-body')).toHaveAttribute('inert', '');
  await expect
    .poll(() =>
      second.evaluate(() =>
        (
          window as unknown as { __fieldworkTest: { pendingSaves(): number } }
        ).__fieldworkTest.pendingSaves(),
      ),
    )
    .toBeGreaterThan(0);
  expect(
    await page.evaluate(() =>
      (
        window as unknown as { __fieldworkTest: { getDestroyed(): number } }
      ).__fieldworkTest.getDestroyed(),
    ),
  ).toBe(0);
  await second.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { releaseWorkspaceSaves(): void } }
    ).__fieldworkTest.releaseWorkspaceSaves(),
  );
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as unknown as { __fieldworkTest: { getDestroyed(): number } }
        ).__fieldworkTest.getDestroyed(),
      ),
    )
    .toBe(1);
  expect(
    await page.evaluate(() =>
      JSON.parse(localStorage.getItem('test-workspace') ?? '{}').projects.map(
        (project: { tabs: { sql: string }[] }) => project.tabs[0].sql,
      ),
    ),
  ).toEqual(["SELECT 'source draft';", "SELECT 'reporting draft';"]);
  await second.close();
});
