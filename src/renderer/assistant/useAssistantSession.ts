import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { AiChatRequest, AiChatResponse, AiProvider } from '../../shared/ai';
import { api } from '../api';
import { parseTableKeys } from './AssistantContextPicker';
import { chatPlanAttachment } from './AssistantPanelSections';
import {
  appendAssistantTurn,
  assistantResponseProse,
  emptyAssistantConversation,
  prepareAssistantConversation,
  updateAssistantTurn,
  type AssistantConversation,
  type AssistantConversationTurn,
  type AssistantPanelContext,
} from './assistantConversation';

export type Attachment = 'error' | 'plan';
export type DraftConversation<Target> = AssistantConversation<Target> & {
  starterAttachment?: Attachment;
};

export interface AssistantSessionOptions<Target> {
  context: AssistantPanelContext<Target> | null;
  getContext(prompt?: string): AssistantPanelContext<Target> | null;
  prepareContext?(
    snapshot: AssistantPanelContext<Target>,
    isCurrent: () => boolean,
  ): Promise<{ context: AssistantPanelContext<Target>; release?: () => Promise<void> }>;
  provider: AiProvider | null;
  ready: boolean;
  visible: boolean;
  requestScopeKey?: string;
  onBeforeSend?(): Promise<void>;
  onBusyChange?(busy: boolean): void;
  composer: RefObject<HTMLTextAreaElement | null>;
  transcript: RefObject<HTMLDivElement | null>;
  onResetUi(): void;
  onBeforeSendUi(): void;
}

export function useAssistantSession<Target>(options: AssistantSessionOptions<Target>) {
  const { context, provider, ready, visible, composer, transcript } = options;
  const scope = context?.scopeKey ?? '';
  const requestScopeKey = options.requestScopeKey ?? scope;
  const providerKey = JSON.stringify(provider);
  const latest = useRef(options);
  latest.current = options;

  const [conversations, setConversations] = useState<Record<string, DraftConversation<Target>>>({});
  const conversationsRef = useRef(conversations);
  conversationsRef.current = conversations;
  const [busy, setBusy] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const [error, setError] = useState('');
  const [completedTurnId, setCompletedTurnId] = useState<string | null>(null);
  const pending = useRef<{
    id: string;
    scope: string;
    requestScopeKey: string;
    providerKey: string;
    canceled: boolean;
  } | null>(null);
  const alive = useRef(true);
  const followOutput = useRef(true);
  const streamReady = useRef<Promise<void>>(Promise.resolve());

  const conversation: DraftConversation<Target> =
    conversations[scope] ?? emptyAssistantConversation<Target>();
  const includeError = conversation.includeError || conversation.starterAttachment === 'error';
  const includePlan = conversation.includePlan || conversation.starterAttachment === 'plan';
  const pinnedRelations = useMemo(
    () => parseTableKeys(conversation.pinnedTables),
    [conversation.pinnedTables],
  );
  const planPreview = useMemo(
    () => (includePlan ? chatPlanAttachment(context?.planContext) : null),
    [includePlan, context?.planContext],
  );

  const changeConversation = useCallback(
    (key: string, update: (current: DraftConversation<Target>) => DraftConversation<Target>) => {
      setConversations((previous) => {
        const next = {
          ...previous,
          [key]: update(previous[key] ?? emptyAssistantConversation<Target>()),
        };
        for (const expired of Object.keys(next)
          .filter((item) => item !== key && item !== pending.current?.scope)
          .slice(0, Math.max(0, Object.keys(next).length - 24)))
          delete next[expired];
        conversationsRef.current = next;
        return next;
      });
    },
    [],
  );

  useEffect(() => {
    alive.current = true;
    let stop: (() => void) | undefined;
    streamReady.current = api
      .onAiChatDelta((event) => {
        const operation = pending.current;
        if (!alive.current || !operation || operation.canceled || operation.id !== event.requestId)
          return;
        if (
          latest.current.context?.scopeKey !== operation.scope ||
          (latest.current.requestScopeKey ?? latest.current.context?.scopeKey) !==
            operation.requestScopeKey ||
          JSON.stringify(latest.current.provider) !== operation.providerKey
        )
          return;
        changeConversation(operation.scope, (current) =>
          updateAssistantTurn(current, operation.id, {
            text: event.phase === 'inspect' || event.phase === 'review' ? '' : event.text,
            ...(event.phase ? { phase: event.phase } : {}),
          }),
        );
      })
      .then((value) => {
        if (alive.current) stop = value;
        else value();
      })
      .catch(() => {
        throw new Error('AI response streaming could not connect. Reopen BirdSQL to retry.');
      });
    void streamReady.current.catch(() => undefined);
    return () => {
      alive.current = false;
      stop?.();
      if (pending.current) {
        pending.current.canceled = true;
        void api.cancelAssistant(pending.current.id);
      }
      latest.current.onBusyChange?.(false);
    };
  }, [changeConversation]);

  const cancel = useCallback(
    async (operation = pending.current) => {
      if (!operation || operation.canceled) return;
      operation.canceled = true;
      if (pending.current === operation) setCanceling(true);
      changeConversation(operation.scope, (current) =>
        updateAssistantTurn(current, operation.id, { state: 'canceled' }),
      );
      const reply = await api.cancelAssistant(operation.id);
      if (
        alive.current &&
        !reply.ok &&
        latest.current.context?.scopeKey === operation.scope &&
        (latest.current.requestScopeKey ?? latest.current.context?.scopeKey) ===
          operation.requestScopeKey &&
        JSON.stringify(latest.current.provider) === operation.providerKey
      )
        setError(reply.error.message);
    },
    [changeConversation],
  );

  useEffect(() => {
    setError('');
    latest.current.onResetUi();
    followOutput.current = true;
    const operation = pending.current;
    if (
      operation &&
      (operation.scope !== scope ||
        operation.requestScopeKey !== requestScopeKey ||
        operation.providerKey !== providerKey)
    ) {
      pending.current = null;
      setBusy(false);
      setCanceling(false);
      latest.current.onBusyChange?.(false);
      if (!operation.canceled) void cancel(operation);
    }
  }, [scope, providerKey, requestScopeKey, cancel]);

  useEffect(() => {
    setCompletedTurnId(null);
  }, [visible, scope, providerKey, requestScopeKey]);

  useEffect(() => {
    if (visible && followOutput.current && transcript.current)
      transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [conversation, visible, transcript]);

  async function send() {
    const selectedProvider = latest.current.provider;
    if (pending.current || !latest.current.ready || !selectedProvider) return;
    const draft = conversationsRef.current[latest.current.context?.scopeKey ?? '']?.draft ?? '';
    let captured: AssistantPanelContext<Target> | null;
    try {
      captured = latest.current.getContext(draft);
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : 'The query context changed. Try sending again.',
      );
      return;
    }
    if (!captured) {
      setError('Open a SQL console to start a conversation.');
      return;
    }
    const current: DraftConversation<Target> =
      conversationsRef.current[captured.scopeKey] ?? emptyAssistantConversation<Target>();
    let history: Pick<AiChatRequest, 'messages' | 'previousRelations'>;
    try {
      history = prepareAssistantConversation(current.turns, current.draft, captured.scopeKey);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The message could not be prepared.');
      return;
    }
    const pinned = parseTableKeys(current.pinnedTables);
    const attachedError =
      (current.includeError || current.starterAttachment === 'error') && !!captured.errorContext;
    const attachedPlan =
      (current.includePlan || current.starterAttachment === 'plan') && !!captured.planContext;
    const planContext = attachedPlan ? chatPlanAttachment(captured.planContext) : null;
    if (attachedPlan && !planContext) {
      setError(
        'This plan is too large to summarize. Clear the Plan attachment to send this message.',
      );
      return;
    }
    const snapshot = structuredClone({
      ...captured,
      request: {
        ...captured.request,
        ...(pinned.length ? { pinnedRelations: pinned } : {}),
      },
      errorContext: attachedError ? captured.errorContext : null,
      planContext,
    });
    const operation = {
      id: crypto.randomUUID(),
      scope: snapshot.scopeKey,
      requestScopeKey: latest.current.requestScopeKey ?? snapshot.scopeKey,
      providerKey: JSON.stringify(latest.current.provider),
      canceled: false,
    };
    pending.current = operation;
    const prepareContext = latest.current.prepareContext;
    const beforeSend = latest.current.onBeforeSend;
    const isCurrent = () =>
      alive.current &&
      pending.current === operation &&
      !operation.canceled &&
      latest.current.context?.scopeKey === operation.scope &&
      (latest.current.requestScopeKey ?? latest.current.context?.scopeKey) ===
        operation.requestScopeKey &&
      JSON.stringify(latest.current.provider) === operation.providerKey;
    const markCanceled = () => {
      if (alive.current)
        changeConversation(operation.scope, (value) =>
          updateAssistantTurn(value, operation.id, { state: 'canceled' }),
        );
    };
    let release: (() => Promise<void>) | undefined;
    setBusy(true);
    setCanceling(false);
    latest.current.onBeforeSendUi();
    setError('');
    followOutput.current = true;
    latest.current.onBusyChange?.(true);
    const turn: AssistantConversationTurn<Target> = {
      id: operation.id,
      prompt: history.messages.at(-1)!.content,
      context: snapshot,
      attachedError,
      attachedPlan,
      state: 'working',
      text: '',
      phase: prepareContext ? 'prepare' : 'generate',
    };
    changeConversation(operation.scope, (value) => ({
      ...appendAssistantTurn(value, turn),
      starterAttachment: undefined,
    }));
    const restoreFailedDraft = (message: string) =>
      changeConversation(operation.scope, (value) => ({
        ...updateAssistantTurn(value, operation.id, { state: 'error', error: message }),
        draft: value.draft || turn.prompt,
        starterAttachment: value.draft ? value.starterAttachment : current.starterAttachment,
      }));
    try {
      await streamReady.current;
      if (!isCurrent()) {
        markCanceled();
        return;
      }
      await beforeSend?.();
      if (!isCurrent()) {
        markCanceled();
        return;
      }
      let prepared = snapshot;
      if (prepareContext) {
        const preparation = await prepareContext(snapshot, isCurrent);
        release = preparation.release;
        if (!isCurrent()) {
          markCanceled();
          return;
        }
        prepared = preparation.context;
        changeConversation(operation.scope, (value) =>
          updateAssistantTurn(value, operation.id, {
            context: prepared,
            phase: prepared.request.connectionId ? 'schema' : 'generate',
          }),
        );
      }
      const request: AiChatRequest = {
        ...prepared.request,
        ...history,
        ...(pinned.length ? { pinnedRelations: pinned } : {}),
        errorContext: turn.attachedError ? snapshot.errorContext : null,
        planContext: turn.attachedPlan ? snapshot.planContext : null,
      };
      const reply = await api.aiChat(operation.id, selectedProvider, request);
      if (!isCurrent()) {
        markCanceled();
        return;
      }
      if (!reply.ok) {
        restoreFailedDraft(reply.error.message);
        return;
      }
      const response: AiChatResponse = reply.value;
      changeConversation(operation.scope, (value) =>
        updateAssistantTurn(value, operation.id, {
          state: 'complete',
          text: assistantResponseProse(response.text, response.sql),
          response,
        }),
      );
      if (latest.current.visible) setCompletedTurnId(operation.id);
    } catch (failure) {
      if (isCurrent())
        restoreFailedDraft(
          failure instanceof Error ? failure.message : 'The AI request could not be completed.',
        );
      else markCanceled();
    } finally {
      try {
        await release?.();
      } catch (failure) {
        if (alive.current && latest.current.context?.scopeKey === operation.scope)
          setError(
            failure instanceof Error
              ? failure.message
              : 'The temporary AI database connection could not close.',
          );
      } finally {
        if (pending.current === operation) {
          pending.current = null;
          if (alive.current) {
            setBusy(false);
            setCanceling(false);
            latest.current.onBusyChange?.(false);
          }
        }
      }
    }
  }

  function suggest(draft: string, attachment?: Attachment) {
    changeConversation(scope, (current) => ({ ...current, draft, starterAttachment: attachment }));
    composer.current?.focus();
  }

  function toggleAttachment(attachment: Attachment, checked: boolean) {
    changeConversation(scope, (current) => ({
      ...current,
      [attachment === 'plan' ? 'includePlan' : 'includeError']: checked,
      starterAttachment:
        current.starterAttachment === attachment ? undefined : current.starterAttachment,
    }));
  }

  function setPinnedTables(keys: string[]) {
    changeConversation(scope, (current) => ({ ...current, pinnedTables: keys }));
  }

  function mentionTable(name: string) {
    const draft = conversation.draft;
    const next = `${draft}${draft && !/\s$/.test(draft) ? ' ' : ''}${name}`;
    if (next.length > 6000) {
      setError('Shorten your message to make room for the table name.');
      return;
    }
    setError('');
    changeConversation(scope, (current) => ({ ...current, draft: next }));
    composer.current?.focus();
  }

  function resetConversation() {
    changeConversation(scope, () => emptyAssistantConversation<Target>());
    setError('');
    latest.current.onResetUi();
    composer.current?.focus();
  }

  const providerKind = provider?.kind;
  const previousMessages = useMemo(() => {
    if (
      !providerKind ||
      providerKind === 'local' ||
      !conversation.draft.trim() ||
      !conversation.turns.length
    )
      return [];
    try {
      return prepareAssistantConversation(
        conversation.turns,
        conversation.draft,
        scope,
      ).messages.slice(0, -1);
    } catch {
      return [];
    }
  }, [providerKind, conversation.draft, conversation.turns, scope]);

  return {
    alive,
    scope,
    conversation,
    busy,
    canceling,
    error,
    setError,
    completedTurnId,
    includeError,
    includePlan,
    pinnedRelations,
    planPreview,
    previousMessages,
    changeConversation,
    cancel,
    send,
    suggest,
    toggleAttachment,
    setPinnedTables,
    mentionTable,
    resetConversation,
    followOutput,
    ready,
  };
}
