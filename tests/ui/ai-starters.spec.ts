import type { AiChatRequest } from '../../src/shared/ai';
import type { Page } from '@playwright/test';
import { connect, editorText, expect, test } from './fixture';

interface StarterHost {
  __fieldworkTest: {
    aiChatRequests: { request: AiChatRequest }[];
    executed: string[];
    setAssistantReady(): void;
  };
  __TAURI_INTERNALS__: {
    invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
  };
}

test('schema exploration uses the selected source and waits for the edited question', async ({
  page,
}) => {
  const chat = page.getByRole('region', { name: 'AI chat', exact: true });
  const explore = chat.getByRole('button', { name: 'Explore schema', exact: true });
  await expect(explore).toHaveCount(0);
  await connect(page);
  await page.getByRole('textbox', { name: 'SQL editor' }).click();
  await page.keyboard.press('Meta+A');
  await page.keyboard.press('Backspace');
  await page.evaluate(() => (window as unknown as StarterHost).__fieldworkTest.setAssistantReady());
  await expect(chat.getByRole('button', { name: 'Explain this SQL' })).toHaveCount(0);
  await explore.click();

  const message = chat.getByRole('textbox', { name: 'AI chat message' });
  await expect(message).toBeFocused();
  await expect(message).toHaveValue(/actual tables, key columns and declared foreign keys/);
  const prompt = 'Which real tables are related to customers?';
  await message.fill(prompt);
  expect(
    await page.evaluate(() => (window as unknown as StarterHost).__fieldworkTest.aiChatRequests),
  ).toHaveLength(0);
  await chat.getByRole('button', { name: 'Send AI message' }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as StarterHost).__fieldworkTest.aiChatRequests.at(-1)?.request,
      ),
    )
    .toMatchObject({
      connectionId: '1',
      messages: [{ role: 'user', content: prompt }],
      currentSql: '',
      planContext: null,
      errorContext: null,
    });
  expect(
    await page.evaluate(() => (window as unknown as StarterHost).__fieldworkTest.executed),
  ).toEqual([]);
});

const planSql = 'EXPLAIN (FORMAT JSON) SELECT * FROM public.customers;';

async function runPlan(page: Page, plan: Record<string, unknown>[]) {
  await page.evaluate((plan) => {
    const host = window as unknown as StarterHost;
    host.__fieldworkTest.setAssistantReady();
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      const result = await invoke(command, args);
      if (command !== 'execute_query') return result;
      return {
        durationMs: 2,
        notices: [],
        statements: [
          {
            command: 'EXPLAIN',
            columns: [{ name: 'QUERY PLAN', dataTypeId: 114 }],
            rows: [[JSON.stringify(plan)]],
            rowCount: 1,
            truncated: false,
          },
        ],
      };
    };
  }, plan);
  await editorText(page, planSql);
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
}

test('starter plan selection follows the draft and manual selection survives switching starters', async ({
  page,
}) => {
  const chat = page.getByRole('region', { name: 'AI chat', exact: true });
  const explainPlan = chat.getByRole('button', { name: 'Explain query plan', exact: true });
  const explore = chat.getByRole('button', { name: 'Explore schema', exact: true });
  await connect(page);
  await expect(explainPlan).toHaveCount(0);
  const plan = [
    {
      Plan: {
        'Node Type': 'Seq Scan',
        'Relation Name': 'customers',
        'Plan Rows': 10,
        'Total Cost': 15,
      },
    },
  ];
  await runPlan(page, plan);
  const attachment = chat.getByLabel('Include query plan in AI chat');
  await expect(attachment).not.toBeChecked();
  await explainPlan.click();
  await expect(attachment).toBeChecked();
  await explore.click();
  await expect(attachment).not.toBeChecked();
  await attachment.check();
  await explainPlan.click();
  await explore.click();
  await expect(attachment).toBeChecked();
  await attachment.uncheck();
  await explainPlan.click();
  const message = chat.getByRole('textbox', { name: 'AI chat message' });
  await expect(message).toBeFocused();
  expect(
    await page.evaluate(() => (window as unknown as StarterHost).__fieldworkTest.aiChatRequests),
  ).toHaveLength(0);
  await chat.getByRole('button', { name: 'Send AI message' }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as StarterHost).__fieldworkTest.aiChatRequests.at(-1)?.request
            .planContext,
      ),
    )
    .toBe(JSON.stringify(plan));
  await expect(attachment).not.toBeChecked();
  await message.fill('How are customers related to the rest of the schema?');
  await chat.getByRole('button', { name: 'Send AI message' }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as StarterHost).__fieldworkTest.aiChatRequests.map(
          (call) => call.request.planContext,
        ),
      ),
    )
    .toEqual([JSON.stringify(plan), null]);
  expect(
    await page.evaluate(() => (window as unknown as StarterHost).__fieldworkTest.executed),
  ).toEqual([planSql]);
});

test('a multibyte plan above the native limit is reviewed and sent as the same bounded summary', async ({
  page,
}) => {
  await connect(page);
  const plan = [
    {
      'Execution Time': 2.5,
      Plan: {
        'Node Type': 'Seq Scan',
        'Relation Name': 'customers',
        'Plan Rows': 100,
        'Actual Rows': 3,
        'Actual Loops': 1,
        Filter: '🦜'.repeat(2100),
      },
    },
  ];
  expect(JSON.stringify(plan).length).toBeLessThan(8000);
  await runPlan(page, plan);
  const chat = page.getByRole('region', { name: 'AI chat', exact: true });
  await chat.getByRole('button', { name: 'Explain query plan', exact: true }).click();
  await expect(chat.getByText('Plan summary', { exact: true })).toBeVisible();
  await chat.getByRole('button', { name: 'Review what will be sent' }).click();
  const context = chat.getByRole('region', { name: 'What will be sent' });
  await context.getByText('Query plan included', { exact: true }).click();
  const preview = await context.locator('details pre').innerText();
  for (const field of [
    'Query plan summary',
    'Seq Scan',
    'customers',
    'actual rows 3',
    'Execution time: 2.5 ms',
  ])
    expect(preview).toContain(field);
  expect(preview).not.toContain('🦜');
  await chat.getByRole('button', { name: 'Send AI message' }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as StarterHost).__fieldworkTest.aiChatRequests.at(-1)?.request
            .planContext,
      ),
    )
    .toBe(preview);
  expect(Buffer.byteLength(preview, 'utf8')).toBeLessThanOrEqual(8000);
});
