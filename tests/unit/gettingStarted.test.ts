import { describe, expect, it } from 'vitest';
import type { WorkspaceState } from '../../src/shared/types';
import {
  claimGettingStarted,
  gettingStartedEligible,
  gettingStartedKey,
  pristineGettingStartedWorkspace,
} from '../../src/renderer/components/gettingStarted';

function freshWorkspace(): WorkspaceState {
  const sql = 'SELECT current_database(), current_user;\n';
  return {
    version: 1,
    activeProjectId: 'default',
    projects: [
      {
        id: 'default',
        name: 'Default',
        profiles: [],
        tabs: [{ id: 'default-query', name: 'Query 1', sql, savedSql: sql, path: null }],
        activeTabId: 'default-query',
        history: [],
      },
    ],
  };
}

function storage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
}

describe('first-run getting started', () => {
  it('claims a pristine installation only once across windows and restarts', () => {
    const saved = storage();
    const eligible = gettingStartedEligible(saved);
    expect(eligible).toBe(true);
    expect(claimGettingStarted(freshWorkspace(), eligible, saved)).toBe(true);
    expect(saved.getItem(gettingStartedKey)).toBe('1');
    expect(claimGettingStarted(freshWorkspace(), eligible, saved)).toBe(false);
    expect(gettingStartedEligible(saved)).toBe(false);
  });

  it('does not treat existing preferences or older/future seen records as new installations', () => {
    for (const key of [
      'birdsql-preferences',
      'fieldwork-theme',
      'birdsql-ai-width',
      'birdsql-ai-panel',
      'birdsql-ai-provider',
      'birdsql-local-model',
      'birdsql-ai-inline',
      'birdsql-auto-updates',
      gettingStartedKey,
    ]) {
      for (const value of ['', 'false', '2', '{}'])
        expect(gettingStartedEligible(storage({ [key]: value }))).toBe(false);
    }
  });

  it('preserves startup eligibility when normal preference effects persist defaults', () => {
    const saved = storage();
    const eligible = gettingStartedEligible(saved);
    saved.setItem('birdsql-ai-width', '340');
    saved.setItem('birdsql-preferences', '{}');
    expect(gettingStartedEligible(saved)).toBe(false);
    expect(claimGettingStarted(freshWorkspace(), eligible, saved)).toBe(true);
  });

  it('never interrupts an existing project or SQL work, even when preferences are missing', () => {
    const changes: ((workspace: WorkspaceState) => void)[] = [
      (workspace) => {
        workspace.projects.push({ ...workspace.projects[0], id: 'second' });
      },
      (workspace) => {
        workspace.projects[0].name = 'My database';
      },
      (workspace) => {
        workspace.projects[0].id = 'created';
        workspace.activeProjectId = 'created';
      },
      (workspace) => {
        workspace.projects[0].history.push({ sql: 'SELECT 1;', time: '', duration: 0 });
      },
      (workspace) => {
        workspace.projects[0].profiles.push({
          id: 'saved',
          config: {
            name: 'Saved',
            host: 'localhost',
            port: 5432,
            database: 'postgres',
            user: 'postgres',
            password: '',
            tls: 'prefer',
          },
          sourceId: null,
          sourcePath: null,
          warnings: [],
          requiresPassword: false,
        });
      },
      (workspace) => {
        workspace.projects[0].schemaCache = {
          saved: {
            target: 'saved',
            schema: { schemas: [], searchPath: [], tables: [], routines: [] },
          },
        };
      },
      (workspace) => {
        workspace.projects[0].tabs = [];
      },
      (workspace) => {
        workspace.projects[0].tabs[0].sql = '';
      },
      (workspace) => {
        workspace.projects[0].tabs[0].savedSql = 'SELECT 2;';
      },
      (workspace) => {
        workspace.projects[0].tabs[0].path = '/project/query.sql';
      },
      (workspace) => {
        workspace.projects[0].tabs[0].dataSourceId = 'source';
      },
      (workspace) => {
        workspace.projects[0].tabs[0].schemaName = 'public';
      },
      (workspace) => {
        workspace.projects[0].tabs[0].databaseSessionId = 'independent';
      },
      (workspace) => {
        workspace.projects[0].tabs[0].pinned = true;
      },
      (workspace) => {
        workspace.projects[0].tabs[0].transactionInterrupted = true;
      },
      (workspace) => {
        workspace.projects[0].tabs[0].pinnedResultRecipes = [
          {
            id: 'pinned',
            sourceId: null,
            sourceTarget: null,
            schemaName: null,
            caption: 'Result',
            spec: null,
            sql: 'SELECT 1;',
          },
        ];
      },
    ];
    for (const change of changes) {
      const workspace = freshWorkspace();
      change(workspace);
      const saved = storage();
      const original = structuredClone(workspace);
      expect(pristineGettingStartedWorkspace(workspace)).toBe(false);
      expect(claimGettingStarted(workspace, true, saved)).toBe(false);
      expect(workspace).toEqual(original);
      expect(claimGettingStarted(freshWorkspace(), true, saved)).toBe(false);
    }
  });

  it('does not block startup or repeatedly show setup when preference storage is unavailable', () => {
    const failing = {
      getItem: () => {
        throw new Error('unavailable');
      },
      setItem: () => {
        throw new Error('unavailable');
      },
    };
    expect(gettingStartedEligible(failing)).toBe(false);
    expect(claimGettingStarted(freshWorkspace(), true, failing)).toBe(false);
    expect(
      claimGettingStarted(freshWorkspace(), true, {
        getItem: () => null,
        setItem: failing.setItem,
      }),
    ).toBe(false);
  });
});
