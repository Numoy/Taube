import type { Page } from '@playwright/test';
import type { WorkspaceState } from '../../src/shared/types';
import { connect, editorText, expect, test } from './fixture';
import { cellMenu, editGridCell, gridCell, gridSnapshot, openEditableGrid } from './gridSupport';

async function menuAction(page: Page, id: string) {
  await page.evaluate(
    (command) =>
      (
        window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
      ).__fieldworkTest.emitMenuAction(command),
    id,
  );
}

test('recovery dialog failure keeps saved row drafts available after dismissal', async ({
  page,
}) => {
  await openEditableGrid(page);
  await editGridCell(page, 0, 1, 'display_name', 'Recover this draft');
  const recoveredEdits = () =>
    page.evaluate(
      () =>
        (JSON.parse(localStorage.getItem('test-workspace')!) as WorkspaceState).projects[0].tabs[0]
          .recoveredEdits,
    );
  await expect
    .poll(async () => JSON.stringify(await recoveredEdits()))
    .toContain('Recover this draft');
  const saved = await recoveredEdits();
  expect((await gridSnapshot(page)).submits).toEqual([]);
  await page.reload();
  let rejectedRequests = 0;
  await page.route('**/grid/RecoveryDialog.tsx*', (route) => {
    rejectedRequests++;
    return route.abort();
  });
  const trigger = page.getByRole('button', { name: 'Review Recovered Edits', exact: true });
  const dialog = page.getByRole('alertdialog', { name: 'Dialog error', exact: true });
  for (const dismissal of ['Escape', 'Close']) {
    await trigger.focus();
    await trigger.press('Enter');
    await expect.poll(() => rejectedRequests).toBe(1);
    const close = dialog.getByRole('button', { name: 'Close', exact: true });
    await expect(close).toBeFocused();
    if (dismissal === 'Escape') await page.keyboard.press('Escape');
    else await close.click();
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    expect(await recoveredEdits()).toEqual(saved);
  }
  await menuAction(page, 'file.newQuery');
  await expect(page.locator('.query-tab')).toHaveCount(2);
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest.executed,
    ),
  ).toEqual([]);
});

test('cell editor dialog failure restores cell focus without dropping or submitting drafts', async ({
  page,
}) => {
  await openEditableGrid(page);
  await editGridCell(page, 0, 1, 'display_name', 'Keep this row draft');
  let rejectedRequests = 0;
  await page.route('**/grid/GridCellDialog.tsx*', (route) => {
    rejectedRequests++;
    return route.abort();
  });
  const cell = gridCell(page, 0, 1);
  const dialog = page.getByRole('alertdialog', { name: 'Dialog error', exact: true });
  for (const dismissal of ['Escape', 'Close']) {
    await cellMenu(page, 0, 1);
    await page.getByRole('menuitem', { name: 'Edit in Dialog…', exact: true }).click();
    await expect.poll(() => rejectedRequests).toBe(1);
    const close = dialog.getByRole('button', { name: 'Close', exact: true });
    await expect(close).toBeFocused();
    if (dismissal === 'Escape') await page.keyboard.press('Escape');
    else await close.click();
    await expect(dialog).toHaveCount(0);
    await expect(cell).toBeFocused();
    await expect(cell).toHaveText('Keep this row draft');
    await expect(page.getByText('1 pending row', { exact: true })).toBeVisible();
    expect((await gridSnapshot(page)).submits).toEqual([]);
  }
  await editGridCell(page, 0, 1, 'display_name', 'Continue editing');
  await expect(cell).toHaveText('Continue editing');
  expect((await gridSnapshot(page)).committed[0][1]).toBe('Ada Lovelace');
});

for (const [name, module, command, needsConnection] of [
  ['table designer', 'tools/SchemaDesigner', 'tools.tableDesigner', true],
  ['schema comparison', 'tools/SchemaCompare', 'tools.compareSchemas', true],
  ['updates', 'components/UpdateDialog', 'help.checkUpdates', false],
  ['getting started', 'components/GettingStartedDialog', 'help.documentation', false],
  ['diagnostics', 'components/SupportDiagnostics', 'help.diagnostics', false],
  ['database backup', 'tools/PgToolsDialog', 'file.backupDatabase', true],
  ['DDL export', 'tools/DdlExportDialog', 'file.exportDdl', true],
  ['preferences', 'components/PreferencesDialog', 'app.preferences', false],
  ['project transfer', 'projects/ProjectTransferDialog', 'file.exportProject', false],
  ['completion settings', 'editor/CompletionSettings', 'code.completionSettings', false],
] as const) {
  test(`${name} import failure dismisses without losing SQL or blocking commands`, async ({
    page,
  }) => {
    if (needsConnection) await connect(page);
    await editorText(page, "SELECT 'Keep this draft';");
    let rejectedRequests = 0;
    await page.route(`**/${module}.tsx*`, (route) => {
      rejectedRequests++;
      return route.abort();
    });
    const editor = page.getByRole('textbox', { name: 'SQL editor', exact: true });
    const dialog = page.getByRole('alertdialog', { name: 'Dialog error', exact: true });
    for (const dismissal of ['Escape', 'Close']) {
      await editor.focus();
      await menuAction(page, command);
      await expect.poll(() => rejectedRequests).toBe(1);
      const close = dialog.getByRole('button', { name: 'Close', exact: true });
      await expect(close).toBeFocused();
      if (dismissal === 'Escape') await page.keyboard.press('Escape');
      else await close.click();
      await expect(dialog).toHaveCount(0);
      await expect(editor).toBeFocused();
      await expect(editor).toContainText("SELECT 'Keep this draft';");
      await expect(page.locator('.workspace-body')).not.toHaveAttribute('inert', '');
    }
    await menuAction(page, 'file.newQuery');
    await expect(page.locator('.query-tab')).toHaveCount(2);
    expect(rejectedRequests).toBe(1);
    expect(
      await page.evaluate(
        () =>
          (window as unknown as { __fieldworkTest: { executed: string[] } }).__fieldworkTest
            .executed,
      ),
    ).toEqual([]);
  });
}
