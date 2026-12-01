import type { AiCloudStatus } from '../../src/shared/ai';
import { editorText, expect, test } from './fixture';

interface AiSettingsHost {
  __TAURI_INTERNALS__: { invoke(command: string, args?: Record<string, unknown>): Promise<unknown> };
  __fieldworkTest: { emitMenuAction(action: string): void; setAssistantReady(): void; setAiCloudStatus(value: AiCloudStatus): void };
  heldCloudStatus?: () => void;
  aiStatusCalls?: string[];
  savedCloudArguments?: Record<string, unknown>;
  unavailableAiStatus?: boolean;
}
const fixtureCloud: AiCloudStatus = { config: { enabled: true, approvedForSqlSchema: true, baseUrl: 'https://fixture.example.test/v1', model: 'fixture-chat', inlineModel: 'fixture-complete', secretSource: { provider: 'environment', variable: 'FIXTURE_AI_KEY' } }, sessionKeyPresent: false };

test('unavailable AI status stays recoverable without an unhandled error', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.evaluate(() => {
    const host = window as unknown as AiSettingsHost;
    const original = host.__TAURI_INTERNALS__.invoke;
    host.unavailableAiStatus = true;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => host.unavailableAiStatus && ['assistant_status', 'ai_cloud_status'].includes(command) ? undefined : original(command, args);
    host.__fieldworkTest.emitMenuAction('ai.settings');
  });
  const settings = page.getByRole('dialog', { name: 'AI settings' });
  await settings.getByRole('button', { name: 'Refresh status' }).click();
  await expect(settings.getByRole('alert')).toContainText('Local AI status is unavailable');
  await expect(settings.getByRole('alert')).toContainText('Cloud AI status is unavailable');
  await page.evaluate(() => { const host = window as unknown as AiSettingsHost; host.unavailableAiStatus = false; host.__fieldworkTest.setAssistantReady(); });
  await settings.getByRole('button', { name: 'Refresh status' }).click();
  await expect(settings.getByRole('alert')).toHaveCount(0);
  await expect(settings.getByText('Ready for chat and automatic completion', { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test('AI settings explain database validation limits without changing automatic suggestions or provider consent', async ({ page }) => {
  await page.evaluate(() => (window as unknown as AiSettingsHost).__fieldworkTest.emitMenuAction('ai.settings'));
  const settings = page.getByRole('dialog', { name: 'AI settings' });
  await expect(settings.getByLabel('Suggest SQL automatically while typing')).toBeChecked();
  await settings.getByText('How suggestions are checked', { exact: true }).click();
  await expect(settings.getByText('Inline suggestions use cached schema', { exact: false })).toBeVisible();
  await expect(settings).toContainText('These checks do not verify joins, comparisons or whether the SQL answers your question.');
  await expect(settings).toContainText('Applying a suggestion edits the SQL; only Run executes it.');
  await settings.getByLabel('AI provider', { exact: true }).selectOption('cloud');
  await expect(settings.getByLabel('Suggest SQL automatically while typing')).toBeChecked();
  const consent = settings.getByLabel('Allow sending SQL, chat messages and database catalog metadata to this endpoint');
  await expect(consent).not.toBeChecked();
  await expect(consent).toHaveAccessibleDescription(/table names, column names and relationships from across the database/);
  await expect(settings.getByLabel('Enable this cloud provider')).not.toBeChecked();
  await expect(settings.getByText('Inline suggestions use cached schema', { exact: false })).toBeVisible();
});

test('local defaults and model choice survive cloud configuration without status work while typing', async ({ page }) => {
  await page.evaluate(() => (window as unknown as AiSettingsHost).__fieldworkTest.emitMenuAction('ai.settings'));
  const settings = page.getByRole('dialog', { name: 'AI settings' });
  await expect(settings.getByLabel('AI provider', { exact: true })).toHaveValue('local');
  await settings.getByLabel('AI local model', { exact: true }).selectOption('qwen-coder-7b');
  await settings.getByLabel('AI provider', { exact: true }).selectOption('cloud');
  await settings.getByLabel('AI base URL').fill('https://fixture.example.test/v1');
  await settings.getByLabel('AI chat model').fill('fixture-chat');
  await settings.getByLabel('AI key source').selectOption('environment');
  await settings.getByLabel('AI secret reference').fill('FIXTURE_AI_KEY');
  await settings.getByLabel('Allow sending SQL, chat messages and database catalog metadata to this endpoint').check();
  await settings.getByLabel('Enable this cloud provider').check();
  await settings.getByRole('button', { name: 'Save cloud settings' }).click();
  await expect(settings.getByRole('status')).toHaveText('Settings saved');
  await settings.getByLabel('AI provider', { exact: true }).selectOption('local');
  await expect(settings.getByLabel('AI local model', { exact: true })).toHaveValue('qwen-coder-7b');
  await settings.getByRole('button', { name: 'Done', exact: true }).click();
  await page.evaluate(() => {
    const host = window as unknown as AiSettingsHost;
    host.__fieldworkTest.setAssistantReady();
    host.aiStatusCalls = [];
    const original = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => { if (['assistant_status', 'ai_cloud_status'].includes(command)) host.aiStatusCalls!.push(command); return original(command, args); };
  });
  await editorText(page, 'SELECT 1');
  await page.keyboard.type(' AS one ', { delay: 60 });
  await page.waitForTimeout(600);
  expect(await page.evaluate(() => (window as unknown as AiSettingsHost).aiStatusCalls)).toEqual([]);
  expect(await page.evaluate(() => localStorage.getItem('birdsql-ai-provider'))).toBe('local');
  expect(await page.evaluate(() => localStorage.getItem('birdsql-local-model'))).toBe('qwen-coder-7b');
});

test('fresh cloud status hydrates untouched settings while preserving unsaved edits', async ({ page }) => {
  await page.evaluate(() => (window as unknown as AiSettingsHost).__fieldworkTest.emitMenuAction('ai.settings'));
  const settings = page.getByRole('dialog', { name: 'AI settings' });
  await settings.getByLabel('AI provider', { exact: true }).selectOption('cloud');
  await page.evaluate(value => (window as unknown as AiSettingsHost).__fieldworkTest.setAiCloudStatus(value), fixtureCloud);
  await settings.getByRole('button', { name: 'Refresh status' }).click();
  await expect(settings.getByLabel('AI base URL')).toHaveValue(fixtureCloud.config.baseUrl);
  await expect(settings.getByLabel('AI secret reference')).toHaveValue('FIXTURE_AI_KEY');
  await settings.getByLabel('AI chat model').fill('my-unsaved-model');
  await page.evaluate(value => (window as unknown as AiSettingsHost).__fieldworkTest.setAiCloudStatus({ ...value, config: { ...value.config, model: 'new-external-model' } }), fixtureCloud);
  await settings.getByRole('button', { name: 'Refresh status' }).click();
  await expect(settings.getByLabel('AI chat model')).toHaveValue('my-unsaved-model');
});

test('a late refresh cannot overwrite saved cloud settings or newer local model events', async ({ page }) => {
  await page.evaluate(() => (window as unknown as AiSettingsHost).__fieldworkTest.emitMenuAction('ai.settings'));
  const settings = page.getByRole('dialog', { name: 'AI settings' });
  await settings.getByLabel('AI provider', { exact: true }).selectOption('cloud');
  await page.evaluate(() => {
    const host = window as unknown as AiSettingsHost;
    const original = host.__TAURI_INTERNALS__.invoke;
    let held = false;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      const reply = await original(command, args);
      if (command === 'ai_cloud_status' && !held) { held = true; await new Promise<void>(resolve => { host.heldCloudStatus = resolve; }); }
      return reply;
    };
  });
  await settings.getByRole('button', { name: 'Refresh status' }).click();
  await expect.poll(() => page.evaluate(() => !!(window as unknown as AiSettingsHost).heldCloudStatus)).toBe(true);
  await page.evaluate(() => (window as unknown as AiSettingsHost).__fieldworkTest.setAssistantReady());
  await settings.getByLabel('AI base URL').fill('http://localhost:11434/v1');
  await settings.getByLabel('AI chat model').fill('newly-saved-model');
  await settings.getByLabel('Allow sending SQL, chat messages and database catalog metadata to this endpoint').check();
  await settings.getByLabel('Enable this cloud provider').check();
  await settings.getByRole('button', { name: 'Save cloud settings' }).click();
  await expect(settings.getByRole('status')).toHaveText('Settings saved');
  await page.evaluate(() => (window as unknown as AiSettingsHost).heldCloudStatus!());
  await expect(settings.getByLabel('AI chat model')).toHaveValue('newly-saved-model');
  await expect(settings.getByLabel('AI base URL')).toHaveValue('http://localhost:11434/v1');
  await settings.getByLabel('AI provider', { exact: true }).selectOption('local');
  await expect(settings.getByText('Ready for chat and automatic completion', { exact: true })).toBeVisible();
});

test('1Password settings use an empty account string and failed saves retain the entered session key', async ({ page }) => {
  await page.evaluate(() => {
    const host = window as unknown as AiSettingsHost;
    const original = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => { if (command === 'configure_ai_cloud') host.savedCloudArguments = args; return original(command, args); };
    host.__fieldworkTest.emitMenuAction('ai.settings');
  });
  const settings = page.getByRole('dialog', { name: 'AI settings' });
  await settings.getByLabel('AI provider', { exact: true }).selectOption('cloud');
  await settings.getByLabel('AI base URL').fill('https://fixture.example.test/v1');
  await settings.getByLabel('AI chat model').fill('fixture-chat');
  await settings.getByLabel('AI API key').fill('synthetic-session-key');
  await settings.getByLabel('Enable this cloud provider').check();
  await settings.getByRole('button', { name: 'Save cloud settings' }).click();
  await expect(settings.getByRole('alert')).toContainText('Approve sending');
  await expect(settings.getByLabel('AI API key')).toHaveValue('synthetic-session-key');
  await settings.getByLabel('AI key source').selectOption('onepassword');
  await settings.getByLabel('AI secret reference').fill('op://Fixture/AI/key');
  await settings.getByLabel('Allow sending SQL, chat messages and database catalog metadata to this endpoint').check();
  await settings.getByRole('button', { name: 'Save cloud settings' }).click();
  await expect(settings.getByRole('status')).toHaveText('Settings saved');
  expect(await page.evaluate(() => (window as unknown as AiSettingsHost).savedCloudArguments?.config)).toMatchObject({ secretSource: { provider: 'onepassword', reference: 'op://Fixture/AI/key', account: '' } });
});
