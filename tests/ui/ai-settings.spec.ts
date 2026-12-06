import type { Locator } from '@playwright/test';
import type { AiCloudStatus } from '../../src/shared/ai';
import { editorText, expect, test } from './fixture';

const providerTab = (
  settings: Locator,
  name: 'Local' | 'Claude Code' | 'OpenAI Codex' | 'Antigravity' | 'Cloud API',
) => settings.getByRole('tab', { name: new RegExp(name) });

interface AiSettingsHost {
  __TAURI_INTERNALS__: {
    invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
  };
  __fieldworkTest: {
    emitMenuAction(action: string): void;
    setAssistantReady(): void;
    setAiCloudStatus(value: AiCloudStatus): void;
  };
  heldCloudStatus?: () => void;
  aiStatusCalls?: string[];
  savedCloudArguments?: Record<string, unknown>;
  unavailableAiStatus?: boolean;
}
const fixtureCloud: AiCloudStatus = {
  config: {
    enabled: true,
    approvedForSqlSchema: true,
    baseUrl: 'https://fixture.example.test/v1',
    model: 'fixture-chat',
    inlineModel: 'fixture-complete',
    secretSource: { provider: 'environment', variable: 'FIXTURE_AI_KEY' },
  },
  sessionKeyPresent: false,
  revision: 1,
};

test('unavailable AI status stays recoverable without an unhandled error', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.evaluate(() => {
    const host = window as unknown as AiSettingsHost;
    const original = host.__TAURI_INTERNALS__.invoke;
    host.unavailableAiStatus = true;
    host.__TAURI_INTERNALS__.invoke = async (command, args) =>
      host.unavailableAiStatus && ['assistant_status', 'ai_cloud_status'].includes(command)
        ? undefined
        : original(command, args);
    host.__fieldworkTest.emitMenuAction('ai.settings');
  });
  const settings = page.getByRole('dialog', { name: 'AI settings' });
  await settings.getByRole('button', { name: 'Refresh status' }).click();
  await expect(settings.getByRole('alert')).toContainText('Local AI status is unavailable');
  await expect(settings.getByRole('alert')).toContainText('Cloud AI status is unavailable');
  await page.evaluate(() => {
    const host = window as unknown as AiSettingsHost;
    host.unavailableAiStatus = false;
    host.__fieldworkTest.setAssistantReady();
  });
  await settings.getByRole('button', { name: 'Refresh status' }).click();
  await expect(settings.getByRole('alert')).toHaveCount(0);
  await expect(
    settings.getByText('Ready for chat and automatic completion', { exact: true }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test('AI settings explain database validation limits without changing automatic suggestions or provider consent', async ({
  page,
}) => {
  await page.evaluate(() =>
    (window as unknown as AiSettingsHost).__fieldworkTest.emitMenuAction('ai.settings'),
  );
  const settings = page.getByRole('dialog', { name: 'AI settings' });
  await expect(settings.getByLabel('Suggest SQL automatically while typing')).toBeChecked();
  await settings.getByText('How suggestions are checked', { exact: true }).click();
  await expect(
    settings.getByText('Inline suggestions use cached schema', { exact: false }),
  ).toBeVisible();
  await expect(settings).toContainText(
    'These checks do not verify joins, comparisons or whether the SQL answers your question.',
  );
  await expect(settings).toContainText(
    'Applying a suggestion edits the SQL; only Run executes it.',
  );
  await providerTab(settings, 'Cloud API').click();
  await expect(settings.getByLabel('Suggest SQL automatically while typing')).toBeChecked();
  const consent = settings.getByLabel(
    'Allow sending SQL, chat messages and database catalog metadata to this endpoint',
  );
  await expect(consent).not.toBeChecked();
  await expect(consent).toHaveAccessibleDescription(
    /table structures \(DDL, keys, comments, enums\).*Excludes row values and database credentials/,
  );
  await expect(settings.getByLabel('Enable this cloud provider')).not.toBeChecked();
  await expect(
    settings.getByText('Inline suggestions use cached schema', { exact: false }),
  ).toBeVisible();
});

test('local defaults and model choice survive cloud configuration without status work while typing', async ({
  page,
}) => {
  await page.evaluate(() =>
    (window as unknown as AiSettingsHost).__fieldworkTest.emitMenuAction('ai.settings'),
  );
  const settings = page.getByRole('dialog', { name: 'AI settings' });
  await expect(providerTab(settings, 'Local')).toHaveAttribute('aria-selected', 'true');
  await settings.getByLabel('AI local model', { exact: true }).selectOption('qwen-coder-7b');
  await providerTab(settings, 'Cloud API').click();
  await settings.getByLabel('AI base URL').fill('https://fixture.example.test/v1');
  await settings.getByLabel('AI chat model').fill('fixture-chat');
  await settings.getByLabel('AI key source').selectOption('environment');
  await settings.getByLabel('AI secret reference').fill('FIXTURE_AI_KEY');
  await settings
    .getByLabel('Allow sending SQL, chat messages and database catalog metadata to this endpoint')
    .check();
  await settings.getByLabel('Enable this cloud provider').check();
  await settings.getByRole('button', { name: 'Save cloud settings' }).click();
  await expect(settings.getByRole('status')).toHaveText('Settings saved');
  await providerTab(settings, 'Local').click();
  await providerTab(settings, 'Local').focus();
  await page.keyboard.press('ArrowRight');
  await expect(providerTab(settings, 'Claude Code')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('End');
  await expect(providerTab(settings, 'Cloud API')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowLeft');
  await expect(providerTab(settings, 'Antigravity')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Home');
  await expect(providerTab(settings, 'Local')).toHaveAttribute('aria-selected', 'true');
  await expect(settings.getByLabel('AI local model', { exact: true })).toHaveValue('qwen-coder-7b');
  await settings.getByRole('button', { name: 'Done', exact: true }).click();
  await page.evaluate(() => {
    const host = window as unknown as AiSettingsHost;
    host.aiStatusCalls = [];
    const original = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (['assistant_status', 'ai_cloud_status'].includes(command))
        host.aiStatusCalls!.push(command);
      return original(command, args);
    };
  });
  await page.clock.install();
  await page.clock.runFor(2000);
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('focus'));
  });
  await expect
    .poll(() => page.evaluate(() => (window as unknown as AiSettingsHost).aiStatusCalls))
    .toEqual(['assistant_status', 'ai_cloud_status']);
  await page.evaluate(() => {
    const host = window as unknown as AiSettingsHost;
    host.__fieldworkTest.setAssistantReady();
    host.aiStatusCalls = [];
  });
  await editorText(page, 'SELECT 1');
  await page.clock.resume();
  await page.keyboard.type(' AS one ', { delay: 60 });
  await page.clock.install();
  await page.clock.runFor(650);
  expect(await page.evaluate(() => (window as unknown as AiSettingsHost).aiStatusCalls)).toEqual(
    [],
  );
  expect(await page.evaluate(() => localStorage.getItem('birdsql-ai-provider'))).toBe('local');
  expect(await page.evaluate(() => localStorage.getItem('birdsql-local-model'))).toBe(
    'qwen-coder-7b',
  );
});

test('fresh cloud status hydrates untouched settings while preserving unsaved edits', async ({
  page,
}) => {
  await page.evaluate(() =>
    (window as unknown as AiSettingsHost).__fieldworkTest.emitMenuAction('ai.settings'),
  );
  const settings = page.getByRole('dialog', { name: 'AI settings' });
  await providerTab(settings, 'Cloud API').click();
  await page.evaluate(
    (value) => (window as unknown as AiSettingsHost).__fieldworkTest.setAiCloudStatus(value),
    fixtureCloud,
  );
  await settings.getByRole('button', { name: 'Refresh status' }).click();
  await expect(settings.getByLabel('AI base URL')).toHaveValue(fixtureCloud.config.baseUrl);
  await expect(settings.getByLabel('AI secret reference')).toHaveValue('FIXTURE_AI_KEY');
  await settings.getByLabel('AI chat model').fill('my-unsaved-model');
  await page.evaluate(
    (value) =>
      (window as unknown as AiSettingsHost).__fieldworkTest.setAiCloudStatus({
        ...value,
        revision: value.revision + 1,
        config: { ...value.config, model: 'new-external-model' },
      }),
    fixtureCloud,
  );
  await settings.getByRole('button', { name: 'Refresh status' }).click();
  await expect(settings.getByLabel('AI chat model')).toHaveValue('my-unsaved-model');
  await expect(settings.getByRole('button', { name: 'Save cloud settings' })).toBeDisabled();
});

test('a stale settings dialog can reload and keep consent revoked in another window', async ({
  page,
}) => {
  await page.evaluate((value) => {
    const fixture = (window as unknown as AiSettingsHost).__fieldworkTest;
    fixture.setAiCloudStatus(value);
    fixture.emitMenuAction('ai.settings');
  }, fixtureCloud);
  const settings = page.getByRole('dialog', { name: 'AI settings' });
  await settings.getByRole('button', { name: 'Refresh status' }).click();
  await providerTab(settings, 'Cloud API').click();
  const model = settings.getByLabel('AI chat model');
  const save = settings.getByRole('button', { name: 'Save cloud settings' });
  await expect(model).toHaveValue('fixture-chat');
  await model.fill('unsaved-model');
  await page.evaluate(
    (value) =>
      (window as unknown as AiSettingsHost).__fieldworkTest.setAiCloudStatus({
        ...value,
        revision: value.revision + 1,
        config: { ...value.config, enabled: false, approvedForSqlSchema: false },
      }),
    fixtureCloud,
  );
  await save.click();
  await expect(settings.getByRole('alert')).toContainText('changed in another window');
  await expect(model).toHaveValue('unsaved-model');
  await expect(save).toBeDisabled();
  await settings.getByRole('button', { name: 'Discard draft and reload settings' }).click();
  await expect(model).toHaveValue('fixture-chat');
  await expect(settings.getByLabel('Enable this cloud provider')).not.toBeChecked();
  await expect(
    settings.getByLabel(
      'Allow sending SQL, chat messages and database catalog metadata to this endpoint',
    ),
  ).not.toBeChecked();
  await model.fill('reviewed-model');
  await save.click();
  await expect(settings.getByRole('status')).toHaveText('Settings saved');
  const status = await page.evaluate(
    async () =>
      (window as unknown as AiSettingsHost).__TAURI_INTERNALS__.invoke(
        'ai_cloud_status',
      ) as Promise<AiCloudStatus>,
  );
  expect(status.config).toMatchObject({
    model: 'reviewed-model',
    enabled: false,
    approvedForSqlSchema: false,
  });
});

test('a late refresh cannot overwrite saved cloud settings or newer local model events', async ({
  page,
}) => {
  await page.evaluate(() =>
    (window as unknown as AiSettingsHost).__fieldworkTest.emitMenuAction('ai.settings'),
  );
  const settings = page.getByRole('dialog', { name: 'AI settings' });
  await providerTab(settings, 'Cloud API').click();
  await page.evaluate(() => {
    const host = window as unknown as AiSettingsHost;
    const original = host.__TAURI_INTERNALS__.invoke;
    let held = false;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      const reply = await original(command, args);
      if (command === 'ai_cloud_status' && !held) {
        held = true;
        await new Promise<void>((resolve) => {
          host.heldCloudStatus = resolve;
        });
      }
      return reply;
    };
  });
  await settings.getByRole('button', { name: 'Refresh status' }).click();
  await expect
    .poll(() => page.evaluate(() => !!(window as unknown as AiSettingsHost).heldCloudStatus))
    .toBe(true);
  await page.evaluate(() =>
    (window as unknown as AiSettingsHost).__fieldworkTest.setAssistantReady(),
  );
  await settings.getByLabel('AI base URL').fill('http://localhost:11434/v1');
  await settings.getByLabel('AI chat model').fill('newly-saved-model');
  await settings
    .getByLabel('Allow sending SQL, chat messages and database catalog metadata to this endpoint')
    .check();
  await settings.getByLabel('Enable this cloud provider').check();
  await settings.getByRole('button', { name: 'Save cloud settings' }).click();
  await expect(settings.getByRole('status')).toHaveText('Settings saved');
  await page.evaluate(() => (window as unknown as AiSettingsHost).heldCloudStatus!());
  await expect(settings.getByLabel('AI chat model')).toHaveValue('newly-saved-model');
  await expect(settings.getByLabel('AI base URL')).toHaveValue('http://localhost:11434/v1');
  await providerTab(settings, 'Local').click();
  await expect(
    settings.getByText('Ready for chat and automatic completion', { exact: true }),
  ).toBeVisible();
});

test('1Password settings use an empty account string and failed saves retain the entered session key', async ({
  page,
}) => {
  await page.evaluate(() => {
    const host = window as unknown as AiSettingsHost;
    const original = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'configure_ai_cloud') host.savedCloudArguments = args;
      return original(command, args);
    };
    host.__fieldworkTest.emitMenuAction('ai.settings');
  });
  const settings = page.getByRole('dialog', { name: 'AI settings' });
  await providerTab(settings, 'Cloud API').click();
  await settings.getByLabel('AI base URL').fill('https://fixture.example.test/v1');
  await settings.getByLabel('AI chat model').fill('fixture-chat');
  await settings.getByLabel('AI API key').fill('synthetic-session-key');
  await settings.getByLabel('Enable this cloud provider').check();
  await settings.getByRole('button', { name: 'Save cloud settings' }).click();
  await expect(settings.getByRole('alert')).toContainText('Approve sending');
  await expect(settings.getByLabel('AI API key')).toHaveValue('synthetic-session-key');
  await settings.getByLabel('AI key source').selectOption('onepassword');
  await settings.getByLabel('AI secret reference').fill('op://Fixture/AI/key');
  await settings
    .getByLabel('Allow sending SQL, chat messages and database catalog metadata to this endpoint')
    .check();
  await settings.getByRole('button', { name: 'Save cloud settings' }).click();
  await expect(settings.getByRole('status')).toHaveText('Settings saved');
  expect(
    await page.evaluate(() => (window as unknown as AiSettingsHost).savedCloudArguments?.config),
  ).toMatchObject({
    secretSource: { provider: 'onepassword', reference: 'op://Fixture/AI/key', account: '' },
  });
});

for (const source of [
  { provider: 'environment', variable: 'FIXTURE_AI_KEY' },
  { provider: 'onepassword', reference: 'op://Fixture/AI/key', account: 'fixture-account' },
] as const) {
  test(`changing the cloud endpoint requires reselecting the ${source.provider} credential`, async ({
    page,
  }) => {
    await page.evaluate(
      (value) => {
        const fixture = (window as unknown as AiSettingsHost).__fieldworkTest;
        fixture.setAiCloudStatus(value);
        fixture.emitMenuAction('ai.settings');
      },
      { ...fixtureCloud, config: { ...fixtureCloud.config, secretSource: source } },
    );
    const settings = page.getByRole('dialog', { name: 'AI settings' });
    await settings.getByRole('button', { name: 'Refresh status' }).click();
    await providerTab(settings, 'Cloud API').click();
    const auth = settings.getByLabel('AI key source');
    const reference = settings.getByLabel('AI secret reference');
    const consent = settings.getByLabel(
      'Allow sending SQL, chat messages and database catalog metadata to this endpoint',
    );
    const save = settings.getByRole('button', { name: 'Save cloud settings' });
    const savedConfig = () =>
      page.evaluate(async () => {
        const status = (await (window as unknown as AiSettingsHost).__TAURI_INTERNALS__.invoke(
          'ai_cloud_status',
        )) as AiCloudStatus;
        return status.config;
      });
    await expect(auth).toHaveValue(source.provider);
    await settings.getByLabel('AI chat model').fill('another-model');
    await save.click();
    await expect.poll(savedConfig).toMatchObject({ model: 'another-model', secretSource: source });
    const newUrl = 'https://other.example.test/v1';
    await settings.getByLabel('AI base URL').fill(newUrl);
    await expect(auth).toHaveValue('session');
    await expect(consent).not.toBeChecked();
    await consent.check();
    await save.click();
    await expect.poll(savedConfig).toMatchObject({ baseUrl: newUrl, secretSource: null });
    await auth.selectOption(source.provider);
    await expect(reference).toHaveValue('');
    await reference.fill(source.provider === 'environment' ? source.variable : source.reference);
    if (source.provider === 'onepassword') {
      const account = settings.getByLabel('AI 1Password account');
      await expect(account).toHaveValue('');
      await account.fill(source.account);
    }
    await save.click();
    await expect.poll(savedConfig).toMatchObject({ baseUrl: newUrl, secretSource: source });
  });
}

test('a session API key survives an unrelated save and can be removed from the same endpoint', async ({
  page,
}) => {
  await page.evaluate(
    (value) => {
      const fixture = (window as unknown as AiSettingsHost).__fieldworkTest;
      fixture.setAiCloudStatus(value);
      fixture.emitMenuAction('ai.settings');
    },
    {
      config: { ...fixtureCloud.config, secretSource: null },
      sessionKeyPresent: true,
      revision: 1,
    },
  );
  const settings = page.getByRole('dialog', { name: 'AI settings' });
  await settings.getByRole('button', { name: 'Refresh status' }).click();
  await providerTab(settings, 'Cloud API').click();
  const key = settings.getByLabel('AI API key');
  const save = settings.getByRole('button', { name: 'Save cloud settings' });
  await expect(key).toHaveAttribute('placeholder', 'Key is set for this session');
  await settings.getByLabel('AI chat model').fill('another-model');
  await save.click();
  await expect(settings.getByRole('status')).toHaveText('Settings saved');
  await expect(key).toHaveAttribute('placeholder', 'Key is set for this session');
  await settings.getByRole('button', { name: 'Clear session key' }).click();
  await save.click();
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const status = (await (window as unknown as AiSettingsHost).__TAURI_INTERNALS__.invoke(
          'ai_cloud_status',
        )) as AiCloudStatus;
        return status.sessionKeyPresent;
      }),
    )
    .toBe(false);
  await expect(key).toHaveValue('');
});

test('cloud endpoint presets, completion model edits, and automatic suggestion toggle update draft state', async ({
  page,
}) => {
  await page.evaluate(() => {
    (window as unknown as AiSettingsHost).__fieldworkTest.emitMenuAction('ai.settings');
  });
  const settings = page.getByRole('dialog', { name: 'AI settings' });
  await providerTab(settings, 'Cloud API').click();
  await settings.getByRole('button', { name: 'OpenAI', exact: true }).click();
  await expect(settings.getByLabel('AI base URL')).toHaveValue('https://api.openai.com/v1');
  await expect(settings.getByLabel('AI chat model')).toHaveValue('gpt-4.1');
  await settings.getByLabel('AI completion model').fill('gpt-4.1-mini');
  await expect(settings.getByLabel('AI completion model')).toHaveValue('gpt-4.1-mini');
  const toggle = settings.getByRole('checkbox', {
    name: 'Suggest SQL automatically while typing',
  });
  const before = await toggle.isChecked();
  await toggle.click();
  expect(await toggle.isChecked()).toBe(!before);
});
