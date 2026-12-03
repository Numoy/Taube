import type { Page } from '@playwright/test';
import type { UpdateStatus } from '../../src/shared/types';
import { connect, editorText, expect, newProject, test } from './fixture';
import { editGridCell, openEditableGrid } from './gridSupport';

interface UpdateFixture {
  shutdownCalls: unknown[];
  setUpdate(change: Partial<UpdateStatus>): void;
  getUpdateChecks(): number;
  getUpdateDownloads(): number;
  getUpdateInstalls(): number;
  setFailUpdateCheck(value: boolean): void;
  setFailUpdateDownload(value: boolean): void;
  holdUpdateDownload(): void;
  releaseUpdateDownload(): void;
  holdWorkspaceSaves(): void;
  pendingSaves(): number;
  releaseWorkspaceSaves(): void;
  setFailWorkspaceSave(value: boolean): void;
  emitMenuAction(id: string): void;
}

async function enable(page: Page, change: Partial<UpdateStatus> = {}) {
  await page.evaluate((change) => {
    localStorage.setItem('birdsql-auto-updates', 'false');
    (window as unknown as { __fieldworkTest: UpdateFixture }).__fieldworkTest.setUpdate({
      enabled: true,
      ...change,
    });
  }, change);
}

async function show(page: Page) {
  await page.evaluate(() =>
    (window as unknown as { __fieldworkTest: UpdateFixture }).__fieldworkTest.emitMenuAction(
      'help.checkUpdates',
    ),
  );
  return page.getByRole('dialog', { name: 'BirdSQL Updates' });
}

test('manual failures stay distinct from up to date and the startup preference persists', async ({
  page,
}) => {
  await enable(page);
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toBeVisible();
  expect(
    await page.evaluate(() =>
      (window as unknown as { __fieldworkTest: UpdateFixture }).__fieldworkTest.getUpdateChecks(),
    ),
  ).toBe(0);
  await page.evaluate(() =>
    (window as unknown as { __fieldworkTest: UpdateFixture }).__fieldworkTest.setFailUpdateCheck(
      true,
    ),
  );
  const dialog = await show(page);
  await expect(dialog.getByRole('alert')).toContainText('Could not check');
  await expect(dialog).not.toContainText('BirdSQL is up to date.');
  await page.evaluate(() =>
    (window as unknown as { __fieldworkTest: UpdateFixture }).__fieldworkTest.setUpdate({
      phase: 'current',
      error: null,
    }),
  );
  await expect(dialog.getByRole('alert')).not.toBeVisible();
  await page.evaluate(() =>
    (window as unknown as { __fieldworkTest: UpdateFixture }).__fieldworkTest.setFailUpdateCheck(
      false,
    ),
  );
  await dialog.getByRole('button', { name: 'Check for Updates', exact: true }).click();
  await expect(dialog).toContainText('BirdSQL is up to date.');
  await dialog.getByLabel('Check automatically on startup').check();
  await page.reload();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { __fieldworkTest: UpdateFixture }).__fieldworkTest.getUpdateChecks(),
      ),
    )
    .toBe(1);
  expect(
    await page.evaluate(() =>
      (
        window as unknown as { __fieldworkTest: UpdateFixture }
      ).__fieldworkTest.getUpdateDownloads(),
    ),
  ).toBe(0);
  await expect(page.getByRole('dialog', { name: 'BirdSQL Updates' })).not.toBeVisible();
});

test('release notes are plain text and a failed download cannot offer installation', async ({
  page,
}) => {
  await enable(page, {
    availableVersion: '0.1.1',
    notes: '<img src=x onerror=alert(1)>\nSafer updates',
  });
  const dialog = await show(page);
  await expect(dialog.getByLabel('Release notes')).toContainText('<img src=x onerror=alert(1)>');
  await expect(dialog.locator('img')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  expect(
    await page.evaluate(() =>
      (
        window as unknown as { __fieldworkTest: UpdateFixture }
      ).__fieldworkTest.getUpdateDownloads(),
    ),
  ).toBe(0);
  await show(page);
  await page.evaluate(() => {
    const fixture = (window as unknown as { __fieldworkTest: UpdateFixture }).__fieldworkTest;
    fixture.holdUpdateDownload();
    fixture.setFailUpdateDownload(true);
  });
  await dialog.getByRole('button', { name: 'Download Update' }).click();
  await expect(dialog.getByRole('progressbar', { name: 'Download progress' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Restart and Install' })).toHaveCount(0);
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: UpdateFixture }
    ).__fieldworkTest.releaseUpdateDownload(),
  );
  await expect(dialog.getByRole('alert')).toContainText('signature could not be verified');
  await expect(dialog.getByRole('button', { name: 'Restart and Install' })).toHaveCount(0);
  await page.evaluate(() =>
    (window as unknown as { __fieldworkTest: UpdateFixture }).__fieldworkTest.setFailUpdateDownload(
      false,
    ),
  );
  await dialog.getByRole('button', { name: 'Download Update' }).click();
  await expect(dialog.getByRole('button', { name: 'Restart and Install' })).toBeVisible();
  expect(
    await page.evaluate(() =>
      (window as unknown as { __fieldworkTest: UpdateFixture }).__fieldworkTest.getUpdateInstalls(),
    ),
  ).toBe(0);
});

test('installation waits for saved SQL and a failed save leaves the workspace open', async ({
  page,
}) => {
  await editorText(page, "SELECT 'preserve my latest SQL';");
  await enable(page, { phase: 'ready', availableVersion: '0.1.1' });
  await page.getByRole('button', { name: 'BirdSQL update' }).click();
  await page.evaluate(() =>
    (window as unknown as { __fieldworkTest: UpdateFixture }).__fieldworkTest.setFailWorkspaceSave(
      true,
    ),
  );
  await page.getByRole('button', { name: 'Restart and Install' }).click();
  await expect(
    page.getByRole('dialog', { name: 'BirdSQL Updates' }).getByRole('alert'),
  ).toContainText('Installation canceled');
  expect(
    await page.evaluate(() =>
      (window as unknown as { __fieldworkTest: UpdateFixture }).__fieldworkTest.getUpdateInstalls(),
    ),
  ).toBe(0);
  await page.evaluate(() => {
    const fixture = (window as unknown as { __fieldworkTest: UpdateFixture }).__fieldworkTest;
    fixture.setFailWorkspaceSave(false);
    fixture.holdWorkspaceSaves();
  });
  await page.getByRole('button', { name: 'Restart and Install' }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { __fieldworkTest: UpdateFixture }).__fieldworkTest.pendingSaves(),
      ),
    )
    .toBeGreaterThan(0);
  expect(
    await page.evaluate(() =>
      (window as unknown as { __fieldworkTest: UpdateFixture }).__fieldworkTest.getUpdateInstalls(),
    ),
  ).toBe(0);
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: UpdateFixture }
    ).__fieldworkTest.releaseWorkspaceSaves(),
  );
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as unknown as { __fieldworkTest: UpdateFixture }
        ).__fieldworkTest.getUpdateInstalls(),
      ),
    )
    .toBe(1);
  expect(
    await page.evaluate(
      () => JSON.parse(localStorage.getItem('test-workspace') ?? '{}').projects[0].tabs[0].sql,
    ),
  ).toBe("SELECT 'preserve my latest SQL';");
});

test('a second project with an uncommitted transaction blocks installation in every window', async ({
  page,
  context,
}) => {
  await newProject(page, 'Update safety');
  const second = await context.newPage();
  await second.goto('/?project=default');
  await openEditableGrid(second);
  await editGridCell(second, 0, 1, 'display_name', 'Protected change');
  await second.getByRole('button', { name: 'Submit changes', exact: true }).click();
  await expect(second.getByText('Uncommitted transaction', { exact: true })).toBeVisible();
  await enable(page, { phase: 'ready', availableVersion: '0.1.1' });
  await page.getByRole('button', { name: 'BirdSQL update' }).click();
  await page.getByRole('button', { name: 'Restart and Install' }).click();
  await expect(
    page.getByRole('dialog', { name: 'BirdSQL Updates' }).getByRole('alert'),
  ).toContainText('Installation canceled');
  expect(
    await page.evaluate(() =>
      (window as unknown as { __fieldworkTest: UpdateFixture }).__fieldworkTest.getUpdateInstalls(),
    ),
  ).toBe(0);
  await expect(second.getByText('Uncommitted transaction', { exact: true })).toBeVisible();
  await second
    .getByRole('dialog', { name: 'BirdSQL Updates' })
    .getByRole('button', { name: 'Close', exact: true })
    .click();
  await second.getByRole('button', { name: 'Rollback transaction', exact: true }).click();
  await expect(second.getByText('Uncommitted transaction', { exact: true })).not.toBeVisible();
  await page.getByRole('button', { name: 'Restart and Install' }).click();
  await expect(second.locator('.workspace-body')).toHaveAttribute('inert', '');
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as unknown as { __fieldworkTest: UpdateFixture }
        ).__fieldworkTest.getUpdateInstalls(),
      ),
    )
    .toBe(1);
  expect(
    await second.evaluate(
      () => (window as unknown as { __fieldworkTest: UpdateFixture }).__fieldworkTest.shutdownCalls,
    ),
  ).toEqual([
    { command: 'quit_ready', args: { saved: false, requestId: 2 } },
    { command: 'quit_ready', args: { saved: true, requestId: 4 } },
  ]);
});

test('an active query must finish or be canceled before an update can restart', async ({
  page,
}) => {
  await connect(page);
  await editorText(page, 'SELECT pg_sleep(60);');
  await page.getByRole('button', { name: 'Run query', exact: true }).click();
  await expect(page.getByText('Running your query…', { exact: true })).toBeVisible();
  await enable(page, { phase: 'ready', availableVersion: '0.1.1' });
  await page.getByRole('button', { name: 'BirdSQL update' }).click();
  await page.getByRole('button', { name: 'Restart and Install' }).click();
  const dialog = page.getByRole('dialog', { name: 'BirdSQL Updates' });
  await expect(dialog.getByRole('alert')).toContainText('Installation canceled');
  expect(
    await page.evaluate(() =>
      (window as unknown as { __fieldworkTest: UpdateFixture }).__fieldworkTest.getUpdateInstalls(),
    ),
  ).toBe(0);
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByText('Running your query…', { exact: true })).not.toBeVisible();
  await page.getByRole('button', { name: 'BirdSQL update' }).click();
  await dialog.getByRole('button', { name: 'Restart and Install' }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as unknown as { __fieldworkTest: UpdateFixture }
        ).__fieldworkTest.getUpdateInstalls(),
      ),
    )
    .toBe(1);
});

test('update title and install controls remain visible with long notes and errors in both themes', async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 650 });
  await enable(page, {
    phase: 'ready',
    availableVersion: '0.1.5',
    notes: Array.from(
      { length: 40 },
      (_, index) => `Improvement ${index + 1}: clearer query and connection controls.`,
    ).join('\n'),
  });
  for (const theme of ['dark', 'light']) {
    if (theme === 'light')
      await page.getByRole('button', { name: 'Switch to light theme', exact: true }).click();
    await page.getByRole('button', { name: 'BirdSQL update' }).click();
    const dialog = page.getByRole('dialog', { name: 'BirdSQL Updates' });
    await page.evaluate(() =>
      (window as unknown as { __fieldworkTest: UpdateFixture }).__fieldworkTest.setUpdate({
        error:
          'Installation canceled. Finish open operations and transactions before trying again. '.repeat(
            8,
          ),
      }),
    );
    expect((await dialog.boundingBox())!.width).toBeGreaterThanOrEqual(500);
    await expect(dialog.getByRole('alert')).toContainText('Installation canceled.');
    const title = await dialog.getByRole('heading').boundingBox();
    const action = await dialog
      .getByRole('button', { name: 'Restart and Install', exact: true })
      .boundingBox();
    expect(title!.y).toBeGreaterThanOrEqual(24);
    expect(action!.y + action!.height).toBeLessThanOrEqual(626);
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  }
  expect(
    await page.evaluate(() =>
      (window as unknown as { __fieldworkTest: UpdateFixture }).__fieldworkTest.getUpdateInstalls(),
    ),
  ).toBe(0);
});
