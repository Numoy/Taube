import type { Page } from '@playwright/test';
import type { ImportedSource, SchemaInfo } from '../../src/shared/types';
import { connect, editorText, expect, test } from './fixture';

const editor = (page: Page) => page.getByRole('textbox', { name: 'SQL editor', exact: true });
const popup = (page: Page) => page.locator('.cm-tooltip-autocomplete');
const selected = (page: Page) =>
  popup(page).locator('li[aria-selected="true"] .cm-completionLabel');
async function complete(page: Page) {
  await page.keyboard.press('Control+Space');
  await expect(popup(page)).toBeVisible();
}
async function noExecution(page: Page) {
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest.executed,
    ),
  ).toEqual([]);
}

test('the completion popup stays open during multi-character typing and uses compact symbol rows', async ({
  page,
}) => {
  await connect(page);
  await editorText(page, 'SELECT * FROM ');
  await page.keyboard.type('cu', { delay: 130 });
  await expect(popup(page)).toBeVisible();
  await page.keyboard.type('st', { delay: 130 });
  await expect(popup(page)).toBeVisible();
  await expect(selected(page)).toHaveText('customers');
  const option = popup(page).locator('li[aria-selected="true"]');
  await expect(option.locator('.birdsql-completion-class')).toBeVisible();
  await expect(option.locator('.cm-completionDetail')).not.toHaveText('');
  const bounds = await option.boundingBox();
  expect(bounds!.height).toBeLessThanOrEqual(25);
  await page.keyboard.press('Escape');
  await expect(popup(page)).not.toBeVisible();
  await expect(editor(page)).toHaveText('SELECT * FROM cust');
  await noExecution(page);
});

for (const key of ['Enter', 'Tab'])
  test(`${key} completion preserves SQL outside its insert or replacement range`, async ({
    page,
  }) => {
    await connect(page);
    const sql = 'SELECT * FROM custTAIL; SELECT 2;';
    await editorText(page, sql, sql.indexOf('TAIL'));
    await complete(page);
    await expect(selected(page)).toHaveText('customers');
    await page.keyboard.press(key);
    await expect(editor(page)).toHaveText(
      `SELECT * FROM customers${key === 'Enter' ? 'TAIL' : ''}; SELECT 2;`,
    );
    await page.keyboard.press('Meta+z');
    await expect(editor(page)).toHaveText(sql);
    await noExecution(page);
  });

test('Tab replaces a quoted identifier suffix without duplicating its closing delimiter', async ({
  page,
}) => {
  await connect(page);
  const sql = 'SELECT c."disp_wrong", "abc" FROM public.customers AS c;';
  await editorText(page, sql, sql.indexOf('_wrong'));
  await complete(page);
  await expect(selected(page)).toHaveText('display_name');
  await page.keyboard.press('Tab');
  await expect(editor(page)).toHaveText(
    'SELECT c."display_name", "abc" FROM public.customers AS c;',
  );
  await noExecution(page);
});

test('explicit completion replaces a selected identifier and preserves the surrounding query', async ({
  page,
}) => {
  await connect(page);
  const sql = 'SELECT c.wrong FROM public.customers AS c; SELECT 9;';
  const from = sql.indexOf('wrong');
  await editorText(page, sql, from);
  for (let index = 0; index < 5; index++) await page.keyboard.press('Shift+ArrowRight');
  await complete(page);
  await popup(page)
    .locator('li')
    .filter({ has: page.locator('.cm-completionLabel', { hasText: /^display_name$/ }) })
    .click();
  await expect(editor(page)).toHaveText(
    'SELECT c.display_name FROM public.customers AS c; SELECT 9;',
  );
  await noExecution(page);
});

test('completion keyboard navigation does not move the SQL caret and Escape restores ordinary Enter and Tab', async ({
  page,
}) => {
  await connect(page);
  const sql = 'SELECT c. FROM public.customers c;';
  await editorText(page, sql, sql.indexOf('.') + 1);
  await complete(page);
  const first = await selected(page).textContent();
  await page.keyboard.press('Control+n');
  await expect(selected(page)).not.toHaveText(first!);
  await page.keyboard.press('Control+p');
  await expect(selected(page)).toHaveText(first!);
  await page.keyboard.press('ArrowDown');
  await expect(selected(page)).not.toHaveText(first!);
  await page.keyboard.press('ArrowUp');
  await expect(selected(page)).toHaveText(first!);
  await page.keyboard.press('Escape');
  await expect(editor(page)).toHaveText(sql);
  await editorText(page, 'SELECT 1;');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.insertText('x');
  await expect(editor(page)).toHaveText('SELECT 1;\n  x');
  await noExecution(page);
});

test('routine completion displays its signature, places the caret inside parentheses and reuses existing calls', async ({
  page,
}) => {
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
    };
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      const value = await invoke(command, args);
      return command === 'get_schema'
        ? {
            ...(value as SchemaInfo),
            schemas: ['public', 'Work Space'],
            routines: [
              {
                schema: 'public',
                name: 'customer_label',
                arguments: 'id integer',
                returnType: 'text',
              },
              {
                schema: 'public',
                name: 'customer_label',
                arguments: 'id text',
                returnType: 'text',
              },
              { schema: 'public', name: 'server_label', arguments: '', returnType: 'text' },
              {
                schema: 'Work Space',
                name: 'CustomerLabel',
                arguments: 'id integer',
                returnType: 'text',
              },
            ],
          }
        : value;
    };
  });
  await connect(page);
  const sql = 'SELECT customer_l FROM public.customers;';
  await editorText(page, sql, sql.indexOf(' FROM'));
  await complete(page);
  await expect(selected(page)).toHaveText('customer_label');
  await expect(popup(page).locator('.birdsql-completion-function')).toHaveCount(2);
  await expect(page.locator('.cm-completionInfo')).toContainText('id integer');
  await expect
    .poll(() =>
      page.locator('.cm-completionInfo').evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return element.contains(
          document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
        );
      }),
    )
    .toBe(true);
  await page.keyboard.press('Tab');
  await page.keyboard.insertText('42');
  await expect(editor(page)).toHaveText('SELECT customer_label(42) FROM public.customers;');
  const existing = 'SELECT customer_l(7) FROM public.customers;';
  await editorText(page, existing, existing.indexOf('('));
  await complete(page);
  await page.keyboard.press('Tab');
  await expect(editor(page)).toHaveText('SELECT customer_label(7) FROM public.customers;');
  const parameterless = 'SELECT server_l FROM public.customers;';
  await editorText(page, parameterless, parameterless.indexOf(' FROM'));
  await complete(page);
  await page.keyboard.press('Tab');
  await page.keyboard.insertText(' AS label');
  await expect(editor(page)).toHaveText('SELECT server_label() AS label FROM public.customers;');
  for (const scenario of [
    {
      sql: 'SELECT customer_lTAIL(7) FROM public.customers;',
      prefix: 'customer_l',
      key: 'Enter',
      expected: 'SELECT customer_labelTAIL(7) FROM public.customers;',
    },
    {
      sql: 'SELECT "customer_l"(7) FROM public.customers;',
      prefix: 'customer_l',
      key: 'Enter',
      expected: 'SELECT "customer_label"(7) FROM public.customers;',
    },
    {
      sql: 'SELECT "customer_lTAIL"(7) FROM public.customers;',
      prefix: 'customer_l',
      key: 'Enter',
      expected: 'SELECT "customer_labelTAIL"(7) FROM public.customers;',
    },
    {
      sql: 'SELECT "customer_lTAIL"(7) FROM public.customers;',
      prefix: 'customer_l',
      key: 'Tab',
      expected: 'SELECT "customer_label"(7) FROM public.customers;',
    },
    {
      sql: 'SELECT "customer_l"(7) FROM public.customers;',
      prefix: 'customer_l',
      key: 'mouse',
      expected: 'SELECT "customer_label"(7) FROM public.customers;',
    },
    {
      sql: 'SELECT "Work Space"."CustomerL"(7) FROM public.customers;',
      prefix: 'CustomerL',
      key: 'Enter',
      expected: 'SELECT "Work Space"."CustomerLabel"(7) FROM public.customers;',
    },
  ]) {
    await editorText(
      page,
      scenario.sql,
      scenario.sql.indexOf(scenario.prefix) + scenario.prefix.length,
    );
    await complete(page);
    if (scenario.key === 'mouse') await popup(page).locator('li[aria-selected="true"]').click();
    else await page.keyboard.press(scenario.key);
    await expect(editor(page)).toHaveText(scenario.expected);
  }
  const quoted = 'SELECT "customer_l" FROM public.customers;';
  await editorText(page, quoted, quoted.indexOf('customer_l') + 'customer_l'.length);
  await complete(page);
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('42');
  await expect(editor(page)).toHaveText('SELECT "customer_label"(42) FROM public.customers;');
  await noExecution(page);
});

test('Control Shift Space ranks expected types and never executes the SQL document', async ({
  page,
}) => {
  await connect(page);
  for (const column of ['id', 'email']) {
    const sql = `SELECT * FROM public.customers WHERE ${column} = `;
    await editorText(page, sql);
    await page.keyboard.press('Control+Shift+Space');
    await expect(popup(page)).toBeVisible();
    if (column === 'id') await expect(selected(page)).toHaveText('id');
    else await expect(selected(page)).toHaveText(/^(display_name|email)$/);
    await expect(editor(page)).toHaveText(sql);
    await page.keyboard.press('Escape');
  }
  await noExecution(page);
});

test('qualified aliases and CTE projections expose their own columns instead of unrelated global fields', async ({
  page,
}) => {
  await connect(page);
  const join = 'SELECT o. FROM public.customers c JOIN public.orders o ON o.customer_id = c.id;';
  await editorText(page, join, join.indexOf('.') + 1);
  await complete(page);
  await expect(popup(page)).toContainText('customer_id');
  await expect(popup(page)).toContainText('total');
  await expect(popup(page)).not.toContainText('display_name');
  await page.keyboard.press('Escape');
  const cte =
    'WITH names AS (SELECT display_name AS label FROM public.customers) SELECT n. FROM names n;';
  await editorText(page, cte, cte.indexOf('n.') + 2);
  await complete(page);
  await expect(popup(page)).toContainText('label');
  await expect(popup(page)).not.toContainText('email');
  await noExecution(page);
});

test('moving between statements on one line refreshes the completion scope without changing SQL', async ({
  page,
}) => {
  await connect(page);
  const sql = 'SELECT c. FROM public.customers c; SELECT o. FROM public.orders o;';
  await editorText(page, sql, sql.indexOf('c.') + 2);
  await complete(page);
  await expect(popup(page)).toContainText('display_name');
  await expect(popup(page)).not.toContainText('customer_id');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Meta+ArrowDown');
  const second = sql.indexOf('o.') + 2;
  for (let index = sql.length; index > second; index--) await page.keyboard.press('ArrowLeft');
  await complete(page);
  await expect(popup(page)).toContainText('customer_id');
  await expect(popup(page)).not.toContainText('display_name');
  await expect(editor(page)).toHaveText(sql);
  await noExecution(page);
});

test('completion suppresses comments and string literals and rebinds cached metadata when the source changes', async ({
  page,
}) => {
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('test-workspace')))
    .not.toBeNull();
  await page.evaluate(() => {
    const workspace = JSON.parse(localStorage.getItem('test-workspace')!);
    const project = workspace.projects[0];
    const profiles: ImportedSource[] = ['Alpha', 'Beta'].map((name) => ({
      id: name,
      config: {
        name,
        host: name,
        port: 5432,
        user: 'postgres',
        database: 'postgres',
        password: '',
        tls: 'prefer',
      },
      sourceId: null,
      sourcePath: null,
      warnings: [],
      requiresPassword: false,
    }));
    project.profiles = profiles;
    project.tabs[0].dataSourceId = 'Alpha';
    project.schemaCache = Object.fromEntries(
      profiles.map((profile) => [
        profile.id,
        {
          target: JSON.stringify(profile.config),
          schema: {
            schemas: ['public', 'analytics'],
            searchPath: ['public'],
            routines: [],
            tables: [
              {
                schema: 'public',
                name: `${profile.id.toLowerCase()}_rows`,
                kind: 'table',
                columns: [
                  {
                    name: `${profile.id.toLowerCase()}_value`,
                    dataType: 'text',
                    primaryKey: false,
                    nullable: true,
                  },
                ],
              },
              {
                schema: 'analytics',
                name: 'audit_rows',
                kind: 'table',
                columns: [
                  { name: 'audit_value', dataType: 'text', primaryKey: false, nullable: true },
                ],
              },
            ],
          },
        },
      ]),
    );
    localStorage.setItem('test-workspace', JSON.stringify(workspace));
  });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Choose data source', exact: true })).toContainText(
    'Alpha',
  );
  await editorText(page, 'SELECT * FROM alpha_');
  await complete(page);
  await expect(popup(page)).toContainText('alpha_rows');
  await page.getByRole('button', { name: 'Choose data source', exact: true }).click();
  await page
    .getByRole('menu', { name: 'Data source selector', exact: true })
    .getByRole('menuitemcheckbox', { name: /^Beta / })
    .click();
  await expect(popup(page)).not.toBeVisible();
  await editorText(page, 'SELECT * FROM beta_');
  await complete(page);
  await expect(popup(page)).toContainText('beta_rows');
  await expect(popup(page)).not.toContainText('alpha_rows');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Choose schema', exact: true }).click();
  await page
    .getByRole('menu', { name: 'Schema selector', exact: true })
    .getByRole('menuitemcheckbox', { name: 'analytics', exact: true })
    .click();
  await editorText(page, 'SELECT * FROM audit');
  await complete(page);
  await expect(selected(page)).toHaveText('audit_rows');
  await page.keyboard.press('Escape');
  for (const sql of ["SELECT 'beta_'", 'SELECT 1; -- beta_', 'SELECT /* beta_ */ 1;']) {
    await editorText(page, sql, sql.indexOf('beta_') + 5);
    await page.keyboard.press('Control+Space');
    await expect(popup(page)).not.toBeVisible();
    await expect(editor(page)).toHaveText(sql);
  }
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: { connected: unknown[] } }).__fieldworkTest
          .connected,
    ),
  ).toEqual([]);
  await noExecution(page);
});

test('completion floats above Services with clickable lower rows and cleans up when another surface opens', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 650 });
  await connect(page);
  await editorText(page, 'SELECT 1;');
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect(page.locator('.results-panel table')).toBeVisible();
  const splitter = page.getByRole('separator', { name: 'Resize query results', exact: true });
  await splitter.focus();
  const initialSplit = Number(await splitter.getAttribute('aria-valuenow'));
  for (let height = initialSplit; height > 22; height -= 5) await page.keyboard.press('ArrowUp');
  await expect(splitter).toHaveAttribute('aria-valuenow', '22');
  const sql = 'SELECT  FROM public.customers c;';
  for (const theme of ['dark', 'light']) {
    if (theme === 'light')
      await page.getByRole('button', { name: 'Switch to light theme', exact: true }).click();
    await editorText(page, sql, 'SELECT '.length);
    await complete(page);
    const samples = () =>
      popup(page).evaluate((element) => {
        const panel = document.querySelector('.editor-panel')!.getBoundingClientRect();
        const list = element.querySelector('ul')!.getBoundingClientRect();
        return [...element.querySelectorAll('li[role="option"]')].flatMap((option, index) => {
          const rect = option.getBoundingClientRect();
          if (rect.top <= panel.bottom + 2 || rect.bottom >= list.bottom - 2) return [];
          return [
            {
              index,
              label: option.querySelector('.cm-completionLabel')!.textContent!,
              hit: option.contains(
                document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
              ),
            },
          ];
        });
      });
    await expect.poll(async () => (await samples()).length).toBeGreaterThan(2);
    const lowerRows = await samples();
    expect(lowerRows.every((row) => row.hit)).toBe(true);
    const bounds = await popup(page).boundingBox();
    expect(bounds!.height).toBeGreaterThan(200);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(650);
    expect(await popup(page).evaluate((element) => getComputedStyle(element).backgroundColor)).toBe(
      await page
        .locator('.titlebar')
        .evaluate((element) => getComputedStyle(element).backgroundColor),
    );
    await popup(page).locator('li[role="option"]').nth(lowerRows[0].index).click();
    await expect(editor(page)).toContainText(lowerRows[0].label);
    await expect(popup(page)).not.toBeVisible();
    await editorText(page, sql, 'SELECT '.length);
    await complete(page);
    await page.keyboard.press('Escape');
    await expect(popup(page)).not.toBeVisible();
    await complete(page);
    await page.getByRole('button', { name: 'Projects', exact: true }).click();
    await expect(page.getByRole('menu', { name: 'Projects', exact: true })).toBeVisible();
    await expect(popup(page)).not.toBeVisible();
    await page.keyboard.press('Escape');
    await expect(editor(page)).toHaveText(sql);
  }
  await editorText(page, sql, 'SELECT '.length);
  await complete(page);
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await expect(popup(page)).not.toBeVisible();
  await editor(page).click();
  await page.keyboard.press('Meta+ArrowUp');
  await complete(page);
  await page.getByRole('button', { name: 'Close Query 2', exact: true }).click();
  await expect(popup(page)).not.toBeVisible();
  await expect(page.getByRole('tab', { name: 'Query 1.sql', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await editor(page).click();
  await page.keyboard.press('Meta+ArrowUp');
  await complete(page);
  await page.keyboard.press('Escape');
  await expect(popup(page)).not.toBeVisible();
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest.executed,
    ),
  ).toEqual(['SELECT 1;']);
});
