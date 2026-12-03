import type { AssistantMode, QueryAssistantRequest, QuerySuggestion } from '../../src/shared/types';
import { connect, editorText, expect, test } from './fixture';

interface AssistantHost {
  __TAURI_INTERNALS__: {
    invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
  };
  __fieldworkTest: {
    assistantRequests: { request: QueryAssistantRequest }[];
    executed: string[];
    setAssistantReady(): void;
    holdAssistant(): void;
    releaseAssistant(sql?: string): void;
    getAssistantCancels(): number;
    emitMenuAction(id: string): void;
  };
}
async function openAction(page: Parameters<typeof editorText>[0], mode: AssistantMode) {
  await page.evaluate(
    (mode) =>
      (window as unknown as AssistantHost).__fieldworkTest.emitMenuAction(
        mode === 'generate' ? 'query.assistant' : `query.${mode}`,
      ),
    mode,
  );
  return page.getByRole('dialog', { name: 'Build Query with Local AI' });
}

test('modify a captured SQL selection with independent changes and no execution', async ({
  page,
}) => {
  await connect(page);
  const sql = 'SELECT id\nFROM public.customers\nORDER BY id;';
  const full = `-- keep prefix\n${sql}\n-- keep suffix`;
  await editorText(page, full, full.indexOf(sql) + sql.length);
  for (let i = 0; i < sql.length; i++) await page.keyboard.press('Shift+ArrowLeft');
  await page.evaluate(() => {
    const test = (window as unknown as AssistantHost).__fieldworkTest;
    test.setAssistantReady();
    test.holdAssistant();
  });
  const dialog = await openAction(page, 'modify');
  await dialog.getByLabel('Query request').fill('Show display names and sort by display name.');
  await dialog.getByRole('button', { name: 'Suggest Changes', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as AssistantHost).__fieldworkTest.assistantRequests.length,
      ),
    )
    .toBe(1);
  expect(
    await page.evaluate(
      () => (window as unknown as AssistantHost).__fieldworkTest.assistantRequests[0].request,
    ),
  ).toMatchObject({ mode: 'modify', currentSql: sql });
  await page.evaluate(() =>
    (window as unknown as AssistantHost).__fieldworkTest.releaseAssistant(
      'SELECT display_name\nFROM public.customers\nORDER BY display_name;',
    ),
  );
  await expect(dialog.getByLabel('Accept change 1')).toBeChecked();
  await expect(dialog.getByLabel('Accept change 2')).toBeChecked();
  await dialog.getByLabel('Accept change 2').uncheck();
  await expect(dialog.getByLabel('Generated SQL')).toHaveValue(
    'SELECT display_name\nFROM public.customers\nORDER BY id;',
  );
  await expect(dialog.getByRole('status')).toContainText(
    'combination of selected changes has not been checked',
  );
  await dialog.getByRole('button', { name: 'Apply Selected Changes', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.cm-content .cm-line')).toHaveText([
    '-- keep prefix',
    'SELECT display_name',
    'FROM public.customers',
    'ORDER BY id;',
    '-- keep suffix',
  ]);
  expect(
    await page.evaluate(() => (window as unknown as AssistantHost).__fieldworkTest.executed),
  ).toEqual([]);
});

test('an assistant replacement refuses a changed document and keeps a new-console escape path', async ({
  page,
}) => {
  await connect(page);
  await editorText(page, 'SELECT id FROM public.customers;');
  await page.evaluate(() =>
    (window as unknown as AssistantHost).__fieldworkTest.setAssistantReady(),
  );
  const dialog = await openAction(page, 'modify');
  await dialog.getByLabel('Query request').fill('Select display names instead.');
  await dialog.getByRole('button', { name: 'Suggest Changes', exact: true }).click();
  await expect(dialog.getByLabel('Generated SQL')).toHaveValue(
    'SELECT display_name FROM public.customers;',
  );
  await page.locator('.workspace-body').evaluate((element) => {
    (element as HTMLElement).inert = false;
  });
  await page.getByRole('textbox', { name: 'SQL editor' }).focus();
  await page.keyboard.press('Meta+A');
  await page.keyboard.insertText('SELECT 999;');
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toHaveText('SELECT 999;');
  await page.locator('.workspace-body').evaluate((element) => {
    (element as HTMLElement).inert = true;
  });
  await dialog.getByRole('button', { name: 'Apply Selected Changes', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText(/changed/i);
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toHaveText('SELECT 999;');
  await dialog.getByRole('button', { name: 'Open in New Console', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toHaveText(
    'SELECT display_name FROM public.customers;',
  );
  await page.getByRole('tab', { name: 'Query 1.sql', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toHaveText('SELECT 999;');
});

test('explanations render as text with no SQL preview, replacement, or execution', async ({
  page,
}) => {
  await editorText(page, 'SELECT 1;');
  await page.evaluate(() => {
    const host = window as unknown as AssistantHost;
    host.__fieldworkTest.setAssistantReady();
    const original = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      const response = await original(command, args);
      return command === 'generate_query' &&
        (args?.request as QueryAssistantRequest).mode === 'explain'
        ? {
            ...(response as QuerySuggestion),
            mode: 'explain',
            sql: '',
            validated: false,
            explanation: 'Returns one row with the integer 1. <script>not executable</script>',
          }
        : response;
    };
  });
  const dialog = await openAction(page, 'explain');
  await dialog.getByRole('button', { name: 'Explain SQL', exact: true }).click();
  await expect(dialog.getByRole('region', { name: 'SQL explanation' })).toContainText(
    'Returns one row with the integer 1. <script>not executable</script>',
  );
  await expect(dialog.locator('script')).toHaveCount(0);
  await expect(dialog.getByLabel('Generated SQL')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Open in New Console' })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Apply Selected Changes' })).toHaveCount(0);
  expect(
    await page.evaluate(() => (window as unknown as AssistantHost).__fieldworkTest.executed),
  ).toEqual([]);
});

test('fixing a database error includes only the captured redacted diagnostic and does not run the proposal', async ({
  page,
}) => {
  await connect(page);
  await page.evaluate(() => {
    const host = window as unknown as AssistantHost;
    host.__fieldworkTest.setAssistantReady();
    const original = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'execute_query')
        throw {
          code: '42703',
          message: 'column "private@example.test" does not exist; token=secret-token',
          detail: 'sensitive row contents',
          hint: 'sensitive endpoint',
        };
      return original(command, args);
    };
  });
  await editorText(page, 'SELECT missing_name FROM public.customers;');
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect(
    page.getByText(/column "private@example.test" does not exist/).first(),
  ).toBeVisible();
  const dialog = await openAction(page, 'fix');
  await expect(dialog.getByText('Database diagnostic included', { exact: true })).toBeVisible();
  await expect(dialog).not.toContainText('secret-token');
  await expect(dialog).not.toContainText('private@example.test');
  await dialog.getByRole('button', { name: 'Suggest Fix', exact: true }).click();
  await expect(dialog.getByLabel('Generated SQL')).toHaveValue(
    'SELECT display_name FROM public.customers;',
  );
  const request = await page.evaluate(
    () => (window as unknown as AssistantHost).__fieldworkTest.assistantRequests.at(-1)!.request,
  );
  expect(request).toMatchObject({
    mode: 'fix',
    currentSql: 'SELECT missing_name FROM public.customers;',
  });
  expect(request.errorContext).toContain('SQLSTATE 42703');
  for (const secret of [
    'secret-token',
    'private@example.test',
    'sensitive row',
    'sensitive endpoint',
  ])
    expect(request.errorContext).not.toContain(secret);
  await dialog.getByRole('button', { name: 'Apply Selected Changes', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toHaveText(
    'SELECT display_name FROM public.customers;',
  );
  expect(
    await page.evaluate(() => (window as unknown as AssistantHost).__fieldworkTest.executed),
  ).toEqual([]);
});

test('model downloads continue in Services after the assistant closes and remain cancellable', async ({
  page,
}) => {
  await page.evaluate(() => (window as unknown as AssistantHost).__fieldworkTest.holdAssistant());
  const dialog = await openAction(page, 'generate');
  await dialog.getByRole('button', { name: 'Download Model', exact: true }).click();
  await expect(dialog.getByRole('progressbar', { name: 'Model download progress' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Run in background', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const activity = page.getByRole('list', { name: 'Background activity', exact: true });
  await expect(activity.getByRole('listitem')).toHaveAttribute('aria-label', /Download.*running$/);
  expect(
    await page.evaluate(() =>
      (window as unknown as AssistantHost).__fieldworkTest.getAssistantCancels(),
    ),
  ).toBe(0);
  await activity.getByRole('button', { name: /Cancel Download/ }).click();
  await expect(activity.getByRole('listitem')).toHaveAttribute('aria-label', /canceled$/);
  expect(
    await page.evaluate(() =>
      (window as unknown as AssistantHost).__fieldworkTest.getAssistantCancels(),
    ),
  ).toBe(1);
});

test('a completed background model download retains verification outcome and enables reopening the model', async ({
  page,
}) => {
  await page.evaluate(() => (window as unknown as AssistantHost).__fieldworkTest.holdAssistant());
  const dialog = await openAction(page, 'generate');
  await dialog.getByRole('button', { name: 'Download Model', exact: true }).click();
  await dialog.getByRole('button', { name: 'Run in background', exact: true }).click();
  await page.evaluate(() =>
    (window as unknown as AssistantHost).__fieldworkTest.releaseAssistant(),
  );
  const activity = page.getByRole('list', { name: 'Background activity', exact: true });
  await expect(activity.getByRole('listitem')).toHaveAttribute('aria-label', /completed$/);
  await expect(activity).toContainText('Model downloaded and verified. Available offline.');
  await openAction(page, 'generate');
  await expect(dialog).toContainText('Available offline');
  expect(
    await page.evaluate(() =>
      (window as unknown as AssistantHost).__fieldworkTest.getAssistantCancels(),
    ),
  ).toBe(0);
});
