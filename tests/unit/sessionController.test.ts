import { describe, expect, it, vi } from 'vitest';
import { sessionIdentity } from '../../src/renderer/connections/connectionIdentity';
import type {
  ConnectionConfig,
  ConnectionInfo,
  QueryResult,
  Reply,
  TransactionStatus,
} from '../../src/shared/types';
import type { DatabaseSessionApi } from '../../src/renderer/app/databaseSessionApi';
import {
  SessionController,
  type SessionQueryRequest,
} from '../../src/renderer/app/sessionController';

const result: QueryResult = { statements: [], notices: [], durationMs: 1 };
const idle: TransactionStatus = { state: 'idle', gridPending: false };
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  return { promise, resolve, reject };
};
const setup = (id = 'owner') => {
  const api = {
    execute: vi.fn().mockResolvedValue({ ok: true, value: result }),
    openTable: vi.fn().mockResolvedValue({ ok: true, value: result }),
    manageGridResults: vi.fn().mockResolvedValue({ ok: true }),
    transactionStatus: vi.fn().mockResolvedValue({ ok: true, value: idle }),
  };
  const session = new SessionController(id, api as unknown as DatabaseSessionApi);
  session.target.current = 'database';
  session.connection = { sessionId: id } as ConnectionInfo;
  const request: SessionQueryRequest = {
    tabId: `${id}-tab`,
    sql: 'SELECT 1',
    retain: ['pinned'],
    release: ['old'],
    isCurrent: () => true,
    isSessionCurrent: () => true,
    onStart: vi.fn(),
    onResult: vi.fn(),
    onError: vi.fn(),
    onSettled: vi.fn().mockResolvedValue(undefined),
  };
  return { api, session, request };
};

describe('preparing a captured query target', () => {
  const config: ConnectionConfig = {
    name: 'Source',
    host: 'localhost',
    port: 5432,
    database: 'test',
    user: 'owner',
    password: '',
    tls: 'prefer',
    searchPath: 'public',
  };
  const nextSchema = { ...config, searchPath: 'archive' };
  function connected() {
    const setSearchPath = vi
      .fn<DatabaseSessionApi['setSearchPath']>()
      .mockResolvedValue({ ok: true, value: ['archive'] });
    const session = new SessionController('console', {
      setSearchPath,
    } as unknown as DatabaseSessionApi);
    session.set('connection', { sessionId: 'first' } as ConnectionInfo);
    session.set('profileId', 'source');
    session.target.current = sessionIdentity(config);
    session.set('metadata', {
      schemas: ['public', 'archive'],
      searchPath: ['public'],
      tables: [],
      routines: [],
    });
    return { session, setSearchPath };
  }

  it('reuses the same target and lets qualified table reads keep the existing search path', async () => {
    const { session, setSearchPath } = connected();
    session.set('transaction', { state: 'transaction', gridPending: false });
    expect(await session.prepareQueryTarget('source', config, false)).toEqual({
      ok: true,
      value: 'ready',
    });
    expect(await session.prepareQueryTarget('source', nextSchema, true)).toEqual({
      ok: true,
      value: 'ready',
    });
    expect(setSearchPath).not.toHaveBeenCalled();
    expect(session.target.current).toBe(sessionIdentity(config));
  });

  it('changes the search path once and keeps the connection and published metadata in sync', async () => {
    const { session, setSearchPath } = connected();
    expect(await session.prepareQueryTarget('source', nextSchema, false)).toEqual({
      ok: true,
      value: 'ready',
    });
    expect(await session.prepareQueryTarget('source', nextSchema, false)).toEqual({
      ok: true,
      value: 'ready',
    });
    expect(setSearchPath).toHaveBeenCalledExactlyOnceWith('archive');
    expect(session.target.current).toBe(sessionIdentity(nextSchema));
    expect(session.metadata?.searchPath).toEqual(['archive']);
    expect(session.connection?.sessionId).toBe('first');
  });

  it('requires reconnect for another saved source or server and protects a pending transaction', async () => {
    const { session, setSearchPath } = connected();
    for (const [source, target] of [
      ['other', config],
      ['source', { ...config, database: 'other' }],
    ] as const) {
      expect(await session.prepareQueryTarget(source, target, true)).toEqual({
        ok: true,
        value: 'connect',
      });
    }
    session.set('transaction', { state: 'transaction', gridPending: false });
    expect(await session.prepareQueryTarget('other', config, false)).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('before changing connections') },
    });
    expect(await session.prepareQueryTarget('source', nextSchema, false)).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('before changing schemas') },
    });
    expect(setSearchPath).not.toHaveBeenCalled();
  });

  it('preserves native schema errors and discards late replies from a replaced connection', async () => {
    const { session, setSearchPath } = connected();
    const failure = { ok: false as const, error: { code: '3F000', message: 'schema missing' } };
    setSearchPath.mockResolvedValueOnce(failure);
    expect(await session.prepareQueryTarget('source', nextSchema, false)).toEqual(failure);
    const held = deferred<Reply<string[]>>();
    setSearchPath.mockReturnValueOnce(held.promise);
    const pending = session.prepareQueryTarget('source', nextSchema, false);
    session.set('connection', { sessionId: 'replacement' } as ConnectionInfo);
    held.resolve({ ok: true, value: ['archive'] });
    expect(await pending).toEqual({ ok: true, value: 'stale' });
    expect(session.target.current).toBe(sessionIdentity(config));
    expect(session.metadata?.searchPath).toEqual(['public']);
  });
});

describe('session-owned queries', () => {
  it('allows different sessions to execute concurrently and settle in either order', async () => {
    const first = setup('first');
    const second = setup('second');
    const held = deferred<Reply<QueryResult>>();
    first.api.execute.mockReturnValue(held.promise);
    const pending = first.session.query(first.request);
    await second.session.query(second.request);
    expect(first.api.execute).toHaveBeenCalledExactlyOnceWith('SELECT 1');
    expect(first.session.running).toBe('first-tab');
    expect(second.session.running).toBeNull();
    expect(second.request.onResult).toHaveBeenCalledWith({ ok: true, value: result });
    held.resolve({ ok: true, value: result });
    await pending;
    expect(first.session.running).toBeNull();
    expect(first.request.onResult).toHaveBeenCalledWith({ ok: true, value: result });
  });

  it('rejects overlapping work within one session before sending SQL', async () => {
    const { api, session, request } = setup();
    const held = deferred<Reply<QueryResult>>();
    api.execute.mockReturnValue(held.promise);
    const pending = session.query(request);
    await session.query({ ...request, tabId: 'another-tab' });
    expect(request.onError).toHaveBeenCalledWith({
      message: expect.stringContaining('current query'),
    });
    held.resolve({ ok: true, value: result });
    await pending;
    expect(api.execute).toHaveBeenCalledTimes(1);
  });

  it('never sends a queued query after its tab closes', async () => {
    const { api, session, request } = setup();
    const held = deferred<Reply<void>>();
    api.manageGridResults.mockReturnValueOnce(held.promise);
    let open = true;
    request.isCurrent = () => open;
    const pending = session.query(request);
    await Promise.resolve();
    open = false;
    held.resolve({ ok: true, value: undefined });
    await pending;
    expect(api.execute).not.toHaveBeenCalled();
    expect(session.releases.current.has('old')).toBe(false);
    expect(request.onResult).not.toHaveBeenCalled();
    expect(session.running).toBeNull();
  });

  it('ignores results and follow-up commands after project ownership changes', async () => {
    const { api, session, request } = setup();
    const held = deferred<Reply<QueryResult>>();
    api.execute.mockReturnValue(held.promise);
    let current = true;
    request.isSessionCurrent = () => current;
    const pending = session.query(request);
    await vi.waitFor(() => expect(api.execute).toHaveBeenCalledTimes(1));
    current = false;
    held.resolve({ ok: true, value: result });
    await pending;
    expect(request.onResult).not.toHaveBeenCalled();
    expect(api.transactionStatus).not.toHaveBeenCalled();
    expect(session.running).toBeNull();
  });

  it('does not retry a failed write and still refreshes transaction status', async () => {
    const { api, session, request } = setup();
    const error = { message: 'Connection closed after sending SQL', code: '08006' };
    api.execute.mockResolvedValue({ ok: false, error });
    request.sql = 'UPDATE users SET active = true';
    await session.query(request);
    expect(api.execute).toHaveBeenCalledExactlyOnceWith(request.sql);
    expect(request.onResult).toHaveBeenCalledWith({ ok: false, error });
    expect(request.onSettled).toHaveBeenCalledWith({ ok: true, value: idle });
  });

  it('keeps pending releases when retention fails and never executes SQL', async () => {
    const { api, session, request } = setup();
    session.releases.current.add('prior');
    api.manageGridResults.mockResolvedValue({ ok: false, error: { message: 'Lease rejected' } });
    await session.query(request);
    expect(api.execute).not.toHaveBeenCalled();
    expect(request.onError).toHaveBeenCalledWith({ message: 'Lease rejected' });
    expect([...session.releases.current]).toEqual(['prior']);
  });

  it('recovers the lease queue after a rejected transport call', async () => {
    const { api, session } = setup();
    api.manageGridResults.mockRejectedValueOnce(new Error('transport'));
    await expect(session.manageResults(['one'], () => true)).rejects.toThrow('transport');
    await expect(session.manageResults(['two'], () => true)).resolves.toMatchObject({ ok: true });
    expect(api.manageGridResults).toHaveBeenLastCalledWith(['two'], []);
  });

  it('catches post-query settlement errors without leaking unhandled rejections', async () => {
    const { api, session, request } = setup();
    api.execute.mockResolvedValue({ ok: true, value: result });
    request.onSettled = vi.fn(async () => {
      throw new Error('settlement failed');
    });
    await expect(session.query(request)).resolves.toBeUndefined();
    expect(request.onError).toHaveBeenCalledWith({ message: 'settlement failed' });
    expect(session.running).toBeNull();
  });
});

const pagedResult = (): QueryResult => ({
  statements: [
    {
      command: 'SELECT',
      columns: [{ name: 'alias', dataTypeId: 25 }],
      rows: [['unfiltered']],
      rowCount: 1,
      truncated: false,
      page: { token: 'page-token', limit: 100, offset: 0, totalRows: 500, hasNext: true, sort: [] },
      edit: {
        token: 'edit-token',
        resultId: 'result-id',
        schema: 'public',
        table: 'customers',
        columns: [
          { name: 'id', nullable: false, primaryKey: true, generated: false, hasDefault: false },
        ],
      },
    },
  ],
  notices: [],
  durationMs: 1,
});

function pageSetup() {
  const context = setup();
  const native = context.api as typeof context.api & { gridPage: ReturnType<typeof vi.fn> };
  native.gridPage = vi.fn().mockResolvedValue({
    ok: true,
    value: {
      ...pagedResult(),
      statements: pagedResult().statements.map((statement) => ({
        ...statement,
        rows: [['filtered']],
      })),
    },
  });
  native.openTable.mockResolvedValue({ ok: true, value: pagedResult() });
  native.execute.mockResolvedValue({ ok: true, value: pagedResult() });
  return { ...context, api: native };
}

const related = {
  originSessionId: 'origin:result',
  origin: { schema: 'public', table: 'orders', row: 0 },
  direction: 'referenced' as const,
  target: { schema: 'public', table: 'customers' },
  filters: [{ column: 'id', value: "x'); DROP TABLE customers;--" }],
  title: 'Related customers',
};

describe('session-owned initial pages', () => {
  it('applies relationship keys through native filter parameters before publishing any rows', async () => {
    const { api, request, session } = pageSetup();
    request.table = { schema: 'public', name: 'customers', related };
    request.initialPageSize = 1000;
    await session.query(request);
    expect(api.execute).not.toHaveBeenCalled();
    expect(api.gridPage).toHaveBeenCalledExactlyOnceWith(
      'page-token',
      0,
      1000,
      [],
      [{ column: 0, operator: 'eq', value: related.filters[0].value }],
    );
    expect(request.onResult).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        ok: true,
        value: expect.objectContaining({
          statements: [expect.objectContaining({ rows: [['filtered']] })],
        }),
      }),
    );
  });

  it('does not rerun SQL for a page-size preference and preserves pending transaction results', async () => {
    const { api, request, session } = pageSetup();
    request.initialPageSize = 1000;
    session.transaction = { state: 'transaction', gridPending: false };
    await session.query(request);
    expect(api.gridPage).not.toHaveBeenCalled();
    expect(api.execute).toHaveBeenCalledExactlyOnceWith('SELECT 1');
    session.transaction = idle;
    await session.query(request);
    expect(api.gridPage).toHaveBeenCalledExactlyOnceWith('page-token', 0, 1000, [], undefined);
  });

  it('releases late handles when the originating tab closes during paging', async () => {
    const { api, request, session } = pageSetup();
    const pendingPage = deferred<Reply<QueryResult>>();
    api.gridPage.mockReturnValue(pendingPage.promise);
    request.initialPageSize = 1000;
    let open = true;
    request.isCurrent = () => open;
    const pending = session.query(request);
    await vi.waitFor(() => expect(api.gridPage).toHaveBeenCalledOnce());
    open = false;
    pendingPage.resolve({ ok: true, value: pagedResult() });
    await pending;
    expect(request.onResult).not.toHaveBeenCalled();
    expect(api.manageGridResults).toHaveBeenLastCalledWith([], ['result-id']);
  });

  it('rejects a mismatched related table without publishing unfiltered rows', async () => {
    const { api, request, session } = pageSetup();
    request.table = {
      schema: 'public',
      name: 'customers',
      related: { ...related, target: { schema: 'private', table: 'other' } },
    };
    await session.query(request);
    expect(api.gridPage).not.toHaveBeenCalled();
    expect(request.onResult).toHaveBeenCalledWith({
      ok: false,
      error: { message: expect.stringContaining('safe database filter') },
    });
    expect(api.manageGridResults).toHaveBeenLastCalledWith([], ['result-id']);
  });

  it('preserves the database error and releases initial handles when paging fails', async () => {
    const { api, request, session } = pageSetup();
    const failure = { ok: false, error: { message: 'Canceled', code: '57014' } };
    api.gridPage.mockResolvedValue(failure);
    request.initialPageSize = 1000;
    await session.query(request);
    expect(request.onResult).toHaveBeenCalledWith(failure);
    expect(api.execute).toHaveBeenCalledOnce();
    expect(api.manageGridResults).toHaveBeenLastCalledWith([], ['result-id']);
  });

  it('parses targetConfig safely from JSON and falls back to null on invalid payloads', () => {
    const { session } = setup();
    session.target.current = null;
    expect(session.targetConfig()).toBeNull();
    session.target.current = '{invalid';
    expect(session.targetConfig()).toBeNull();
    session.target.current = sessionIdentity({
      name: 'Src',
      host: 'localhost',
      port: 5432,
      database: 'db',
      user: 'u',
      password: '',
      tls: 'disable',
    });
    expect(session.targetConfig()?.database).toBe('db');
  });
});
