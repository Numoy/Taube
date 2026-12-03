import { connect, editorText, expect, newProject, switchProject, test } from './fixture';
import { completionNotice, panel, ready, send, type ChatHost } from './aiChatHelpers';

test('AI chat is visible beside an editable console and captures SQL with schema without running it', async ({
  page,
}) => {
  await expect(panel(page)).toBeVisible();
  await connect(page);
  await editorText(page, 'SELECT id FROM public.customers;');
  await ready(page);
  await page.evaluate(() =>
    (window as unknown as ChatHost).__fieldworkTest.setAiChatResponse({
      text: 'Select the display name from customers.\n\n```sql\nSELECT display_name FROM public.customers;\n```\n\nReview the query before running.',
    }),
  );
  await send(page, 'Show the customer display names instead.');
  await expect(panel(page).getByLabel('Proposed SQL', { exact: true })).toHaveText(
    'SELECT display_name FROM public.customers;',
  );
  await expect(panel(page).locator('.assistant-chat-message-text')).toHaveText(
    'Select the display name from customers.\n\nReview the query before running.',
  );
  await expect(panel(page)).toContainText(
    'Syntax and references checked by PostgreSQL. Query logic is not verified. SQL was not executed.',
  );
  const request = await page.evaluate(() =>
    (window as unknown as ChatHost).__fieldworkTest.aiChatRequests.at(-1)!,
  );
  expect(request.provider.kind).toBe('local');
  expect(request.request.currentSql).toBe('SELECT id FROM public.customers;');
  expect(request.request.tables.map((table) => table.name)).toContain('customers');
  expect(request.request.connectionId).toBe('1');
  expect(request.request.errorContext).toBeNull();
  expect(request.request.planContext).toBeNull();
  expect(JSON.stringify(request.request)).not.toContain('ada@example.test');
  await page.getByRole('button', { name: 'Services', exact: true }).click();
  await page.screenshot({ path: 'verification/ai-workspace/chat-workspace-dark.png' });
  await page.getByRole('button', { name: 'Hide Services', exact: true }).click();
  await editorText(page, 'SELECT 123;');
  await expect(panel(page).getByLabel('Proposed SQL', { exact: true })).toBeVisible();
  await panel(page).getByText('Context used', { exact: true }).click();
  await expect(panel(page).locator('.assistant-chat-turn-context pre')).toHaveText(
    'SELECT id FROM public.customers;',
  );
  const sources = panel(page).getByRole('region', {
    name: 'Table definitions supplied for the final answer',
  });
  await sources.getByRole('button', { name: /Definitions for this answer/ }).click();
  await sources.getByRole('button', { name: /public.customers.*3 columns/ }).click();
  await expect(sources.locator('dt')).toHaveText(['id', 'display_name', 'email']);
  await expect(sources.locator('dd')).toHaveText(['integer', 'text', 'text']);
  expect(
    await page.evaluate(() => (window as unknown as ChatHost).__fieldworkTest.executed),
  ).toEqual([]);
});

test('chat uses the selected console search path without changing a differently targeted live session', async ({
  page,
}) => {
  await connect(page);
  await ready(page);
  await editorText(page, 'SELECT 1;');
  type TargetHost = ChatHost & {
    pathCalls: { command: string; sessionId: string; searchPath?: string | null }[];
  };
  await page.evaluate(() => {
    const host = window as unknown as TargetHost;
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.pathCalls = [];
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (
        command === 'set_search_path' ||
        command === 'connect_database' ||
        command === 'close_database_session'
      ) {
        const config = args?.config as { searchPath?: string | null } | undefined;
        const searchPath = command === 'connect_database' ? config?.searchPath : args?.searchPath;
        host.pathCalls.push({
          command,
          sessionId: String(args?.sessionId),
          searchPath: typeof searchPath === 'string' ? searchPath : null,
        });
      }
      if (command === 'set_search_path') return ['public'];
      return invoke(command, args);
    };
  });
  const schema = page.getByRole('button', { name: 'Choose schema', exact: true });
  const choose = async (name: string) => {
    await schema.click();
    await page
      .getByRole('menu', { name: 'Schema selector' })
      .getByRole('menuitemcheckbox', { name, exact: true })
      .click();
  };
  await choose('public');
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect(page.locator('.result-grid')).toBeVisible();
  const requests = () =>
    page.evaluate(() =>
      (window as unknown as ChatHost).__fieldworkTest.aiChatRequests.map(({ request }) => ({
        id: request.connectionId,
        path: request.searchPath,
      })),
    );
  await send(page, 'Explain the tables in this selected schema.');
  await expect.poll(requests).toEqual([{ id: '1', path: ['public'] }]);
  await choose('Connection default');
  await send(page, 'Inspect the default search path for this console.');
  await expect.poll(requests).toEqual([
    { id: '1', path: ['public'] },
    { id: '2', path: [] },
  ]);
  const calls = () => page.evaluate(() => (window as unknown as TargetHost).pathCalls);
  await expect
    .poll(async () => (await calls()).map((call) => call.command))
    .toEqual(['set_search_path', 'connect_database', 'close_database_session']);
  const [changed, opened, closed] = await calls();
  expect(changed.searchPath).toBe('"public"');
  expect(opened.searchPath).toBeNull();
  expect(opened.sessionId).toBe(closed.sessionId);
  expect(opened.sessionId).not.toBe(changed.sessionId);
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect(page.locator('.result-grid')).toBeVisible();
  await send(page, 'Check the effective default on the connected console.');
  await expect.poll(requests).toEqual([
    { id: '1', path: ['public'] },
    { id: '2', path: [] },
    { id: '1', path: [] },
  ]);
  expect((await calls()).at(-1)).toEqual({
    command: 'set_search_path',
    sessionId: changed.sessionId,
    searchPath: null,
  });
});

test('a verified identifier reveals its explorer column when activated before resize delivery', async ({
  page,
}) => {
  await connect(page);
  await editorText(page, 'SELECT id FROM public.customers;');
  await ready(page);
  await page.evaluate(() =>
    (window as unknown as ChatHost).__fieldworkTest.setAiChatResponse({
      text: 'Use `public.customers.display_name` for the name. `public.customers.missing` is unavailable.',
      sql: null,
    }),
  );
  await send(page, 'Which column stores the customer name?');
  await page.evaluate(() =>
    window.addEventListener(
      'resize',
      (event) => {
        if (event.isTrusted) event.stopImmediatePropagation();
      },
      true,
    ),
  );
  await page.setViewportSize({ width: 900, height: 650 });
  const link = panel(page).getByRole('button', { name: 'Go to public.customers.display_name' });
  await expect(panel(page).getByRole('button', { name: /Go to.*missing/ })).toHaveCount(0);
  await link.focus();
  await link.press('Enter');
  await page.evaluate(() => window.dispatchEvent(new Event('resize')));
  const selected = page.getByRole('treeitem', { selected: true, name: /display_name/ });
  await expect(selected).toBeFocused();
  await expect(panel(page)).toBeHidden();
  await expect(page.getByRole('textbox', { name: 'SQL editor' }).locator('.cm-line')).toHaveText([
    'SELECT id FROM public.customers;',
  ]);
  expect(
    await page.evaluate(() => (window as unknown as ChatHost).__fieldworkTest.executed),
  ).toEqual([]);
});

test('a reference missing from the explorer checks its captured definition without opening the wrong column', async ({
  page,
}) => {
  await connect(page);
  await editorText(page, 'SELECT 1;');
  await ready(page);
  await page.evaluate(() => {
    const host = window as unknown as ChatHost;
    host.__fieldworkTest.setAiChatResponse({
      text: 'That column was `public.customers.old_name`.',
      sql: null,
      contextTables: [
        {
          schema: 'public',
          name: 'customers',
          kind: 'table',
          columns: [{ name: 'old_name', dataType: 'text', primaryKey: false, nullable: false }],
        },
      ],
    });
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command !== 'get_object_definition') return invoke(command, args);
      const target = args?.target as { schema: string; table: string; name: string };
      throw {
        code: '42703',
        message: `Column ${target.schema}.${target.table}.${target.name} does not exist.`,
      };
    };
  });
  await send(page, 'Which column did you use?');
  await panel(page).getByRole('button', { name: 'Go to public.customers.old_name' }).click();
  await expect(page.getByRole('alert')).toContainText(
    'Column public.customers.old_name does not exist.',
  );
  await expect(page.getByRole('tab', { name: 'Query 1.sql', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('textbox', { name: 'SQL editor' }).locator('.cm-line')).toHaveText([
    'SELECT 1;',
  ]);
  expect(
    await page.evaluate(() => (window as unknown as ChatHost).__fieldworkTest.executed),
  ).toEqual([]);
});

test('chat applies only the captured editor selection and preserves undo', async ({ page }) => {
  await editorText(page, 'SELECT 1;\nSELECT 2;');
  await page.keyboard.press('Meta+Shift+ArrowLeft');
  await page.evaluate(() => {
    const fixture = (window as unknown as ChatHost).__fieldworkTest;
    fixture.setAssistantReady();
    fixture.setAiChatResponse({ text: 'The selected query now returns 22.', sql: 'SELECT 22;' });
  });
  await send(page, 'Use 22 instead.');
  await expect(panel(page).getByLabel('Proposed SQL', { exact: true })).toHaveText('SELECT 22;');
  const request = await page.evaluate(
    () => (window as unknown as ChatHost).__fieldworkTest.aiChatRequests.at(-1)!.request,
  );
  expect(request.selectedSql).toBe(true);
  expect(request.currentSql).toBe('SELECT 2;');
  await panel(page).getByRole('button', { name: 'Apply changes', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'SQL editor' }).locator('.cm-line')).toHaveText([
    'SELECT 1;',
    'SELECT 22;',
  ]);
  await page.getByRole('textbox', { name: 'SQL editor' }).focus();
  await page.keyboard.press('Meta+z');
  await expect(page.getByRole('textbox', { name: 'SQL editor' }).locator('.cm-line')).toHaveText([
    'SELECT 1;',
    'SELECT 2;',
  ]);
  expect(
    await page.evaluate(() => (window as unknown as ChatHost).__fieldworkTest.executed),
  ).toEqual([]);
});

test('streamed text is cumulative and canceled late responses never become proposals', async ({
  page,
}) => {
  await ready(page);
  await page.evaluate(() => {
    const fixture = (window as unknown as ChatHost).__fieldworkTest;
    fixture.holdAiChat();
    fixture.setLateAiChatCancel(true);
  });
  await panel(page).getByRole('textbox', { name: 'AI chat message' }).fill('Explain this query.');
  await panel(page).getByRole('textbox', { name: 'AI chat message' }).press('Meta+Enter');
  await expect(panel(page).getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as ChatHost).__fieldworkTest.aiChatRequests.length),
    )
    .toBe(1);
  await page.evaluate(() => {
    const fixture = (window as unknown as ChatHost).__fieldworkTest;
    fixture.emitAiChatDelta('This');
    fixture.emitAiChatDelta('This query');
    fixture.emitAiChatDelta('Wrong request', 'unowned-request');
  });
  await expect(panel(page).locator('.assistant-chat-message-text')).toHaveText('This query');
  await expect(completionNotice(page)).toBeEmpty();
  await expect(panel(page).getByRole('region', { name: 'SQL proposal' })).toHaveCount(0);
  await panel(page).getByRole('button', { name: 'Stop', exact: true }).click();
  await page.evaluate(() => {
    const fixture = (window as unknown as ChatHost).__fieldworkTest;
    fixture.emitAiChatDelta('Late text');
    fixture.releaseAiChat({ text: 'Late result', sql: 'DELETE FROM customers;' });
  });
  await expect(panel(page)).toContainText('Stopped. This response was not applied.');
  await expect(panel(page)).not.toContainText('Late text');
  await expect(panel(page)).not.toContainText('Late result');
  await expect(completionNotice(page)).toBeEmpty();
  await expect(panel(page).getByRole('region', { name: 'SQL proposal' })).toHaveCount(0);
  expect(
    await page.evaluate(() => (window as unknown as ChatHost).__fieldworkTest.getAiChatCancels()),
  ).toBe(1);
  expect(
    await page.evaluate(() => (window as unknown as ChatHost).__fieldworkTest.executed),
  ).toEqual([]);
});

test('changing SQL during chat refuses replacement but keeps a source-bound new console available', async ({
  page,
}) => {
  await connect(page);
  await editorText(page, 'SELECT id FROM public.customers;');
  await ready(page);
  await page.evaluate(() => (window as unknown as ChatHost).__fieldworkTest.holdAiChat());
  await send(page, 'Select display names.');
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as ChatHost).__fieldworkTest.aiChatRequests.length),
    )
    .toBe(1);
  await editorText(page, 'SELECT 999;');
  await page.evaluate(() => (window as unknown as ChatHost).__fieldworkTest.releaseAiChat());
  await panel(page).getByRole('button', { name: 'Apply changes', exact: true }).click();
  await expect(panel(page).getByRole('alert')).toContainText('document changed');
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toHaveText('SELECT 999;');
  await panel(page).getByRole('button', { name: 'New console', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toHaveText(
    'SELECT display_name FROM public.customers;',
  );
  await expect(page.getByRole('button', { name: 'Choose data source' })).toContainText(
    'Verification workspace',
  );
  await expect(panel(page).getByRole('log')).not.toContainText('Select display names.');
  await page.getByRole('tab', { name: 'Query 1.sql', exact: true }).click();
  await expect(panel(page).getByRole('log')).toContainText('Select display names.');
  expect(
    await page.evaluate(() => (window as unknown as ChatHost).__fieldworkTest.executed),
  ).toEqual([]);
});

test('conversations survive hiding and stay isolated between tabs and projects', async ({
  page,
}) => {
  await ready(page);
  const announcement = completionNotice(page);
  await page.evaluate(() =>
    (window as unknown as ChatHost).__fieldworkTest.setAiChatResponse({
      text: 'First answer.',
      sql: null,
    }),
  );
  await send(page, 'First console question.');
  await expect(panel(page)).toContainText('First answer.');
  await expect(announcement).toHaveText('BirdSQL’s reply is ready in the conversation.');
  await panel(page).getByRole('button', { name: 'Hide AI chat' }).click();
  await expect(panel(page)).toBeHidden();
  await page.getByRole('button', { name: 'AI chat', exact: true }).click();
  await expect(panel(page)).toContainText('First console question.');
  await expect(announcement).toBeEmpty();
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await expect(panel(page)).not.toContainText('First console question.');
  await send(page, 'Second console question.');
  await expect(panel(page)).toContainText('First answer.');
  const second = await page.evaluate(
    () => (window as unknown as ChatHost).__fieldworkTest.aiChatRequests.at(-1)!.request,
  );
  expect(second.messages).toEqual([{ role: 'user', content: 'Second console question.' }]);
  await page.getByRole('tab', { name: 'Query 1.sql', exact: true }).click();
  await expect(panel(page)).toContainText('First console question.');
  await expect(announcement).toBeEmpty();
  await send(page, 'Follow up on the first answer.');
  const followUp = await page.evaluate(
    () => (window as unknown as ChatHost).__fieldworkTest.aiChatRequests.at(-1)!.request,
  );
  expect(followUp.messages.map((message) => message.content)).toEqual([
    'First console question.',
    'First answer.',
    'Follow up on the first answer.',
  ]);
  await newProject(page, 'Separate AI project');
  await expect(panel(page)).not.toContainText('First console question.');
  await switchProject(page, 'Default');
  await expect(panel(page)).toContainText('First console question.');
});

test('switching consoles cancels the old request and ignores its late completion', async ({
  page,
}) => {
  await ready(page);
  await page.evaluate(() => {
    const fixture = (window as unknown as ChatHost).__fieldworkTest;
    fixture.holdAiChat();
    fixture.setLateAiChatCancel(true);
  });
  await send(page, 'Slow first-tab question.');
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as ChatHost).__fieldworkTest.aiChatRequests.length),
    )
    .toBe(1);
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as ChatHost).__fieldworkTest.getAiChatCancels()),
    )
    .toBe(1);
  await page.evaluate(() =>
    (window as unknown as ChatHost).__fieldworkTest.releaseAiChat({
      text: 'An obsolete answer',
      sql: 'SELECT 100;',
    }),
  );
  await expect(panel(page)).not.toContainText('An obsolete answer');
  await page.getByRole('tab', { name: 'Query 1.sql', exact: true }).click();
  await expect(panel(page)).toContainText('Slow first-tab question.');
  await expect(panel(page)).toContainText('Stopped. This response was not applied.');
  await expect(panel(page)).not.toContainText('An obsolete answer');
});

test('database errors require attachment and exclude sensitive diagnostic fields', async ({
  page,
}) => {
  await connect(page);
  await ready(page);
  await page.evaluate(() => {
    const host = window as unknown as ChatHost;
    const original = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) =>
      command === 'execute_query'
        ? Promise.reject({
            code: '42703',
            message: 'column "private@example.test" does not exist; token=secret-token',
            detail: 'sensitive row details',
            hint: 'sensitive endpoint',
          })
        : original(command, args);
    host.__fieldworkTest.setAiChatResponse({ text: 'Use an existing column.', sql: null });
  });
  await editorText(page, 'SELECT missing FROM public.customers;');
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect(panel(page).getByLabel('Include database error in AI chat')).toBeVisible();
  await send(page, 'What does this query mean?');
  expect(
    await page.evaluate(
      () =>
        (window as unknown as ChatHost).__fieldworkTest.aiChatRequests.at(-1)!.request.errorContext,
    ),
  ).toBeNull();
  await panel(page).getByLabel('Include database error in AI chat').check();
  await send(page, 'Now explain the attached error.');
  const diagnostic = await page.evaluate(
    () =>
      (window as unknown as ChatHost).__fieldworkTest.aiChatRequests.at(-1)!.request.errorContext,
  );
  expect(diagnostic).toContain('42703');
  for (const secret of [
    'private@example.test',
    'secret-token',
    'sensitive row',
    'sensitive endpoint',
  ])
    expect(diagnostic).not.toContain(secret);
});

test('failed validation leaves a visible SQL review and disables application', async ({ page }) => {
  await ready(page);
  await page.evaluate(() =>
    (window as unknown as ChatHost).__fieldworkTest.setAiChatResponse({
      validationError: 'column unknown does not exist (42703)',
      validated: false,
    }),
  );
  await send(page, 'Build a query.');
  await expect(panel(page)).toContainText(
    'Database check failed: column unknown does not exist (42703)',
  );
  await expect(
    panel(page).getByRole('button', { name: 'Apply changes', exact: true }),
  ).toBeDisabled();
  await expect(
    panel(page).getByRole('button', { name: 'New console', exact: true }),
  ).toBeDisabled();
  await panel(page).getByRole('button', { name: 'Copy proposed SQL' }).click();
  expect(
    await page.evaluate(() => (window as unknown as ChatHost).__fieldworkTest.copied.at(-1)),
  ).toBe('SELECT display_name FROM public.customers;');
});

test('a failed database check remains visible when repair returns no SQL', async ({ page }) => {
  await connect(page);
  await editorText(page, 'SELECT 1;');
  await ready(page);
  await page.evaluate(() =>
    (window as unknown as ChatHost).__fieldworkTest.setAiChatResponse({
      text: 'The correction did not contain a usable SQL proposal.',
      sql: null,
      validationError: 'column unknown does not exist (42703)',
      validated: false,
    }),
  );
  await send(page, 'Find users with an improved rank.');
  await expect(panel(page).getByRole('status')).toHaveText(
    'Database check failed: column unknown does not exist (42703)',
  );
  await expect(panel(page)).toContainText('The correction did not contain a usable SQL proposal.');
  await expect(panel(page).getByRole('region', { name: 'SQL proposal' })).toHaveCount(0);
  await expect(panel(page).getByRole('button', { name: 'Apply changes', exact: true })).toHaveCount(
    0,
  );
  await expect(panel(page).getByRole('button', { name: 'New console', exact: true })).toHaveCount(
    0,
  );
  await expect(page.getByRole('textbox', { name: 'SQL editor' }).locator('.cm-line')).toHaveText([
    'SELECT 1;',
  ]);
  await panel(page)
    .getByRole('textbox', { name: 'AI chat message' })
    .fill('Try the actual profile rank column.');
  await expect(panel(page).getByRole('button', { name: 'Send AI message' })).toBeEnabled();
  expect(
    await page.evaluate(() => (window as unknown as ChatHost).__fieldworkTest.executed),
  ).toEqual([]);
});

test('a review applies only the selected change groups', async ({ page }) => {
  await editorText(page, 'SELECT 1;\nSELECT 2;\nSELECT 3;');
  await ready(page);
  await page.evaluate(() =>
    (window as unknown as ChatHost).__fieldworkTest.setAiChatResponse({
      sql: 'SELECT 10;\nSELECT 2;\nSELECT 30;',
      text: 'Change the first and last statements.',
    }),
  );
  await send(page, 'Change the first and last constants.');
  await panel(page).getByText('Review 2 changes', { exact: true }).click();
  await panel(page).getByLabel('Accept change 2').uncheck();
  await expect(panel(page).getByLabel('Proposed SQL', { exact: true })).toHaveText(
    'SELECT 10;\nSELECT 2;\nSELECT 3;',
  );
  await expect(panel(page)).toContainText(
    'Selected changes have not been checked against PostgreSQL.',
  );
  await expect(panel(page).getByRole('status')).not.toContainText('Syntax and references checked');
  await panel(page).getByRole('button', { name: 'Apply changes', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'SQL editor' }).locator('.cm-line')).toHaveText([
    'SELECT 10;',
    'SELECT 2;',
    'SELECT 3;',
  ]);
  expect(
    await page.evaluate(() => (window as unknown as ChatHost).__fieldworkTest.executed),
  ).toEqual([]);
});

test('query plans are included only after explicitly attaching the visible plan', async ({
  page,
}) => {
  await connect(page);
  await ready(page);
  await page.evaluate(() => {
    const host = window as unknown as ChatHost;
    const original = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      const value = await original(command, args);
      if (command !== 'execute_query') return value;
      return {
        durationMs: 2,
        notices: [],
        statements: [
          {
            command: 'EXPLAIN',
            columns: [{ name: 'QUERY PLAN', dataTypeId: 114 }],
            rows: [
              [
                JSON.stringify([
                  {
                    Plan: {
                      'Node Type': 'Seq Scan',
                      Schema: 'public',
                      'Relation Name': 'customers',
                      'Plan Rows': 10,
                      'Startup Cost': 0,
                      'Total Cost': 15,
                    },
                  },
                ]),
              ],
            ],
            rowCount: 1,
            truncated: false,
          },
        ],
      };
    };
    host.__fieldworkTest.setAiChatResponse({
      text: 'This plan scans the customers table.',
      sql: null,
    });
  });
  await editorText(page, 'EXPLAIN (FORMAT JSON) SELECT * FROM public.customers;');
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect(panel(page).getByLabel('Include query plan in AI chat')).toBeVisible();
  await send(page, 'Explain the SQL.');
  expect(
    await page.evaluate(
      () =>
        (window as unknown as ChatHost).__fieldworkTest.aiChatRequests.at(-1)!.request.planContext,
    ),
  ).toBeNull();
  await panel(page).getByLabel('Include query plan in AI chat').check();
  await send(page, 'Explain this query plan.');
  const plan = await page.evaluate(
    () =>
      (window as unknown as ChatHost).__fieldworkTest.aiChatRequests.at(-1)!.request.planContext,
  );
  expect(plan).toContain('Seq Scan');
  expect(plan).toContain('customers');
  expect(
    await page.evaluate(() => (window as unknown as ChatHost).__fieldworkTest.executed),
  ).toEqual(['EXPLAIN (FORMAT JSON) SELECT * FROM public.customers;']);
});
