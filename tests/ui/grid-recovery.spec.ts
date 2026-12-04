import { expect, test } from './fixture';
import { editGridCell, gridCell, gridSnapshot, openEditableGrid } from './gridSupport';
import type { WorkspaceState } from '../../src/shared/types';

test('restart preserves unsent row changes for review without replaying SQL or stale edit handles', async ({
  page,
}) => {
  await openEditableGrid(page);
  await editGridCell(page, 0, 1, 'display_name', 'Recover this 🦆');
  await page.getByRole('button', { name: 'Add row', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const saved = JSON.parse(localStorage.getItem('test-workspace')!) as WorkspaceState;
        return saved.projects[0].tabs[0].recoveredEdits?.[0]?.changes.length;
      }),
    )
    .toBe(2);
  expect((await gridSnapshot(page)).submits).toEqual([]);
  await page.reload();
  await page.getByRole('button', { name: 'Review Recovered Edits', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Recovered row edits', exact: true });
  await expect(dialog).toContainText('Recover this 🦆');
  await expect(dialog).toContainText('Ada Lovelace');
  await expect(dialog).toContainText('"kind": "insert"');
  await expect(dialog).not.toContainText('"token"');
  await dialog.getByRole('button', { name: 'Copy Recovery JSON', exact: true }).click();
  expect(
    await page.evaluate(() =>
      (window as unknown as { __fieldworkTest: { copied: string[] } }).__fieldworkTest.copied.at(
        -1,
      ),
    ),
  ).toContain('Recover this 🦆');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(gridCell(page, 0, 1)).toHaveCount(0);
  await page.reload();
  await page.getByRole('button', { name: 'Review Recovered Edits', exact: true }).click();
  await expect(
    page.getByRole('dialog', { name: 'Recovered row edits', exact: true }),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Recovered row edits', exact: true })).toHaveCount(
    0,
  );
  await page.getByRole('button', { name: 'Review Recovered Edits', exact: true }).click();
  await page.getByRole('button', { name: 'Discard Recovered Edits', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (JSON.parse(localStorage.getItem('test-workspace')!) as WorkspaceState).projects[0]
            .tabs[0].recoveredEdits,
      ),
    )
    .toEqual([]);
});
