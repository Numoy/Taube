import { editorText, expect, newProject, test } from './fixture';
import type { WorkspaceState } from '../../src/shared/types';

const projects = (page: import('@playwright/test').Page) =>
  page.getByRole('button', { name: 'Projects', exact: true });

test('project switcher groups current and recent projects and retains speed search through a workspace rerender', async ({
  page,
}) => {
  await newProject(page, 'Analytics');
  await projects(page).click();
  const popup = page.getByRole('menu', { name: 'Projects', exact: true });
  await expect(popup.getByText('Open Projects', { exact: true })).toBeVisible();
  await expect(popup.getByText('Recent Projects', { exact: true })).toBeVisible();
  const labels = await popup.getByRole('menuitem').allTextContents();
  expect(labels.slice(0, 3)).toEqual(['New Project…', 'Open…', 'Manage Projects…']);
  await popup.getByRole('textbox', { name: 'Find project', exact: true }).fill('Def');
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
    ).__fieldworkTest.emitMenuAction('view.toggleTheme'),
  );
  await expect(popup.getByRole('textbox', { name: 'Find project', exact: true })).toHaveValue(
    'Def',
  );
  await expect(
    popup.getByRole('menuitem', { name: 'Open project Analytics', exact: true }),
  ).toHaveCount(0);
  await popup.getByRole('textbox', { name: 'Find project', exact: true }).press('Enter');
  await expect(projects(page)).toContainText('Default');
  await projects(page).click();
  await page.keyboard.press('Escape');
  await expect(popup).not.toBeVisible();
  await expect(projects(page)).toBeFocused();
});

test('New Project uses a compact question prompt, validates names and restores focus on Escape', async ({
  page,
}) => {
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
  await expect(
    dialog.getByRole('button', { name: 'Close project dialog', exact: true }),
  ).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: 'Create Project', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(
    dialog.getByRole('button', { name: 'Close project dialog', exact: true }),
  ).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
  await expect(projects(page)).toBeFocused();
});

test('Open Project filters known projects and This Window preserves each SQL draft', async ({
  page,
}) => {
  await editorText(page, "SELECT 'default draft';");
  await newProject(page, 'Analytics');
  await editorText(page, "SELECT 'analytics draft';");
  await projects(page).click();
  await page.evaluate(() => {
    const request = window.requestAnimationFrame,
      cancel = window.cancelAnimationFrame;
    const pending = new Map<number, FrameRequestCallback>();
    let next = -1;
    window.requestAnimationFrame = (callback) => {
      if (!document.querySelector('.project-browser-dialog')) return request.call(window, callback);
      const id = next--;
      pending.set(id, callback);
      return id;
    };
    window.cancelAnimationFrame = (id) => {
      if (!pending.delete(id)) cancel.call(window, id);
    };
    (window as unknown as { __projectFocusTest: { release(): number } }).__projectFocusTest = {
      release: () => {
        window.requestAnimationFrame = request;
        window.cancelAnimationFrame = cancel;
        const callbacks = [...pending.values()];
        pending.clear();
        callbacks.forEach((callback) => callback(performance.now()));
        return callbacks.length;
      },
    };
  });
  await page.getByRole('menuitem', { name: 'Open…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Open Project', exact: true });
  await expect(dialog.getByRole('textbox', { name: 'Find project', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('option', { name: /Analytics/ })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(dialog.getByRole('option', { name: /Default/ })).toBeFocused();
  expect(
    await page.evaluate(() =>
      (
        window as unknown as { __projectFocusTest: { release(): number } }
      ).__projectFocusTest.release(),
    ),
  ).toBeGreaterThan(0);
  await expect(dialog.getByRole('option', { name: /Default/ })).toBeFocused();
  await dialog.getByRole('textbox', { name: 'Find project', exact: true }).fill('Def');
  await expect(dialog.getByRole('option', { name: /Default/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await dialog.getByRole('button', { name: 'This Window', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(projects(page)).toContainText('Default');
  await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).toContainText(
    'default draft',
  );
  await projects(page).click();
  await page.getByRole('menuitem', { name: 'Open…', exact: true }).click();
  await dialog.getByRole('option', { name: /Analytics/ }).click();
  await page.keyboard.press('Enter');
  await expect(projects(page)).toContainText('Analytics');
  await expect(page.getByRole('textbox', { name: 'SQL editor', exact: true })).toContainText(
    'analytics draft',
  );
});

test('Manage Projects opens a selected project in a new window and scopes rename and remove to the current project', async ({
  page,
}) => {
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
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fieldworkTest: { openedWindows: string[] } }).__fieldworkTest
          .openedWindows,
    ),
  ).toHaveLength(1);
});

test('a failed project save remains inside its dialog and pending saves prevent editing or cancellation', async ({
  page,
}) => {
  await projects(page).click();
  await page.getByRole('menuitem', { name: 'New Project…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'New Project', exact: true });
  await dialog.getByRole('textbox', { name: 'Project name', exact: true }).fill('Recovery');
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { setFailWorkspaceSave(value: boolean): void } }
    ).__fieldworkTest.setFailWorkspaceSave(true),
  );
  await dialog.getByRole('button', { name: 'Create Project', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('Disk is full');
  await expect(dialog.getByRole('textbox', { name: 'Project name', exact: true })).toHaveValue(
    'Recovery',
  );
  await page.evaluate(() => {
    const fixture = (
      window as unknown as {
        __fieldworkTest: { setFailWorkspaceSave(value: boolean): void; holdWorkspaceSaves(): void };
      }
    ).__fieldworkTest;
    fixture.setFailWorkspaceSave(false);
    fixture.holdWorkspaceSaves();
  });
  await dialog.getByRole('button', { name: 'Create Project', exact: true }).click();
  await expect(dialog.getByRole('textbox', { name: 'Project name', exact: true })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { releaseWorkspaceSaves(): void } }
    ).__fieldworkTest.releaseWorkspaceSaves(),
  );
  await expect(dialog).not.toBeVisible();
  await expect(projects(page)).toContainText('Recovery');
});

test('a saved project with a failed new window is visible in both windows and can open without being recreated', async ({
  page,
  context,
}) => {
  await newProject(page, 'Analytics');
  const otherId = await page.evaluate(
    () => (JSON.parse(localStorage.getItem('test-workspace')!) as WorkspaceState).activeProjectId,
  );
  await projects(page).click();
  await page.getByRole('menuitem', { name: 'Open project Default', exact: true }).click();
  await editorText(page, "SELECT 'keep original draft';");
  const second = await context.newPage();
  await second.goto(`/?project=${encodeURIComponent(otherId)}`);
  await expect(projects(second)).toContainText('Analytics');
  await editorText(second, "SELECT 'keep other draft';");
  await expect
    .poll(() =>
      second.evaluate((id) => {
        const workspace = JSON.parse(localStorage.getItem('test-workspace')!) as WorkspaceState;
        return workspace.projects.find((project) => project.id === id)?.tabs[0]?.sql;
      }, otherId),
    )
    .toBe("SELECT 'keep other draft';");
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { setFailProjectWindow(value: boolean): void } }
    ).__fieldworkTest.setFailProjectWindow(true),
  );
  await projects(page).click();
  await page.getByRole('menuitem', { name: 'New Project…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'New Project', exact: true });
  await dialog.getByLabel('Project name', { exact: true }).fill('Recovery');
  await dialog.getByLabel('Open in a new window').check();
  await dialog.getByRole('button', { name: 'Create Project', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  const warning = page.getByRole('status', { name: 'Project saved', exact: true });
  await expect(warning).toContainText('“Recovery” was saved.');
  await expect(warning).toContainText('window service unavailable');
  await expect(projects(page)).toContainText('Default');
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toContainText(
    'keep original draft',
  );
  await projects(second).click();
  await expect(
    second.getByRole('menuitem', { name: 'Open project Recovery', exact: true }),
  ).toBeVisible();
  await expect(second.getByRole('textbox', { name: 'SQL editor' })).toContainText(
    'keep other draft',
  );
  await expect
    .poll(() =>
      page.evaluate((id) => {
        const workspace = JSON.parse(localStorage.getItem('test-workspace')!) as WorkspaceState;
        return workspace.projects.find((project) => project.id === id)?.tabs[0]?.sql;
      }, otherId),
    )
    .toBe("SELECT 'keep other draft';");
  await warning
    .getByRole('button', { name: 'Dismiss project window warning', exact: true })
    .click();
  await expect(warning).not.toBeVisible();
  await page.evaluate(() => {
    const host = window as unknown as {
      __TAURI_INTERNALS__: {
        invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
      };
      __fieldworkTest: { emitEvent(name: string): void };
      projectReload: { pending: boolean; release(): void };
    };
    const invoke = host.__TAURI_INTERNALS__.invoke;
    let hold = true;
    host.projectReload = { pending: false, release: () => undefined };
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      const response = await invoke(command, args);
      if (command === 'load_workspace' && hold) {
        hold = false;
        await new Promise<void>((resolve) => {
          host.projectReload = { pending: true, release: resolve };
        });
      }
      return response;
    };
    host.__fieldworkTest.emitEvent('projects-changed');
  });
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { projectReload: { pending: boolean } }).projectReload.pending,
      ),
    )
    .toBe(true);
  await projects(page).click();
  await page.getByRole('menuitem', { name: 'Open project Recovery', exact: true }).click();
  await expect(projects(page)).toContainText('Recovery');
  await page.evaluate(async () => {
    (window as unknown as { projectReload: { release(): void } }).projectReload.release();
    await new Promise(requestAnimationFrame);
  });
  await expect(projects(page)).toContainText('Recovery');
  await expect(warning).not.toBeVisible();
  const saved = await page.evaluate(
    () => JSON.parse(localStorage.getItem('test-workspace')!) as WorkspaceState,
  );
  expect(saved.projects.map((project) => project.name)).toEqual([
    'Default',
    'Analytics',
    'Recovery',
  ]);
  expect(saved.projects.map((project) => project.tabs[0].sql)).toEqual([
    "SELECT 'keep original draft';",
    "SELECT 'keep other draft';",
    'SELECT current_database(), current_user;\n',
  ]);
  await second.close();
});

test('project changes arriving while another window takes focus reach the original project menu', async ({
  page,
  context,
}) => {
  await newProject(page, 'Analytics');
  const otherId = await page.evaluate(
    () => (JSON.parse(localStorage.getItem('test-workspace')!) as WorkspaceState).activeProjectId,
  );
  await projects(page).click();
  await page.getByRole('menuitem', { name: 'Open project Default', exact: true }).click();
  await editorText(page, "SELECT 'original console';");

  const second = await context.newPage();
  await second.goto(`/?project=${encodeURIComponent(otherId)}`);
  await expect(projects(second)).toContainText('Analytics');
  interface FocusHost {
    __TAURI_INTERNALS__: { invoke(name: string, args?: Record<string, unknown>): Promise<unknown> };
    releaseFocus?: () => void;
    renamed?: boolean;
  }
  await page.evaluate(() => {
    const host = window as unknown as FocusHost;
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = async (name, args) => {
      const result = await invoke(name, args);
      if (name === 'switch_project' && result === null)
        await new Promise<void>((resolve) => {
          host.releaseFocus = resolve;
        });
      return result;
    };
    window.addEventListener('storage', (event) => {
      if (event.key === 'test-workspace' && event.newValue) {
        host.renamed = (JSON.parse(event.newValue) as WorkspaceState).projects.some(
          (project) => project.name === 'Reporting',
        );
      }
    });
  });
  await projects(page).click();
  await page.getByRole('menuitem', { name: 'Open project Analytics', exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => !!(window as unknown as FocusHost).releaseFocus))
    .toBe(true);
  await second.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
    ).__fieldworkTest.emitMenuAction('file.renameProject'),
  );
  const dialog = second.getByRole('dialog', { name: 'Rename Project' });
  await dialog.getByLabel('Project name', { exact: true }).fill('Reporting');
  await dialog.getByRole('button', { name: 'Rename', exact: true }).click();
  await expect(projects(second)).toContainText('Reporting');
  await expect.poll(() => page.evaluate(() => (window as unknown as FocusHost).renamed)).toBe(true);
  await page.evaluate(() => (window as unknown as FocusHost).releaseFocus!());

  await expect(projects(page)).toContainText('Default');
  await projects(page).click();
  await expect(
    page.getByRole('menuitem', { name: 'Open project Reporting', exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'SQL editor' })).toHaveText(
    "SELECT 'original console';",
  );
  await second.evaluate(() => {
    const host = window as unknown as {
      destroyAttempted?: boolean;
      __TAURI_INTERNALS__: {
        invoke(name: string, args?: Record<string, unknown>): Promise<unknown>;
      };
    };
    const original = host.__TAURI_INTERNALS__.invoke;
    host.__TAURI_INTERNALS__.invoke = (name, args) => {
      if (name === 'plugin:window|destroy') {
        host.destroyAttempted = true;
        return Promise.reject(new Error('Window already closed'));
      }
      return original(name, args);
    };
  });
  await projects(second).click();
  await second.getByRole('menuitem', { name: 'Remove Project…', exact: true }).click();
  await second.getByRole('button', { name: 'Remove Project', exact: true }).click();
  await expect
    .poll(() =>
      second.evaluate(
        () => !!(window as unknown as { destroyAttempted?: boolean }).destroyAttempted,
      ),
    )
    .toBe(true);
  await second.evaluate(() =>
    (window as unknown as { flushBirdSqlCoverage?: () => Promise<void> }).flushBirdSqlCoverage?.(),
  );
  await second.close();
});

test('retrying a saved project window reuses its identity and clears the warning only after opening', async ({
  page,
}) => {
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { setFailProjectWindow(value: boolean): void } }
    ).__fieldworkTest.setFailProjectWindow(true),
  );
  await projects(page).click();
  await page.getByRole('menuitem', { name: 'New Project…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'New Project', exact: true });
  await dialog.getByLabel('Project name', { exact: true }).fill('Recovery');
  await dialog.getByLabel('Open in a new window').check();
  await dialog.getByRole('button', { name: 'Create Project', exact: true }).click();
  const warning = page.getByRole('status', { name: 'Project saved', exact: true });
  await expect(warning).toBeVisible();
  await warning.getByRole('button', { name: 'Retry new window', exact: true }).click();
  await expect(warning).toBeVisible();
  await expect(
    warning.getByRole('button', { name: 'Retry new window', exact: true }),
  ).toBeEnabled();
  await expect(
    page.getByRole('button', { name: 'Retry saving project', exact: true }),
  ).not.toBeVisible();
  await page.evaluate(() =>
    (
      window as unknown as { __fieldworkTest: { setFailProjectWindow(value: boolean): void } }
    ).__fieldworkTest.setFailProjectWindow(false),
  );
  await warning.getByRole('button', { name: 'Retry new window', exact: true }).click();
  await expect(warning).not.toBeVisible();
  const saved = await page.evaluate(() => ({
    workspace: JSON.parse(localStorage.getItem('test-workspace')!) as WorkspaceState,
    opened: (window as unknown as { __fieldworkTest: { openedWindows: string[] } }).__fieldworkTest
      .openedWindows,
  }));
  expect(saved.workspace.projects).toHaveLength(2);
  expect(saved.workspace.activeProjectId).toBe('default');
  expect(saved.opened).toEqual([saved.workspace.projects[1].id]);
});

test('project input and project manager dialogs fit the minimum window in both themes', async ({
  page,
}) => {
  await page.setViewportSize({ width: 760, height: 500 });
  for (const theme of ['dark', 'light']) {
    if (theme === 'light')
      await page.getByRole('button', { name: 'Switch to light theme', exact: true }).click();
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
