import { expect, test } from './fixture';
import { gridCell, openEditableGrid } from './gridSupport';

test('inline quick-add row lets you click any column to start typing and open form or discard', async ({
  page,
}) => {
  await openEditableGrid(page);
  const quickAddRow = page.locator('.editable-grid tfoot .grid-quick-add-row');
  await expect(quickAddRow).toBeVisible();

  await quickAddRow.locator('.grid-quick-add-cell').nth(2).click();
  const emailInput = page.getByRole('textbox', { name: 'Edit email', exact: true });
  await expect(emailInput).toBeVisible();
  await emailInput.fill('quick@example.test');
  await page.keyboard.press('Enter');
  await expect(gridCell(page, 'new-1', 2)).toHaveText('quick@example.test');

  const actions = page.locator('.grid-cell-actions');
  await actions.getByRole('button', { name: 'Fill in form', exact: true }).click();
  await expect(page.getByRole('complementary', { name: 'Record inspector' })).toBeVisible();
  await actions.getByRole('button', { name: 'Hide form', exact: true }).click();
  await expect(page.getByRole('complementary', { name: 'Record inspector' })).toHaveCount(0);

  await actions.getByRole('button', { name: 'Discard row', exact: true }).click();
  await expect(page.locator('.grid-row-added')).toHaveCount(0);

  await page.getByRole('button', { name: 'Quick add row', exact: true }).click();
  await expect(page.locator('.grid-row-added')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await actions.getByRole('button', { name: 'Discard row', exact: true }).click();
  await expect(page.locator('.grid-row-added')).toHaveCount(0);
});

test('row checkboxes, select-all toggle, Delete key in row mode, and contextual delete/undo actions work', async ({
  page,
}) => {
  await openEditableGrid(page);
  const selectAll = page.getByRole('button', { name: 'Select all rows', exact: true });
  await selectAll.click();
  await expect(selectAll).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.editable-grid tbody tr.grid-row-selected')).toHaveCount(2);
  await expect(page.locator('.grid-selection-badge')).toHaveText('2 rows selected');
  await expect(page.getByRole('button', { name: 'Delete selected rows', exact: true })).toHaveClass(
    /active/,
  );

  await selectAll.click();
  await expect(selectAll).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.editable-grid tbody tr.grid-row-selected')).toHaveCount(0);

  const row1 = page.getByRole('button', { name: 'Select row 1', exact: true });
  await row1.click();
  await expect(row1).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.grid-selection-badge')).toHaveText('1 row selected');

  await row1.click();
  await expect(row1).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.editable-grid tbody tr.grid-row-selected')).toHaveCount(0);

  await row1.click();
  await page.keyboard.press('Backspace');
  await expect(page.locator('.grid-row-deleted')).toHaveCount(1);
  await expect(row1).toContainText('−');

  const actions = page.locator('.grid-cell-actions');
  await actions.getByRole('button', { name: 'Undo delete', exact: true }).click();
  await expect(page.locator('.grid-row-deleted')).toHaveCount(0);

  await actions.getByRole('button', { name: 'Delete row', exact: true }).click();
  await expect(page.locator('.grid-row-deleted')).toHaveCount(1);

  await page
    .getByRole('button', { name: 'Select row 2', exact: true })
    .click({ modifiers: ['Meta'] });
  await expect(actions.getByRole('button', { name: 'Undo delete', exact: true })).toBeVisible();
  await expect(actions.getByRole('button', { name: 'Delete row', exact: true })).toBeVisible();
  await actions.getByRole('button', { name: 'Undo delete', exact: true }).click();
  await expect(page.locator('.grid-row-deleted')).toHaveCount(0);

  await page.getByRole('button', { name: 'Select row 2', exact: true }).click();
  await actions.getByRole('button', { name: 'Duplicate', exact: true }).click();
  await expect(page.locator('.grid-row-added')).toHaveCount(1);
});
