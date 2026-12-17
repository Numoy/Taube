import type { Page } from '@playwright/test';
import { editorText, expect, test } from './fixture';

interface Host {
  __taubeTest: {
    holdCredentialLoads(): void;
    releaseCredentialLoads(): void;
    credentialLoads: string[];
    connected: { name: string }[];
    executed: string[];
  };
}

const tab = (page: Page, name: string) =>
  page.getByRole('tab', { name: name + '.sql', exact: true });
const run = (page: Page) => page.getByRole('button', { name: 'Run query', exact: true });
const projects = (page: Page) => page.getByRole('button', { name: 'Projects', exact: true });
const calls = (page: Page) =>
  page.evaluate(() => {
    const { credentialLoads, connected, executed } = (window as unknown as Host).__taubeTest;
    return { credentialLoads, connected: connected.map((item) => item.name), executed };
  });

async function waitForCredentials(page: Page, user = 'postgres') {
  await page.evaluate((user) => {
    const profiles = ['Warm', 'Waiting'].map((name) => ({
      id: name,
      config: {
        name,
        host: 'localhost',
        port: 5432,
        database: 'postgres',
        user: name === 'Waiting' ? user : 'postgres',
        password: '',
        tls: 'prefer',
      },
      sourceId: null,
      sourcePath: null,
      warnings: [],
      requiresPassword: false,
    }));
    const tabs = profiles.map(({ id }, index) => {
      const sql = 'SELECT ' + (index + 1) + ';';
      return {
        id,
        name: id,
        sql,
        savedSql: sql,
        path: null,
        dataSourceId: id,
        databaseSessionId: id,
      };
    });
    localStorage.setItem(
      'test-workspace',
      JSON.stringify({
        version: 1,
        activeProjectId: 'default',
        projects: [
          { id: 'default', name: 'Default', profiles, tabs, activeTabId: 'Warm', history: [] },
        ],
      }),
    );
  }, user);
  await page.reload();
  await expect(projects(page)).toBeEnabled();
  await run(page).click();
  await expect.poll(async () => (await calls(page)).executed).toEqual(['SELECT 1;']);
  await expect(run(page)).toBeEnabled();
  await page.evaluate(() => (window as unknown as Host).__taubeTest.holdCredentialLoads());
  await tab(page, 'Waiting').click();
  await run(page).click();
  await expect(page.getByRole('group', { name: 'Query activity' })).toContainText(
    'Preparing query',
  );
  await expect(run(page)).toBeDisabled();
  await expect.poll(async () => (await calls(page)).credentialLoads).toEqual(['Warm', 'Waiting']);
  await tab(page, 'Warm').click();
}

test('a pending Keychain read only blocks SQL in its own session and Stop prevents a late send', async ({
  page,
}) => {
  await waitForCredentials(page);
  await expect(projects(page)).toBeDisabled();
  await expect(
    page.getByRole('button', { name: 'Choose data source', exact: true }),
  ).toBeDisabled();
  await expect(run(page)).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Run all statements' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Explain current statement' })).toBeEnabled();
  await editorText(page, 'SELECT 3;');
  await page.keyboard.press('Meta+Enter');
  await expect.poll(async () => (await calls(page)).executed).toEqual(['SELECT 1;', 'SELECT 3;']);
  await tab(page, 'Waiting').click();
  await page
    .getByRole('group', { name: 'Query activity' })
    .getByRole('button', { name: 'Cancel' })
    .click();
  await page.evaluate(() => (window as unknown as Host).__taubeTest.releaseCredentialLoads());
  await expect(run(page)).toBeEnabled();
  await expect(projects(page)).toBeEnabled();
  expect(await calls(page)).toEqual({
    credentialLoads: ['Warm', 'Waiting'],
    connected: ['Warm'],
    executed: ['SELECT 1;', 'SELECT 3;'],
  });
});

test('a delayed authentication failure stays in its own tab and only a fresh Run retries', async ({
  page,
}) => {
  await waitForCredentials(page, 'bad');
  const dialog = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await page.evaluate(() => (window as unknown as Host).__taubeTest.releaseCredentialLoads());
  await expect.poll(async () => (await calls(page)).connected).toEqual(['Warm', 'Waiting']);
  await expect(projects(page)).toBeEnabled();
  await expect(dialog).not.toBeVisible();
  await expect(tab(page, 'Warm')).toHaveAttribute('aria-selected', 'true');
  await tab(page, 'Waiting').click();
  await expect(page.getByRole('log', { name: 'Query output log' })).toContainText(
    'SQL was not sent',
  );
  await editorText(page, 'SELECT 4;');
  await run(page).click();
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('User', { exact: true }).fill('postgres');
  await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect.poll(async () => (await calls(page)).executed).toEqual(['SELECT 1;', 'SELECT 4;']);
});

test('Stop while a credential retry refreshes the connection never sends its queued SQL', async ({
  page,
}) => {
  await waitForCredentials(page, 'bad');
  await tab(page, 'Waiting').click();
  await page.evaluate(() => (window as unknown as Host).__taubeTest.releaseCredentialLoads());
  const dialog = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('User', { exact: true }).fill('postgres');
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      finishSchema(): void;
    };
    const original = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'get_schema' && args?.sessionId === 'Waiting') {
        await new Promise<void>((resolve) => {
          host.finishSchema = resolve;
        });
      }
      return original(command, args);
    };
  });
  await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  const activity = page.getByRole('group', { name: 'Query activity' });
  await expect(activity).toContainText('Connecting');
  await activity.getByRole('button', { name: 'Cancel' }).click();
  await page.evaluate(() => (window as unknown as { finishSchema(): void }).finishSchema());
  await expect(run(page)).toBeEnabled();
  expect((await calls(page)).executed).toEqual(['SELECT 1;']);
});
