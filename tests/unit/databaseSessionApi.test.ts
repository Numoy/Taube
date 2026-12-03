import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { api, sessionApi } from '../../src/renderer/api';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn().mockResolvedValue(undefined) }));

beforeEach(() => {
  vi.mocked(invoke).mockClear();
});

describe('database API ownership', () => {
  it('exposes no implicit database session on the project API', () => {
    for (const name of [
      'execute',
      'connect',
      'schema',
      'gridPage',
      'submitGrid',
      'finishTransaction',
      'cancel',
      'restoreDatabase',
      'exportResult',
    ])
      expect(api).not.toHaveProperty(name);
    expect(sessionApi('owner')).not.toHaveProperty('saveWorkspace');
    expect(sessionApi('owner')).not.toHaveProperty('loadCredentials');
  });

  it.each([null, 'independent-session'])(
    'passes explicit owner %s to query, transaction and export commands',
    async (owner) => {
      const scoped = sessionApi(owner);
      await scoped.execute('SELECT 1');
      await scoped.finishTransaction(false);
      await scoped.cancel();
      await scoped.exportResult({
        exportId: 'export-1',
        format: 'csv',
        scope: 'all',
        token: 'result-1',
      });
      await scoped.cancelResultExport('export-1');
      expect(vi.mocked(invoke).mock.calls).toEqual([
        ['execute_query', { sql: 'SELECT 1', sessionId: owner }],
        ['finish_transaction', { commit: false, sessionId: owner }],
        ['cancel_query', { sessionId: owner }],
        [
          'export_result',
          {
            request: { exportId: 'export-1', format: 'csv', scope: 'all', token: 'result-1' },
            sessionId: owner,
          },
        ],
        ['cancel_result_export', { exportId: 'export-1', sessionId: owner }],
      ]);
    },
  );
});
