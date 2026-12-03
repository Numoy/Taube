import { connect, editorText, expect, test } from './fixture';
import type { QueryAssistantRequest } from '../../src/shared/types';

interface AssistantFixture {
  assistantRequests: { modelId: string; request: QueryAssistantRequest }[];
  executed: string[];
  getAssistantDownloads(): number;
  getAssistantCancels(): number;
  setAssistantReady(): void;
  holdAssistant(): void;
  releaseAssistant(sql?: string): void;
  setLateAssistantCancel(value: boolean): void;
  setFailAssistantDownload(value: boolean): void;
  getDestroyed(): number;
  emitMenuAction(id: string): void;
  setAssistantValidationError(error: { message: string; code: string } | null): void;
  setAssistantTableCount(count: number): void;
  setFailCredentials(value: boolean): void;
  connected: { name: string; searchPath?: string }[];
}

test('model downloads are explicit, cancelable and must verify before generation', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Build query with local AI' }).click();
  const dialog = page.getByRole('dialog', { name: 'Build Query with Local AI' });
  await dialog.getByLabel('Query request').fill('Select the current PostgreSQL version.');
  await expect(dialog.getByRole('button', { name: 'Generate SQL', exact: true })).toBeDisabled();
  expect(
    await page.evaluate(() =>
      (
        window as unknown as { __fieldworkTest: AssistantFixture }
      ).__fieldworkTest.getAssistantDownloads(),
    ),
  ).toBe(0);
  await page.evaluate(() =>
    (window as unknown as { __fieldworkTest: AssistantFixture }).__fieldworkTest.holdAssistant(),
  );
  await dialog.getByRole('button', { name: 'Download Model' }).click();
  await expect(dialog.getByRole('progressbar', { name: 'Model download progress' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeEnabled();
  await expect(dialog.getByRole('button', { name: 'Generate SQL', exact: true })).toBeDisabled();
  await page.evaluate(() => {
    const fixture = (window as unknown as { __fieldworkTest: AssistantFixture }).__fieldworkTest;
    fixture.releaseAssistant();
    fixture.setFailAssistantDownload(true);
  });
  await dialog.getByRole('button', { name: 'Download Model' }).click();
  await expect(dialog.getByRole('alert')).toContainText('checksum verification');
  await expect(dialog.getByRole('button', { name: 'Generate SQL', exact: true })).toBeDisabled();
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: AssistantFixture }
    ).__fieldworkTest.setFailAssistantDownload(false),
  );
  await dialog.getByRole('button', { name: 'Download Model' }).click();
  await expect(dialog).toContainText('Available offline');
  await expect(dialog.getByRole('button', { name: 'Generate SQL', exact: true })).toBeEnabled();
});

test('schema-aware suggestions preview without execution and open in a separate source-bound console', async ({
  page,
}) => {
  await connect(page);
  await editorText(page, "SELECT 'keep this draft';");
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: AssistantFixture }
    ).__fieldworkTest.setAssistantReady(),
  );
  await page.getByRole('button', { name: 'Build query with local AI' }).click();
  const dialog = page.getByRole('dialog', { name: 'Build Query with Local AI' });
  await dialog.getByLabel('Query request').fill('List customer names.');
  await dialog.getByRole('button', { name: 'Generate SQL', exact: true }).click();
  await expect(dialog.getByLabel('Generated SQL')).toHaveValue(
    'SELECT display_name FROM public.customers;',
  );
  await expect(dialog.getByRole('status')).toContainText(
    'Syntax and references checked by PostgreSQL. Query logic is not verified.',
  );
  const request = await page.evaluate(
    () =>
      (window as unknown as { __fieldworkTest: AssistantFixture }).__fieldworkTest
        .assistantRequests[0],
  );
  expect(request.request.automatic).toBe(true);
  expect(request.request.tables).toEqual([]);
  expect(request.request.currentSql).toBeNull();
  expect(request.request.connectionId).toBe('1');
  expect(request.request.searchPath).toEqual(['public']);
  expect(JSON.stringify(request.request)).not.toContain('ada@example.test');
  expect(Object.keys(request.request).sort()).toEqual([
    'automatic',
    'connectionId',
    'currentSql',
    'foreignKeys',
    'prompt',
    'searchPath',
    'tables',
  ]);
  expect(
    await page.evaluate(
      () => (window as unknown as { __fieldworkTest: AssistantFixture }).__fieldworkTest.executed,
    ),
  ).toEqual([]);
  await dialog.getByRole('button', { name: 'Open in New Console' }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.locator('.query-tab')).toHaveCount(2);
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toHaveText(
    'SELECT display_name FROM public.customers;',
  );
  await expect(page.getByRole('button', { name: 'Choose data source' })).toContainText(
    'Verification workspace',
  );
  await page.getByRole('tab', { name: 'Query 1.sql', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toHaveText(
    "SELECT 'keep this draft';",
  );
  expect(
    await page.evaluate(
      () => (window as unknown as { __fieldworkTest: AssistantFixture }).__fieldworkTest.executed,
    ),
  ).toEqual([]);
});

test('a model clarification preserves the request and cannot be accepted as SQL', async ({
  page,
}) => {
  await connect(page);
  await page.evaluate(() => {
    const fixture = (window as unknown as { __fieldworkTest: AssistantFixture }).__fieldworkTest;
    fixture.setAssistantReady();
    fixture.setAssistantValidationError({
      code: '',
      message:
        'The model returned an explanation instead of SQL. Please clarify the request, choose the relevant tables, or provide the missing values. Model response:\n-- No users table was provided.',
    });
  });
  await page.getByRole('button', { name: 'Build query with local AI' }).click();
  const dialog = page.getByRole('dialog', { name: 'Build Query with Local AI' });
  await dialog.getByLabel('Query request').fill('Create a user.');
  await dialog.getByRole('button', { name: 'Generate SQL', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('No users table was provided.');
  await expect(dialog.getByRole('alert')).not.toContainText('42601');
  await expect(dialog.getByLabel('Query request')).toHaveValue('Create a user.');
  await expect(dialog.getByLabel('Generated SQL')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Open in New Console' })).toHaveCount(0);
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: AssistantFixture }
    ).__fieldworkTest.setAssistantValidationError(null),
  );
  await dialog.getByLabel('Query request').fill('List customer names.');
  await dialog.getByRole('button', { name: 'Generate SQL', exact: true }).click();
  await expect(dialog.getByLabel('Generated SQL')).toHaveValue(
    'SELECT display_name FROM public.customers;',
  );
  expect(
    await page.evaluate(
      () => (window as unknown as { __fieldworkTest: AssistantFixture }).__fieldworkTest.executed,
    ),
  ).toEqual([]);
});

test('large schemas discover context automatically and allow an explicit manual override', async ({
  page,
}) => {
  await connect(page);
  await page.evaluate(() => {
    const fixture = (window as unknown as { __fieldworkTest: AssistantFixture }).__fieldworkTest;
    fixture.setAssistantReady();
    fixture.setAssistantTableCount(30);
  });
  await page.getByRole('button', { name: 'Refresh schema', exact: true }).click();
  await expect(
    page.getByText('30 tables / 90 columns available for completion', { exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Build query with local AI' }).click();
  const dialog = page.getByRole('dialog', { name: 'Build Query with Local AI' });
  await dialog.getByLabel('Query request').fill('Show customers.');
  await expect(dialog.getByLabel('Find relevant tables automatically')).toBeChecked();
  await expect(dialog.getByLabel('Search table context')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Generate SQL', exact: true }).click();
  await expect(dialog.getByLabel('Generated SQL')).toBeVisible();
  await dialog.getByText('Schema used · 2 tables · 6 columns', { exact: true }).click();
  await expect(dialog.getByText('public.customers', { exact: true })).toBeVisible();
  await expect(
    dialog.getByText('id (integer), display_name (text), email (text)', { exact: false }),
  ).toBeVisible();
  await dialog.getByLabel('Find relevant tables automatically').uncheck();
  await expect(dialog.getByLabel('Generated SQL')).toHaveCount(0);
  await expect(dialog.getByLabel('Search table context')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Generate SQL', exact: true })).toBeDisabled();
  await dialog.getByLabel('Search table context').fill('customers');
  await dialog.getByLabel('public.customers', { exact: false }).check();
  await dialog.getByRole('button', { name: 'Generate SQL', exact: true }).click();
  await expect(dialog.getByLabel('Generated SQL')).toBeVisible();
  const requests = await page.evaluate(
    () =>
      (window as unknown as { __fieldworkTest: AssistantFixture }).__fieldworkTest
        .assistantRequests,
  );
  expect(requests).toHaveLength(2);
  expect(requests[0].request.automatic).toBe(true);
  expect(requests[0].request.tables).toEqual([]);
  expect(requests[1].request.automatic).toBe(false);
  expect(requests[1].request.tables.map((table) => table.name)).toEqual(['customers']);
});

test('a PostgreSQL validation failure blocks accepting a fabricated column and supports retry', async ({
  page,
}) => {
  await connect(page);
  await page.evaluate(() => {
    const fixture = (window as unknown as { __fieldworkTest: AssistantFixture }).__fieldworkTest;
    fixture.setAssistantReady();
    fixture.setAssistantValidationError({
      code: '42703',
      message: 'The generated SQL failed the database check: column "full_name" does not exist.',
    });
  });
  await page.getByRole('button', { name: 'Build query with local AI' }).click();
  const dialog = page.getByRole('dialog', { name: 'Build Query with Local AI' });
  await dialog.getByLabel('Query request').fill('Show customer names.');
  await dialog.getByRole('button', { name: 'Generate SQL', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('42703');
  await expect(dialog.getByRole('alert')).toContainText('full_name');
  await expect(dialog.getByLabel('Generated SQL')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Open in New Console' })).toHaveCount(0);
  expect(
    await page.evaluate(
      () => (window as unknown as { __fieldworkTest: AssistantFixture }).__fieldworkTest.executed,
    ),
  ).toEqual([]);
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: AssistantFixture }
    ).__fieldworkTest.setAssistantValidationError(null),
  );
  await dialog.getByRole('button', { name: 'Generate SQL', exact: true }).click();
  await expect(dialog.getByLabel('Generated SQL')).toBeVisible();
  await expect(dialog.getByRole('status')).toContainText('Query was not executed');
});

test('cached tables require their source connection and general offline SQL is explicitly unverified', async ({
  page,
}) => {
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: AssistantFixture }
    ).__fieldworkTest.setAssistantReady(),
  );
  await page.getByRole('button', { name: 'Build query with local AI' }).click();
  const dialog = page.getByRole('dialog', { name: 'Build Query with Local AI' });
  await dialog.getByLabel('Query request').fill('Select the PostgreSQL version.');
  await dialog.getByRole('button', { name: 'Generate SQL', exact: true }).click();
  await expect(dialog.getByRole('status')).toContainText('Not checked against a database');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await connect(page);
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await page.getByRole('button', { name: 'Build query with local AI' }).click();
  await dialog.getByLabel('Query request').fill('Show customer names.');
  await expect(dialog.getByRole('status')).toContainText('Connect to this data source');
  await expect(
    dialog.getByRole('button', { name: 'Connect data source', exact: true }),
  ).toBeEnabled();
  await dialog.getByRole('button', { name: 'Connect data source', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Generate SQL', exact: true })).toBeEnabled();
  await expect(dialog.getByLabel('Query request')).toHaveValue('Show customer names.');
  const requests = await page.evaluate(
    () =>
      (window as unknown as { __fieldworkTest: AssistantFixture }).__fieldworkTest
        .assistantRequests,
  );
  expect(requests).toHaveLength(1);
  expect(requests[0].request.connectionId).toBeNull();
  expect(
    await page.evaluate(
      () => (window as unknown as { __fieldworkTest: AssistantFixture }).__fieldworkTest.executed,
    ),
  ).toEqual([]);
  await dialog.getByRole('button', { name: 'Generate SQL', exact: true }).click();
  await expect(dialog.getByLabel('Generated SQL')).toBeVisible();
  const connectedRequest = await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: AssistantFixture }
    ).__fieldworkTest.assistantRequests.at(-1)!,
  );
  expect(connectedRequest.request.connectionId).toBe('2');
});

test('connecting inside the assistant retains its prompt and waits for an explicit generation click', async ({
  page,
}) => {
  await connect(page);
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await page.getByRole('button', { name: 'Choose schema', exact: true }).click();
  await page
    .getByRole('menu', { name: 'Schema selector', exact: true })
    .getByRole('menuitemcheckbox', { name: 'public', exact: true })
    .click();
  await page.evaluate(() => {
    const target = window as unknown as {
      __fieldworkTest: AssistantFixture;
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      releaseAssistantConnection?: () => void;
    };
    target.__fieldworkTest.setAssistantReady();
    const original = target.__TAURI_INTERNALS__.invoke;
    target.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'connect_database')
        await new Promise<void>((resolve) => {
          target.releaseAssistantConnection = resolve;
        });
      return original(command, args);
    };
  });
  await page.getByRole('button', { name: 'Build query with local AI' }).click();
  const dialog = page.getByRole('dialog', { name: 'Build Query with Local AI' });
  await dialog.getByLabel('Query request').fill('List customer names.');
  await dialog.getByRole('button', { name: 'Connect data source', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Connecting…', exact: true })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await page.evaluate(() =>
    (window as unknown as { releaseAssistantConnection(): void }).releaseAssistantConnection(),
  );
  await expect(dialog.getByRole('button', { name: 'Generate SQL', exact: true })).toBeEnabled();
  await expect(dialog.getByLabel('Query request')).toHaveValue('List customer names.');
  const state = await page.evaluate(() => {
    const fixture = (window as unknown as { __fieldworkTest: AssistantFixture }).__fieldworkTest;
    return {
      connections: fixture.connected.length,
      requests: fixture.assistantRequests.length,
      executed: fixture.executed,
    };
  });
  expect(state).toEqual({ connections: 2, requests: 0, executed: [] });
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: AssistantFixture }).__fieldworkTest.connected.at(
          -1,
        )?.searchPath,
    ),
  ).toBe('"public"');
  await dialog.getByRole('button', { name: 'Generate SQL', exact: true }).click();
  await expect(dialog.getByLabel('Generated SQL')).toBeVisible();
  const request = await page.evaluate(
    () =>
      (window as unknown as { __fieldworkTest: AssistantFixture }).__fieldworkTest
        .assistantRequests[0].request,
  );
  expect(request.searchPath).toEqual(['public']);
  expect(request.connectionId).toBe('2');
});

test('Keychain failures remain retryable inside the assistant without losing the request', async ({
  page,
}) => {
  await connect(page);
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () => JSON.parse(localStorage.getItem('test-workspace')!).projects[0].tabs[0].dataSourceId,
      ),
    )
    .toBeTruthy();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toBeEnabled();
  await page.evaluate(() => {
    const fixture = (window as unknown as { __fieldworkTest: AssistantFixture }).__fieldworkTest;
    fixture.setAssistantReady();
    fixture.setFailCredentials(true);
  });
  await page.getByRole('button', { name: 'Build query with local AI' }).click();
  const dialog = page.getByRole('dialog', { name: 'Build Query with Local AI' });
  await dialog.getByLabel('Query request').fill('List customer names.');
  await dialog.getByRole('button', { name: 'Connect data source', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('Keychain');
  await expect(dialog.getByLabel('Query request')).toHaveValue('List customer names.');
  await expect(
    dialog.getByRole('button', { name: 'Connect data source', exact: true }),
  ).toBeEnabled();
  await page.evaluate(() =>
    (window as unknown as { __fieldworkTest: AssistantFixture }).__fieldworkTest.setFailCredentials(
      false,
    ),
  );
  await dialog.getByRole('button', { name: 'Connect data source', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Generate SQL', exact: true })).toBeEnabled();
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: AssistantFixture }).__fieldworkTest
          .assistantRequests,
    ),
  ).toEqual([]);
});

test('a schema-read failure retries without reconnecting or discarding the prompt', async ({
  page,
}) => {
  await connect(page);
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await page.evaluate(() => {
    const target = window as unknown as {
      __fieldworkTest: AssistantFixture;
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      allowAssistantSchema?: boolean;
    };
    target.__fieldworkTest.setAssistantReady();
    const original = target.__TAURI_INTERNALS__.invoke;
    target.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'get_schema' && !target.allowAssistantSchema)
        throw { message: 'Owned schema read failed', code: '42501' };
      return original(command, args);
    };
  });
  await page.getByRole('button', { name: 'Build query with local AI' }).click();
  const dialog = page.getByRole('dialog', { name: 'Build Query with Local AI' });
  await dialog.getByLabel('Query request').fill('List customer names.');
  await dialog.getByRole('button', { name: 'Connect data source', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('Owned schema read failed');
  await expect(dialog.getByLabel('Query request')).toHaveValue('List customer names.');
  await page.evaluate(() => {
    (window as unknown as { allowAssistantSchema: boolean }).allowAssistantSchema = true;
  });
  await dialog.getByRole('button', { name: 'Connect data source', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Generate SQL', exact: true })).toBeEnabled();
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: AssistantFixture }).__fieldworkTest.connected
          .length,
    ),
  ).toBe(2);
});

test('a password prompt can connect the captured source without closing the assistant or running SQL', async ({
  page,
}) => {
  await connect(page);
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await page.evaluate(() => {
    const target = window as unknown as {
      __fieldworkTest: AssistantFixture;
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
    };
    target.__fieldworkTest.setAssistantReady();
    const original = target.__TAURI_INTERNALS__.invoke;
    target.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'connect_database' && !(args?.config as { password?: string })?.password)
        throw { message: 'Owned password is required', code: '28P01' };
      return original(command, args);
    };
  });
  await page.getByRole('button', { name: 'Build query with local AI' }).click();
  const dialog = page.getByRole('dialog', { name: 'Build Query with Local AI' });
  await dialog.getByLabel('Query request').fill('List customer names.');
  await dialog.getByRole('button', { name: 'Connect data source', exact: true }).click();
  const credentials = page.getByRole('dialog', {
    name: 'Password for Verification workspace',
    exact: true,
  });
  await expect(credentials).toBeVisible();
  await credentials
    .getByLabel('Database password', { exact: true })
    .fill('owned-assistant-password');
  await credentials.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(credentials).not.toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Generate SQL', exact: true })).toBeEnabled();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await expect(dialog.getByLabel('Query request')).toHaveValue('List customer names.');
  expect(
    await page.evaluate(
      () => (window as unknown as { __fieldworkTest: AssistantFixture }).__fieldworkTest.executed,
    ),
  ).toEqual([]);
});

test('SSH fingerprint approval retains the assistant request and requires generation explicitly afterward', async ({
  page,
}) => {
  await connect(page);
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await page.getByRole('button', { name: 'Data source properties', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await settings.getByRole('button', { name: 'SSH/SSL', exact: true }).click();
  await settings.getByRole('checkbox', { name: 'Use SSH tunnel' }).check();
  await settings.getByLabel('SSH host', { exact: true }).fill('bastion.example.test');
  await settings.getByLabel('SSH username', { exact: true }).fill('tunnel_user');
  await settings
    .getByRole('combobox', { name: 'SSH authentication', exact: true })
    .selectOption('key');
  await settings.getByLabel('Private key file', { exact: true }).fill('/fixture/id_ed25519');
  await settings.getByRole('button', { name: 'Apply', exact: true }).click();
  await settings.getByRole('button', { name: 'Close connection dialog', exact: true }).click();
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: AssistantFixture }
    ).__fieldworkTest.setAssistantReady(),
  );
  await page.getByRole('button', { name: 'Build query with local AI' }).click();
  const dialog = page.getByRole('dialog', { name: 'Build Query with Local AI' });
  await dialog.getByLabel('Query request').fill('List customer names.');
  await dialog.getByRole('button', { name: 'Connect data source', exact: true }).click();
  await expect(settings.getByRole('region', { name: 'SSH host verification' })).toBeVisible();
  await expect(
    settings.getByRole('button', { name: 'Trust fingerprint and connect' }),
  ).toBeDisabled();
  await settings
    .getByRole('checkbox', { name: 'I verified this fingerprint with the server administrator.' })
    .check();
  await settings.getByRole('button', { name: 'Trust fingerprint and connect' }).click();
  await expect(settings).not.toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Generate SQL', exact: true })).toBeEnabled();
  await expect(dialog.getByLabel('Query request')).toHaveValue('List customer names.');
  const state = await page.evaluate(() => {
    const fixture = (window as unknown as { __fieldworkTest: AssistantFixture }).__fieldworkTest;
    return { requests: fixture.assistantRequests.length, executed: fixture.executed };
  });
  expect(state).toEqual({ requests: 0, executed: [] });
});

test('cancellation discards a late model response and a pending assistant blocks quit safely', async ({
  page,
}) => {
  await page.evaluate(() => {
    const fixture = (window as unknown as { __fieldworkTest: AssistantFixture }).__fieldworkTest;
    fixture.setAssistantReady();
    fixture.holdAssistant();
    fixture.setLateAssistantCancel(true);
  });
  await page.getByRole('button', { name: 'Build query with local AI' }).click();
  const dialog = page.getByRole('dialog', { name: 'Build Query with Local AI' });
  await dialog.getByLabel('Query request').fill('Select one.');
  await dialog.getByRole('button', { name: 'Generate SQL', exact: true }).click();
  await expect(dialog.getByText('Generating SQL on this Mac…', { exact: true })).toBeVisible();
  await page.evaluate(() =>
    (window as unknown as { __fieldworkTest: AssistantFixture }).__fieldworkTest.emitMenuAction(
      'file.quit',
    ),
  );
  expect(
    await page.evaluate(() =>
      (window as unknown as { __fieldworkTest: AssistantFixture }).__fieldworkTest.getDestroyed(),
    ),
  ).toBe(0);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Canceling…', exact: true })).toBeDisabled();
  await page.evaluate(() =>
    (window as unknown as { __fieldworkTest: AssistantFixture }).__fieldworkTest.releaseAssistant(
      'DROP TABLE public.customers;',
    ),
  );
  await expect(dialog.getByRole('alert')).toContainText('Generation canceled');
  await expect(dialog.getByLabel('Generated SQL')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Open in New Console' })).toHaveCount(0);
  await expect(page.locator('.query-tab')).toHaveCount(1);
});

test('table and draft context are chosen explicitly and model selection persists', async ({
  page,
}) => {
  await connect(page);
  await editorText(page, 'SELECT id FROM public.orders;');
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: AssistantFixture }
    ).__fieldworkTest.setAssistantReady(),
  );
  await page.getByRole('button', { name: 'Build query with local AI' }).click();
  const dialog = page.getByRole('dialog', { name: 'Build Query with Local AI' });
  await dialog.getByLabel('Local model', { exact: true }).selectOption('qwen-coder-compact');
  await dialog.getByLabel('Find relevant tables automatically').uncheck();
  await dialog.getByLabel('public.customers', { exact: false }).uncheck();
  await dialog.getByLabel('Include the current SQL draft').check();
  await dialog.getByLabel('Query request').fill('Add a total amount filter.');
  await dialog.getByRole('button', { name: 'Generate SQL', exact: true }).click();
  await expect(dialog.getByLabel('Generated SQL')).toBeVisible();
  const request = await page.evaluate(
    () =>
      (window as unknown as { __fieldworkTest: AssistantFixture }).__fieldworkTest
        .assistantRequests[0],
  );
  expect(request.modelId).toBe('qwen-coder-compact');
  expect(request.request.tables.map((table) => table.name)).toEqual(['orders']);
  expect(request.request.currentSql).toBe('SELECT id FROM public.orders;');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Build query with local AI' }).click();
  await expect(dialog.getByLabel('Local model', { exact: true })).toHaveValue('qwen-coder-compact');
});

test('the assistant fits the minimum window and supports Escape with restored editor focus', async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 650 });
  await page.getByRole('textbox', { name: 'SQL editor' }).click();
  await page.evaluate(() =>
    (window as unknown as { __fieldworkTest: AssistantFixture }).__fieldworkTest.emitMenuAction(
      'query.assistant',
    ),
  );
  const dialog = page.getByRole('dialog', { name: 'Build Query with Local AI' });
  await expect(dialog.getByLabel('Query request')).toBeFocused();
  const box = await dialog.boundingBox();
  expect(box!.height).toBeLessThanOrEqual(618);
  expect(box!.x).toBeGreaterThanOrEqual(0);
  await dialog.getByRole('button', { name: 'Close', exact: true }).scrollIntoViewIfNeeded();
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toBeFocused();
});

test('expanded query context stays readable and preview actions remain visible at the minimum window in both themes', async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 650 });
  await connect(page);
  await editorText(page, 'SELECT id FROM public.orders;');
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: AssistantFixture }
    ).__fieldworkTest.setAssistantReady(),
  );
  for (const theme of ['dark', 'light']) {
    if (theme === 'light')
      await page.getByRole('button', { name: 'Switch to light theme', exact: true }).click();
    await page.getByRole('button', { name: 'Build query with local AI' }).click();
    const dialog = page.getByRole('dialog', { name: 'Build Query with Local AI' });
    expect((await dialog.boundingBox())!.width).toBeGreaterThanOrEqual(680);
    await dialog.getByLabel('Find relevant tables automatically').uncheck();
    const rows = dialog.locator('.assistant-tables .checkbox-row');
    const first = await rows.nth(0).boundingBox();
    const second = await rows.nth(1).boundingBox();
    expect(second!.y).toBeGreaterThanOrEqual(first!.y + first!.height);
    await expect(rows.nth(0)).toContainText('public.customers');
    await expect(rows.nth(0)).toContainText('3 columns');
    await dialog.getByLabel('Search table context').fill('missing_table');
    await expect(
      dialog.getByText('No tables match “missing_table”.', { exact: true }),
    ).toBeVisible();
    await expect(dialog.getByText('Table context · 2 selected', { exact: false })).toBeVisible();
    await dialog.getByLabel('Search table context').clear();
    await expect(dialog.getByText('Select up to 24 tables.', { exact: false })).toBeVisible();
    await dialog.getByLabel('Include the current SQL draft').check();
    await dialog.getByText('SQL draft included with this request', { exact: true }).click();
    await dialog.getByLabel('Query request').fill('Show customer names.');
    await dialog.getByRole('button', { name: 'Generate SQL', exact: true }).click();
    await expect(dialog.getByLabel('Generated SQL')).toHaveValue(
      'SELECT display_name FROM public.customers;',
    );
    await expect(dialog.getByLabel('Generated SQL')).toBeFocused();
    const title = await dialog.getByRole('heading').boundingBox();
    const action = await dialog
      .getByRole('button', { name: 'Open in New Console', exact: true })
      .boundingBox();
    expect(title!.y).toBeGreaterThanOrEqual(24);
    expect(action!.y + action!.height).toBeLessThanOrEqual(626);
    expect(action!.y).toBeGreaterThan(title!.y + title!.height);
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  }
  const requests = await page.evaluate(
    () =>
      (window as unknown as { __fieldworkTest: AssistantFixture }).__fieldworkTest
        .assistantRequests,
  );
  expect(requests).toHaveLength(2);
  for (const { request } of requests) {
    expect(request.tables.map((table) => table.name)).toEqual(['customers', 'orders']);
    expect(request.currentSql).toBe('SELECT id FROM public.orders;');
  }
});
