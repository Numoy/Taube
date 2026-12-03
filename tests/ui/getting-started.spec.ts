import type { Page } from '@playwright/test';
import { editorText, expect, test } from './fixture';

const guide = (page: Page) =>
  page.getByRole('dialog', { name: 'Get started with BirdSQL', exact: true });

async function freshPreferences(page: Page) {
  await page.evaluate(() => {
    for (const key of Object.keys(localStorage))
      if (key.startsWith('birdsql-') || key.startsWith('fieldwork-')) localStorage.removeItem(key);
    localStorage.setItem('test-enable-getting-started', 'true');
  });
  await page.reload();
}

async function openGuide(page: Page) {
  await page.getByRole('menuitem', { name: 'Help', exact: true }).click();
  await page.getByRole('menuitem', { name: /^Get(?:ting)? Started$/ }).click();
  await expect(guide(page)).toBeVisible();
}

async function expectNoAutomaticWork(page: Page) {
  expect(
    await page.evaluate(() => {
      const fixture = (
        window as unknown as {
          __fieldworkTest: {
            connected: unknown[];
            executed: unknown[];
            aiChatRequests: unknown[];
            getAssistantDownloads(): number;
          };
        }
      ).__fieldworkTest;
      return {
        connections: fixture.connected.length,
        queries: fixture.executed.length,
        chats: fixture.aiChatRequests.length,
        downloads: fixture.getAssistantDownloads(),
      };
    }),
  ).toEqual({ connections: 0, queries: 0, chats: 0, downloads: 0 });
}

test('a pristine first run offers setup once without connecting or downloading a model', async ({
  page,
}) => {
  await freshPreferences(page);
  await expect(guide(page)).toBeVisible();
  await expect(
    guide(page).getByRole('button', { name: 'Add PostgreSQL connection', exact: true }),
  ).toBeVisible();
  await expect(guide(page)).toContainText(
    'Saved database and SSH passwords stay in macOS Keychain',
  );
  await expect(guide(page)).toContainText('Cloud use requires your setup and approval');
  await expectNoAutomaticWork(page);
  await page.keyboard.press('Escape');
  await expect(guide(page)).toHaveCount(0);
  await expect(page.locator('.workspace-body')).not.toHaveAttribute('inert', '');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Projects', exact: true })).toBeEnabled();
  await expect(guide(page)).toHaveCount(0);
  await expectNoAutomaticWork(page);
});

test('an existing SQL draft stays visible when upgrading without prior onboarding preferences', async ({
  page,
}) => {
  await editorText(page, "SELECT 'Keep my draft';");
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('test-workspace')))
    .toContain('Keep my draft');
  await freshPreferences(page);
  await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).toContainText(
    'Keep my draft',
  );
  await expect(guide(page)).toHaveCount(0);
  await expectNoAutomaticWork(page);
});

test('Help reopens the guide and setup actions open the corresponding dialog without execution', async ({
  page,
}) => {
  await openGuide(page);
  await guide(page).getByRole('button', { name: 'Add PostgreSQL connection', exact: true }).click();
  await expect(guide(page)).toHaveCount(0);
  const sources = page.getByRole('dialog', { name: 'Data Sources', exact: true });
  await expect(sources).toBeVisible();
  await expect(sources.getByLabel('Connection name', { exact: true })).toHaveValue('');
  await page.keyboard.press('Escape');
  await expect(sources).toHaveCount(0);
  await openGuide(page);
  await guide(page).getByRole('button', { name: 'Import from DataGrip', exact: true }).click();
  await expect(sources).toBeVisible();
  await expect(
    sources.getByRole('heading', { name: 'Reuse your DataGrip connections', exact: true }),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sources).toHaveCount(0);
  await openGuide(page);
  await guide(page).getByRole('button', { name: 'Open AI settings', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'AI settings', exact: true })).toBeVisible();
  await expectNoAutomaticWork(page);
});

for (const theme of ['dark', 'light'] as const)
  test(`getting started keeps its controls visible and keyboard focus contained in ${theme} at the minimum window size`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 900, height: 650 });
    if (theme === 'light')
      await page.getByRole('button', { name: 'Switch to light theme', exact: true }).click();
    await openGuide(page);
    const close = guide(page).getByRole('button', { name: 'Close getting started', exact: true });
    const continueButton = guide(page).getByRole('button', {
      name: 'Continue to workspace',
      exact: true,
    });
    await expect(close).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(continueButton).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(close).toBeFocused();
    const rect = await guide(page).boundingBox();
    expect(rect!.y).toBeGreaterThanOrEqual(0);
    expect(rect!.y + rect!.height).toBeLessThanOrEqual(650);
    await expect(continueButton).toBeInViewport();
    await expect(
      guide(page).getByRole('button', { name: 'Add PostgreSQL connection', exact: true }),
    ).toBeInViewport();
    await guide(page)
      .getByRole('button', { name: 'Open AI settings', exact: true })
      .scrollIntoViewIfNeeded();
    await expect(
      guide(page).getByRole('button', { name: 'Open AI settings', exact: true }),
    ).toBeInViewport();
    await expectNoAutomaticWork(page);
  });
