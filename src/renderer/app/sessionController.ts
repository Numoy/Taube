import { relatedRecordFilters, type RelatedRecordRequest } from '../grid/relatedRecords';
import { serverIdentity, sessionIdentity } from '../connections/connectionIdentity';
import type {
  AppError,
  ConnectionConfig,
  ConnectionInfo,
  QueryResult,
  Reply,
  SchemaInfo,
  TransactionStatus,
} from '../../shared/types';
import type { DatabaseSessionApi } from './databaseSessionApi';
import type { GridDraft } from '../grid/gridDrafts';

export interface SessionQueryRequest {
  tabId: string;
  sql: string;
  table?: { schema: string; name: string; related?: RelatedRecordRequest };
  initialPageSize?: number;
  retain: string[];
  release: string[];
  isCurrent(): boolean;
  isSessionCurrent(): boolean;
  onStart(): void;
  onResult(response: Reply<QueryResult>): void;
  onError(error: AppError): void;
  onSettled(status: Reply<TransactionStatus>): Promise<void>;
}

interface QueryOperation {
  phase: 'preparing' | 'sent' | 'settling';
  stopped: boolean;
  cancelId?: string;
  stopTime?: number;
  cancellation?: Promise<Reply<boolean>>;
}

export class SessionController {
  connection: ConnectionInfo | null = null;
  tunnel: string | null = null;
  metadata: SchemaInfo | null = null;
  profileId: string | null = null;
  readonly profileIdRef = { current: null as string | null };
  readonly target = { current: null as string | null };
  transaction: TransactionStatus = { state: 'idle', gridPending: false };
  transactionUnverified = false;
  checkingTransaction = false;
  settlingPin = false;
  readonly transactionRef = { current: this.transaction };
  readonly drafts = { current: new Map<string, GridDraft>() };
  readonly releases = { current: new Set<string>() };
  private leases: Promise<void> = Promise.resolve();
  readonly executionOperation = { current: false };
  readonly lastConnectFailure = { current: null as AppError | null };
  readonly lastSchemaFailure = { current: null as AppError | null };
  preparing: {
    tabId: string;
    startedAt: number;
    stop: AbortController;
  } | null = null;
  private operation: QueryOperation | null = null;
  private searchPathUnverified = false;
  runningActivity: { startedAt: number } | null = null;
  running: string | null = null;
  connecting = false;
  refreshing = false;
  exporting = false;
  catalogDirty = false;

  constructor(
    readonly id: string,
    readonly api: DatabaseSessionApi,
    private readonly changed: () => void = () => {},
  ) {}

  get busy() {
    return (
      this.executionOperation.current ||
      this.preparing !== null ||
      this.checkingTransaction ||
      this.running !== null ||
      this.connecting ||
      this.refreshing ||
      this.exporting
    );
  }

  get runningSince() {
    return this.runningActivity?.startedAt ?? null;
  }

  get settling() {
    return this.settlingPin || this.operation?.phase === 'settling';
  }

  get cancelRequested() {
    const operation = this.operation;
    return !!operation?.stopped && (operation.phase === 'preparing' || !!operation.cancellation);
  }

  get stalledQuery() {
    const operation = this.operation;
    if (
      !operation?.cancelId ||
      !operation.stopTime ||
      operation.cancellation ||
      operation.phase !== 'sent'
    )
      return null;
    return { id: operation.cancelId, since: operation.stopTime };
  }

  async cancelQuery(disconnectId?: string): Promise<Reply<boolean>> {
    const operation = this.operation;
    if (disconnectId !== undefined && disconnectId !== this.stalledQuery?.id)
      return { ok: true, value: false };
    if (this.settling)
      return {
        ok: false,
        error: { message: 'SQL has finished. Refreshing the session state.' },
      };
    if (!operation) return this.running ? this.api.cancel() : { ok: true, value: false };
    if (operation.cancellation) return operation.cancellation;
    operation.stopped = true;
    if (operation.phase === 'preparing') {
      this.changed();
      return { ok: true, value: true };
    }
    operation.stopTime ??= Date.now();
    operation.cancellation = this.api.cancel(operation.cancelId, !!disconnectId).catch(() => ({
      ok: false as const,
      error: {
        message: 'Could not reach the database service to cancel the query.',
      },
    }));
    this.changed();
    const response = await operation.cancellation;
    if (disconnectId && response.ok && response.value) this.transactionUnverified = true;
    if (this.operation === operation && operation.phase === 'sent') {
      operation.cancellation = undefined;
      this.changed();
    }
    return response;
  }

  targetConfig(): ConnectionConfig | null {
    if (!this.target.current) return null;
    try {
      return JSON.parse(this.target.current) as ConnectionConfig;
    } catch {
      return null;
    }
  }

  set<
    K extends
      | 'connection'
      | 'tunnel'
      | 'metadata'
      | 'profileId'
      | 'transaction'
      | 'checkingTransaction'
      | 'settlingPin'
      | 'preparing'
      | 'running'
      | 'connecting'
      | 'refreshing'
      | 'exporting',
  >(
    field: K,
    value: SessionController[K] | ((previous: SessionController[K]) => SessionController[K]),
  ) {
    const next =
      typeof value === 'function'
        ? (value as (previous: SessionController[K]) => SessionController[K])(this[field])
        : value;
    if (field === 'running' && next !== this.running)
      this.runningActivity = next ? { startedAt: Date.now() } : null;
    Object.assign(this, { [field]: next });
    if (field === 'profileId') this.profileIdRef.current = this.profileId;
    if (field === 'transaction') {
      this.transactionRef.current = this.transaction;
      this.transactionUnverified = false;
    }
    if (field === 'connection') {
      this.transactionUnverified = false;
      this.searchPathUnverified = false;
    }
    this.changed();
  }

  async prepareQueryTarget(
    profileId: string,
    config: ConnectionConfig,
    qualifiedTable: boolean,
  ): Promise<Reply<'ready' | 'connect' | 'stale'>> {
    const connection = this.connection;
    const previousTarget = this.target.current;
    const target = sessionIdentity(config);
    if (connection && this.profileId === profileId && previousTarget) {
      if (previousTarget === target && !this.searchPathUnverified)
        return { ok: true, value: 'ready' };
      const currentConfig = JSON.parse(previousTarget) as ConnectionConfig;
      if (serverIdentity(currentConfig) === serverIdentity(config)) {
        if (qualifiedTable && !this.searchPathUnverified) return { ok: true, value: 'ready' };
        if (this.transactionRef.current.state !== 'idle')
          return {
            ok: false,
            error: {
              message: 'Commit or roll back the current transaction before changing schemas.',
            },
          };
        const response = await this.api.setSearchPath(config.searchPath ?? null);
        if (
          this.target.current !== previousTarget ||
          this.connection?.sessionId !== connection.sessionId
        )
          return { ok: true, value: 'stale' };
        this.searchPathUnverified = !response.ok;
        if (!response.ok) return response;
        this.target.current = target;
        this.set('metadata', (previous) =>
          previous ? { ...previous, searchPath: response.value } : previous,
        );
        return { ok: true, value: 'ready' };
      }
    }
    if (this.transactionRef.current.state !== 'idle')
      return {
        ok: false,
        error: {
          message: 'Commit or roll back the current transaction before changing connections.',
        },
      };
    return { ok: true, value: 'connect' };
  }

  manageResults(retain: string[], isCurrent: () => boolean): Promise<Reply<void>> {
    const target = this.target.current;
    const current = () => isCurrent() && target === this.target.current && !!target;
    const operation = this.leases.then(async (): Promise<Reply<void>> => {
      if (!current())
        return {
          ok: false,
          error: {
            message: 'The database session changed before its results could be retained.',
          },
        };
      const release = [...this.releases.current];
      const held = [...new Set(retain)].filter((id) => !this.releases.current.has(id));
      if (!release.length && !held.length) return { ok: true, value: undefined };
      const response = await this.api.manageGridResults(held, release);
      if (response.ok && current()) release.forEach((id) => this.releases.current.delete(id));
      return response;
    });
    this.leases = operation.then(
      () => {},
      () => {},
    );
    return operation;
  }

  async query(request: SessionQueryRequest): Promise<void> {
    if (this.running) {
      request.onError({
        message: 'Wait for this session’s current query to finish.',
      });
      return;
    }
    const target = this.target.current;
    const connection = this.connection?.sessionId;
    const sameSession = () =>
      request.isSessionCurrent() &&
      target === this.target.current &&
      connection === this.connection?.sessionId;
    const current = () => sameSession() && request.isCurrent();
    const speculative = request.release.filter((id) => !this.releases.current.has(id));
    const received = new Set<string>();
    const operation: QueryOperation = { phase: 'preparing', stopped: false };
    this.operation = operation;
    let published = false;
    this.set('running', request.tabId);
    try {
      request.onStart();
      request.release.forEach((id) => this.releases.current.add(id));
      const retained = await this.manageResults(request.retain, current);
      if (!current()) return;
      if (!retained.ok) {
        request.onError(retained.error);
        return;
      }
      if (operation.stopped) {
        request.onResult({
          ok: false,
          error: { message: 'Query canceled before SQL was sent.' },
        });
        return;
      }
      operation.phase = 'sent';
      operation.cancelId = crypto.randomUUID();
      let response = await (request.table
        ? this.api.openTable(request.table.schema, request.table.name, operation.cancelId)
        : this.api.execute(request.sql, operation.cancelId));
      operation.cancelId = undefined;
      if (response.ok)
        response.value.statements.forEach((statement) => {
          if (statement.edit?.resultId) received.add(statement.edit.resultId);
        });
      if (response.ok && current() && response.value.statements.length === 1) {
        const original = response.value;
        const statement = original.statements[0];
        const related = request.table?.related;
        const resize =
          request.initialPageSize &&
          statement.page &&
          statement.page.limit !== request.initialPageSize &&
          this.transaction.state === 'idle';
        if (related && operation.stopped) {
          if (statement.edit?.resultId) this.releases.current.add(statement.edit.resultId);
          response = {
            ok: false,
            error: { message: 'Loading related records was canceled.' },
          };
        } else if ((related || resize) && !operation.stopped) {
          try {
            if (!statement.page)
              throw new Error(
                'This table does not support database filtering. Open it manually to inspect related records.',
              );
            const filters = related
              ? relatedRecordFilters(related, statement)
              : statement.page.filters;
            response = await this.api.gridPage(
              statement.page.token,
              0,
              request.initialPageSize ?? statement.page.limit,
              statement.page.sort,
              filters,
            );
            if (response.ok)
              response.value.statements.forEach((statement) => {
                if (statement.edit?.resultId) received.add(statement.edit.resultId);
              });
            if (!response.ok && statement.edit?.resultId)
              this.releases.current.add(statement.edit.resultId);
          } catch (failure) {
            if (statement.edit?.resultId) this.releases.current.add(statement.edit.resultId);
            response = {
              ok: false,
              error: {
                message:
                  failure instanceof Error
                    ? failure.message
                    : 'The initial result page could not be loaded.',
              },
            };
          }
        }
      }
      if (current()) {
        request.onResult(response);
        published = true;
      }
    } catch {
      if (current()) {
        if (operation.phase === 'sent')
          request.onResult({
            ok: false,
            error: { message: 'Could not reach the database service.' },
          });
        else
          request.onError({
            message: 'Existing results could not be retained. The query was not executed.',
          });
      }
    } finally {
      if (operation.phase === 'preparing' && sameSession())
        speculative.forEach((id) => this.releases.current.delete(id));
      const sent = operation.phase === 'sent';
      operation.phase = 'settling';
      this.changed();
      if (!published && sameSession()) received.forEach((id) => this.releases.current.add(id));
      try {
        if (operation.cancellation) await operation.cancellation;
        if (sameSession()) {
          const status = await this.api.transactionStatus().catch(() => ({
            ok: false as const,
            error: { message: 'Could not refresh the database session state.' },
          }));
          if (sameSession()) {
            if (sent && !status.ok) this.transactionUnverified = true;
            await request.onSettled(status);
          }
          if (sameSession()) await this.manageResults([], sameSession);
        }
      } catch (error) {
        if (current()) {
          request.onError({
            message:
              error instanceof Error && error.message.trim()
                ? error.message.trim()
                : 'Could not refresh the database session state.',
          });
        }
      } finally {
        this.operation = null;
        if (this.running === request.tabId) this.set('running', null);
      }
    }
  }
}
