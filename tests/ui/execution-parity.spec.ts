import type { Page } from '@playwright/test';
import { editorText, expect, test } from './fixture';
import { menuAction } from './gridSupport';

async function prepare(page: Page) {
  await page.evaluate(() => {
    const sql = 'SELECT 1;';
    const profile = {
      id: 'execution-parity-source',
      config: {
        name: 'Execution parity fixture',
        host: 'localhost',
        port: 5432,
        database: 'postgres',
        user: 'postgres',
        password: '',
        tls: 'prefer',
      },
      sourceId: null,
      sourcePath: null,
      warnings: [],
      requiresPassword: false,
    };
    localStorage.setItem(
      'test-workspace',
      JSON.stringify({
        version: 1,
        activeProjectId: 'default',
        projects: [
          {
            id: 'default',
            name: 'Default',
            profiles: [profile],
            tabs: [
              {
                id: 'execution-parity-query',
                name: 'Query 1',
                sql,
                savedSql: sql,
                path: null,
                dataSourceId: profile.id,
                schemaName: null,
              },
            ],
            activeTabId: 'execution-parity-query',
            history: [],
          },
        ],
      }),
    );
  });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toBeEnabled();
}

async function executions(page: Page) {
  return page.evaluate(
    () =>
      (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest.executed,
  );
}

for (const command of ['run.all', 'run.statement', 'run.choose'] as const) {
  test(`${command} dismisses completion without accepting a suggestion or changing the SQL`, async ({
    page,
  }) => {
    await prepare(page);
    await editorText(page, 'SELECT 1;', 0);
    await page.keyboard.press('Control+Space');
    await expect(page.getByRole('listbox', { name: 'Completions' })).toBeVisible();
    await menuAction(page, command);
    if (command === 'run.choose') {
      await expect(page.getByRole('dialog', { name: 'Statements', exact: true })).toBeVisible();
      await page.keyboard.press('Escape');
      expect(await executions(page)).toEqual([]);
    } else {
      await expect.poll(() => executions(page)).toEqual(['SELECT 1;']);
      await expect(page.getByRole('button', { name: 'Run query', exact: true })).toBeEnabled();
    }
    await expect(page.getByRole('listbox', { name: 'Completions' })).toHaveCount(0);
    await editorText(page, 'SELECT 2;');
    await expect(page.getByRole('textbox', { name: 'SQL editor' })).toHaveText('SELECT 2;');
  });
}

async function failExecution(page: Page, deferred = false) {
  await page.evaluate((deferred) => {
    const fixture = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      __fieldworkTest: { executed: string[] };
      releaseExecution?: () => void;
    };
    const original = fixture.__TAURI_INTERNALS__.invoke;
    fixture.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command !== 'execute_query') return original(command, args);
      const sql = String(args?.sql);
      fixture.__fieldworkTest.executed.push(sql);
      if (deferred)
        await new Promise<void>((resolve) => {
          fixture.releaseExecution = resolve;
        });
      const before = sql.slice(0, sql.indexOf('broken'));
      throw {
        message: 'Owned execution-position failure',
        code: '42601',
        position: Array.from(before).length + 1,
      };
    };
  }, deferred);
}

test('selected SQL remains exact through toolbar focus and runs no enclosing or adjacent statement', async ({
  page,
}) => {
  await prepare(page);
  const selected = '  2 + 3  ';
  await editorText(
    page,
    `SELECT 1;\n${selected}\nSELECT 4;`,
    'SELECT 1;\n'.length + selected.length,
  );
  for (let index = 0; index < selected.length; index++)
    await page.keyboard.press('Shift+ArrowLeft');
  await page.getByRole('button', { name: 'Run selection', exact: true }).click();
  await expect.poll(() => executions(page)).toEqual([selected]);
  await expect(page.getByRole('dialog', { name: 'Statements', exact: true })).not.toBeVisible();
  await page.getByRole('textbox', { name: 'SQL editor' }).focus();
  await page.keyboard.press('Meta+Enter');
  await expect.poll(() => executions(page)).toEqual([selected, selected]);
});

test('whitespace-only selection runs nothing and does not expand to a nearby statement', async ({
  page,
}) => {
  await prepare(page);
  await editorText(page, 'SELECT 1;\n   ');
  await page.keyboard.press('Shift+Home');
  const run = page.getByRole('button', { name: 'Run selection', exact: true });
  await expect(run).toHaveText('No SQL selected');
  await expect(run).toBeDisabled();
  await page.keyboard.press('Meta+Enter');
  await expect(page.getByRole('alert')).toContainText('Nothing to run');
  expect(await executions(page)).toEqual([]);
});

test('same-line indentation and trailing spaces select SQL while a blank line between statements stays inactive', async ({
  page,
}) => {
  await prepare(page);
  await editorText(page, '  SELECT 1;   SELECT 2;  \n\nSELECT 3;', 0);
  await page.keyboard.press('Meta+Enter');
  await page
    .getByRole('dialog', { name: 'Statements', exact: true })
    .getByRole('option', { name: /^Enclosing statement/ })
    .click();
  await expect.poll(() => executions(page)).toEqual(['SELECT 1;']);
  await editorText(page, 'SELECT 1;   SELECT 2;  ');
  await page.keyboard.press('Meta+Enter');
  await page
    .getByRole('dialog', { name: 'Statements', exact: true })
    .getByRole('option', { name: /^Enclosing statement/ })
    .click();
  await expect.poll(() => executions(page)).toEqual(['SELECT 1;', 'SELECT 2;']);
  await editorText(page, 'SELECT 1;\n\nSELECT 2;', 10);
  const run = page.getByRole('button', { name: 'Run query', exact: true });
  await expect(run).toHaveText('No statement');
  await expect(run).toBeDisabled();
  await page.keyboard.press('Meta+Enter');
  await expect(page.getByRole('alert')).toContainText('Nothing to run');
  expect(await executions(page)).toEqual(['SELECT 1;', 'SELECT 2;']);
  await editorText(page, 'SELECT 3;\n');
  expect(await run.isEnabled()).toBe(true);
  await page.keyboard.press('Meta+Enter');
  await expect.poll(() => executions(page)).toEqual(['SELECT 1;', 'SELECT 2;', 'SELECT 3;']);
});

test('the script preference runs the document from a blank caret and respects a whitespace-only selection', async ({
  page,
}) => {
  await page.evaluate(() =>
    localStorage.setItem('birdsql-preferences', JSON.stringify({ executionBehavior: 'script' })),
  );
  await prepare(page);
  const sql = 'SELECT 1;\n\nSELECT 2;';
  await editorText(page, sql, 10);
  const run = page.getByRole('button', { name: 'Run query', exact: true });
  await expect(run).toHaveText('Run script');
  await run.click();
  await expect.poll(() => executions(page)).toEqual([sql]);
  await editorText(page, sql, 10);
  await page.keyboard.press('Shift+ArrowLeft');
  await expect(page.getByRole('button', { name: 'Run selection', exact: true })).toBeDisabled();
  await page.keyboard.press('Meta+Enter');
  await expect(page.getByRole('alert')).toContainText('Nothing to run');
  expect(await executions(page)).toEqual([sql]);
});

test('factory Ask offers the caret statement and complete script without unrelated individual statements', async ({
  page,
}) => {
  await prepare(page);
  const sql = 'SELECT 1;\nSELECT 2;\nSELECT 3;';
  await editorText(page, sql, sql.indexOf('SELECT 2') + 5);
  await page.keyboard.press('Meta+Enter');
  const chooser = page.getByRole('dialog', { name: 'Statements', exact: true });
  await expect(chooser.getByRole('option')).toHaveCount(2);
  await expect(chooser.getByRole('option', { name: /^Enclosing statement/ })).toContainText(
    'SELECT 2;',
  );
  expect(await executions(page)).toEqual([]);
  await chooser.getByRole('option', { name: /^All statements/ }).click();
  await expect.poll(() => executions(page)).toEqual([sql]);
});

test('deep nested statement choices stay smallest-first and cancellation preserves the original caret', async ({
  page,
}) => {
  await prepare(page);
  const sql =
    'SELECT * FROM (SELECT * FROM (SELECT 7 AS value) inner_query) outer_query;\nSELECT 99;';
  await editorText(page, sql, sql.indexOf('SELECT 7') + 8);
  const originalCursor = await page.locator('.cursor-position').textContent();
  await page.keyboard.press('Meta+Enter');
  const chooser = page.getByRole('dialog', { name: 'Statements', exact: true });
  await expect(chooser.getByRole('option')).toHaveCount(4);
  await expect(chooser.getByRole('option').first()).toContainText('SELECT 7 AS value');
  await expect(chooser.getByRole('option', { name: /^Enclosing statement/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.locator('.cm-execution-preview')).toHaveText(sql.slice(0, sql.indexOf('\n')));
  await page.keyboard.press('ArrowUp');
  await expect(page.locator('.cm-execution-preview')).toHaveText(
    'SELECT * FROM (SELECT 7 AS value) inner_query',
  );
  await page.keyboard.press('Escape');
  await expect(chooser).not.toBeVisible();
  await expect(page.locator('.cursor-position')).toHaveText(originalCursor!);
  expect(await executions(page)).toEqual([]);
  await page.keyboard.press('Meta+Enter');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await expect
    .poll(() => executions(page))
    .toEqual(['SELECT * FROM (SELECT 7 AS value) inner_query']);
});

test('a stationary pointer preserves the default statement until the mouse moves', async ({
  page,
}) => {
  await prepare(page);
  const sql = 'SELECT * FROM (SELECT 7 AS value) nested_query;\nSELECT 99;';
  await editorText(page, sql, sql.indexOf('SELECT 7') + 8);
  await page.keyboard.press('Meta+Enter');
  const chooser = page.getByRole('dialog', { name: 'Statements', exact: true });
  const first = chooser.getByRole('option').first();
  const bounds = (await first.boundingBox())!;
  await page.keyboard.press('Escape');
  await expect(chooser).not.toBeVisible();
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.keyboard.press('Meta+Enter');
  await expect.poll(() => first.evaluate((element) => element.matches(':hover'))).toBe(true);
  await expect(chooser.getByRole('option', { name: /^Enclosing statement/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.mouse.move(bounds.x + bounds.width / 2 + 1, bounds.y + bounds.height / 2 + 1);
  await expect(first).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect.poll(() => executions(page)).toEqual(['SELECT 7 AS value']);
});

test('server Unicode error positions point to the selected fragment inside the original document', async ({
  page,
}) => {
  await prepare(page);
  await failExecution(page);
  const selected = "SELECT '🦆🦜', broken;";
  await editorText(page, "SELECT '🦉';\n" + selected);
  await page.keyboard.press('Shift+Home');
  await page.keyboard.press('Meta+Enter');
  await expect(page.getByText('Owned execution-position failure', { exact: true })).toBeVisible();
  await expect(page.locator('.cursor-position')).toHaveText(
    `Ln 2, Col ${selected.indexOf('broken') + 1}`,
  );
  expect(await executions(page)).toEqual([selected]);
});

test('a deferred SQL failure does not move the caret into text edited after execution began', async ({
  page,
}) => {
  await prepare(page);
  await failExecution(page, true);
  await editorText(page, "SELECT '🦆', broken;");
  await page.keyboard.press('Meta+Enter');
  await expect.poll(() => executions(page)).toEqual(["SELECT '🦆', broken;"]);
  const replacement = 'SELECT 123456789;';
  await editorText(page, replacement);
  await page.evaluate(() =>
    (window as unknown as { releaseExecution?: () => void }).releaseExecution?.(),
  );
  await expect(page.getByText('Owned execution-position failure', { exact: true })).toBeVisible();
  await expect(page.locator('.cursor-position')).toHaveText(`Ln 1, Col ${replacement.length + 1}`);
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toHaveText(replacement);
});
