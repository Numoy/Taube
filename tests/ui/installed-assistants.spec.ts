import type { Page } from '@playwright/test';
import type {
  AiChatRequest,
  AiInlineProvider,
  AiProvider,
  InstalledAssistantStatus,
} from '../../src/shared/ai';
import { connect, editorText, expect, test } from './fixture';

interface Host {
  __fieldworkTest: {
    aiChatRequests: { provider: AiProvider; request: AiChatRequest }[];
    aiInlineRequests: { provider: AiInlineProvider }[];
    emitMenuAction(action: string): void;
    emitEvent(name: string, value: unknown): void;
    setAssistantReady(): void;
    setAiInlineText(text: string): void;
    holdAiChat(): void;
    releaseAiChat(value: { text: string }): void;
    setLateAiChatCancel(value: boolean): void;
    getAiChatCancels(): number;
    executed: string[];
  };
  terminalStarts?: number;
  __TAURI_INTERNALS__: {
    invoke(name: string, args?: Record<string, unknown>): Promise<InstalledAssistantStatus>;
  };
}
const panel = (page: Page) => page.getByRole('region', { name: 'AI chat', exact: true });
const requests = (page: Page) =>
  page.evaluate(() => (window as unknown as Host).__fieldworkTest.aiChatRequests);
async function select(page: Page, id: 'local' | 'codex' | 'gemini' | 'claude') {
  await page.evaluate(() =>
    (window as unknown as Host).__fieldworkTest.emitMenuAction('ai.settings'),
  );
  const settings = page.getByRole('dialog', { name: 'AI settings' });
  await settings.getByLabel('AI provider', { exact: true }).selectOption(id);
  return settings;
}
async function send(page: Page, prompt: string) {
  await panel(page).getByRole('textbox', { name: 'AI chat message' }).fill(prompt);
  await panel(page).getByRole('button', { name: 'Send AI message' }).click();
}

test('installed assistants require their own grant, use only their conversation and keep inline completion local', async ({
  page,
}) => {
  await connect(page);
  await editorText(page, "SELECT 'fixture literal' FROM public.customers;");
  await page.evaluate(() => (window as unknown as Host).__fieldworkTest.setAssistantReady());
  await send(page, 'For the local conversation only.');
  await expect(panel(page).getByLabel('Proposed SQL', { exact: true })).toBeVisible();

  let settings = await select(page, 'codex');
  await settings.getByRole('button', { name: 'Done' }).click();
  const chat = panel(page);
  const composer = chat.getByRole('textbox', { name: 'AI chat message' });
  const submit = chat.getByRole('button', { name: 'Send AI message' });
  await composer.fill('Draft before approval.');
  await expect(submit).toBeDisabled();
  await expect(chat).not.toContainText('For the local conversation only.');
  settings = await select(page, 'codex');
  await expect(settings).toContainText('PostgreSQL validation diagnostics');
  await expect(settings).toContainText('~/.codex/AGENTS.md');
  await expect(settings).toContainText('choose ChatGPT sign-in');
  await settings.getByRole('button', { name: 'Allow OpenAI Codex', exact: true }).click();
  await settings.getByRole('button', { name: 'Done' }).click();
  await expect(composer).toHaveValue('Draft before approval.');
  const preview = chat.locator('.assistant-chat-context');
  await preview.getByText('What will be sent').click();
  await expect(preview).toContainText('Verification workspace');
  await expect(preview).toContainText("SELECT 'fixture literal' FROM public.customers;");
  await expect(preview).toContainText('Up to four recent completed turns');
  await expect(preview).toContainText('PostgreSQL validation diagnostics');
  await expect(preview).toContainText('~/.codex/AGENTS.md');
  await expect(submit).toHaveAccessibleDescription(/OpenAI Codex receives SQL and chat/);
  expect(await requests(page)).toHaveLength(1);
  await send(page, 'Check this with Codex.');
  await expect(chat.getByLabel('Proposed SQL', { exact: true })).toBeVisible();
  expect((await requests(page))[1]).toMatchObject({
    provider: { kind: 'installed', provider: 'codex', revision: 1 },
    request: {
      messages: [{ role: 'user', content: 'Check this with Codex.' }],
      currentSql: "SELECT 'fixture literal' FROM public.customers;",
    },
  });
  await composer.fill('Review it once more.');
  await preview.getByText('Earlier messages included (2)').click();
  await expect(preview).toContainText('Check this with Codex.');
  await expect(preview).not.toContainText('For the local conversation only.');
  await submit.click();
  await expect.poll(async () => (await requests(page)).length).toBe(3);
  expect((await requests(page))[2].request.messages.map((message) => message.content)).toContain(
    'Check this with Codex.',
  );

  settings = await select(page, 'gemini');
  await settings.getByRole('button', { name: 'Done' }).click();
  await composer.fill('For Google.');
  await expect(submit).toBeDisabled();
  settings = await select(page, 'gemini');
  await expect(settings).toContainText('macOS Keychain sign-in');
  await settings.getByRole('button', { name: 'Allow Google Antigravity' }).click();
  await settings.getByRole('button', { name: 'Done' }).click();
  await send(page, 'For Google.');
  await expect(chat.getByLabel('Proposed SQL', { exact: true })).toBeVisible();
  expect((await requests(page))[3]).toMatchObject({
    provider: { kind: 'installed', provider: 'gemini', revision: 2 },
    request: { messages: [{ role: 'user', content: 'For Google.' }] },
  });

  await (await select(page, 'codex')).getByRole('button', { name: 'Done' }).click();
  await expect(chat.getByRole('log')).toContainText('Check this with Codex.');
  await expect(chat.getByRole('log')).not.toContainText('For Google.');
  await send(page, 'Back to Codex.');
  await expect.poll(async () => (await requests(page)).length).toBe(5);
  const resumed = (await requests(page))[4];
  expect(resumed.provider).toMatchObject({ provider: 'codex', revision: 1 });
  expect(resumed.request.messages.map((message) => message.content)).toContain(
    'Check this with Codex.',
  );
  expect(resumed.request.messages.map((message) => message.content)).not.toContain('For Google.');
  await expect(chat.getByRole('button', { name: 'New AI chat' })).toBeEnabled();

  await page.evaluate(() =>
    (window as unknown as Host).__fieldworkTest.setAiInlineText('AS fixture'),
  );
  await editorText(page, 'SELECT 42');
  await page.keyboard.type(' ');
  await expect(page.locator('.cm-ai-suggestion')).toContainText('AS fixture');
  const inlineRequests = await page.evaluate(
    () => (window as unknown as Host).__fieldworkTest.aiInlineRequests,
  );
  expect(inlineRequests.at(-1)?.provider).toEqual({ kind: 'local', modelId: 'qwen-coder-7b' });
  expect(await page.evaluate(() => (window as unknown as Host).__fieldworkTest.executed)).toEqual(
    [],
  );
});

test('another window can choose and approve Google while Codex completes this window’s request', async ({
  page,
}) => {
  const settings = await select(page, 'codex');
  await settings.getByRole('button', { name: 'Allow OpenAI Codex', exact: true }).click();
  await settings.getByRole('button', { name: 'Done' }).click();
  await page.evaluate(() => (window as unknown as Host).__fieldworkTest.holdAiChat());
  await send(page, 'Finish this Codex turn.');
  await expect.poll(async () => (await requests(page)).length).toBe(1);

  const sibling = await page.context().newPage();
  await sibling.goto('/');
  await expect(sibling.getByRole('button', { name: 'Projects', exact: true })).toBeEnabled();
  const otherSettings = await select(sibling, 'gemini');
  await otherSettings.getByRole('button', { name: 'Allow Google Antigravity' }).click();
  await otherSettings.getByRole('button', { name: 'Done' }).click();
  await page.evaluate(() =>
    (window as unknown as Host).__fieldworkTest.releaseAiChat({
      text: 'Finished in the original window.',
    }),
  );
  await expect(panel(page).getByRole('log')).toContainText('Finished in the original window.');
  expect(
    await page.evaluate(() => (window as unknown as Host).__fieldworkTest.getAiChatCancels()),
  ).toBe(0);
  await expect(panel(page)).toContainText('OpenAI Codex');

  await page.evaluate(() => (window as unknown as Host).__fieldworkTest.holdAiChat());
  await send(page, 'Revoke this Codex turn.');
  await expect.poll(async () => (await requests(page)).length).toBe(2);
  const revoke = await select(sibling, 'codex');
  await revoke.getByRole('button', { name: 'Revoke OpenAI Codex access' }).click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Host).__fieldworkTest.getAiChatCancels()))
    .toBe(1);
  await expect(panel(page).getByRole('log')).toContainText(
    'Stopped. This response was not applied.',
  );
  await sibling.close();
});

test('revoking an installed assistant during chat cancels the request and ignores late grants and results', async ({
  page,
}) => {
  const settings = await select(page, 'codex');
  await settings.getByRole('button', { name: 'Allow OpenAI Codex' }).click();
  await settings.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('button', { name: 'AI completion status' })).toContainText(
    'Set up local AI',
  );
  await page.evaluate(() => {
    const fixture = (window as unknown as Host).__fieldworkTest;
    fixture.holdAiChat();
    fixture.setLateAiChatCancel(true);
  });
  await send(page, 'This request will be revoked.');
  await expect.poll(async () => (await requests(page)).length).toBe(1);
  await page.evaluate(async () => {
    const host = window as unknown as Host;
    const former = await host.__TAURI_INTERNALS__.invoke('installed_assistant_status');
    await host.__TAURI_INTERNALS__.invoke('configure_installed_assistant', {
      provider: 'codex',
      approved: false,
      expectedRevision: former.revision,
    });
    host.__fieldworkTest.emitEvent('installed-assistants-changed', former);
  });
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Host).__fieldworkTest.getAiChatCancels()))
    .toBe(1);
  await page.evaluate(() =>
    (window as unknown as Host).__fieldworkTest.releaseAiChat({
      text: 'Stale content from a revoked request',
    }),
  );
  const chat = panel(page);
  await chat.getByRole('textbox', { name: 'AI chat message' }).fill('Attempt after revocation.');
  await expect(chat.getByRole('button', { name: 'Send AI message' })).toBeDisabled();
  await expect(chat).not.toContainText('Stale content from a revoked request');
  await expect(chat.getByRole('region', { name: 'SQL proposal' })).toHaveCount(0);
});

test('selecting or approving Claude opens only its interactive panel and sends no BirdSQL context', async ({
  page,
}) => {
  await editorText(page, "SELECT 'keep in BirdSQL';");
  await page.evaluate(() => {
    const host = window as unknown as Host;
    const original = host.__TAURI_INTERNALS__.invoke;
    host.terminalStarts = 0;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'claude_terminal_start') host.terminalStarts!++;
      return original(command, args);
    };
  });
  await page.evaluate(() => (window as unknown as Host).__fieldworkTest.setAssistantReady());
  await send(page, 'Keep this conversation in BirdSQL.');
  await expect(panel(page).getByLabel('Proposed SQL', { exact: true })).toBeVisible();
  const settings = await select(page, 'claude');
  await expect(settings).toContainText('Claude receives the text you enter or paste');
  await settings.getByRole('button', { name: 'Allow Claude Code' }).click();
  await settings.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('textbox', { name: 'AI chat message' })).toHaveCount(0);
  await expect(page.locator('#workspace-ai-chat')).toContainText('Claude Code');
  await expect(page.locator('#workspace-ai-chat')).not.toContainText('keep in BirdSQL');
  expect(await requests(page)).toHaveLength(1);
  expect(await page.evaluate(() => (window as unknown as Host).terminalStarts)).toBe(0);
  const localSettings = await select(page, 'local');
  await localSettings.getByRole('button', { name: 'Done' }).click();
  await expect(panel(page)).toContainText('Keep this conversation in BirdSQL.');
});
