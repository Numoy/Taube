import type { Page } from '@playwright/test';
import type { SchemaInfo, WorkspaceState } from '../../src/shared/types';
import { expect, switchProject, test } from './fixture';

const metadata: SchemaInfo = {
  schemas: ['public', 'audit trail'],
  searchPath: ['public'],
  tables: [
    {
      schema: 'public',
      name: 'customers',
      kind: 'table',
      columns: [
        { name: 'id', dataType: 'integer', nullable: false, primaryKey: true },
        { name: 'display_name', dataType: 'text', nullable: true, primaryKey: false },
      ],
    },
    {
      schema: 'audit trail',
      name: 'event log',
      kind: 'table',
      columns: [{ name: 'event id', dataType: 'integer', nullable: false, primaryKey: true }],
    },
  ],
  routines: [
    {
      schema: 'audit trail',
      name: 'event summary',
      arguments: 'event_id integer',
      returnType: 'text',
    },
  ],
};
const source = (page: Page, id = 'alpha') =>
  page.locator(`.explorer-source[data-key="source:${id}"]`);
const table = (page: Page, id = 'alpha') =>
  page.locator(`.explorer-table[data-key="${id}:table:%5B%22public%22%2C%22customers%22%5D"]`);

async function setup(page: Page) {
  await page.evaluate((metadata) => {
    const profile = (id: string) => ({
      id,
      config: {
        name: id === 'alpha' ? 'Alpha' : 'Beta',
        host: `${id}.test`,
        port: 5432,
        database: `${id}_database`,
        user: 'postgres',
        password: '',
        tls: 'prefer' as const,
        searchPath: 'public',
        ssh: null,
      },
      sourcePath: null,
      sourceId: null,
      warnings: [],
      requiresPassword: false,
    });
    const profiles = ['alpha', 'beta'].map(profile);
    const project = (id: string) => ({
      id,
      name: id === 'refinement' ? 'Explorer review' : 'Other explorer',
      profiles,
      schemaCache: Object.fromEntries(
        profiles.map((profile) => [
          profile.id,
          {
            target: JSON.stringify({ ...profile.config, name: '', password: '', ssh: null }),
            schema: metadata,
          },
        ]),
      ),
      tabs: [
        {
          id: `${id}-query`,
          name: 'Query 1',
          sql: 'SELECT 1;',
          savedSql: 'SELECT 1;',
          path: null,
          dataSourceId: 'alpha',
        },
      ],
      activeTabId: `${id}-query`,
      history: [],
    });
    const workspace: WorkspaceState = {
      version: 1,
      activeProjectId: 'refinement',
      projects: [project('refinement'), project('other')],
    };
    localStorage.setItem('test-workspace', JSON.stringify(workspace));
  }, metadata);
  await page.reload();
  await expect(source(page)).toBeVisible();
}

async function copyReference(page: Page, row: ReturnType<Page['locator']>) {
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Copy/Paste', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('menuitem', { name: 'Copy Reference', exact: true }).click();
}

test('mouse selection leaves focus on the tree row so arrows and Enter activate once', async ({
  page,
}) => {
  await setup(page);
  await source(page).getByRole('button', { name: 'Alpha', exact: true }).click();
  await expect(source(page)).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(table(page)).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.explorer-database[data-key="source:alpha:database"]')).toBeFocused();
  await table(page).getByRole('button', { name: 'customers', exact: true }).click();
  await expect(table(page)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect
    .poll(async () =>
      page.evaluate(
        () =>
          (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest
            .executed.length,
      ),
    )
    .toBe(1);
});

test('column speed search exposes matching cached paths and Escape restores the earlier selection and folding', async ({
  page,
}) => {
  await setup(page);
  await source(page, 'beta').getByRole('button', { name: 'Expand Beta' }).click();
  await table(page, 'beta').click();
  await page.keyboard.press('d');
  const search = page.getByRole('textbox', { name: 'Filter database objects' });
  await expect(search).toBeFocused();
  await search.fill('display_name');
  await expect(
    page.locator(
      '.explorer-column[data-key="alpha:column:%5B%22public%22%2C%22customers%22%2C%22display_name%22%5D"]',
    ),
  ).toBeVisible();
  await expect(
    page.locator(
      '.explorer-column[data-key="alpha:column:%5B%22public%22%2C%22customers%22%2C%22id%22%5D"]',
    ),
  ).toHaveCount(0);
  await search.press('Escape');
  await expect(search).toHaveCount(0);
  await expect(table(page, 'beta')).toBeFocused();
  await expect(table(page, 'beta')).toHaveAttribute('aria-selected', 'true');
  await expect(source(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(table(page)).toHaveCount(0);
  const traffic = await page.evaluate(() => {
    const test = (
      window as unknown as { __fieldworkTest: { connected: unknown[]; introspected: unknown[] } }
    ).__fieldworkTest;
    return { connected: test.connected.length, introspected: test.introspected.length };
  });
  expect(traffic).toEqual({ connected: 0, introspected: 0 });
});

test('choosing a speed-search result retains that result and reveals its ancestors when the filter is dismissed', async ({
  page,
}) => {
  await setup(page);
  await source(page, 'beta').click();
  await page.keyboard.press('e');
  const search = page.getByRole('textbox', { name: 'Filter database objects' });
  await search.fill('event id');
  const column = page.locator(
    '.explorer-column[data-key="alpha:column:%5B%22audit%20trail%22%2C%22event%20log%22%2C%22event%20id%22%5D"]',
  );
  await column.click();
  await expect(column).toBeFocused();
  await column.press('Escape');
  await expect(search).toHaveCount(0);
  await expect(column).toBeFocused();
  await expect(column).toHaveAttribute('aria-selected', 'true');
  await expect(source(page)).toHaveAttribute('aria-expanded', 'true');
  await expect(
    page.locator('.explorer-schema[data-key="source:alpha:database:schema:audit trail"]'),
  ).toHaveAttribute('aria-expanded', 'true');
  await expect(source(page, 'beta')).toHaveAttribute('aria-expanded', 'false');
});

test('Collapse All retains the selected source ancestor as the single tree tab stop', async ({
  page,
}) => {
  await setup(page);
  await source(page, 'beta').getByRole('button', { name: 'Expand Beta' }).click();
  await table(page, 'beta').getByRole('button', { name: 'Expand public.customers' }).click();
  await page
    .locator(
      '.explorer-column[data-key="beta:column:%5B%22public%22%2C%22customers%22%2C%22id%22%5D"]',
    )
    .click();
  await page.getByRole('button', { name: 'Collapse all database objects' }).click();
  await expect(source(page, 'beta')).toHaveAttribute('aria-selected', 'true');
  await expect(source(page, 'beta')).toHaveAttribute('tabindex', '0');
  await expect(page.locator('.explorer-tree [role="treeitem"][tabindex="0"]')).toHaveCount(1);
  await source(page, 'beta').focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.explorer-database[data-key="source:beta:database"]')).toBeFocused();
});

test('Copy Reference uses the selected source, database, schema, table, column, and routine', async ({
  page,
}) => {
  await setup(page);
  await page.getByRole('button', { name: 'Expand all database objects' }).click();
  await copyReference(page, source(page));
  await copyReference(page, page.locator('.explorer-database[data-key="source:alpha:database"]'));
  await copyReference(
    page,
    page.locator('.explorer-schema[data-key="source:alpha:database:schema:audit trail"]'),
  );
  await copyReference(
    page,
    page.locator(
      '.explorer-table[data-key="alpha:table:%5B%22audit%20trail%22%2C%22event%20log%22%5D"]',
    ),
  );
  const column = page.locator(
    '.explorer-column[data-key="alpha:column:%5B%22audit%20trail%22%2C%22event%20log%22%2C%22event%20id%22%5D"]',
  );
  await column.click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Edit Data', exact: true })).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: 'SQL Scripts', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(column).toBeFocused();
  await copyReference(page, column);
  await copyReference(
    page,
    page
      .locator('.explorer-routine')
      .filter({ has: page.getByRole('button', { name: 'event summary', exact: true }) })
      .first(),
  );
  expect(
    await page.evaluate(
      () => (window as unknown as { __fieldworkTest: { copied: string[] } }).__fieldworkTest.copied,
    ),
  ).toEqual([
    'Alpha',
    '"alpha_database"',
    '"audit trail"',
    '"audit trail"."event log"',
    '"audit trail"."event log"."event id"',
    '"audit trail"."event summary"',
  ]);
});

test('native Edit commands copy and find the focused explorer object while leaving SQL untouched', async ({
  page,
}) => {
  await setup(page);
  await source(page).getByRole('button', { name: 'Expand Alpha' }).click();
  await table(page).getByRole('button', { name: 'Expand public.customers' }).click();
  await page
    .locator(
      '.explorer-column[data-key="alpha:column:%5B%22public%22%2C%22customers%22%2C%22display_name%22%5D"]',
    )
    .click();
  const sql = await page.getByRole('textbox', { name: 'SQL editor' }).textContent();
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { emitMenuAction(command: string): void } }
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
    .toBe('"public"."customers"."display_name"');
  await page.evaluate(() => {
    const fixture = (
      window as unknown as { __fieldworkTest: { emitMenuAction(command: string): void } }
    ).__fieldworkTest;
    fixture.emitMenuAction('edit.cut');
    fixture.emitMenuAction('edit.paste');
    fixture.emitMenuAction('edit.selectAll');
    fixture.emitMenuAction('edit.find');
  });
  await expect(page.getByRole('textbox', { name: 'Filter database objects' })).toBeFocused();
  await expect(page.locator('.cm-search')).toHaveCount(0);
  expect(await page.getByRole('textbox', { name: 'SQL editor' }).textContent()).toBe(sql);
});

test('native Find focuses the committed explorer search even when animation frames run before it mounts', async ({
  page,
}) => {
  await setup(page);
  await source(page).click();
  await page.evaluate(() => {
    const fixture = (
      window as unknown as { __fieldworkTest: { emitMenuAction(command: string): void } }
    ).__fieldworkTest;
    const requestFrame = window.requestAnimationFrame;
    const frames: FrameRequestCallback[] = [];
    window.requestAnimationFrame = (callback) => {
      frames.push(callback);
      return frames.length;
    };
    try {
      fixture.emitMenuAction('edit.find');
      for (const frame of frames) frame(performance.now());
    } finally {
      window.requestAnimationFrame = requestFrame;
    }
  });
  const search = page.getByRole('textbox', { name: 'Filter database objects' });
  await expect(search).toBeFocused();
  await search.fill('customers');
  await table(page).click();
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { emitMenuAction(command: string): void } }
    ).__fieldworkTest.emitMenuAction('edit.find'),
  );
  await expect(search).toBeFocused();
  await expect
    .poll(() =>
      search.evaluate((input: HTMLInputElement) => [input.selectionStart, input.selectionEnd]),
    )
    .toEqual([0, 'customers'.length]);
  await page.keyboard.insertText('display_name');
  await expect(search).toHaveValue('display_name');
  await search.press('Escape');
  await expect(search).toHaveCount(0);
  await expect(table(page)).toBeFocused();
  await expect(page.locator('.cm-search')).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toHaveText('SELECT 1;');
});

test('schema folder New Table targets that folder schema instead of the source search path', async ({
  page,
}) => {
  await setup(page);
  await page.getByRole('button', { name: 'Expand all database objects' }).click();
  await page
    .locator('.explorer-folder[data-key="source:alpha:database:schema:audit trail:folder:tables"]')
    .click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Copy/Paste', exact: true })).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'New', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('menuitem', { name: 'Table…', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText(
    'CREATE TABLE "audit trail".new_table',
  );
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest.executed,
    ),
  ).toEqual([]);
});

test('view settings survive reload and remain separate for different project IDs', async ({
  page,
}) => {
  await setup(page);
  await page.getByRole('button', { name: 'Database view options', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Group Schema Objects', exact: true }).click();
  await page.getByRole('button', { name: 'Database Explorer options', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Show Toolbar', exact: true }).click();
  await expect(page.getByRole('toolbar', { name: 'Database Explorer toolbar' })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('toolbar', { name: 'Database Explorer toolbar' })).toHaveCount(0);
  await source(page).getByRole('button', { name: 'Expand Alpha' }).click();
  await expect(table(page)).toBeVisible();
  await expect(page.locator('.explorer-folder')).toHaveCount(0);
  await switchProject(page, 'Other explorer');
  await expect(page.getByRole('toolbar', { name: 'Database Explorer toolbar' })).toBeVisible();
  await source(page).getByRole('button', { name: 'Expand Alpha' }).click();
  await expect(page.locator('.explorer-folder')).not.toHaveCount(0);
  await switchProject(page, 'Explorer review');
  await expect(page.getByRole('toolbar', { name: 'Database Explorer toolbar' })).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      JSON.parse(localStorage.getItem('birdsql.explorer.view.v1:refinement') ?? '{}'),
    ),
  ).toEqual({ groups: false, columnTypes: true, toolbar: false, servers: true });
});

test('invalid persisted explorer options recover defaults without blocking the workspace', async ({
  page,
}) => {
  await setup(page);
  await page.evaluate(() =>
    localStorage.setItem('birdsql.explorer.view.v1:refinement', '{broken json'),
  );
  await page.reload();
  await expect(source(page)).toBeVisible();
  await expect(page.getByRole('toolbar', { name: 'Database Explorer toolbar' })).toBeVisible();
  await page.getByRole('button', { name: 'Database view options', exact: true }).click();
  await expect(
    page.getByRole('menuitemcheckbox', { name: 'Group Schema Objects', exact: true }),
  ).toBeChecked();
});

test('switching projects restores each project’s selected object and expanded paths', async ({
  page,
}) => {
  await setup(page);
  await source(page, 'beta').getByRole('button', { name: 'Expand Beta' }).click();
  await table(page, 'beta').getByRole('button', { name: 'Expand public.customers' }).click();
  const column = page.locator(
    '.explorer-column[data-key="beta:column:%5B%22public%22%2C%22customers%22%2C%22id%22%5D"]',
  );
  await column.click();
  await switchProject(page, 'Other explorer');
  await expect(source(page, 'beta')).toHaveAttribute('aria-expanded', 'false');
  await source(page, 'alpha').click();
  await switchProject(page, 'Explorer review');
  await expect(source(page, 'beta')).toHaveAttribute('aria-expanded', 'true');
  await expect(column).toHaveAttribute('aria-selected', 'true');
  await expect(column).toBeVisible();
  await expect(source(page, 'alpha')).toHaveAttribute('aria-expanded', 'false');
});
