import { editorText, expect, newProject, test } from './fixture';

const projects = (page: import('@playwright/test').Page) => page.getByRole('button', { name: 'Projects', exact: true });

test('project switcher groups current and recent projects and retains speed search through a workspace rerender', async ({ page }) => {
  await newProject(page, 'Analytics');
  await projects(page).click();
  const popup = page.getByRole('menu', { name: 'Projects', exact: true });
  await expect(popup.getByText('Open Projects', { exact: true })).toBeVisible();
  await expect(popup.getByText('Recent Projects', { exact: true })).toBeVisible();
  const labels = await popup.getByRole('menuitem').allTextContents();
  expect(labels.slice(0, 3)).toEqual(['New Project…', 'Open…', 'Manage Projects…']);
  await popup.getByRole('textbox', { name: 'Find project', exact: true }).fill('Def');
  await page.evaluate(() => (window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }).__fieldworkTest.emitMenuAction('view.toggleTheme'));
  await expect(popup.getByRole('textbox', { name: 'Find project', exact: true })).toHaveValue('Def');
  await expect(popup.getByRole('menuitem', { name: 'Open project Analytics', exact: true })).toHaveCount(0);
  await popup.getByRole('textbox', { name: 'Find project', exact: true }).press('Enter');
  await expect(projects(page)).toContainText('Default');
  await projects(page).click();
  await page.keyboard.press('Escape');
  await expect(popup).not.toBeVisible();
  await expect(projects(page)).toBeFocused();
});

test('New Project uses a compact question prompt, validates names and restores focus on Escape', async ({ page }) => {
  await projects(page).click();
  await page.getByRole('menuitem', { name: 'New Project…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'New Project', exact: true });
  await expect(dialog.getByText('Enter new project name:', { exact: true })).toBeVisible();
  const name = dialog.getByRole('textbox', { name: 'Project name', exact: true });
  await expect(name).toHaveValue('');
  await expect(name).toBeFocused();
  await expect(dialog.getByRole('button', { name: 'Create Project', exact: true })).toBeDisabled();
  await name.fill('default');
  await expect(dialog.getByRole('alert')).toContainText('already exists');
  await name.fill('Owned Project');
  const bounds = await dialog.boundingBox();
  expect(bounds!.width).toBeLessThanOrEqual(460);
  expect(bounds!.height).toBeLessThan(270);
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: 'Close project dialog', exact: true })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: 'Create Project', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: 'Close project dialog', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
  await expect(projects(page)).toBeFocused();
});

test('Open Project filters known projects and This Window preserves each SQL draft', async ({ page }) => {
  await editorText(page, "SELECT 'default draft';");
  await newProject(page, 'Analytics');
  await editorText(page, "SELECT 'analytics draft';");
  await projects(page).click();
  await page.evaluate(() => {
    const request = window.requestAnimationFrame, cancel = window.cancelAnimationFrame;
    const pending = new Map<number, FrameRequestCallback>();
    let next = -1;
    window.requestAnimationFrame = callback => {
      if (!document.querySelector('.project-browser-dialog')) return request.call(window, callback);
      const id = next--; pending.set(id, callback); return id;
    };
    window.cancelAnimationFrame = id => { if (!pending.delete(id)) cancel.call(window, id); };
    (window as unknown as { __projectFocusTest: { release(): number } }).__projectFocusTest = { release: () => {
      window.requestAnimationFrame = request; window.cancelAnimationFrame = cancel;
      const callbacks = [...pending.values()]; pending.clear(); callbacks.forEach(callback => callback(performance.now())); return callbacks.length;
    } };
  });
  await page.getByRole('menuitem', { name: 'Open…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Open Project', exact: true });
  await expect(dialog.getByRole('textbox', { name: 'Find project', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('option', { name: /Analytics/ })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(dialog.getByRole('option', { name: /Default/ })).toBeFocused();
  expect(await page.evaluate(() => (window as unknown as { __projectFocusTest: { release(): number } }).__projectFocusTest.release())).toBeGreaterThan(0);
  await expect(dialog.getByRole('option', { name: /Default/ })).toBeFocused();
  await dialog.getByRole('textbox', { name: 'Find project', exact: true }).fill('Def');
  await expect(dialog.getByRole('option', { name: /Default/ })).toHaveAttribute('aria-selected', 'true');
  await dialog.getByRole('button', { name: 'This Window', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(projects(page)).toContainText('Default');
  await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).toContainText('default draft');
  await projects(page).click();
  await page.getByRole('menuitem', { name: 'Open…', exact: true }).click();
  await dialog.getByRole('option', { name: /Analytics/ }).click();
  await page.keyboard.press('Enter');
  await expect(projects(page)).toContainText('Analytics');
  await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).toContainText('analytics draft');
});

test('Manage Projects opens a selected project in a new window and scopes rename and remove to the current project', async ({ page }) => {
  await newProject(page, 'Analytics');
  await projects(page).click();
  await page.getByRole('menuitem', { name: 'Manage Projects…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Manage Projects', exact: true });
  await expect(dialog.getByRole('button', { name: 'Rename…', exact: true })).toBeEnabled();
  await dialog.getByRole('option', { name: /Default/ }).click();
  await expect(dialog.getByRole('button', { name: 'Rename…', exact: true })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Remove…', exact: true })).toBeDisabled();
  await dialog.getByRole('button', { name: 'New Window', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(projects(page)).toContainText('Analytics');
  expect(await page.evaluate(() => (window as unknown as { __fieldworkTest: { openedWindows: string[] } }).__fieldworkTest.openedWindows)).toHaveLength(1);
});

test('a failed project save remains inside its dialog and pending saves prevent editing or cancellation', async ({ page }) => {
  await projects(page).click();
  await page.getByRole('menuitem', { name: 'New Project…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'New Project', exact: true });
  await dialog.getByRole('textbox', { name: 'Project name', exact: true }).fill('Recovery');
  await page.evaluate(() => (window as unknown as { __fieldworkTest: { setFailWorkspaceSave(value: boolean): void } }).__fieldworkTest.setFailWorkspaceSave(true));
  await dialog.getByRole('button', { name: 'Create Project', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('Disk is full');
  await expect(dialog.getByRole('textbox', { name: 'Project name', exact: true })).toHaveValue('Recovery');
  await page.evaluate(() => { const fixture = (window as unknown as { __fieldworkTest: { setFailWorkspaceSave(value: boolean): void; holdWorkspaceSaves(): void } }).__fieldworkTest; fixture.setFailWorkspaceSave(false); fixture.holdWorkspaceSaves(); });
  await dialog.getByRole('button', { name: 'Create Project', exact: true }).click();
  await expect(dialog.getByRole('textbox', { name: 'Project name', exact: true })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await page.evaluate(() => (window as unknown as { __fieldworkTest: { releaseWorkspaceSaves(): void } }).__fieldworkTest.releaseWorkspaceSaves());
  await expect(dialog).not.toBeVisible();
  await expect(projects(page)).toContainText('Recovery');
});

test('project input and project manager dialogs fit the minimum window in both themes', async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 500 });
  for (const theme of ['dark', 'light']) {
    if (theme === 'light') await page.getByRole('button', { name: 'Switch to light theme', exact: true }).click();
    await projects(page).click();
    await page.getByRole('menuitem', { name: 'New Project…', exact: true }).click();
    const inputDialog = page.getByRole('dialog', { name: 'New Project', exact: true });
    const inputBounds = await inputDialog.boundingBox();
    expect(inputBounds!.x).toBeGreaterThanOrEqual(0);
    expect(inputBounds!.y).toBeGreaterThanOrEqual(0);
    expect(inputBounds!.y + inputBounds!.height).toBeLessThanOrEqual(500);
    await inputDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await projects(page).click();
    await page.getByRole('menuitem', { name: 'Manage Projects…', exact: true }).click();
    const manager = page.getByRole('dialog', { name: 'Manage Projects', exact: true });
    const managerBounds = await manager.boundingBox();
    expect(managerBounds!.y).toBeGreaterThanOrEqual(0);
    expect(managerBounds!.y + managerBounds!.height).toBeLessThanOrEqual(500);
    await manager.getByRole('button', { name: 'Cancel', exact: true }).click();
  }
});
