import type { AssistantPanelContext } from '../assistant/AssistantPanel';
import type { AssistantReference } from '../assistant/assistantReferences';
import { aiInlineRequest, aiSchemaContext } from '../assistant/aiContext';
import type { InlineCompletionConfig } from '../editor/inlineCompletion';
import type { AssistantMode } from '../../shared/types';
import { captureAssistantTarget, replaceAssistantTarget } from '../assistant/assistantTarget';
import { redactAssistantError } from '../assistant/assistantReview';
import { parseQueryPlan } from '../editor/queryPlan';
import { useCallback, useEffect, useMemo } from 'react';
import type { ConnectionConfig, Reply } from '../../shared/types';
import { api, sessionApi, closeDatabaseSession } from '../api';
import { SessionController } from './sessionController';
import { connectionErrorText, sourceSettingsBlocked } from '../connections/connection';
import { sessionIdentity } from '../connections/connectionIdentity';
import { quoteIdentifier } from '../editor/completion';
import { definitionSymbol } from '../editor/definitionNavigation';
import { consoleSearchPath } from '../connections/useSourceCredentials';
import type { WorkbenchState } from './useWorkbenchState';
import type { WorkbenchProject } from './useWorkbenchProject';
import type { AiWorkspaceTarget, WorkbenchActionHandlers } from './workbenchActions';

export function useWorkbenchAssistant(
  workspace: Pick<
    WorkbenchState,
    'editor' | 'sessions' | 'sources' | 'results' | 'projects' | 'assistant' | 'dialogs'
  >,
  projectScope: Pick<
    WorkbenchProject,
    | 'currentProject'
    | 'projectBusy'
    | 'updates'
    | 'projects'
    | 'projectName'
    | 'externalDialog'
    | 'addTab'
    | 'navigation'
  >,
  handlers: Pick<
    WorkbenchActionHandlers,
    'refreshSchema' | 'reviewSourceSettings' | 'connect' | 'navigationFailure'
  >,
) {
  const { active, editor, tabsRef, cursor, currentId } = workspace.editor;
  const {
    pendingExecution,
    connection,
    profileId,
    validSessionSource,
    lastSchemaFailure,
    databaseSession,
    currentSessionConfig,
    databaseSessions,
    setSessionCleanupRevision,
    running,
    connecting,
    refreshing,
    metadata,
    executionOperation,
    profileIdRef,
    sessionTarget,
    lastConnectFailure,
    finishExecutionOperation,
  } = workspace.sessions;
  const {
    profiles,
    selectedSourceId,
    selectedConnectionConfig,
    schemaTargetLabel,
    profilesRef,
    ensureCredentials,
    sourceConfig,
    selectedMetadata,
  } = workspace.sources;
  const { statementIndex, gridBusy } = workspace.results;
  const { projectGeneration, closing, closingRef } = workspace.projects;
  const {
    assistantReturnFocus,
    setAssistantContext,
    ai,
    aiSessionCleanup,
    aiInlineRequests,
    aiInlineStatus,
    aiChatBusy,
    setAiInlineStatus,
    assistantContext,
    assistantContextRef,
  } = workspace.assistant;
  const { setSourceMenu, setStatusError } = workspace.dialogs;
  const { currentProject, projectBusy, updates, projects, projectName, externalDialog, addTab } =
    projectScope;
  const {
    navigationOrigin,
    navigationOwnerCurrent,
    navigateSymbol,
    invalidateCatalog,
    loadCatalog,
  } = projectScope.navigation;
  const { refreshSchema, reviewSourceSettings, connect, navigationFailure } = handlers;

  async function openAssistant(mode: AssistantMode = 'generate') {
    if (!currentProject || projectBusy || updates.open) return;
    assistantReturnFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    pendingExecution.current = null;
    setSourceMenu(false);
    const source = profiles.find((profile) => profile.id === selectedSourceId);
    const generation = projectGeneration.current;
    const target = active
      ? captureAssistantTarget(active.id, active.sql, editor.current?.location())
      : null;
    if (mode !== 'generate' && !target) return;
    const errorContext = redactAssistantError(active?.error);
    if (
      selectedMetadata?.catalog &&
      !selectedMetadata.catalog.complete &&
      connection &&
      profileId === selectedSourceId &&
      validSessionSource
    ) {
      await refreshSchema(profileId, true);
      if (lastSchemaFailure.current || generation !== projectGeneration.current) return;
    }
    const assistantSchema =
      connection && profileId === selectedSourceId && validSessionSource
        ? databaseSession.metadata
        : selectedMetadata;
    if (
      target &&
      !tabsRef.current.some((tab) => tab.id === target.tabId && tab.sql === target.document)
    ) {
      setStatusError('The SQL document changed while the assistant was opening. Select SQL again.');
      return;
    }
    setAssistantContext({
      mode,
      target,
      errorContext,
      generation: projectGeneration.current,
      projectId: currentProject.id,
      sourceId: selectedSourceId,
      sourceIdentity: source ? sessionIdentity(source.config) : null,
      schemaName: active?.schemaName ?? null,
      schema: assistantSchema ? structuredClone(assistantSchema) : null,
      sql: target ? target.document.slice(target.from, target.to) : '',
      sourceName: source?.config.name || 'No data source',
      connectionId:
        connection && validSessionSource && profileId === selectedSourceId
          ? connection.sessionId
          : null,
    });
  }

  const aiSourceIdentity = selectedConnectionConfig
    ? sessionIdentity(selectedConnectionConfig)
    : null;
  const aiConnectionId =
    connection && validSessionSource && profileId === selectedSourceId
      ? connection.sessionId
      : null;
  const aiChatConnectionId =
    selectedConnectionConfig &&
    (currentSessionConfig?.searchPath ?? null) ===
      consoleSearchPath(selectedConnectionConfig, active?.schemaName)
      ? aiConnectionId
      : null;
  const aiMetadataRevision = useMemo(() => {
    void selectedMetadata;
    return crypto.randomUUID();
  }, [selectedMetadata]);
  const aiScopeKey = JSON.stringify([
    currentProject?.id,
    active?.id,
    selectedSourceId,
    aiSourceIdentity,
    active?.schemaName,
    ai.provider?.kind === 'installed' ? ai.provider.provider : ai.provider,
    ai.choice === 'cloud' ? ai.cloud?.config : null,
  ]);
  const aiPlanContext = useMemo(() => {
    const plan = parseQueryPlan(active?.result?.statements[statementIndex]);
    return plan ? JSON.stringify(plan.raw) : null;
  }, [active?.result, statementIndex]);
  const getAiChatContext = useCallback(
    (prompt?: string): AssistantPanelContext<AiWorkspaceTarget> | null => {
      if (
        !ai.provider ||
        !active ||
        !currentProject ||
        closing ||
        projects.switching ||
        !projects.ready
      )
        return null;
      const snapshot = editor.current?.selectionSnapshot();
      const matches = snapshot?.sessionId === active.id && snapshot.document === active.sql;
      if (prompt !== undefined && !matches)
        throw new Error('The query selection is still changing. Try sending again.');
      const target = captureAssistantTarget(active.id, active.sql, matches ? snapshot : undefined);
      const currentSql = target.document.slice(target.from, target.to);
      return {
        scopeKey: aiScopeKey,
        preview: prompt === undefined,
        hasDataSource: !!selectedSourceId,
        availableTableCount: selectedMetadata?.tables.length ?? 0,
        projectName,
        sourceName: selectedConnectionConfig?.name || 'No data source',
        schemaTargetLabel: selectedConnectionConfig ? schemaTargetLabel : undefined,
        documentName: active.name,
        target: {
          target,
          projectId: currentProject.id,
          sourceId: selectedSourceId,
          sourceIdentity: aiSourceIdentity,
          schemaName: active.schemaName ?? null,
        },
        request: {
          ...(prompt === undefined
            ? { tables: [], foreignKeys: [], connectionId: aiChatConnectionId }
            : aiSchemaContext(currentSql, selectedMetadata, aiChatConnectionId, prompt)),
          searchPath: active.schemaName ? [active.schemaName] : [],
          currentSql,
          selectedSql: target.from !== 0 || target.to !== target.document.length,
        },
        errorContext: redactAssistantError(active.error),
        planContext: aiPlanContext,
      };
    },
    [
      ai.provider,
      active,
      currentProject,
      closing,
      projects.switching,
      projects.ready,
      editor,
      aiScopeKey,
      selectedSourceId,
      selectedMetadata,
      projectName,
      selectedConnectionConfig,
      schemaTargetLabel,
      aiSourceIdentity,
      aiChatConnectionId,
      aiPlanContext,
    ],
  );
  const aiChatContext = useMemo(() => {
    void cursor;
    return getAiChatContext();
  }, [getAiChatContext, cursor]);
  async function prepareAiChatContext(
    snapshot: AssistantPanelContext<AiWorkspaceTarget>,
    isCurrent: () => boolean,
  ) {
    const generation = projectGeneration.current;
    const owner = snapshot.target;
    const current = () =>
      isCurrent() &&
      generation === projectGeneration.current &&
      !closingRef.current &&
      !aiTargetError(owner);
    if (!current())
      throw new Error('The AI context changed before connecting. Send your message again.');
    if (!owner.sourceId || snapshot.request.connectionId) return { context: snapshot };
    const source = profilesRef.current.find((profile) => profile.id === owner.sourceId);
    if (!source) throw new Error('Choose an available data source before asking about its schema.');
    if (sourceSettingsBlocked(source))
      throw new Error(
        'Review this data source’s imported SSH settings in Data Sources before sending. Your message is retained.',
      );
    if (!(await ensureCredentials(source)))
      throw new Error(
        'Saved credentials could not be loaded. Check Keychain access or connect this data source, then send again.',
      );
    if (!current())
      throw new Error('The AI context changed while loading credentials. Send your message again.');
    const sessionId = crypto.randomUUID();
    const temporary = sessionApi(sessionId);
    let released = false;
    const release = async () => {
      if (released) return;
      released = true;
      const result = await closeDatabaseSession(sessionId);
      if (!result.ok && generation === projectGeneration.current) {
        databaseSessions.current.set(sessionId, new SessionController(sessionId, temporary));
        aiSessionCleanup.current.set(sessionId, 3);
        setSessionCleanupRevision((value) => value + 1);
      }
    };
    try {
      const nextConfig = sourceConfig(source, owner.schemaName);
      const response = await temporary.connect(nextConfig);
      if (!response.ok)
        throw new Error(
          `Could not read this data source’s schema. ${connectionErrorText(response.error, nextConfig)} Check Data Sources, then send again.`,
        );
      if (!current())
        throw new Error('The AI context changed while connecting. Send your message again.');
      return {
        context: {
          ...snapshot,
          request: { ...snapshot.request, connectionId: response.value.sessionId },
        },
        release,
      };
    } catch (error) {
      await release();
      throw error;
    }
  }
  function aiTargetError(owner: AiWorkspaceTarget): string | undefined {
    if (owner.projectId !== currentProject?.id)
      return 'The original project changed. Return to it before using this proposal.';
    const source = profilesRef.current.find((item) => item.id === owner.sourceId);
    if (owner.sourceId && (!source || sessionIdentity(source.config) !== owner.sourceIdentity))
      return 'The original data source changed. Generate a new proposal.';
  }
  function applyAiChat(owner: AiWorkspaceTarget, sql: string): string | undefined {
    const error = aiTargetError(owner);
    if (error) return error;
    const tab = tabsRef.current.find((item) => item.id === owner.target.tabId);
    if (
      !tab ||
      tab.definition ||
      tab.id !== currentId.current ||
      (tab.dataSourceId ?? null) !== owner.sourceId ||
      (tab.schemaName ?? null) !== owner.schemaName
    )
      return 'Return to the original query console to apply this proposal, or open it in a new console.';
    if (closingRef.current || projects.lockedRef.current || externalDialog || running || gridBusy)
      return 'Wait for the current operation to finish before applying this proposal.';
    try {
      replaceAssistantTarget(owner.target, tab.id, tab.sql, sql);
    } catch (error) {
      return error instanceof Error
        ? error.message
        : 'The original SQL changed. Generate a new proposal.';
    }
    editor.current?.selectRange(owner.target.from, owner.target.to);
    editor.current?.insert(sql);
    editor.current?.focus();
  }
  function openAiConsole(owner: AiWorkspaceTarget, sql: string): string | undefined {
    const error = aiTargetError(owner);
    if (error) return error;
    if (!addTab(sql, owner.sourceId, owner.schemaName))
      return 'The workspace is busy. Try opening this proposal again.';
  }
  function revealAiReference(owner: AiWorkspaceTarget, reference: AssistantReference) {
    const origin = navigationOrigin();
    if (
      !origin?.sourceId ||
      !navigationOwnerCurrent(origin) ||
      aiTargetError(owner) ||
      origin.sourceId !== owner.sourceId ||
      origin.tabId !== owner.target.tabId ||
      origin.schemaName !== owner.schemaName ||
      projects.lockedRef.current
    ) {
      setStatusError('Return to the original console and data source to open this reference.');
      return;
    }
    const symbol = definitionSymbol(reference, selectedMetadata);
    if (
      !selectedMetadata?.catalog?.stale &&
      symbol.tableInfo &&
      (reference.kind === 'table' || symbol.columnInfo)
    ) {
      navigateSymbol(symbol, true);
    } else {
      invalidateCatalog();
      void loadCatalog({ kind: 'definition', owner: origin, symbol });
    }
  }
  async function cancelInlineRequests() {
    await Promise.all([...aiInlineRequests.current].map((id) => api.cancelAssistant(id)));
  }
  const inlineRoute = ai.inlineProvider.kind === 'local' ? 'on this Mac' : 'cloud endpoint';
  const inlineSetupLabel =
    ai.choice === 'local' || ai.choice === 'cloud' ? 'Set up AI' : 'Set up local AI';
  const inlineStatusLabel = !ai.inlineEnabled
    ? 'AI paused'
    : !ai.inlineReady
      ? inlineSetupLabel
      : {
          idle: 'AI ready',
          thinking: 'AI completing…',
          suggestion: 'Tab to accept',
          error: 'AI unavailable',
        }[aiInlineStatus.state];
  const inlineStatusHint = !ai.inlineEnabled
    ? 'Automatic AI suggestions paused. Open AI settings.'
    : !ai.inlineReady
      ? ai.inlineUnavailable
      : `Automatic SQL suggestions · ${inlineRoute} · Tab accepts · Escape dismisses. Open AI settings.`;
  const inlineCompletion: InlineCompletionConfig = {
    enabled:
      ai.inlineEnabled &&
      ai.inlineReady &&
      !aiChatBusy &&
      !externalDialog &&
      !closing &&
      projects.ready &&
      !projects.switching &&
      !running &&
      !connecting &&
      !refreshing &&
      !gridBusy &&
      !active?.definition,
    scopeKey: JSON.stringify([
      aiScopeKey,
      aiConnectionId,
      aiMetadataRevision,
      ai.inlineEnabled,
      ai.inlineProvider,
      ai.inlineProvider.kind === 'cloud' ? ai.cloud?.revision : null,
    ]),
    request: async (document, caret, requestId) => {
      const request = aiInlineRequest(document, caret, selectedMetadata, aiConnectionId);
      if (!request) return null;
      aiInlineRequests.current.add(requestId);
      try {
        const response = await api.aiInline(requestId, ai.inlineProvider, request);
        if (!response.ok) throw new Error(response.error.message);
        return response.value.skipped ? null : response.value.text;
      } finally {
        aiInlineRequests.current.delete(requestId);
      }
    },
    cancel: (id) => api.cancelAssistant(id),
    onStatus: (state, message) =>
      setAiInlineStatus((previous) =>
        previous.state === state && previous.message === message ? previous : { state, message },
      ),
  };

  function closeAssistant() {
    setAssistantContext(null);
    requestAnimationFrame(() => {
      if (assistantReturnFocus.current?.isConnected) assistantReturnFocus.current.focus();
      else editor.current?.focus();
    });
  }

  useEffect(() => {
    if (!assistantContext || assistantContext.generation !== projectGeneration.current) return;
    const source = profiles.find((profile) => profile.id === assistantContext.sourceId);
    if (
      !connection ||
      profileId !== assistantContext.sourceId ||
      !validSessionSource ||
      !source ||
      sessionIdentity(source.config) !== assistantContext.sourceIdentity
    ) {
      if (assistantContext.connectionId)
        setAssistantContext((previous) =>
          previous === assistantContext ? { ...previous, connectionId: null } : previous,
        );
      return;
    }
    if (!metadata || (metadata.catalog && !metadata.catalog.complete)) return;
    if (
      assistantContext.connectionId === connection.sessionId &&
      assistantContext.schema === metadata
    )
      return;
    setAssistantContext((previous) =>
      previous === assistantContext
        ? { ...previous, connectionId: connection.sessionId, schema: metadata }
        : previous,
    );
  }, [
    assistantContext,
    connection,
    metadata,
    profileId,
    profiles,
    validSessionSource,
    projectGeneration,
    setAssistantContext,
  ]);

  async function connectAssistantSource(supplied?: ConnectionConfig): Promise<Reply<void>> {
    const previous = assistantContextRef.current;
    const source = profilesRef.current.find((profile) => profile.id === previous?.sourceId);
    const context =
      supplied && previous && source && sessionIdentity(supplied) === sessionIdentity(source.config)
        ? {
            ...previous,
            sourceIdentity: sessionIdentity(source.config),
            sourceName: source.config.name,
            connectionId: null,
            schema: null,
          }
        : previous;
    const current = () =>
      context &&
      assistantContextRef.current?.sourceId === context.sourceId &&
      assistantContextRef.current?.generation === context.generation &&
      projectGeneration.current === context.generation &&
      profilesRef.current.some(
        (profile) =>
          profile.id === source?.id && sessionIdentity(profile.config) === context.sourceIdentity,
      );
    if (!context || !source || !current())
      return {
        ok: false,
        error: {
          message:
            'The data source or project changed. Reopen the assistant in the intended source.',
        },
      };
    if (context !== previous) {
      assistantContextRef.current = context;
      setAssistantContext(context);
    }
    if (
      executionOperation.current ||
      running ||
      refreshing ||
      projects.switching ||
      !projects.ready
    )
      return {
        ok: false,
        error: {
          message: 'Wait for the current database operation to finish, then connect again.',
        },
      };
    if (sourceSettingsBlocked(source)) {
      reviewSourceSettings(source, { sourceId: source.id, kind: 'assistant' });
      return {
        ok: false,
        error: {
          message:
            'Review this data source’s imported SSH settings before connecting. Your request is retained.',
        },
      };
    }
    executionOperation.current = true;
    try {
      if (!supplied && !(await ensureCredentials(source)))
        return {
          ok: false,
          error: {
            message:
              'Saved credentials could not be loaded. Check macOS Keychain access and try connecting again.',
          },
        };
      if (!current())
        return {
          ok: false,
          error: { message: 'The assistant context changed before connecting.' },
        };
      const nextConfig = supplied
        ? {
            ...supplied,
            searchPath: context.schemaName
              ? quoteIdentifier(context.schemaName)
              : supplied.searchPath,
          }
        : sourceConfig(source, context.schemaName);
      if (
        profileIdRef.current === source.id &&
        sessionTarget.current === sessionIdentity(nextConfig)
      ) {
        await refreshSchema(source.id, true);
        return lastSchemaFailure.current
          ? { ok: false, error: lastSchemaFailure.current }
          : { ok: true, value: undefined };
      }
      if (!(await connect(nextConfig, source.id, true))) {
        const error = lastConnectFailure.current ?? {
          message: 'Commit, roll back, or revert pending changes before changing connections.',
        };
        if (lastConnectFailure.current) navigationFailure(error, source, 'assistant');
        return { ok: false, error };
      }
      if (!current())
        return { ok: false, error: { message: 'The assistant context changed while connecting.' } };
      if (databaseSession.metadata?.catalog && !databaseSession.metadata.catalog.complete)
        await refreshSchema(source.id, true);
      if (lastSchemaFailure.current) return { ok: false, error: lastSchemaFailure.current };
      return { ok: true, value: undefined };
    } finally {
      finishExecutionOperation();
    }
  }

  function replaceSuggestedQuery(sql: string): string | undefined {
    const context = assistantContextRef.current;
    if (
      !context?.target ||
      context.generation !== projectGeneration.current ||
      context.projectId !== currentProject?.id
    )
      return 'The original project changed. Reopen the assistant.';
    const tab = tabsRef.current.find((item) => item.id === context.target?.tabId);
    const source = profilesRef.current.find((item) => item.id === context.sourceId);
    if (
      !tab ||
      tab.definition ||
      tab.id !== currentId.current ||
      tab.dataSourceId !== context.sourceId ||
      (tab.schemaName ?? null) !== context.schemaName ||
      (context.sourceId && (!source || sessionIdentity(source.config) !== context.sourceIdentity))
    )
      return 'The original console or data source changed. Open the suggestion in a new console.';
    try {
      replaceAssistantTarget(context.target, tab.id, tab.sql, sql);
    } catch (error) {
      return error instanceof Error
        ? error.message
        : 'The SQL document changed. Generate a new suggestion.';
    }
    editor.current?.selectRange(context.target.from, context.target.to);
    editor.current?.insert(sql);
    closeAssistant();
  }

  function applySuggestedQuery(sql: string): string | undefined {
    if (
      !assistantContext ||
      assistantContext.generation !== projectGeneration.current ||
      assistantContext.projectId !== currentProject?.id
    )
      return 'The project changed. Reopen the assistant in the intended project.';
    const source = profiles.find((profile) => profile.id === assistantContext.sourceId);
    if (
      assistantContext.sourceId &&
      (!source || sessionIdentity(source.config) !== assistantContext.sourceIdentity)
    )
      return 'The data source changed. Reopen the assistant before using this suggestion.';
    if (!addTab(sql, assistantContext.sourceId, assistantContext.schemaName))
      return 'The workspace is busy. Try opening the suggestion again.';
    setAssistantContext(null);
    requestAnimationFrame(() => editor.current?.focus());
  }

  return {
    openAssistant,
    aiChatConnectionId,
    aiMetadataRevision,
    aiScopeKey,
    getAiChatContext,
    aiChatContext,
    prepareAiChatContext,
    applyAiChat,
    openAiConsole,
    revealAiReference,
    cancelInlineRequests,
    inlineStatusLabel,
    inlineStatusHint,
    inlineCompletion,
    closeAssistant,
    connectAssistantSource,
    replaceSuggestedQuery,
    applySuggestedQuery,
  };
}

export type WorkbenchAssistant = ReturnType<typeof useWorkbenchAssistant>;
