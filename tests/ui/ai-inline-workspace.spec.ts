import type { Page } from '@playwright/test';
import type {
  AiChatRequest,
  AiChatResponse,
  AiInlineRequest,
  AiProvider,
} from '../../src/shared/ai';
import { connect, editorText, expect, test } from './fixture';

interface InlineWorkspaceHost {
  __TAURI_INTERNALS__: {
    invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
  };
  __fieldworkTest: {
    setAssistantReady(): void;
    setAiInlineText(text: string): void;
    holdAiInline(): void;
    getAiInlineCancels(): number;
    setAiChatResponse(value: Partial<AiChatResponse>): void;
    holdAiChat(): void;
    releaseAiChat(value?: Partial<AiChatResponse>): void;
    aiInlineRequests: { requestId: string; provider: AiProvider; request: AiInlineRequest }[];
    aiChatRequests: { requestId: string; provider: AiProvider; request: AiChatRequest }[];
    executed: string[];
  };
  lateInlineReplies?: (() => void)[];
}

const ghost = (page: Page) => page.locator('.cm-ai-suggestion');
const editor = (page: Page) => page.getByRole('textbox', { name: 'SQL editor', exact: true });
const count = (page: Page) =>
  page.evaluate(
    () => (window as unknown as InlineWorkspaceHost).__fieldworkTest.aiInlineRequests.length,
  );
async function ready(page: Page, text: string) {
  await page.evaluate((text) => {
    const fixture = (window as unknown as InlineWorkspaceHost).__fieldworkTest;
    fixture.setAssistantReady();
    fixture.setAiInlineText(text);
  }, text);
  await expect(
    page.getByRole('button', { name: 'AI completion status', exact: true }),
  ).toContainText('AI ready');
}
async function noExecution(page: Page) {
  expect(
    await page.evaluate(() => (window as unknown as InlineWorkspaceHost).__fieldworkTest.executed),
  ).toEqual([]);
}

test('typing in the workspace builds a source-bound AI request and accepts an undoable ghost', async ({
  page,
}) => {
  await connect(page);
  await ready(page, 'WHERE c.id > 0;');
  await editorText(page, 'SELECT c.id FROM public.customers c');
  await page.keyboard.type(' ');
  await expect.poll(() => count(page)).toBe(1);
  await expect(ghost(page)).toContainText('WHERE c.id > 0;');
  const pending = await page.evaluate(
    () => (window as unknown as InlineWorkspaceHost).__fieldworkTest.aiInlineRequests[0],
  );
  expect(pending.provider).toEqual({ kind: 'local', modelId: 'qwen-coder-7b' });
  expect(pending.request).toMatchObject({
    prefix: 'SELECT c.id FROM public.customers c ',
    suffix: '',
    searchPath: ['public'],
    connectionId: '1',
  });
  expect(pending.request.tables.map((table) => table.name)).toEqual(['customers']);
  expect(JSON.stringify(pending.request)).not.toContain('ada@example.test');
  await noExecution(page);
  await page.keyboard.press('Tab');
  await expect(ghost(page)).toHaveCount(0);
  await expect(editor(page)).toHaveText('SELECT c.id FROM public.customers c WHERE c.id > 0;');
  await page.keyboard.press('Meta+z');
  await expect(editor(page)).toHaveText('SELECT c.id FROM public.customers c ');
  await page.clock.install();
  await page.clock.runFor(550);
  expect(await count(page)).toBe(1);
  await noExecution(page);
});

test('workspace completion uses the SQL suffix for schema context and preserves it on acceptance', async ({
  page,
}) => {
  await connect(page);
  await ready(page, 'AS customer_id');
  await editorText(page, 'SELECT  FROM public.customers;', 7);
  await page.keyboard.type('id ');
  await expect.poll(() => count(page)).toBe(1);
  await expect(ghost(page)).toContainText('AS customer_id');
  const request = await page.evaluate(
    () => (window as unknown as InlineWorkspaceHost).__fieldworkTest.aiInlineRequests[0].request,
  );
  expect(request.prefix).toBe('SELECT id ');
  expect(request.suffix).toBe(' FROM public.customers;');
  expect(request.tables.map((table) => table.name)).toEqual(['customers']);
  await page.keyboard.press('Tab');
  await expect(editor(page)).toHaveText('SELECT id AS customer_id FROM public.customers;');
  await page.keyboard.press('Meta+z');
  await expect(editor(page)).toHaveText('SELECT id  FROM public.customers;');
  await noExecution(page);
});

test('workspace schema completion retains Tab priority over an automatic AI candidate', async ({
  page,
}) => {
  await connect(page);
  await ready(page, 'lic.invented_table');
  await editorText(page, 'SELECT * FROM pu');
  await page.keyboard.type('b');
  const popup = page.locator('.cm-tooltip-autocomplete');
  await expect(popup).toBeVisible();
  await expect(popup.locator('li[aria-selected="true"] .cm-completionLabel')).toHaveText('public');
  await expect.poll(() => count(page)).toBe(1);
  await expect(
    page.getByRole('button', { name: 'AI completion status', exact: true }),
  ).toContainText('AI ready');
  await expect(ghost(page)).toHaveCount(0);
  await page.keyboard.press('Tab');
  await expect(editor(page)).toHaveText('SELECT * FROM public');
  await expect(ghost(page)).toHaveCount(0);
  await page.evaluate(() =>
    (window as unknown as InlineWorkspaceHost).__fieldworkTest.setAiInlineText('.customers'),
  );
  await page.keyboard.type(' ');
  await expect(ghost(page)).toContainText('.customers');
  await expect(popup).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: 'AI completion status', exact: true }),
  ).toContainText('Tab to accept');
  await noExecution(page);
});

test('chat takes priority over pending inline work and typing resumes automatic completion after chat finishes', async ({
  page,
}) => {
  await connect(page);
  await ready(page, 'AS one');
  await page.evaluate(() => {
    const fixture = (window as unknown as InlineWorkspaceHost).__fieldworkTest;
    fixture.holdAiInline();
    fixture.holdAiChat();
  });
  await editorText(page, 'SELECT 1');
  await page.keyboard.type(' ');
  await expect.poll(() => count(page)).toBe(1);
  const chat = page.getByRole('region', { name: 'AI chat', exact: true });
  await chat.getByRole('textbox', { name: 'AI chat message' }).fill('Explain this SQL.');
  await chat.getByRole('button', { name: 'Send AI message', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as InlineWorkspaceHost).__fieldworkTest.getAiInlineCancels(),
      ),
    )
    .toBeGreaterThan(0);
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as InlineWorkspaceHost).__fieldworkTest.aiChatRequests.length,
      ),
    )
    .toBe(1);
  await editor(page).focus();
  await page.keyboard.press('Meta+End');
  await page.keyboard.type(' ');
  await page.clock.install();
  await page.clock.runFor(600);
  expect(await count(page)).toBe(1);
  await page.clock.resume();
  await expect(ghost(page)).toHaveCount(0);
  await page.evaluate(() =>
    (window as unknown as InlineWorkspaceHost).__fieldworkTest.releaseAiChat({
      text: 'This query returns the number one.',
      sql: null,
    }),
  );
  await expect(chat).toContainText('This query returns the number one.');
  await page.keyboard.type(' ');
  await expect.poll(() => count(page)).toBe(2);
  await noExecution(page);
});

test('late workspace responses cannot cross document, connection, or tab changes', async ({
  page,
}) => {
  await connect(page);
  await ready(page, 'AS obsolete');
  await page.evaluate(() => {
    const host = window as unknown as InlineWorkspaceHost;
    host.lateInlineReplies = [];
    const original = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      const response = await original(command, args);
      if (command === 'ai_inline')
        await new Promise<void>((resolve) => host.lateInlineReplies!.push(resolve));
      return response;
    };
  });
  await editorText(page, 'SELECT 1');
  await page.keyboard.type(' ');
  await expect.poll(() => count(page)).toBe(1);
  await editorText(page, 'SELECT 2');
  await page.evaluate(() => (window as unknown as InlineWorkspaceHost).lateInlineReplies![0]());
  await expect(editor(page)).toHaveText('SELECT 2');
  await expect(ghost(page)).toHaveCount(0);
  await page.keyboard.type(' ');
  await expect.poll(() => count(page)).toBe(2);
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await page.evaluate(() => (window as unknown as InlineWorkspaceHost).lateInlineReplies![1]());
  await expect(ghost(page)).toHaveCount(0);
  await editor(page).focus();
  await page.keyboard.press('Meta+End');
  await page.keyboard.type(' ');
  await expect.poll(() => count(page)).toBe(3);
  expect(
    await page.evaluate(
      () =>
        (window as unknown as InlineWorkspaceHost).__fieldworkTest.aiInlineRequests[2].request
          .connectionId,
    ),
  ).toBeNull();
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await page.evaluate(() => (window as unknown as InlineWorkspaceHost).lateInlineReplies![2]());
  await expect(ghost(page)).toHaveCount(0);
  await page.getByRole('tab', { name: 'Query 1.sql', exact: true }).click();
  await expect(editor(page)).toHaveText('SELECT 2  ');
  await expect(ghost(page)).toHaveCount(0);
  await noExecution(page);
});
