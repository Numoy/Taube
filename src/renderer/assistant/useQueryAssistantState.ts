import { useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import type {
  AssistantMode,
  AssistantStatus,
  QueryAssistantRequest,
  QuerySuggestion,
  Reply,
  SchemaInfo,
} from '../../shared/types';
import { api } from '../api';
import { applyAssistantChanges, assistantChanges } from './assistantReview';
import { useDialogFocus } from '../components/useDialogFocus';
import { writeStorage } from '../components/storage';
import type { BackgroundJobsStore, JobOrigin } from '../app/backgroundJobs';

export function assistantRequest(
  prompt: string,
  schema: SchemaInfo | null,
  selected: Set<string>,
  currentSql: string | null,
  connectionId: string | null = null,
  automatic = true,
  mode: AssistantMode = 'generate',
  errorContext?: string | null,
): QueryAssistantRequest {
  const tables = automatic
    ? []
    : (schema?.tables.filter((table) => selected.has(JSON.stringify([table.schema, table.name]))) ??
      []);
  const has = (schema: string, table: string) =>
    tables.some((value) => value.schema === schema && value.name === table);
  return {
    automatic,
    prompt,
    tables,
    foreignKeys:
      schema?.foreignKeys?.filter(
        (key) => has(key.schema, key.table) && has(key.referencedSchema, key.referencedTable),
      ) ?? [],
    currentSql,
    connectionId,
    searchPath: schema?.searchPath ?? [],
    ...(mode === 'generate' ? {} : { mode }),
    ...(mode === 'fix' && errorContext ? { errorContext } : {}),
  };
}

export function useQueryAssistantState({
  schema,
  currentSql,
  sourceName,
  sourceSelected,
  connectionId,
  initialMode = 'generate',
  errorContext,
  activity,
  activityOrigin,
  onConnect,
  onClose,
}: {
  schema: SchemaInfo | null;
  currentSql: string;
  sourceName: string;
  sourceSelected: boolean;
  connectionId: string | null;
  initialMode?: AssistantMode;
  errorContext?: string | null;
  activity?: BackgroundJobsStore;
  activityOrigin?: JobOrigin;
  onConnect(): Promise<Reply<void>>;
  onClose(): void;
}) {
  const [status, setStatus] = useState<AssistantStatus | null>(null);
  const [modelId, setModelId] = useState(() => {
    try {
      return localStorage.getItem('birdsql-local-model') ?? '';
    } catch {
      return '';
    }
  });
  const [prompt, setPrompt] = useState('');
  const [mode, setMode] = useState<AssistantMode>(initialMode);
  const [automatic, setAutomatic] = useState(true);
  const [selected, setSelected] = useState(
    () =>
      new Set(
        schema?.tables.length &&
          schema.tables.length <= 24 &&
          schema.tables.reduce((count, table) => count + table.columns.length, 0) <= 400
          ? schema.tables.map((table) => JSON.stringify([table.schema, table.name]))
          : [],
      ),
  );
  const [contextOpen, setContextOpen] = useState(!selected.size);
  const [search, setSearch] = useState('');
  const [includeSql, setIncludeSql] = useState(initialMode !== 'generate');
  const [suggestion, setSuggestion] = useState<QuerySuggestion | null>(null);
  const [accepted, setAccepted] = useState(new Set<string>());
  const [error, setError] = useState('');
  const [operation, setOperation] = useState<'download' | 'generate' | 'remove' | null>(null);
  const [canceling, setCanceling] = useState(false);
  const [connectingSource, setConnectingSource] = useState(false);
  const connectionPending = useRef(false);
  const pending = useRef<string | null>(null);
  const canceled = useRef(false);
  const alive = useRef(true);
  const backgrounding = useRef(false);
  const model = status?.models.find((model) => model.id === modelId);
  const needsConnection = mode !== 'explain' && sourceSelected && !connectionId;
  const busy = operation !== null || connectingSource;
  const dialog = useDialogFocus<HTMLDivElement>(true, {
    initialFocus: 'textarea',
    onEscape: () => {
      if (!busy) onClose();
    },
  });
  const contextError =
    mode !== 'generate' && !currentSql.trim()
      ? 'Select SQL or open a SQL draft before using this action.'
      : mode === 'fix' && !errorContext
        ? 'Fix SQL requires a captured database error. Execute the query and choose Fix error from that console.'
        : needsConnection
          ? `Connect to this data source (${sourceName}) to discover and check its tables and columns. Your request stays here.`
          : !automatic && schema?.tables.length && !selected.size
            ? 'Select the tables this query needs before generating SQL.'
            : '';
  const effectivePrompt =
    prompt.trim() ||
    (mode === 'explain'
      ? 'Explain this SQL and any important caveats.'
      : mode === 'fix'
        ? 'Fix the SQL using the included database diagnostic.'
        : '');
  const reviewing = mode === 'fix' || mode === 'modify';
  const changes = useMemo(
    () => (suggestion && reviewing ? assistantChanges(currentSql, suggestion.sql) : []),
    [suggestion, currentSql, reviewing],
  );
  const preview =
    suggestion && reviewing
      ? applyAssistantChanges(currentSql, changes, accepted)
      : (suggestion?.sql ?? '');
  const partial = reviewing && accepted.size !== changes.length;
  useEffect(() => {
    setSuggestion(null);
    if (connectionId) setError('');
  }, [connectionId]);
  useEffect(() => {
    alive.current = true;
    let stop: (() => void) | undefined;
    void listen<AssistantStatus>('assistant-status', (event) => {
      if (alive.current) setStatus(event.payload);
    })
      .then((value) => {
        if (alive.current) stop = value;
        else value();
      })
      .catch(() => {
        if (alive.current)
          setError('Local model progress could not be connected. Reopen the assistant to retry.');
      });
    void api.assistantStatus().then((reply) => {
      if (!alive.current) return;
      if (!reply.ok) {
        setError(reply.error.message);
        return;
      }
      setStatus(reply.value);
      setModelId((current) =>
        reply.value.models.some((model) => model.id === current)
          ? current
          : (reply.value.models.find((model) => model.ready)?.id ??
            (reply.value.memoryGB >= 16 ? 'qwen-coder-7b' : 'qwen-coder-compact')),
      );
    });
    return () => {
      alive.current = false;
      stop?.();
      if (pending.current && !backgrounding.current) void api.cancelAssistant(pending.current);
    };
  }, []);
  async function perform(kind: 'download' | 'generate' | 'remove') {
    if (
      !model ||
      pending.current ||
      connectionPending.current ||
      (kind === 'generate' && contextError)
    )
      return;
    const id = crypto.randomUUID();
    pending.current = id;
    canceled.current = false;
    setOperation(kind);
    setCanceling(false);
    setError('');
    if (kind === 'generate') setSuggestion(null);
    let stopProgress: (() => void) | undefined;
    const job =
      kind === 'download' && activity && activityOrigin
        ? activity.begin({
            id,
            kind: 'model',
            label: `Download ${model.label}`,
            origin: activityOrigin,
            cancel: async () => {
              const reply = await api.cancelAssistant(id);
              if (!reply.ok) throw new Error(reply.error.message);
              return true;
            },
          })
        : null;
    if (job && activity) {
      activity.update(job, {
        phase: 'Downloading model',
        bytes: model.downloaded,
        total: model.bytes,
      });
      try {
        stopProgress = await listen<AssistantStatus>('assistant-status', (event) => {
          const progress = event.payload.models.find((item) => item.id === model.id);
          if (progress)
            activity.update(job, {
              bytes: progress.downloaded,
              total: progress.bytes,
              phase: progress.phase === 'verifying' ? 'Verifying model' : 'Downloading model',
            });
        });
      } catch {
        activity.update(job, { phase: 'Downloading model; progress unavailable' });
      }
      if (!alive.current && !backgrounding.current) {
        stopProgress?.();
        activity.canceled(job);
        pending.current = null;
        return;
      }
    }
    try {
      const reply =
        kind === 'download'
          ? await api.downloadAssistantModel(id, model.id)
          : kind === 'remove'
            ? await api.removeAssistantModel(id, model.id)
            : await api.generateQuery(
                id,
                model.id,
                assistantRequest(
                  effectivePrompt,
                  mode === 'explain' && !connectionId ? null : schema,
                  selected,
                  includeSql || mode !== 'generate' ? currentSql : null,
                  connectionId,
                  automatic,
                  mode,
                  errorContext,
                ),
              );
      if (job && activity) {
        if (reply.ok)
          activity.finish(job, { detail: 'Model downloaded and verified. Available offline.' });
        else if (canceled.current) activity.canceled(job);
        else activity.fail(job, reply.error.message);
      }
      if (!alive.current || pending.current !== id) return;
      if (canceled.current && kind === 'generate') setError('Generation canceled.');
      else if (!reply.ok)
        setError(
          [
            reply.error.message,
            reply.error.code ? `(${reply.error.code})` : null,
            reply.error.detail,
            reply.error.hint,
          ]
            .filter(Boolean)
            .join(' '),
        );
      else if (kind === 'generate') {
        const value = reply.value as QuerySuggestion;
        if (mode === 'explain' && !value.explanation?.trim())
          setError('The model did not return an explanation. Try a shorter SQL selection.');
        else {
          setSuggestion(value);
          setAccepted(
            new Set(
              reviewing ? assistantChanges(currentSql, value.sql).map((change) => change.id) : [],
            ),
          );
        }
      }
      const fresh = await api.assistantStatus();
      if (alive.current && fresh.ok) setStatus(fresh.value);
    } catch (failure) {
      const message =
        failure instanceof Error ? failure.message : 'The assistant request could not finish.';
      if (job && activity) activity.fail(job, message);
      if (alive.current && pending.current === id) setError(message);
    } finally {
      stopProgress?.();
      if (pending.current === id) {
        pending.current = null;
        if (alive.current) {
          setOperation(null);
          setCanceling(false);
        }
      }
    }
  }
  async function connectSource() {
    if (pending.current || connectionPending.current) return;
    connectionPending.current = true;
    setConnectingSource(true);
    setError('');
    setSuggestion(null);
    try {
      const reply = await onConnect();
      if (alive.current && !reply.ok)
        setError(
          [reply.error.message, reply.error.code ? `(${reply.error.code})` : null]
            .filter(Boolean)
            .join(' '),
        );
    } catch {
      if (alive.current)
        setError(
          'The connection could not be completed. Your request is unchanged; try connecting again.',
        );
    } finally {
      connectionPending.current = false;
      if (alive.current) setConnectingSource(false);
    }
  }
  async function cancel() {
    if (!pending.current) return;
    canceled.current = true;
    setCanceling(true);
    const reply = await api.cancelAssistant(pending.current);
    if (alive.current && !reply.ok) {
      setError(reply.error.message);
      setCanceling(false);
    }
  }
  function changeModel(value: string) {
    setModelId(value);
    writeStorage('birdsql-local-model', value);
    setSuggestion(null);
    setError('');
  }
  function changeMode(value: AssistantMode) {
    setMode(value);
    setIncludeSql(value !== 'generate');
    setSuggestion(null);
    setError('');
  }
  function markBackgrounded() {
    backgrounding.current = true;
  }
  const filtered =
    schema?.tables.filter((table) =>
      `${table.schema}.${table.name}`.toLowerCase().includes(search.toLowerCase()),
    ) ?? [];

  return {
    dialog,
    status,
    modelId,
    prompt,
    setPrompt,
    mode,
    automatic,
    setAutomatic,
    selected,
    setSelected,
    contextOpen,
    setContextOpen,
    search,
    setSearch,
    includeSql,
    setIncludeSql,
    suggestion,
    setSuggestion,
    accepted,
    setAccepted,
    error,
    setError,
    operation,
    canceling,
    connectingSource,
    markBackgrounded,
    model,
    needsConnection,
    busy,
    contextError,
    effectivePrompt,
    reviewing,
    changes,
    preview,
    partial,
    filtered,
    perform,
    connectSource,
    cancel,
    changeModel,
    changeMode,
  };
}
