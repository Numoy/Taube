import type { Page } from '@playwright/test';
import type { ProjectSqlFiles, SchemaInfo, WorkspaceState } from '../../src/shared/types';
import { chooseRightPane, editorText, expect, switchProject, test } from './fixture';
const roots = '/project/sql';
const first = '/project/sql/a.sql';
const nested = '/project/sql/nested/a.sql';
const query = 'SELECT c.id FROM public.customers c;';
const metadata: SchemaInfo = {
  schemas: ['public'],
  searchPath: ['public'],
  tables: [
    {
      schema: 'public',
      name: 'customers',
      kind: 'table',
      columns: [
        { name: 'id', dataType: 'integer', nullable: false, primaryKey: true },
        { name: 'email', dataType: 'text', nullable: true, primaryKey: false },
      ],
    },
  ],
  routines: [],
};
interface FilesFixture {
  files: Record<string, string>;
  roots: Record<string, string[]>;
  aliases: Record<string, string>;
  warnings: string[];
  truncated: boolean;
  failScan: boolean;
  holdScan: boolean;
  holdRead: boolean;
  holdAdd: boolean;
  calls: { command: string; path?: string; projectId: string }[];
  releaseScan(): void;
  releaseRead(): void;
  releaseAdd(): void;
}
const editor = (page: Page) => page.getByRole('textbox', { name: 'SQL editor', exact: true });
const popup = (page: Page) => page.getByRole('dialog', { name: 'Find Usages', exact: true });
const rows = (page: Page) =>
  popup(page).getByRole('listbox', { name: 'SQL usages', exact: true }).getByRole('option');
const fileRow = (page: Page, path: string) => rows(page).filter({ hasText: path });
async function setupRoots(page: Page) {
  await page.evaluate((root) => {
    (window as unknown as { projectFilesFixture: FilesFixture }).projectFilesFixture.roots.project =
      [root];
  }, roots);
}
async function search(page: Page) {
  await editorText(page, query, query.indexOf('id') + 1);
  await page.keyboard.press('Alt+F7');
  await expect(popup(page)).toBeVisible();
}
async function finished(page: Page) {
  await expect(
    popup(page).getByRole('status').filter({ hasText: 'Searching project SQL files' }),
  ).toHaveCount(0);
}
async function copy(page: Page, value: string) {
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
    ).__fieldworkTest.emitMenuAction('edit.copy'),
  );
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { __fieldworkTest: { copied: string[] } }).__fieldworkTest.copied.at(
          -1,
        ),
      ),
    )
    .toBe(value);
}
async function noExecution(page: Page) {
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest.executed,
    ),
  ).toEqual([]);
}
async function openBuffer(page: Page, sourceId: string | null, sql: string, first = false) {
  await page.evaluate(
    ({ sourceId, sql, first }) => {
      const workspace = JSON.parse(localStorage.getItem('test-workspace')!) as WorkspaceState;
      workspace.projects[0].tabs[first ? 'unshift' : 'push']({
        id: 'open-file',
        name: 'a',
        path: '/PROJECT/SQL/a.sql',
        sql,
        savedSql: 'SELECT id FROM public.customers;',
        dataSourceId: sourceId,
      });
      localStorage.setItem('test-workspace', JSON.stringify(workspace));
    },
    { sourceId, sql, first },
  );
  await page.reload();
  await expect(page.getByRole('tab', { name: 'Query 1.sql', exact: true })).toBeVisible();
}
test.beforeEach(async ({ page }) => {
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('test-workspace')))
    .not.toBeNull();
  await page.evaluate((schema) => {
    const profiles = ['alpha', 'beta'].map((id) => ({
      id,
      config: {
        name: id === 'alpha' ? 'Alpha' : 'Beta',
        host: 'localhost',
        port: 5432,
        database: id,
        user: 'postgres',
        password: '',
        tls: 'prefer' as const,
        searchPath: 'public',
      },
      sourcePath: null,
      sourceId: null,
      warnings: [],
      requiresPassword: false,
    }));
    const cache = Object.fromEntries(
      profiles.map((profile) => [profile.id, { target: JSON.stringify(profile.config), schema }]),
    );
    const projects = ['project', 'second'].map((id, at) => ({
      id,
      name: at ? 'Second' : 'Project',
      profiles,
      schemaCache: cache,
      tabs: [
        {
          id: `${id}-query`,
          name: 'Query 1',
          sql: 'SELECT c.id FROM public.customers c;',
          savedSql: 'SELECT c.id FROM public.customers c;',
          path: null,
          dataSourceId: 'alpha',
        },
        {
          id: `${id}-other`,
          name: 'Query 2',
          sql: 'SELECT 2;',
          savedSql: 'SELECT 2;',
          path: null,
          dataSourceId: 'alpha',
        },
      ],
      activeTabId: `${id}-query`,
      history: [],
    }));
    localStorage.setItem(
      'test-workspace',
      JSON.stringify({ version: 1, activeProjectId: 'project', projects }),
    );
    localStorage.removeItem('project-sql-roots');
  }, metadata);
  await page.context().addInitScript(() => {
    const host = window as unknown as {
      projectFilesFixture: FilesFixture;
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
    };
    const scanWaiters: (() => void)[] = [],
      readWaiters: (() => void)[] = [],
      addWaiters: (() => void)[] = [];
    const controls: FilesFixture = {
      roots: JSON.parse(localStorage.getItem('project-sql-roots') ?? '{}'),
      files: {
        '/project/sql/a.sql': 'SELECT id FROM public.customers;',
        '/project/sql/nested/a.sql': '-- 😀 nested\r\nSELECT c.id FROM public.customers c;\r\n',
      },
      aliases: { '/PROJECT/SQL/a.sql': '/project/sql/a.sql' },
      warnings: [],
      truncated: false,
      failScan: false,
      holdScan: false,
      holdRead: false,
      holdAdd: false,
      calls: [],
      releaseScan: () => {
        controls.holdScan = false;
        scanWaiters.splice(0).forEach((resolve) => resolve());
      },
      releaseRead: () => {
        controls.holdRead = false;
        readWaiters.splice(0).forEach((resolve) => resolve());
      },
      releaseAdd: () => {
        controls.holdAdd = false;
        addWaiters.splice(0).forEach((resolve) => resolve());
      },
    };
    host.projectFilesFixture = controls;
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'get_object_usages')
        return { target: args!.target, entries: [], warnings: [] };
      if (
        ![
          'project_sql_files',
          'add_project_sql_folder',
          'remove_project_sql_folder',
          'read_project_sql_file',
        ].includes(command)
      )
        return invoke(command, args);
      const projectId = JSON.parse(localStorage.getItem('test-window-owners') ?? '{}')
        .main as string;
      controls.calls.push({ command, path: args?.path as string | undefined, projectId });
      if (command === 'read_project_sql_file') {
        if (controls.holdRead) await new Promise<void>((resolve) => readWaiters.push(resolve));
        const path = String(args!.path);
        if (
          !(controls.roots[projectId] ?? []).some((root) => path.startsWith(root + '/')) ||
          !(path in controls.files)
        )
          throw {
            message: 'The project SQL file was removed or is outside its configured folders.',
          };
        return {
          projectId,
          path,
          name: path.slice(path.lastIndexOf('/') + 1),
          sql: controls.files[path],
        };
      }
      if (command === 'add_project_sql_folder') {
        if (controls.holdAdd) await new Promise<void>((resolve) => addWaiters.push(resolve));
        controls.roots[projectId] = [
          ...new Set([...(controls.roots[projectId] ?? []), '/project/sql']),
        ];
      }
      if (command === 'remove_project_sql_folder')
        controls.roots[projectId] = (controls.roots[projectId] ?? []).filter(
          (root) => root !== args!.path,
        );
      localStorage.setItem('project-sql-roots', JSON.stringify(controls.roots));
      if (command === 'project_sql_files' && controls.holdScan)
        await new Promise<void>((resolve) => scanWaiters.push(resolve));
      if (controls.failScan) throw { message: 'Project SQL scan access denied.' };
      const roots = [...(controls.roots[projectId] ?? [])];
      const files = Object.entries(controls.files)
        .filter(([path]) => roots.some((root) => path.startsWith(root + '/')))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([path, sql]) => ({ path, name: path.slice(path.lastIndexOf('/') + 1), sql }));
      return {
        projectId,
        roots,
        files,
        aliases: Object.fromEntries(
          ((args?.openPaths as string[]) ?? []).flatMap((path) =>
            controls.aliases[path]
              ? [[path, controls.aliases[path]]]
              : files.some((file) => file.path === path)
                ? [[path, path]]
                : [],
          ),
        ),
        warnings: [...controls.warnings],
        truncated: controls.truncated,
      } satisfies ProjectSqlFiles;
    };
  });
  await page.reload();
  await expect(page.getByRole('tab', { name: 'Query 1.sql', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
});

test('Files attaches persistent project SQL folders, lists nested full paths and removes only the attachment', async ({
  page,
}) => {
  await chooseRightPane(page, 'Files');
  const files = page.getByRole('complementary', { name: 'Files tool window', exact: true });
  await expect(files).toContainText('Add a SQL folder to include unopened project files.');
  await files.getByRole('button', { name: 'Add SQL Folder…', exact: true }).click();
  await expect(
    files.getByRole('button', { name: `Open project SQL file ${nested}`, exact: true }),
  ).toBeVisible();
  await expect(
    files.getByRole('button', { name: `Open project SQL file ${first}`, exact: true }),
  ).toBeVisible();
  await page.reload();
  await chooseRightPane(page, 'Files');
  await expect(
    files.getByRole('button', { name: `Open project SQL file ${nested}`, exact: true }),
  ).toBeVisible();
  await files.getByRole('button', { name: `Remove SQL folder ${roots}`, exact: true }).click();
  await expect(
    files.getByRole('button', { name: `Open project SQL file ${nested}`, exact: true }),
  ).toHaveCount(0);
  expect(
    await page.evaluate(
      (path) =>
        path in
        (window as unknown as { projectFilesFixture: FilesFixture }).projectFilesFixture.files,
      nested,
    ),
  ).toBe(true);
  await noExecution(page);
});

test('Find Usages explains its folder scope and can attach unopened files directly from the results', async ({
  page,
}) => {
  await search(page);
  await finished(page);
  await expect(rows(page)).toHaveCount(1);
  await expect(popup(page)).toContainText(
    'Add a SQL folder in Files to search unopened project files.',
  );
  await expect(popup(page)).toContainText('Unopened SQL files use Alpha');
  await popup(page).getByRole('button', { name: 'Add SQL Folder…', exact: true }).click();
  await expect(rows(page)).toHaveCount(3);
  await finished(page);
  await fileRow(page, first).click();
  await expect(editor(page)).toBeFocused();
  await copy(page, 'id');
  await expect(page.getByRole('tab', { name: 'a.sql', exact: true })).toHaveAttribute(
    'title',
    first,
  );
  await noExecution(page);
});

test('keyboard navigation opens the exact same-named nested file at its CRLF and emoji UTF16 reference and scrolls to it', async ({
  page,
}) => {
  await setupRoots(page);
  await page.evaluate((path) => {
    (window as unknown as { projectFilesFixture: FilesFixture }).projectFilesFixture.files[path] =
      '-- 😀 prefix\r\n' + '-- filler\r\n'.repeat(200) + 'SELECT c.id FROM public.customers c;\r\n';
  }, nested);
  await search(page);
  await finished(page);
  await expect(rows(page).first()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(editor(page)).toBeFocused();
  await copy(page, 'id');
  await expect(page.getByRole('tab', { name: 'a.sql', exact: true })).toHaveAttribute(
    'title',
    nested,
  );
  await expect(page.locator('.statusbar')).toContainText('Ln 202, Col 12');
  const line = page.locator('.cm-line').filter({ hasText: query });
  await expect(line).toBeVisible();
  const lineBox = await line.boundingBox(),
    editorBox = await page.locator('.editor-panel').boundingBox();
  expect(lineBox!.y).toBeGreaterThanOrEqual(editorBox!.y);
  expect(lineBox!.y + lineBox!.height).toBeLessThanOrEqual(editorBox!.y + editorBox!.height + 1);
  await noExecution(page);
});

test('canonical unsaved open buffers override disk and are reused without duplicate tabs or loss of edits', async ({
  page,
}) => {
  const unsaved = 'SELECT id FROM public.customers WHERE id=99;';
  await openBuffer(page, 'alpha', unsaved);
  await setupRoots(page);
  await search(page);
  await finished(page);
  await expect(fileRow(page, first)).toHaveCount(2);
  await fileRow(page, first).first().click();
  await expect(editor(page)).toBeFocused();
  await copy(page, 'id');
  await expect(editor(page)).toHaveText(unsaved);
  await expect(
    page
      .getByRole('tablist', { name: 'SQL files', exact: true })
      .getByRole('tab', { name: 'a.sql', exact: true }),
  ).toHaveCount(1);
  expect(
    await page.evaluate(() =>
      (window as unknown as { projectFilesFixture: FilesFixture }).projectFilesFixture.calls.filter(
        (call) => call.command === 'read_project_sql_file',
      ),
    ),
  ).toEqual([]);
  await noExecution(page);
});

test('an explicitly bound open file on another data source is excluded instead of reintroduced from disk', async ({
  page,
}) => {
  await openBuffer(page, 'beta', 'SELECT id FROM public.customers;');
  await setupRoots(page);
  await search(page);
  await finished(page);
  await expect(rows(page)).toHaveCount(2);
  await expect(fileRow(page, first)).toHaveCount(0);
  await expect(fileRow(page, nested)).toHaveCount(1);
  await noExecution(page);
});

test('a uniquely moved on-disk reference is re-resolved before opening the exact new location', async ({
  page,
}) => {
  await setupRoots(page);
  await search(page);
  await finished(page);
  await page.evaluate((path) => {
    const fixture = (window as unknown as { projectFilesFixture: FilesFixture })
      .projectFilesFixture;
    fixture.files[path] = '-- new 😀\r\n' + fixture.files[path];
  }, nested);
  await fileRow(page, nested).click();
  await expect(editor(page)).toBeFocused();
  await copy(page, 'id');
  await expect(page.locator('.statusbar')).toContainText('Ln 3, Col 12');
  await noExecution(page);
});

test('a removed reference stays in Find Usages with a clear error and refreshed results instead of a wrong jump', async ({
  page,
}) => {
  await setupRoots(page);
  await search(page);
  await finished(page);
  await page.evaluate((path) => {
    (window as unknown as { projectFilesFixture: FilesFixture }).projectFilesFixture.files[path] =
      'SELECT 1;';
  }, first);
  await fileRow(page, first).click();
  await expect(popup(page).getByRole('alert')).toContainText('no longer uniquely identifiable');
  await expect(fileRow(page, first)).toHaveCount(0);
  await finished(page);
  await expect(page.getByRole('tab', { name: 'a.sql', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(editor(page)).toBeFocused();
  await expect(editor(page)).toHaveText(query);
  await noExecution(page);
});

test('project search scans more than 100 files and over one MiB while preserving its visible coverage warnings', async ({
  page,
}) => {
  await setupRoots(page);
  await page.evaluate(() => {
    const fixture = (window as unknown as { projectFilesFixture: FilesFixture })
      .projectFilesFixture;
    fixture.files = Object.fromEntries(
      Array.from({ length: 130 }, (_, at) => [
        `/project/sql/${at}.sql`,
        ' '.repeat(9000) + 'SELECT id FROM public.customers;',
      ]),
    );
    fixture.warnings = ['One unreadable SQL file was skipped.'];
    fixture.truncated = true;
  });
  await search(page);
  await expect(rows(page)).toHaveCount(131);
  await finished(page);
  await popup(page).getByText('Project search details', { exact: true }).click();
  await expect(popup(page)).toContainText('One unreadable SQL file was skipped.');
  await expect(popup(page)).toContainText('folder scan reached its file or size limit');
  await noExecution(page);
});

test('a disk scan failure preserves open-buffer usages and refresh retries the same project scope', async ({
  page,
}) => {
  await setupRoots(page);
  await page.evaluate(() => {
    (window as unknown as { projectFilesFixture: FilesFixture }).projectFilesFixture.failScan =
      true;
  });
  await search(page);
  await expect(popup(page).getByRole('alert')).toContainText('Project SQL scan access denied');
  await expect(rows(page)).toHaveCount(1);
  await page.evaluate(() => {
    (window as unknown as { projectFilesFixture: FilesFixture }).projectFilesFixture.failScan =
      false;
  });
  await popup(page).getByRole('button', { name: 'Refresh Find Usages', exact: true }).click();
  await expect(rows(page)).toHaveCount(3);
  await finished(page);
  await noExecution(page);
});

test('canceling a held scan then switching projects prevents old files or roots from appearing in the new project', async ({
  page,
}) => {
  await setupRoots(page);
  await page.evaluate(() => {
    (window as unknown as { projectFilesFixture: FilesFixture }).projectFilesFixture.holdScan =
      true;
  });
  await search(page);
  await expect(popup(page).getByRole('status')).toContainText('Searching project SQL files');
  await page.keyboard.press('Escape');
  await expect(editor(page)).toBeFocused();
  await switchProject(page, 'Second');
  await page.evaluate(() =>
    (window as unknown as { projectFilesFixture: FilesFixture }).projectFilesFixture.releaseScan(),
  );
  await chooseRightPane(page, 'Files');
  await expect(
    page.getByRole('complementary', { name: 'Files tool window', exact: true }),
  ).toContainText('Add a SQL folder to include unopened project files.');
  await expect(popup(page)).not.toBeVisible();
  await expect(
    page.getByRole('button', { name: `Open project SQL file ${first}`, exact: true }),
  ).toHaveCount(0);
  await noExecution(page);
});

test('a canceled closed-file read cannot activate a file over a newer SQL tab', async ({
  page,
}) => {
  await setupRoots(page);
  await search(page);
  await finished(page);
  await page.evaluate(() => {
    (window as unknown as { projectFilesFixture: FilesFixture }).projectFilesFixture.holdRead =
      true;
  });
  await fileRow(page, first).click();
  await expect(popup(page).getByRole('status')).toHaveText('Opening SQL reference…');
  await page.keyboard.press('Escape');
  await expect(editor(page)).toBeFocused();
  await page.getByRole('tab', { name: 'Query 2.sql', exact: true }).click();
  await page.evaluate(() =>
    (window as unknown as { projectFilesFixture: FilesFixture }).projectFilesFixture.releaseRead(),
  );
  await expect(page.getByRole('tab', { name: 'Query 2.sql', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(editor(page)).toHaveText('SELECT 2;');
  await expect(page.getByRole('tab', { name: 'a.sql', exact: true })).toHaveCount(0);
  await noExecution(page);
});

test('an older folder chooser cannot abort a newer Find Usages search on the same SQL owner', async ({
  page,
}) => {
  await search(page);
  await finished(page);
  await page.evaluate(() => {
    (window as unknown as { projectFilesFixture: FilesFixture }).projectFilesFixture.holdAdd = true;
  });
  await popup(page).getByRole('button', { name: 'Add SQL Folder…', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(editor(page)).toBeFocused();
  await page.evaluate(() => {
    (window as unknown as { projectFilesFixture: FilesFixture }).projectFilesFixture.holdScan =
      true;
  });
  await page.keyboard.press('Alt+F7');
  await expect(popup(page)).toBeVisible();
  await page.evaluate(() =>
    (window as unknown as { projectFilesFixture: FilesFixture }).projectFilesFixture.releaseAdd(),
  );
  await page.evaluate(() =>
    (window as unknown as { projectFilesFixture: FilesFixture }).projectFilesFixture.releaseScan(),
  );
  await expect(rows(page)).toHaveCount(3);
  await finished(page);
  await noExecution(page);
});

test('background project scanning preserves the focused usage when an earlier unbound open file adds rows before it', async ({
  page,
}) => {
  await openBuffer(page, null, 'SELECT id FROM public.customers;', true);
  await setupRoots(page);
  await page.evaluate(() => {
    (window as unknown as { projectFilesFixture: FilesFixture }).projectFilesFixture.holdScan =
      true;
  });
  await search(page);
  const owner = rows(page).filter({ hasText: 'Query 1.sql' });
  await expect(owner).toBeFocused();
  await page.evaluate(() =>
    (window as unknown as { projectFilesFixture: FilesFixture }).projectFilesFixture.releaseScan(),
  );
  await expect(rows(page)).toHaveCount(3);
  await finished(page);
  await expect(owner).toBeFocused();
  await expect(owner).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowDown');
  await expect(fileRow(page, nested)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(editor(page)).toBeFocused();
  await copy(page, 'id');
  await expect(
    page
      .getByRole('tablist', { name: 'SQL files', exact: true })
      .getByRole('tab', { selected: true }),
  ).toHaveAttribute('title', nested);
  await noExecution(page);
});

test('Files opens project SQL files without duplicating tabs and surfaces read or refresh errors', async ({
  page,
}) => {
  await chooseRightPane(page, 'Files');
  const files = page.getByRole('complementary', { name: 'Files tool window', exact: true });
  await files.getByRole('button', { name: 'Add SQL Folder…', exact: true }).click();
  await files.getByRole('button', { name: `Open project SQL file ${nested}`, exact: true }).click();
  const tabs = page.getByRole('tablist', { name: 'SQL files', exact: true }).getByRole('tab');
  await expect(tabs).toHaveCount(3);
  await expect(tabs.nth(2)).toHaveAttribute('title', nested);
  await tabs.first().click();
  await files.getByRole('button', { name: `Open project SQL file ${nested}`, exact: true }).click();
  await expect(tabs).toHaveCount(3);
  await expect(tabs.nth(2)).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: 'Close a', exact: true }).click();
  await page.evaluate((path) => {
    delete (window as unknown as { projectFilesFixture: FilesFixture }).projectFilesFixture.files[
      path
    ];
  }, nested);
  await files.getByRole('button', { name: `Open project SQL file ${nested}`, exact: true }).click();
  await expect(files.getByRole('alert')).toContainText(
    'The project SQL file was removed or is outside its configured folders.',
  );
  await page.evaluate(() => {
    (window as unknown as { projectFilesFixture: FilesFixture }).projectFilesFixture.failScan =
      true;
  });
  await files.getByRole('button', { name: 'Refresh SQL Folders', exact: true }).click();
  await expect(files.getByRole('alert')).toContainText('Project SQL scan access denied.');
  await page.evaluate(() => {
    (window as unknown as { projectFilesFixture: FilesFixture }).projectFilesFixture.failScan =
      false;
  });
  await files.getByRole('button', { name: 'Refresh SQL Folders', exact: true }).click();
  await expect(files.getByRole('alert')).toHaveCount(0);
  await expect(
    files.getByRole('button', { name: `Open project SQL file ${nested}`, exact: true }),
  ).toHaveCount(0);
  await noExecution(page);
});

test('Find Usages surfaces folder change errors and scan failures in the active dialog', async ({
  page,
}) => {
  await search(page);
  await finished(page);
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
    };
    const original = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = (command, args) =>
      command === 'add_project_sql_folder'
        ? Promise.reject(new Error('Could not add SQL folder.'))
        : original(command, args);
  });
  await popup(page).getByRole('button', { name: 'Add SQL Folder…', exact: true }).click();
  await expect(popup(page).getByRole('alert')).toContainText('Could not add SQL folder.');
  await page.keyboard.press('Escape');
  await setupRoots(page);
  await page.evaluate(() => {
    (window as unknown as { projectFilesFixture: FilesFixture }).projectFilesFixture.failScan =
      true;
  });
  await search(page);
  await expect(popup(page).getByRole('alert')).toContainText('Project SQL scan access denied.');
  await noExecution(page);
});
