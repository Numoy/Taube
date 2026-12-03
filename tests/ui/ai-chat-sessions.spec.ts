import { connect, editorText, expect, test } from './fixture';
import { panel, ready, send, type ChatFixture, type ChatHost } from './aiChatHelpers';

test('disconnecting cancels an owned response without erasing its conversation', async ({
  page,
}) => {
  await connect(page);
  await ready(page);
  await page.evaluate(() => {
    const fixture = (window as unknown as ChatHost).__fieldworkTest;
    fixture.holdAiChat();
    fixture.setLateAiChatCancel(true);
  });
  await send(page, 'Explain the connected schema.');
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as ChatHost).__fieldworkTest.aiChatRequests.length),
    )
    .toBe(1);
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as ChatHost).__fieldworkTest.getAiChatCancels()),
    )
    .toBe(1);
  await page.evaluate(() =>
    (window as unknown as ChatHost).__fieldworkTest.releaseAiChat({
      text: 'A stale connected answer',
    }),
  );
  await expect(panel(page)).toContainText('Explain the connected schema.');
  await expect(panel(page)).toContainText('Stopped. This response was not applied.');
  await expect(panel(page)).not.toContainText('A stale connected answer');
});

test('cloud chat requires endpoint consent and never stores the session key in browser storage', async ({
  page,
}) => {
  await panel(page).getByRole('button', { name: 'Configure AI', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'AI settings' });
  await settings.getByLabel('AI provider', { exact: true }).selectOption('cloud');
  await settings
    .getByLabel('AI base URL', { exact: true })
    .fill('https://fixture-provider.invalid/v1');
  await settings.getByLabel('AI chat model', { exact: true }).fill('fixture-model');
  await settings.getByLabel('AI API key', { exact: true }).fill('synthetic-session-secret');
  await settings.getByLabel('Enable this cloud provider', { exact: true }).check();
  await settings.getByRole('button', { name: 'Save cloud settings' }).click();
  await expect(settings.getByRole('alert')).toContainText('Approve sending SQL and schema');
  await settings
    .getByLabel('Allow sending SQL, chat messages and database catalog metadata to this endpoint', {
      exact: true,
    })
    .check();
  await settings.getByLabel('AI API key', { exact: true }).fill('synthetic-session-secret');
  await settings.getByRole('button', { name: 'Save cloud settings' }).click();
  await expect(settings.getByRole('status')).toContainText('Settings saved');
  await settings.getByRole('button', { name: 'Done', exact: true }).click();
  const sendButton = panel(page).getByRole('button', { name: 'Send AI message' });
  await expect(sendButton).toHaveAccessibleDescription('Cloud receives SQL and chat.');
  await connect(page);
  await expect(sendButton).toHaveAccessibleDescription(
    'Cloud receives SQL and chat. Discovery may send all table and column names.',
  );
  await send(page, 'Explain the current SQL.');
  expect(
    await page.evaluate(
      () => (window as unknown as ChatHost).__fieldworkTest.aiChatRequests.at(-1)!.provider,
    ),
  ).toEqual({ kind: 'cloud' });
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(
    'synthetic-session-secret',
  );
});

test('native execution shortcuts send the focused chat once and SQL editor commands leave it alone', async ({
  page,
}) => {
  await editorText(page, 'SELECT 123;');
  await ready(page);
  const composer = panel(page).getByRole('textbox', { name: 'AI chat message' });
  await composer.fill('Explain this query.');
  await composer.press('Control+Space');
  await expect(composer).toBeFocused();
  await expect(page.locator('.cm-tooltip-autocomplete')).toHaveCount(0);
  await composer.press('Meta+/');
  await expect(composer).toBeFocused();
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toHaveText('SELECT 123;');
  await composer.press('Escape');
  await expect(composer).toBeFocused();
  await page.evaluate(() => {
    const fixture = (window as unknown as ChatHost).__fieldworkTest;
    fixture.holdAiChat();
    fixture.emitMenuAction('run.statement');
  });
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as ChatHost).__fieldworkTest.aiChatRequests.length),
    )
    .toBe(1);
  await composer.press('Meta+Enter');
  await page.evaluate(() =>
    (window as unknown as ChatHost).__fieldworkTest.emitMenuAction('run.all'),
  );
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as ChatHost).__fieldworkTest.aiChatRequests.length),
    )
    .toBe(1);
  expect(
    await page.evaluate(() => (window as unknown as ChatHost).__fieldworkTest.executed),
  ).toEqual([]);
  await page.evaluate(() =>
    (window as unknown as ChatHost).__fieldworkTest.releaseAiChat({ sql: null }),
  );
});

test('the Database tool stays reachable when AI chat fills a narrow window', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 650 });
  const database = page.getByRole('button', { name: 'Explorer', exact: true });
  await expect(database).toHaveAttribute('aria-pressed', 'false');
  await database.click();
  await expect(database).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Connect database', exact: true })).toBeVisible();
  await expect(panel(page)).toBeHidden();
  await page.getByRole('button', { name: 'AI chat', exact: true }).click();
  await expect(panel(page)).toBeVisible();
  await expect(database).toHaveAttribute('aria-pressed', 'false');
});

for (const theme of ['dark', 'light'])
  test(`AI chat remains usable at the native minimum size in ${theme} theme`, async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 650 });
    if (theme === 'light')
      await page.getByRole('button', { name: 'Switch to light theme', exact: true }).click();
    await ready(page);
    await expect(panel(page).getByRole('textbox', { name: 'AI chat message' })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'SQL editor' })).toBeVisible();
    const layout = await page.evaluate(() => {
      const chat = document.querySelector('.assistant-chat')!.getBoundingClientRect();
      const editor = document.querySelector('.main-workspace')!.getBoundingClientRect();
      const composer = document.querySelector('.assistant-chat-composer')!.getBoundingClientRect();
      return {
        chatWidth: chat.width,
        editorWidth: editor.width,
        composerBottom: composer.bottom,
        chatBottom: chat.bottom,
        scrollWidth: document.documentElement.scrollWidth,
        width: innerWidth,
      };
    });
    expect(layout.chatWidth).toBeGreaterThanOrEqual(280);
    expect(layout.editorWidth).toBeGreaterThanOrEqual(300);
    expect(layout.composerBottom).toBeLessThanOrEqual(layout.chatBottom + 1);
    expect(layout.scrollWidth).toBeLessThanOrEqual(layout.width);
    await send(page, 'Build a customer query.');
    await expect(panel(page).getByRole('button', { name: 'Apply changes' })).toBeVisible();
    if (theme === 'light')
      await page.screenshot({ path: 'verification/ai-workspace/chat-minimum-light.png' });
    await panel(page).getByRole('button', { name: 'Copy proposed SQL' }).click();
    await page.getByRole('separator', { name: 'Resize AI chat' }).focus();
    await page.keyboard.press('ArrowLeft');
    await expect(page.getByRole('separator', { name: 'Resize AI chat' })).toHaveAttribute(
      'aria-valuenow',
      '360',
    );
  });

test('sending from a disconnected source uses and closes a separate schema session', async ({
  page,
}) => {
  await connect(page);
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await editorText(page, '');
  await ready(page);
  await page.evaluate(() => {
    const host = window as unknown as ChatHost & {
      chatSessionCalls: { command: string; sessionId: unknown }[];
    };
    host.chatSessionCalls = [];
    const original = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'connect_database' || command === 'close_database_session')
        host.chatSessionCalls.push({ command, sessionId: args?.sessionId });
      return original(command, args);
    };
    host.__fieldworkTest.setAiChatResponse({
      text: 'The current rank is stored in User. Which earlier time should I compare it with?',
      sql: null,
      contextTables: [
        {
          schema: 'public',
          name: 'User',
          kind: 'table',
          columns: [
            { name: 'generalRank', dataType: 'integer', primaryKey: false, nullable: false },
          ],
        },
      ],
    });
  });
  await send(page, 'Find users whose general rank improved by 10.');
  await expect(panel(page)).toContainText('Which earlier time should I compare it with?');
  const sources = panel(page).getByRole('region', {
    name: 'Table definitions supplied for the final answer',
  });
  await sources.getByRole('button', { name: /Definitions for this answer/ }).click();
  await expect(sources).not.toContainText('public.customers');
  await sources
    .getByRole('textbox', { name: 'Find a table or column in this answer' })
    .fill('rank');
  await expect(sources.getByText('generalRank', { exact: true })).toBeVisible();
  await expect(sources.getByText('integer', { exact: true })).toBeVisible();
  const draft = panel(page).getByRole('textbox', { name: 'AI chat message' });
  await draft.fill('Compare with');
  await sources.getByRole('button', { name: 'Mention public.User in your message' }).click();
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue('Compare with "public"."User"');
  expect(
    await page.evaluate(() => (window as unknown as ChatHost).__fieldworkTest.aiChatRequests),
  ).toHaveLength(1);
  const result = await page.evaluate(() => {
    const host = window as unknown as ChatHost & {
      chatSessionCalls: { command: string; sessionId: unknown }[];
    };
    return {
      calls: host.chatSessionCalls,
      request: host.__fieldworkTest.aiChatRequests.at(-1)!.request,
      executed: host.__fieldworkTest.executed,
    };
  });
  expect(result.calls.map((call) => call.command)).toEqual([
    'connect_database',
    'close_database_session',
  ]);
  expect(result.calls[0].sessionId).toEqual(expect.any(String));
  expect(result.calls[1].sessionId).toBe(result.calls[0].sessionId);
  expect(result.request.connectionId).toBe('2');
  expect(result.executed).toEqual([]);
  await expect(page.getByText('Not connected', { exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toHaveText('');
});

for (const action of ['stop', 'switch tab'])
  test(`a ${action} during schema connection releases the session without sending chat`, async ({
    page,
  }) => {
    await connect(page);
    await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
    await ready(page);
    await page.evaluate(() => {
      const host = window as unknown as ChatHost & {
        releaseChatConnection?: () => void;
        closedChatSessions: unknown[];
      };
      host.closedChatSessions = [];
      const original = host.__TAURI_INTERNALS__.invoke;
      host.__TAURI_INTERNALS__.invoke = async (command, args) => {
        if (command === 'connect_database')
          await new Promise<void>((resolve) => {
            host.releaseChatConnection = resolve;
          });
        if (command === 'close_database_session') host.closedChatSessions.push(args?.sessionId);
        return original(command, args);
      };
    });
    await send(page, 'Inspect the schema for user ranks.');
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            !!(window as unknown as { releaseChatConnection?: () => void }).releaseChatConnection,
        ),
      )
      .toBe(true);
    if (action === 'stop')
      await panel(page).getByRole('button', { name: 'Stop', exact: true }).click();
    else await page.getByRole('button', { name: 'New query', exact: true }).click();
    await page.evaluate(() =>
      (window as unknown as { releaseChatConnection: () => void }).releaseChatConnection(),
    );
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as { closedChatSessions: unknown[] }).closedChatSessions.length,
        ),
      )
      .toBe(1);
    expect(
      await page.evaluate(() => (window as unknown as ChatHost).__fieldworkTest.aiChatRequests),
    ).toEqual([]);
    expect(
      await page.evaluate(() => (window as unknown as ChatHost).__fieldworkTest.executed),
    ).toEqual([]);
    if (action === 'switch tab')
      await page.getByRole('tab', { name: 'Query 1.sql', exact: true }).click();
    await expect(panel(page)).toContainText('Stopped. This response was not applied.');
  });

test('schema connection failure preserves the prompt and does not ask the model to guess', async ({
  page,
}) => {
  await connect(page);
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await ready(page);
  await page.evaluate(() => {
    const host = window as unknown as ChatHost & { closedChatSessions: unknown[] };
    host.closedChatSessions = [];
    const original = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'connect_database')
        throw { message: 'password authentication failed', code: '28P01' };
      if (command === 'close_database_session') host.closedChatSessions.push(args?.sessionId);
      return original(command, args);
    };
  });
  await send(page, 'Find the general rank column.');
  await expect(panel(page).getByRole('alert')).toContainText(
    'Could not read this data source’s schema',
  );
  await expect(panel(page).getByRole('textbox', { name: 'AI chat message' })).toHaveValue(
    'Find the general rank column.',
  );
  expect(
    await page.evaluate(() => (window as unknown as ChatHost).__fieldworkTest.aiChatRequests),
  ).toEqual([]);
  expect(
    await page.evaluate(
      () => (window as unknown as { closedChatSessions: unknown[] }).closedChatSessions.length,
    ),
  ).toBe(1);
});

test('a temporary schema session remains tracked until a busy close can be retried', async ({
  page,
}) => {
  await connect(page);
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await ready(page);
  await page.evaluate(() => {
    const host = window as unknown as ChatHost & { chatCloseAttempts: unknown[] };
    host.chatCloseAttempts = [];
    const original = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'close_database_session') {
        host.chatCloseAttempts.push(args?.sessionId);
        if (host.chatCloseAttempts.length === 1)
          throw { message: 'A project or console change is already in progress.' };
      }
      return original(command, args);
    };
    host.__fieldworkTest.setAiChatResponse({ text: 'The schema is available.', sql: null });
  });
  await send(page, 'Inspect the schema.');
  await expect(panel(page)).toContainText('The schema is available.');
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { chatCloseAttempts: unknown[] }).chatCloseAttempts.length,
      ),
    )
    .toBe(2);
  const attempts = await page.evaluate(
    () => (window as unknown as { chatCloseAttempts: unknown[] }).chatCloseAttempts,
  );
  expect(attempts[0]).toEqual(expect.any(String));
  expect(attempts[1]).toBe(attempts[0]);
  expect(
    await page.evaluate(() => (window as unknown as ChatHost).__fieldworkTest.executed),
  ).toEqual([]);
});

test('schema inspection and repair phases stay visible without exposing tool JSON or enabling an unchecked proposal', async ({
  page,
}) => {
  await connect(page);
  await ready(page);
  await page.evaluate(() => (window as unknown as ChatHost).__fieldworkTest.holdAiChat());
  await send(page, 'Find user rank history.');
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as ChatHost).__fieldworkTest.aiChatRequests.length),
    )
    .toBe(1);
  for (const [phase, label] of [
    ['schema', 'Reading database schema…'],
    ['discover', 'Finding relevant tables…'],
    ['inspect', 'Inspecting relevant tables…'],
    ['generate', 'Thinking…'],
    ['inspect', 'Inspecting relevant tables…'],
    ['review', 'Reviewing query logic…'],
    ['validate', 'Checking SQL…'],
    ['repair', 'Correcting SQL…'],
  ]) {
    await page.evaluate((phase) => {
      const host = window as unknown as ChatHost;
      const fixture = host.__fieldworkTest as ChatFixture & {
        emitEvent(event: string, payload: unknown): void;
      };
      fixture.emitEvent('assistant-chat-delta', {
        requestId: fixture.aiChatRequests.at(-1)!.requestId,
        text:
          phase === 'inspect' ? '{"tool":"inspect_tables","tableIds":["public.customers"]}' : '',
        phase,
      });
    }, phase);
    await expect(panel(page).getByRole('status')).toContainText(label);
    await expect(
      panel(page).getByRole('button', { name: 'Apply changes', exact: true }),
    ).toHaveCount(0);
    await expect(panel(page).getByRole('button', { name: 'Send AI message' })).toHaveCount(0);
    await expect(panel(page).getByRole('button', { name: 'Stop', exact: true })).toBeEnabled();
    await expect(panel(page).locator('.assistant-chat-message-text')).toHaveCount(0);
  }
  await page.evaluate(() =>
    (window as unknown as ChatHost).__fieldworkTest.releaseAiChat({
      text: 'An unchecked proposal.',
      validated: false,
      schemaInspected: true,
      validationError: null,
    }),
  );
  await expect(panel(page)).toContainText(
    'The database check did not finish. Send the request again.',
  );
  await expect(
    panel(page).getByRole('button', { name: 'Apply changes', exact: true }),
  ).toBeDisabled();
  await expect(
    panel(page).getByRole('button', { name: 'New console', exact: true }),
  ).toBeDisabled();
  expect(
    await page.evaluate(() => (window as unknown as ChatHost).__fieldworkTest.executed),
  ).toEqual([]);
});

test('query logic review keeps drafts unavailable, supports Stop and exposes only the completed validated proposal', async ({
  page,
}) => {
  await connect(page);
  await ready(page);
  await page.evaluate(() => {
    const fixture = (window as unknown as ChatHost).__fieldworkTest;
    fixture.holdAiChat();
    fixture.setLateAiChatCancel(true);
  });
  await send(page, 'Find improved users.');
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as ChatHost).__fieldworkTest.aiChatRequests.length),
    )
    .toBe(1);
  await page.evaluate(() => {
    const fixture = (window as unknown as ChatHost).__fieldworkTest as ChatFixture & {
      emitEvent(event: string, payload: unknown): void;
    };
    fixture.emitAiChatDelta('Draft query awaiting review.');
    fixture.emitEvent('assistant-chat-delta', {
      requestId: fixture.aiChatRequests.at(-1)!.requestId,
      text: '{"approved":false,"reason":"comparison direction"}',
      phase: 'review',
    });
  });
  await expect(panel(page).getByRole('status')).toHaveText('Reviewing query logic…');
  await expect(panel(page).locator('.assistant-chat-message-text')).toHaveCount(0);
  await expect(panel(page).getByRole('button', { name: 'Apply changes', exact: true })).toHaveCount(
    0,
  );
  await expect(panel(page).getByRole('button', { name: 'New console', exact: true })).toHaveCount(
    0,
  );
  await panel(page).getByRole('button', { name: 'Stop', exact: true }).click();
  await page.evaluate(() =>
    (window as unknown as ChatHost).__fieldworkTest.releaseAiChat({
      text: 'Late reviewed proposal.',
      sql: 'SELECT 99;',
      validated: true,
    }),
  );
  await expect(panel(page)).toContainText('Stopped. This response was not applied.');
  await expect(panel(page)).not.toContainText('Late reviewed proposal.');
  await expect(panel(page).getByRole('region', { name: 'SQL proposal' })).toHaveCount(0);
  expect(
    await page.evaluate(() => (window as unknown as ChatHost).__fieldworkTest.getAiChatCancels()),
  ).toBe(1);
  await page.evaluate(() => {
    const fixture = (window as unknown as ChatHost).__fieldworkTest;
    fixture.setLateAiChatCancel(false);
    fixture.holdAiChat();
  });
  await send(page, 'Try again using the corrected comparison.');
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as ChatHost).__fieldworkTest.aiChatRequests.length),
    )
    .toBe(2);
  await page.evaluate(() => {
    const fixture = (window as unknown as ChatHost).__fieldworkTest as ChatFixture & {
      emitEvent(event: string, payload: unknown): void;
    };
    fixture.emitEvent('assistant-chat-delta', {
      requestId: fixture.aiChatRequests.at(-1)!.requestId,
      text: '',
      phase: 'review',
    });
  });
  await expect(panel(page).getByRole('status')).toHaveText('Reviewing query logic…');
  await expect(panel(page).getByRole('button', { name: 'Apply changes', exact: true })).toHaveCount(
    0,
  );
  await page.evaluate(() =>
    (window as unknown as ChatHost).__fieldworkTest.releaseAiChat({
      text: 'The comparison is corrected.',
      sql: 'SELECT display_name FROM public.customers ORDER BY display_name;',
      validated: true,
      schemaInspected: true,
      validationError: null,
    }),
  );
  await expect(panel(page).getByLabel('Proposed SQL', { exact: true })).toHaveText(
    'SELECT display_name FROM public.customers ORDER BY display_name;',
  );
  await expect(panel(page).getByRole('status')).toHaveText(
    'Syntax and references checked by PostgreSQL. Query logic is not verified. SQL was not executed.',
  );
  await expect(
    panel(page).getByRole('button', { name: 'Apply changes', exact: true }),
  ).toBeEnabled();
  expect(
    await page.evaluate(() => (window as unknown as ChatHost).__fieldworkTest.executed),
  ).toEqual([]);
});
