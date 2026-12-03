import type { Page } from '@playwright/test';
import type { SchemaInfo } from '../../src/shared/types';
import { connect, editorText, expect, newProject, switchProject, test } from './fixture';

interface LearningState {
  version: number;
  revision: number;
  enabled: boolean;
  contexts: {
    scope: string;
    context: string;
    sequence: number;
    recent: string[];
    values: { candidate: string; lastUsed: number }[];
  }[];
  seen: string[];
}
const editor = (page: Page) => page.getByRole('textbox', { name: 'SQL editor', exact: true });
const popup = (page: Page) => page.locator('.cm-tooltip-autocomplete');
const selected = (page: Page) =>
  popup(page).locator('li[aria-selected="true"] .cm-completionLabel');
const selectSql = 'SELECT | FROM public.customers;';
async function state(page: Page): Promise<LearningState | null> {
  return page.evaluate(() =>
    JSON.parse(localStorage.getItem('test-completion-learning') ?? 'null'),
  );
}
async function records(page: Page): Promise<Record<string, string>[]> {
  return page.evaluate(
    () => (window as unknown as { learningRecords: Record<string, string>[] }).learningRecords,
  );
}
async function completeAt(page: Page, marked: string, smart = false) {
  const sql = marked.replace('|', '');
  await editorText(page, sql, marked.indexOf('|'));
  await page.keyboard.press(smart ? 'Control+Shift+Space' : 'Control+Space');
  await expect(popup(page)).toBeVisible();
  return sql;
}
async function choose(page: Page, label: string, method: 'Enter' | 'Tab' | 'mouse' = 'Enter') {
  if (method === 'mouse')
    await popup(page)
      .locator('li[role="option"]')
      .filter({ has: page.locator('.cm-completionLabel', { hasText: new RegExp(`^${label}$`) }) })
      .click();
  else {
    for (let count = 0; count < 24 && (await selected(page).textContent()) !== label; count++)
      await page.keyboard.press('ArrowDown');
    await expect(selected(page)).toHaveText(label);
    await page.keyboard.press(method);
  }
  await expect(popup(page)).not.toBeVisible();
}
async function train(
  page: Page,
  marked = selectSql,
  label = 'email',
  method: 'Enter' | 'Tab' | 'mouse' = 'Enter',
) {
  const before = (await records(page)).length;
  await completeAt(page, marked);
  await choose(page, label, method);
  await expect.poll(async () => (await records(page)).length).toBe(before + 1);
  await expect.poll(async () => (await state(page))?.seen.length).toBe(before + 1);
}
async function settings(page: Page) {
  await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
  await page.getByRole('menuitem', { name: 'SQL Completion Settings…', exact: true }).click();
  return page.getByRole('dialog', { name: 'SQL Completion Settings', exact: true });
}
async function noExecution(page: Page) {
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest.executed,
    ),
  ).toEqual([]);
}

test.beforeEach(async ({ page }) => {
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      learningRecords: Record<string, unknown>[];
    };
    host.learningRecords = [];
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'record_completion_selection')
        host.learningRecords.push(structuredClone(args ?? {}));
      return invoke(command, args);
    };
  });
  await connect(page);
});

for (const method of ['Enter', 'Tab', 'mouse'] as const)
  test(`${method} acceptance trains exactly once and promotes the chosen suggestion`, async ({
    page,
  }) => {
    await completeAt(page, selectSql);
    await expect(selected(page)).toHaveText('id');
    await page.keyboard.press('Escape');
    await train(page, selectSql, 'email', method);
    await expect(editor(page)).toHaveText('SELECT email FROM public.customers;');
    const learning = (await state(page))!;
    expect(learning.version).toBe(1);
    expect(learning.contexts).toHaveLength(1);
    expect(learning.contexts[0].sequence).toBe(1);
    expect(learning.contexts[0].values).toHaveLength(1);
    for (const value of [
      learning.contexts[0].scope,
      learning.contexts[0].context,
      learning.contexts[0].recent[0],
      learning.contexts[0].values[0].candidate,
      (await records(page))[0].selectionId,
    ])
      expect(value).toMatch(/^[a-f0-9]{32}$/);
    expect(JSON.stringify(learning)).not.toMatch(/customers|email|SELECT/);
    await completeAt(page, selectSql);
    await expect(selected(page)).toHaveText('email');
    await page.keyboard.press('Escape');
    expect(await records(page)).toHaveLength(1);
    await noExecution(page);
  });

test('typing, highlighting, arrow navigation and dismissal do not collect learning', async ({
  page,
}) => {
  await completeAt(page, selectSql);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Control+n');
  await page.keyboard.press('Control+p');
  await page.keyboard.press('Escape');
  await editorText(page, 'SELECT em FROM public.customers;', 'SELECT em'.length);
  await page.keyboard.type('a', { delay: 150 });
  await expect(popup(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await completeAt(page, selectSql);
  await expect(selected(page)).toHaveText('id');
  await page.keyboard.press('Escape');
  expect(await records(page)).toEqual([]);
  expect((await state(page))?.contexts ?? []).toEqual([]);
  await noExecution(page);
});

test('learned ordering survives restarting the workspace without reconnecting or running SQL', async ({
  page,
}) => {
  await train(page);
  const saved = await state(page);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const project = JSON.parse(localStorage.getItem('test-workspace')!).projects[0];
        const sourceId = project.tabs[0].dataSourceId;
        return !!sourceId && !!project.schemaCache?.[sourceId];
      }),
    )
    .toBe(true);
  await page.reload();
  await expect(editor(page)).toBeVisible();
  await completeAt(page, selectSql);
  await expect(selected(page)).toHaveText('email');
  expect(await state(page)).toEqual(saved);
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: { connected: unknown[] } }).__fieldworkTest
          .connected,
    ),
  ).toEqual([]);
  await noExecution(page);
});

test('the same database in another data source retains an independent learned order', async ({
  page,
}) => {
  await train(page);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          Object.keys(
            JSON.parse(localStorage.getItem('test-workspace')!).projects[0].schemaCache ?? {},
          ).length,
      ),
    )
    .toBe(1);
  await page.evaluate(() => {
    const workspace = JSON.parse(localStorage.getItem('test-workspace')!);
    const project = workspace.projects[0],
      original = project.profiles[0];
    const other = {
      ...original,
      id: 'other-source',
      config: { ...original.config, name: 'Other source' },
    };
    project.profiles.push(other);
    project.schemaCache[other.id] = {
      ...project.schemaCache[original.id],
      target: JSON.stringify(other.config),
    };
    localStorage.setItem('test-workspace', JSON.stringify(workspace));
  });
  await page.reload();
  await completeAt(page, selectSql);
  await expect(selected(page)).toHaveText('email');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Choose data source', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: /^Other source / }).click();
  await completeAt(page, selectSql);
  await expect(selected(page)).toHaveText('id');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Choose data source', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: /^Verification workspace / }).click();
  await completeAt(page, selectSql);
  await expect(selected(page)).toHaveText('email');
  await noExecution(page);
});

test('projects isolate learned ordering even when their copied source IDs and database targets match', async ({
  page,
}) => {
  await train(page);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          Object.keys(
            JSON.parse(localStorage.getItem('test-workspace')!).projects[0].schemaCache ?? {},
          ).length,
      ),
    )
    .toBe(1);
  await newProject(page, 'Other project');
  await page.evaluate(() => {
    const workspace = JSON.parse(localStorage.getItem('test-workspace')!);
    const original = workspace.projects.find((project: { id: string }) => project.id === 'default');
    const other = workspace.projects.find(
      (project: { name: string }) => project.name === 'Other project',
    );
    other.profiles = structuredClone(original.profiles);
    other.schemaCache = structuredClone(original.schemaCache);
    other.tabs[0].dataSourceId = original.profiles[0].id;
    localStorage.setItem('test-workspace', JSON.stringify(workspace));
  });
  await page.reload();
  await completeAt(page, selectSql);
  await expect(selected(page)).toHaveText('id');
  await page.keyboard.press('Escape');
  await switchProject(page, 'Default');
  await completeAt(page, selectSql);
  await expect(selected(page)).toHaveText('email');
  await noExecution(page);
});

test('clause and qualification contexts stay separate while equivalent table aliases share preferences', async ({
  page,
}) => {
  await train(page);
  await completeAt(page, 'SELECT * FROM public.customers WHERE |;');
  await expect(selected(page)).toHaveText('id');
  await page.keyboard.press('Escape');
  await completeAt(page, 'SELECT c.| FROM public.customers c;');
  await expect(selected(page)).toHaveText('id');
  await page.keyboard.press('Escape');
  await train(page, 'SELECT c.| FROM public.customers c;');
  await completeAt(page, 'SELECT renamed.| FROM public.customers renamed;');
  await expect(selected(page)).toHaveText('email');
  await noExecution(page);
});

test('disabling learning preserves history, stops collection and influence, and reset restores the original order', async ({
  page,
}) => {
  await train(page);
  let dialog = await settings(page);
  await dialog
    .getByRole('checkbox', { name: 'Learn from selected suggestions', exact: true })
    .uncheck();
  await expect.poll(async () => (await state(page))?.enabled).toBe(false);
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await completeAt(page, selectSql);
  await expect(selected(page)).toHaveText('id');
  await choose(page, 'email');
  expect(await records(page)).toHaveLength(1);
  expect((await state(page))!.contexts[0].sequence).toBe(1);
  dialog = await settings(page);
  await dialog
    .getByRole('checkbox', { name: 'Learn from selected suggestions', exact: true })
    .check();
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await completeAt(page, selectSql);
  await expect(selected(page)).toHaveText('email');
  await page.keyboard.press('Escape');
  dialog = await settings(page);
  await dialog.getByRole('button', { name: 'Reset learned completions', exact: true }).click();
  await expect.poll(async () => (await state(page))?.contexts.length).toBe(0);
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await completeAt(page, selectSql);
  await expect(selected(page)).toHaveText('id');
  await noExecution(page);
});

test('learning never outranks an exact prefix or a known compatible type', async ({ page }) => {
  for (let index = 0; index < 3; index++)
    await train(page, 'SELECT | FROM public.orders;', 'customer_id');
  await completeAt(page, 'SELECT id| FROM public.orders;');
  await expect(selected(page)).toHaveText('id');
  await page.keyboard.press('Escape');
  for (let index = 0; index < 3; index++)
    await train(page, 'SELECT * FROM public.customers WHERE id = |;', 'email');
  for (const smart of [false, true]) {
    await completeAt(page, 'SELECT * FROM public.customers WHERE id = |;', smart);
    await expect(selected(page)).toHaveText('id');
    await expect(popup(page).locator('.cm-completionLabel', { hasText: /^email$/ })).toBeVisible();
    await page.keyboard.press('Escape');
  }
  await noExecution(page);
});

async function polymorphicMetadata(page: Page) {
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
    };
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      const value = await invoke(command, args);
      if (!['get_schema', 'introspect_source'].includes(command)) return value;
      const schema = value as SchemaInfo;
      return {
        ...schema,
        tables: schema.tables.map((table) =>
          table.name === 'customers'
            ? {
                ...table,
                columns: [
                  ...table.columns.filter((column) => column.name !== 'id'),
                  ...table.columns.filter((column) => column.name === 'id'),
                ],
              }
            : table,
        ),
        routines: [
          ...schema.routines,
          {
            schema: 'pg_catalog',
            name: 'array_append',
            arguments: 'anycompatiblearray, anycompatible',
            returnType: 'anycompatiblearray',
          },
          {
            schema: 'pg_catalog',
            name: 'array_prepend',
            arguments: 'anycompatible, anycompatiblearray',
            returnType: 'anycompatiblearray',
          },
          {
            schema: 'public',
            name: 'same_value',
            arguments: 'anyelement, anyelement',
            returnType: 'anyelement',
          },
        ],
      };
    };
  });
  await page.getByRole('button', { name: 'Refresh schema', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const project = JSON.parse(localStorage.getItem('test-workspace')!).projects[0];
        const cached = Object.values(project.schemaCache ?? {})[0] as
          { schema?: SchemaInfo } | undefined;
        return cached?.schema?.tables.find((table) => table.name === 'customers')?.columns[0]?.name;
      }),
    )
    .toBe('display_name');
}

test('polymorphic array argument inference ranks a bound element type in either argument direction', async ({
  page,
}) => {
  await polymorphicMetadata(page);
  await completeAt(page, selectSql);
  await expect(selected(page)).toHaveText('display_name');
  await page.keyboard.press('Escape');
  for (const smart of [false, true])
    for (const marked of [
      'SELECT array_append(ARRAY[1], |) FROM public.customers;',
      'SELECT array_prepend(|, ARRAY[1]) FROM public.customers;',
    ]) {
      await completeAt(page, marked, smart);
      await expect(selected(page)).toHaveText('id');
      await expect(
        popup(page).locator('.cm-completionLabel', { hasText: /^display_name$/ }),
      ).toBeVisible();
      await page.keyboard.press('Escape');
    }
  expect(await records(page)).toEqual([]);
  await noExecution(page);
});

test('an unbound polymorphic parameter retains ordinary candidate ordering without inventing a type match', async ({
  page,
}) => {
  await polymorphicMetadata(page);
  await completeAt(page, selectSql);
  await expect(selected(page)).toHaveText('display_name');
  const columnOrder = async () =>
    (await popup(page).locator('.cm-completionLabel').allTextContents()).filter((label) =>
      ['display_name', 'email', 'id'].includes(label),
    );
  const baseline = await columnOrder();
  expect(baseline).toEqual(['display_name', 'email', 'id']);
  await page.keyboard.press('Escape');
  for (const smart of [false, true]) {
    await completeAt(page, 'SELECT same_value(|, NULL) FROM public.customers;', smart);
    expect(await columnOrder()).toEqual(baseline);
    await page.keyboard.press('Escape');
  }
  expect(await records(page)).toEqual([]);
  await noExecution(page);
});

for (const action of ['close', 'quit'] as const)
  test(`${action} waits for a held accepted-selection write before allowing the window to finish`, async ({
    page,
  }) => {
    await page.evaluate(() => {
      const host = window as unknown as {
        __TAURI_INTERNALS__: {
          invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
        };
        heldLearning: { pending: number; release(): void; events: string[] };
      };
      let release = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      host.heldLearning = { pending: 0, release, events: [] };
      const invoke = host.__TAURI_INTERNALS__.invoke;
      host.__TAURI_INTERNALS__.invoke = async (command, args) => {
        if (command === 'record_completion_selection') {
          host.heldLearning.pending++;
          await gate;
          const value = await invoke(command, args);
          host.heldLearning.events.push('selection saved');
          return value;
        }
        if (command === 'quit_ready' || command === 'plugin:window|destroy') {
          const learning = JSON.parse(localStorage.getItem('test-completion-learning') ?? 'null');
          host.heldLearning.events.push(`${command}:${learning?.seen.length ?? 0}`);
        }
        return invoke(command, args);
      };
    });
    await completeAt(page, selectSql);
    await choose(page, 'email');
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as { heldLearning: { pending: number } }).heldLearning.pending,
        ),
      )
      .toBe(1);
    expect((await state(page))?.seen.length ?? 0).toBe(0);
    await page.evaluate((kind) => {
      const fixture = (
        window as unknown as {
          __fieldworkTest: { emitClose(): void; emitMenuAction(id: string): void };
        }
      ).__fieldworkTest;
      if (kind === 'close') fixture.emitClose();
      else fixture.emitMenuAction('file.quit');
    }, action);
    await expect(page.locator('.workspace-body')).toHaveAttribute('inert', '');
    expect(
      await page.evaluate(() =>
        (
          window as unknown as { __fieldworkTest: { getDestroyed(): number } }
        ).__fieldworkTest.getDestroyed(),
      ),
    ).toBe(0);
    expect(
      await page.evaluate(
        () => (window as unknown as { heldLearning: { events: string[] } }).heldLearning.events,
      ),
    ).toEqual([]);
    await page.evaluate(() =>
      (window as unknown as { heldLearning: { release(): void } }).heldLearning.release(),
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
    expect((await state(page))?.seen).toHaveLength(1);
    expect(await records(page)).toHaveLength(1);
    expect(
      await page.evaluate(
        () => (window as unknown as { heldLearning: { events: string[] } }).heldLearning.events,
      ),
    ).toEqual([
      'selection saved',
      `${action === 'close' ? 'plugin:window|destroy' : 'quit_ready'}:1`,
    ]);
    await noExecution(page);
  });
