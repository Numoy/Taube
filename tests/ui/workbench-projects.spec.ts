import {
  chooseExplorerEntry,
  chooseRightPane,
  connect,
  editorText,
  expect,
  newProject,
  switchProject,
  test,
} from './fixture';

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
