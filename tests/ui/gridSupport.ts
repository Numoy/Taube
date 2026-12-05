import type { Page } from '@playwright/test';
import type {
  GridChange,
  GridPageRequest,
  GridRestoreSpec,
  GridValue,
  QueryResult,
  TransactionStatus,
} from '../../src/shared/types';
import { connect, editorText, expect } from './fixture';

export interface GridFixtureSnapshot {
  committed: (string | null)[][];
  working: (string | null)[][];
  submits: GridChange[][];
  finishes: boolean[];
  executions: string[];
  canceled: number;
  pages: ({ token: string } & GridPageRequest)[];
  managed: { retain: string[]; release: string[] }[];
  refreshed: string[];
  described: string[];
  restores: GridRestoreSpec[];
}

interface GridFixtureController {
  snapshot(): GridFixtureSnapshot;
  appendRow(): void;
  releasePage(): void;
  mode(
    value:
      | 'normal'
      | 'hold'
      | 'lost'
      | 'failedSubmit'
      | 'failedCommit'
      | 'failedRefresh'
      | 'finishLost'
      | 'pageFailure'
      | 'holdPage',
  ): void;
}

export async function installGridFixture(page: Page, localOnly = false, rowCount = 2) {
  await page.evaluate(
    ({ localOnly, rowCount }) => {
      const host = window as unknown as {
        __TAURI_INTERNALS__: {
          invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
        };
        __gridTest: GridFixtureController;
      };
      const original = host.__TAURI_INTERNALS__.invoke;
      let sessionSequence = 0;
      function createSession(prefix = '') {
        let committed: (string | null)[][] = [
          ['1', 'Ada Lovelace', 'ada@example.test'],
          ['2', 'Grace Hopper', null],
        ];
        if (rowCount > 2)
          committed.push(
            ...Array.from({ length: rowCount - 2 }, (_, index) => [
              String(index + 3),
              index === rowCount - 3 ? 'Zzz Last offpage' : `Person ${index + 3}`,
              null,
            ]),
          );
        let working = structuredClone(committed);
        let status: TransactionStatus = { state: 'idle', gridPending: false };
        let mode = 'normal';
        let token = 0;
        let nextId = rowCount + 1;
        let releasePage: (() => void) | null = null;
        let nextBrowse = 0;
        const browses = new Map<string, GridPageRequest>();
        const definitions = new Map<
          string,
          { browseToken: string; sql: string; searchPath: string }
        >();
        let searchPath = 'public';
        const held = new Set<string>();
        const managed: { retain: string[]; release: string[] }[] = [];
        const refreshed: string[] = [];
        const described: string[] = [];
        const restores: GridRestoreSpec[] = [];
        const editBrowse = new Map<string, string>();
        const pages: ({ token: string } & GridPageRequest)[] = [];
        let rejectSubmit: ((reason: unknown) => void) | null = null;
        const snapshots = new Map<string, (string | null)[][]>();
        const submits: GridChange[][] = [];
        const finishes: boolean[] = [];
        const executions: string[] = [];
        let canceled = 0;
        function result(
          browseToken = `${prefix}browse-${++nextBrowse}`,
          request: GridPageRequest = browses.get(browseToken) ?? {
            offset: 0,
            limit: 500,
            sort: [],
          },
          sql = definitions.get(`result-${browseToken}`)?.sql ?? '',
        ): QueryResult {
          const resultId = `result-${browseToken}`;
          for (const [token, browse] of editBrowse)
            if (browse === browseToken) snapshots.delete(token);
          definitions.set(resultId, {
            browseToken,
            sql,
            searchPath: definitions.get(resultId)?.searchPath ?? searchPath,
          });
          const filterId = /\bWHERE\s+(?:customers\.)?"?id"?\s*=\s*(\d+)/i.exec(sql)?.[1];
          const selected = (
            filterId ? working.filter((row) => row[0] === filterId) : working
          ).filter((row) =>
            (request.filters ?? []).every((filter) => {
              const value = row[filter.column];
              if (filter.operator === 'isNull') return value === null;
              if (filter.operator === 'isNotNull') return value !== null;
              if (value === null) return false;
              if (filter.operator === 'contains') return value.includes(filter.value ?? '');
              const compare = (other: string) =>
                filter.column === 0 ? Number(value) - Number(other) : value.localeCompare(other);
              const result = compare(filter.value ?? '');
              return filter.operator === 'eq'
                ? result === 0
                : filter.operator === 'neq'
                  ? result !== 0
                  : filter.operator === 'gt'
                    ? result > 0
                    : filter.operator === 'gte'
                      ? result >= 0
                      : filter.operator === 'lt'
                        ? result < 0
                        : filter.operator === 'lte'
                          ? result <= 0
                          : result >= 0 && compare(filter.upper ?? '') <= 0;
            }),
          );
          if (request.offset >= selected.length)
            request = {
              ...request,
              offset: Math.floor(Math.max(0, selected.length - 1) / request.limit) * request.limit,
            };
          browses.set(browseToken, request);
          const ordered = selected
            .map((row, index) => ({ row, index }))
            .sort((a, b) => {
              for (const sort of request.sort) {
                const first = a.row[sort.column],
                  second = b.row[sort.column];
                if (first === null || second === null) {
                  if (first !== second) return first === null ? 1 : -1;
                } else {
                  const compared =
                    sort.column === 0
                      ? Number(first) - Number(second)
                      : first.localeCompare(second);
                  if (compared) return compared * (sort.direction === 'asc' ? 1 : -1);
                }
              }
              return a.index - b.index;
            })
            .map((item) => item.row);
          const rows = ordered.slice(request.offset, request.offset + request.limit);
          const id = `${prefix}grid-${++token}`;
          snapshots.set(id, structuredClone(rows));
          editBrowse.set(id, browseToken);
          return {
            statements: [
              {
                command: 'SELECT',
                columns: [
                  { name: 'id', dataTypeId: 23 },
                  { name: 'display_name', dataTypeId: 25 },
                  { name: 'email', dataTypeId: 25 },
                ],
                rows: structuredClone(rows),
                rowCount: selected.length,
                truncated: rows.length < selected.length,
                page: localOnly
                  ? null
                  : {
                      token: browseToken,
                      ...request,
                      totalRows: selected.length,
                      hasNext: request.offset + rows.length < selected.length,
                    },
                edit: {
                  token: id,
                  resultId,
                  schema: 'public',
                  table: 'customers',
                  columns: [
                    {
                      name: 'id',
                      nullable: false,
                      hasDefault: true,
                      generated: false,
                      primaryKey: true,
                    },
                    {
                      name: 'display_name',
                      nullable: false,
                      hasDefault: true,
                      generated: false,
                      primaryKey: false,
                    },
                    {
                      name: 'email',
                      nullable: true,
                      hasDefault: false,
                      generated: false,
                      primaryKey: false,
                    },
                  ],
                },
              },
            ],
            durationMs: 12,
            notices: [],
          };
        }
        function value(change: GridValue, column: number): string | null {
          return change.kind === 'null'
            ? null
            : change.kind === 'default'
              ? column === 0
                ? String(nextId++)
                : column === 1
                  ? 'Unnamed customer'
                  : null
              : change.value;
        }
        function pageableSql(sql: string) {
          return (
            !localOnly &&
            /^\s*SELECT\b/i.test(sql) &&
            /\bFROM\s+(?:"?public"?\.)?"?customers"?\b/i.test(sql) &&
            !/;\s*\S|\b(?:JOIN|UNION|INTERSECT|EXCEPT|DISTINCT|GROUP\s+BY|FOR\s+UPDATE)\b/i.test(
              sql,
            )
          );
        }
        const controller: GridFixtureController = {
          snapshot: () =>
            structuredClone({
              committed,
              working,
              submits,
              finishes,
              executions,
              canceled,
              pages,
              managed,
              refreshed,
              described,
              restores,
            }),
          appendRow: () => {
            const row = [String(nextId++), 'New counted row', null];
            committed.push(row);
            working.push(structuredClone(row));
          },
          releasePage: () => {
            releasePage?.();
            releasePage = null;
          },
          mode: (next) => {
            mode = next;
          },
        };
        const invoke = async (
          command: string,
          args?: Record<string, unknown>,
        ): Promise<unknown> => {
          if (command === 'transaction_status') return structuredClone(status);
          if (command === 'connect_database') {
            const response = await original(command, args);
            searchPath =
              (args?.config as { searchPath?: string | null } | undefined)?.searchPath ?? 'public';
            status = { state: 'idle', gridPending: false };
            working = structuredClone(committed);
            browses.clear();
            definitions.clear();
            held.clear();
            snapshots.clear();
            editBrowse.clear();
            return response;
          }
          if (command === 'disconnect_database') {
            const response = await original(command, args);
            browses.clear();
            definitions.clear();
            held.clear();
            snapshots.clear();
            editBrowse.clear();
            return response;
          }
          if (command === 'execute_query' || command === 'open_table') {
            const sql =
              command === 'open_table'
                ? `SELECT * FROM "${String(args?.schema)}"."${String(args?.table)}";`
                : String(args?.sql);
            executions.push(sql);
            const tx = sql.trim().replace(/;$/, '').toUpperCase();
            if (tx === 'BEGIN') {
              status = { state: 'transaction', gridPending: false };
              return {
                statements: [
                  { command: 'BEGIN', columns: [], rows: [], rowCount: 0, truncated: false },
                ],
                durationMs: 1,
                notices: [],
              };
            }
            if (['COMMIT', 'ROLLBACK', 'COMMIT AND CHAIN', 'ROLLBACK AND CHAIN'].includes(tx)) {
              if (tx.startsWith('COMMIT')) committed = structuredClone(working);
              else working = structuredClone(committed);
              snapshots.clear();
              status = {
                state: tx.endsWith('AND CHAIN') ? 'transaction' : 'idle',
                gridPending: false,
              };
              return {
                statements: [{ command: tx, columns: [], rows: [], rowCount: 0, truncated: false }],
                durationMs: 1,
                notices: [],
              };
            }
            if (mode === 'failedRefresh' && finishes.length)
              throw { message: 'The table was removed after commit', code: '42P01' };
            return result(undefined, undefined, sql);
          }
          if (command === 'manage_grid_results') {
            const retain = (args?.retain ?? []) as string[],
              release = (args?.release ?? []) as string[];
            managed.push(structuredClone({ retain, release }));
            if (retain.some((id) => release.includes(id)))
              throw {
                message: 'A result cannot be retained and released together.',
                code: 'GRID_LIMIT',
              };
            if (retain.some((id) => !definitions.has(id)))
              throw { message: 'This result session has expired.', code: 'GRID_STALE' };
            const next = new Set([...held].filter((id) => !release.includes(id)));
            retain.forEach((id) => next.add(id));
            if (next.size > 128)
              throw {
                message:
                  'Too many results are retained. Close a pinned result before retaining another.',
                code: 'GRID_LIMIT',
              };
            for (const id of release) {
              const definition = definitions.get(id);
              if (definition) {
                for (const [token, browse] of editBrowse)
                  if (browse === definition.browseToken) {
                    snapshots.delete(token);
                    editBrowse.delete(token);
                  }
                browses.delete(definition.browseToken);
                definitions.delete(id);
              }
            }
            held.clear();
            next.forEach((id) => held.add(id));
            return undefined;
          }
          if (command === 'describe_grid_result') {
            const id = String(args?.resultId);
            described.push(id);
            const definition = definitions.get(id);
            if (!definition)
              throw { message: 'This result session has expired.', code: 'GRID_STALE' };
            if (!pageableSql(definition.sql))
              throw {
                message: 'This result requires running its original query again after restart.',
                code: 'GRID_UNSAFE',
              };
            const request = browses.get(definition.browseToken)!;
            return {
              sql: definition.sql,
              boundSql: definition.sql.replace(
                /\bFROM\s+(?:"?public"?\.)?"?customers"?/i,
                'FROM "public"."customers"',
              ),
              searchPath: definition.searchPath,
              offset: request.offset,
              limit: request.limit,
              sort: request.sort.map((order) => ({
                column: ['id', 'display_name', 'email'][order.column],
                direction: order.direction,
              })),
              filters: request.filters?.map((filter) => ({
                ...filter,
                column: ['id', 'display_name', 'email'][filter.column],
              })),
            } satisfies GridRestoreSpec;
          }
          if (command === 'restore_grid_result') {
            const spec = args?.spec as GridRestoreSpec;
            restores.push(structuredClone(spec));
            if (
              !spec ||
              !pageableSql(spec.sql) ||
              !pageableSql(spec.boundSql) ||
              !spec.searchPath ||
              !Number.isInteger(spec.offset) ||
              spec.offset < 0 ||
              !Number.isInteger(spec.limit) ||
              spec.limit < 1 ||
              spec.limit > 5000
            )
              throw { message: 'The saved result cannot be restored safely.', code: 'GRID_UNSAFE' };
            const sort = spec.sort.map((order) => {
              const column = ['id', 'display_name', 'email'].indexOf(order.column);
              if (column < 0)
                throw {
                  message: 'A saved sort column no longer exists. Run the original query again.',
                  code: 'GRID_STALE',
                };
              return { column, direction: order.direction };
            });
            const filters = spec.filters?.map((filter) => {
              const column = ['id', 'display_name', 'email'].indexOf(filter.column);
              if (column < 0)
                throw {
                  message: 'A saved filter column no longer exists. Run the original query again.',
                  code: 'GRID_STALE',
                };
              return { ...filter, column };
            });
            const filterId = /\bWHERE\s+(?:customers\.)?"?id"?\s*=\s*(\d+)/i.exec(spec.sql)?.[1];
            const rowCount = filterId
              ? working.filter((row) => row[0] === filterId).length
              : working.length;
            const offset =
              spec.offset >= rowCount
                ? Math.floor(Math.max(0, rowCount - 1) / spec.limit) * spec.limit
                : spec.offset;
            const restored = result(
              undefined,
              { offset, limit: spec.limit, sort, filters },
              spec.sql,
            );
            const definition = definitions.get(restored.statements[0].edit!.resultId)!;
            definition.searchPath = spec.searchPath;
            return restored;
          }
          if (command === 'refresh_grid_result') {
            const id = String(args?.resultId);
            refreshed.push(id);
            const definition = definitions.get(id);
            if (!definition)
              throw { message: 'This result session has expired.', code: 'GRID_STALE' };
            if (/^\s*(?:INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|WITH)\b/i.test(definition.sql))
              throw {
                message: 'This script result cannot be refreshed safely.',
                code: 'GRID_UNSAFE',
              };
            if (mode === 'failedRefresh' && finishes.length)
              throw { message: 'The table was removed after commit', code: '42P01' };
            for (const [token, browse] of editBrowse)
              if (browse === definition.browseToken) snapshots.delete(token);
            return result(definition.browseToken);
          }
          if (command === 'grid_page') {
            const request = {
              token: String(args?.token),
              offset: Number(args?.offset),
              limit: Number(args?.limit),
              sort: args?.sort as GridPageRequest['sort'],
              filters: args?.filters as GridPageRequest['filters'],
            };
            pages.push(structuredClone(request));
            if (mode === 'pageFailure')
              throw { message: 'Sorting failed because the server is unavailable.', code: '08006' };
            if (mode === 'holdPage')
              return new Promise((resolve) => {
                releasePage = () => {
                  mode = 'normal';
                  resolve(result(request.token, request));
                };
              });
            if (!browses.has(request.token))
              throw { message: 'This result is stale.', code: 'GRID_STALE' };
            if (mode === 'failedRefresh' && finishes.length)
              throw { message: 'The table was removed after commit', code: '42P01' };
            return result(request.token, request);
          }
          if (command === 'submit_grid') {
            const changes = args?.changes as GridChange[];
            submits.push(structuredClone(changes));
            if (mode === 'hold')
              return new Promise((_resolve, reject) => {
                rejectSubmit = reject;
              });
            if (mode === 'failedSubmit') {
              status = { ...status, state: 'failed' };
              throw { message: 'The transaction could not complete the update', code: '25P02' };
            }
            if (mode === 'lost') {
              status = { state: 'idle', gridPending: false, connectionLost: true };
              working = structuredClone(committed);
              browses.clear();
              definitions.clear();
              held.clear();
              snapshots.clear();
              throw { message: 'Connection closed', code: '08006' };
            }
            const rows = snapshots.get(String(args?.token));
            if (!rows)
              throw { message: 'This result is stale. Rerun its query.', code: 'GRID_STALE' };
            for (const change of changes) {
              if (change.kind === 'insert') {
                const row = [String(nextId++), 'Unnamed customer', null];
                for (const cell of change.values) row[cell.column] = value(cell.value, cell.column);
                working.push(row);
              } else {
                const id = rows[change.row]?.[0];
                const index = working.findIndex((row) => row[0] === id);
                if (index < 0)
                  throw {
                    message: 'The row was changed by another session',
                    code: 'GRID_CONFLICT',
                  };
                if (change.kind === 'delete') working.splice(index, 1);
                else
                  for (const cell of change.values)
                    working[index][cell.column] = value(cell.value, cell.column);
              }
            }
            status = { state: 'transaction', gridPending: true };
            snapshots.delete(String(args?.token));
            return result(editBrowse.get(String(args?.token)));
          }
          if (command === 'finish_transaction') {
            const commit = Boolean(args?.commit);
            finishes.push(commit);
            if (mode === 'finishLost') {
              status = { state: 'idle', gridPending: false, connectionLost: true };
              working = structuredClone(committed);
              browses.clear();
              definitions.clear();
              held.clear();
              snapshots.clear();
              return structuredClone(status);
            }
            snapshots.clear();
            status = { state: 'idle', gridPending: false };
            if (mode === 'failedCommit' && commit) {
              working = structuredClone(committed);
              throw { message: 'Deferred constraint failed', code: '23503' };
            }
            if (commit) committed = structuredClone(working);
            else working = structuredClone(committed);
            return structuredClone(status);
          }
          if (command === 'cancel_query') {
            canceled++;
            if (rejectSubmit) {
              rejectSubmit({ message: 'Grid operation canceled', code: '57014' });
              rejectSubmit = null;
              mode = 'normal';
              return true;
            }
          }
          return original(command, args);
        };
        return { controller, invoke };
      }
      const sessions = new Map([['', createSession()]]);
      let selected = '';
      host.__gridTest = {
        snapshot: () => {
          const snapshots = [...sessions.values()].map((session) => session.controller.snapshot());
          const current = sessions.get(selected)!.controller.snapshot();
          return {
            ...current,
            submits: snapshots.flatMap((value) => value.submits),
            finishes: snapshots.flatMap((value) => value.finishes),
            executions: snapshots.flatMap((value) => value.executions),
            canceled: snapshots.reduce((total, value) => total + value.canceled, 0),
            pages: snapshots.flatMap((value) => value.pages),
            managed: snapshots.flatMap((value) => value.managed),
            refreshed: snapshots.flatMap((value) => value.refreshed),
            described: snapshots.flatMap((value) => value.described),
            restores: snapshots.flatMap((value) => value.restores),
          };
        },
        appendRow: () => sessions.get(selected)!.controller.appendRow(),
        releasePage: () => sessions.get(selected)!.controller.releasePage(),
        mode: (value) => sessions.get(selected)!.controller.mode(value),
      };
      host.__TAURI_INTERNALS__.invoke = async (command, args) => {
        const key = String(args?.sessionId ?? '');
        if (command === 'database_session_statuses')
          return Promise.all(
            [...sessions.entries()].map(async ([sessionId, session]) => ({
              sessionId: sessionId || null,
              transaction: await session.invoke('transaction_status'),
            })),
          );
        if (command === 'close_database_session') {
          sessions.delete(key);
          selected = '';
          return undefined;
        }
        if (!sessions.has(key)) sessions.set(key, createSession(`session-${++sessionSequence}-`));
        selected = key;
        return sessions.get(key)!.invoke(command, args);
      };
    },
    { localOnly, rowCount },
  );
}

export async function gridSnapshot(page: Page) {
  return page.evaluate(() =>
    (window as unknown as { __gridTest: GridFixtureController }).__gridTest.snapshot(),
  );
}

export async function gridMode(page: Page, mode: Parameters<GridFixtureController['mode']>[0]) {
  await page.evaluate(
    (mode) => (window as unknown as { __gridTest: GridFixtureController }).__gridTest.mode(mode),
    mode,
  );
}

export async function menuAction(page: Page, id: string) {
  await page.evaluate(
    (id) =>
      (
        window as unknown as { __fieldworkTest: { emitMenuAction(id: string): void } }
      ).__fieldworkTest.emitMenuAction(id),
    id,
  );
}

export function gridCell(page: Page, row: number | string, column: number) {
  return page.locator(
    `.editable-grid td[data-row-id="${typeof row === 'number' ? `row-${row}` : row}"][data-column-index="${column}"]`,
  );
}

export async function editGridCell(
  page: Page,
  row: number | string,
  column: number,
  name: string,
  text: string,
) {
  await gridCell(page, row, column).dblclick();
  await page.getByRole('textbox', { name: `Edit ${name}`, exact: true }).fill(text);
  await page.keyboard.press('Enter');
}

export async function openEditableGrid(page: Page, localOnly = false, rowCount = 2) {
  await installGridFixture(page, localOnly, rowCount);
  await connect(page);
  await editorText(page, 'SELECT id, display_name, email FROM public.customers;');
  await page.getByRole('button', { name: 'Run query', exact: false }).click();
  await expect(gridCell(page, 0, 1)).toHaveText('Ada Lovelace');
  await expect(page.getByRole('button', { name: 'Add row', exact: true })).toBeEnabled();
}

export async function cellMenu(page: Page, row: number | string, column: number) {
  await gridCell(page, row, column).click({ button: 'right' });
  await expect(page.getByRole('menu', { name: 'Result cell actions', exact: true })).toBeVisible();
}

export const resultTabs = (page: Page) => page.locator('.result-tabs [role=tab]');

export async function pinResult(page: Page, index: number) {
  const tab = resultTabs(page).nth(index);
  await tab.click({ button: 'right' });
  await page.getByRole('menuitemcheckbox', { name: 'Pin Tab', exact: true }).click();
  await expect(tab.getByLabel('Pinned result', { exact: true })).toBeVisible();
}
