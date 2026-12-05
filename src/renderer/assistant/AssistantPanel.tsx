import { useCallback, useRef, useState } from 'react';
import {
  Activity,
  ArrowUp,
  ArrowUpRight,
  Braces,
  Check,
  CircleStop,
  Copy,
  Database,
  Eye,
  FileCode2,
  ListTree,
  LoaderCircle,
  Plus,
  RefreshCw,
  Settings2,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';
import type { AiProvider, AiProviderChoice, InstalledAssistantId } from '../../shared/ai';
import { api } from '../api';
import { AssistantContextPicker } from './AssistantContextPicker';
import { AssistantProviderMenu, type ProviderMenuOption } from './AssistantProviderMenu';
import { AssistantSources } from './AssistantSources';
import { AssistantMessage } from './AssistantMessage';
import type { AssistantReference } from './assistantReferences';
import {
  AssistantContextPreview,
  AssistantProposal,
  CapturedContext,
  phaseLabels,
} from './AssistantPanelSections';
import { useAssistantSession } from './useAssistantSession';
import type { AssistantPanelContext } from './assistantConversation';
import './assistant-panel.css';
import './assistant-composer.css';

export type { AssistantPanelContext } from './assistantConversation';

const loginCommands: Record<InstalledAssistantId, string> = {
  claude: 'claude auth login',
  codex: 'codex login',
  gemini: 'agy',
};

export interface AssistantPanelProps<Target> {
  context: AssistantPanelContext<Target> | null;
  getContext(prompt?: string): AssistantPanelContext<Target> | null;
  prepareContext?(
    snapshot: AssistantPanelContext<Target>,
    isCurrent: () => boolean,
  ): Promise<{ context: AssistantPanelContext<Target>; release?: () => Promise<void> }>;
  provider: AiProvider | null;
  providerChoice?: AiProviderChoice;
  providerLabel: string;
  providerOptions?: ProviderMenuOption[];
  installedAuth?: {
    installed: boolean;
    approved: boolean;
    authenticated: boolean | null;
    authDetail: string | null;
    binaryPath: string | null;
  } | null;
  authWarning?: string | null;
  recipient?: string;
  ready: boolean;
  unavailableReason?: string;
  visible: boolean;
  requestScopeKey?: string;
  onSelectProvider?(choice: AiProviderChoice): void;
  onAllowInstalled?(id: InstalledAssistantId): Promise<string | null>;
  onRefreshAi?(): Promise<unknown>;
  onConfigure(): void;
  onHide(): void;
  onApply(target: Target, sql: string): string | undefined;
  onOpenConsole(target: Target, sql: string): string | undefined;
  onRevealReference(target: Target, reference: AssistantReference): void;
  onBeforeSend?(): Promise<void>;
  onBusyChange?(busy: boolean): void;
}

export function AssistantPanel<Target>(props: AssistantPanelProps<Target>) {
  const {
    context,
    provider,
    providerChoice,
    providerLabel,
    providerOptions,
    installedAuth,
    authWarning,
    ready,
    unavailableReason,
    visible,
    onSelectProvider,
    onAllowInstalled,
    onRefreshAi,
    onConfigure,
    onHide,
    onApply,
    onOpenConsole,
  } = props;
  const [allowing, setAllowing] = useState(false);
  const [copiedLogin, setCopiedLogin] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [inspectOpen, setInspectOpen] = useState(false);
  const composer = useRef<HTMLTextAreaElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const resetUi = useCallback(() => {
    setPickerOpen(false);
    setInspectOpen(false);
    setCopiedLogin(false);
  }, []);
  const beforeSendUi = useCallback(() => {
    setPickerOpen(false);
  }, []);
  const {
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
  } = useAssistantSession({
    context,
    getContext: props.getContext,
    prepareContext: props.prepareContext,
    provider,
    ready,
    visible,
    requestScopeKey: props.requestScopeKey,
    onBeforeSend: props.onBeforeSend,
    onBusyChange: props.onBusyChange,
    composer,
    transcript,
    onResetUi: resetUi,
    onBeforeSendUi: beforeSendUi,
  });

  const hasSql = !!context?.request.currentSql.trim();
  const starters = [
    ...(context?.errorContext
      ? [
          {
            label: 'Fix current error',
            icon: Wrench,
            attachment: 'error' as const,
            prompt: 'Fix this SQL using the attached database error. Explain the correction.',
          },
        ]
      : []),
    ...(context?.planContext
      ? [
          {
            label: 'Explain query plan',
            icon: Activity,
            attachment: 'plan' as const,
            prompt:
              'Explain the attached PostgreSQL query plan. Identify the most expensive operations and distinguish estimates from measured execution times.',
          },
        ]
      : []),
    ...(context?.hasDataSource
      ? [
          {
            label: 'Explore schema',
            icon: ListTree,
            attachment: undefined,
            prompt:
              'Use the database catalog to describe the main tables in this schema and how they relate. Name the actual tables, key columns and declared foreign keys you inspected.',
          },
        ]
      : []),
    ...(hasSql
      ? [
          {
            label: 'Explain this SQL',
            icon: FileCode2,
            attachment: undefined,
            prompt: 'Explain this SQL and point out any important caveats.',
          },
          {
            label: 'Improve query',
            icon: Braces,
            attachment: undefined,
            prompt: 'Improve this query while preserving its result. Explain the changes.',
          },
        ]
      : []),
  ];

  if (!provider) return null;

  const destination = provider.kind === 'installed' ? providerLabel : 'Cloud';
  const statusTone: 'ready' | 'warning' | 'off' = !ready
    ? installedAuth?.installed && (!installedAuth.approved || installedAuth.authenticated === false)
      ? 'warning'
      : 'off'
    : authWarning
      ? 'warning'
      : 'ready';
  const installedId = provider.kind === 'installed' ? provider.provider : null;
  const availableTables = context?.availableTables ?? [];
  const canInlineAllow =
    !!installedId && !!installedAuth?.installed && !installedAuth.approved && !!onAllowInstalled;
  const showAuthBanner = !!installedId && !!authWarning;

  return (
    <section className="assistant-chat" aria-label="AI chat" hidden={!visible}>
      <header className="assistant-chat-heading">
        <Sparkles size={15} aria-hidden="true" />
        <div className="assistant-chat-identity">
          {providerOptions && providerChoice && onSelectProvider ? (
            <AssistantProviderMenu
              choice={providerChoice}
              label={providerLabel}
              tone={statusTone}
              options={providerOptions}
              disabled={busy}
              onSelect={onSelectProvider}
              onConfigure={onConfigure}
            />
          ) : (
            <span className="assistant-chat-provider" title={providerLabel}>
              <i className={ready ? 'ready' : ''} aria-hidden="true" />
              {providerLabel}
            </span>
          )}
        </div>
        <button
          className="icon-button"
          aria-label="New AI chat"
          title="New chat for this console"
          disabled={busy || !context}
          onClick={resetConversation}
        >
          <Plus size={15} />
        </button>
        <button
          className="icon-button"
          aria-label="Configure AI"
          title="Configure AI"
          onClick={onConfigure}
        >
          <Settings2 size={15} />
        </button>
        <button
          className="icon-button"
          aria-label="Hide AI chat"
          title="Hide AI chat"
          onClick={onHide}
        >
          <X size={15} />
        </button>
      </header>
      <span className="assistant-chat-completion-status" aria-live="polite" aria-atomic="true">
        {visible && completedTurnId && conversation.turns.at(-1)?.id === completedTurnId
          ? 'BirdSQL’s reply is ready in the conversation.'
          : ''}
      </span>
      <div
        className="assistant-chat-transcript"
        ref={transcript}
        role="log"
        aria-label="AI conversation"
        aria-live="off"
        onScroll={(event) => {
          const element = event.currentTarget;
          followOutput.current =
            element.scrollHeight - element.scrollTop - element.clientHeight < 80;
        }}
      >
        {!conversation.turns.length && (
          <div className="assistant-chat-empty">
            <h2>
              {context?.request.selectedSql ? 'Ask about your selection' : 'Ask about your SQL'}
            </h2>
            {starters.length ? (
              <div className="assistant-chat-starters">
                {starters.map(({ label, icon: Icon, prompt, attachment }) => (
                  <button
                    type="button"
                    key={label}
                    disabled={busy}
                    onClick={() => suggest(prompt, attachment)}
                  >
                    <Icon size={15} aria-hidden="true" />
                    <span>{label}</span>
                    <ArrowUpRight size={13} aria-hidden="true" />
                  </button>
                ))}
              </div>
            ) : (
              <p>
                {context ? 'Describe the query you want to write.' : 'Open a SQL console to begin.'}
              </p>
            )}
          </div>
        )}
        {conversation.omitted > 0 && (
          <p className="assistant-chat-history-note">
            Earlier messages were cleared from this conversation.
          </p>
        )}
        {conversation.turns.map((turn) => (
          <article className="assistant-chat-turn" key={turn.id}>
            <div className="assistant-chat-user">
              <strong>You</strong>
              <p>{turn.prompt}</p>
              <small>
                {turn.context.documentName} ·{' '}
                {turn.context.request.selectedSql ? 'Selected SQL' : 'Current SQL'}
                {turn.attachedError ? ' · Error' : ''}
                {turn.attachedPlan ? ' · Plan' : ''}
              </small>
              <CapturedContext turn={turn} />
            </div>
            <div className="assistant-chat-answer">
              <div className="assistant-chat-answer-header">
                <strong>
                  <Sparkles size={13} />
                  {providerLabel}
                </strong>
                {turn.state === 'complete' && turn.response && (
                  <span className="assistant-chat-answer-meta">
                    {(turn.response.elapsedMs / 1000).toFixed(1)}s
                    {turn.response.contextTables.length > 0 &&
                      ` · ${turn.response.contextTables.length} ${turn.response.contextTables.length === 1 ? 'table' : 'tables'}`}
                  </span>
                )}
              </div>
              {turn.text && (
                <AssistantMessage
                  text={turn.text}
                  tables={
                    turn.state === 'complete' && turn.response?.schemaInspected
                      ? turn.response.contextTables
                      : undefined
                  }
                  complete={
                    turn.response?.catalogTableCount === turn.response?.contextTables.length
                  }
                  onReveal={(ref) => props.onRevealReference(turn.context.target, ref)}
                />
              )}
              {turn.state === 'working' && (
                <p className="assistant-chat-working" role="status">
                  <LoaderCircle size={13} className="spin" />
                  {turn.phase && turn.phase !== 'generate'
                    ? phaseLabels[turn.phase]
                    : turn.text
                      ? 'Writing…'
                      : 'Thinking…'}
                </p>
              )}
              {turn.state === 'canceled' && (
                <p className="assistant-chat-history-note">
                  Stopped. This response was not applied.
                </p>
              )}
              {turn.error && (
                <p className="assistant-chat-error" role="alert">
                  {turn.error}
                </p>
              )}
              {turn.state === 'complete' && turn.response && (
                <>
                  <AssistantSources tables={turn.response.contextTables} onMention={mentionTable} />
                  {turn.response.validationError && !turn.response.sql && (
                    <p className="assistant-chat-validation invalid" role="status">
                      Database check failed: {turn.response.validationError}
                    </p>
                  )}
                  {turn.response.sql && (
                    <AssistantProposal
                      turn={turn}
                      onApply={onApply}
                      onOpenConsole={onOpenConsole}
                    />
                  )}
                </>
              )}
            </div>
          </article>
        ))}
      </div>
      {inspectOpen && context && (
        <AssistantContextPreview
          context={context}
          provider={provider}
          providerLabel={providerLabel}
          recipient={props.recipient}
          includeError={includeError}
          includePlan={includePlan}
          planPreview={planPreview}
          pinnedTables={provider.kind === 'local' ? undefined : pinnedRelations}
          previousMessages={previousMessages}
        />
      )}
      <form
        className="assistant-chat-composer"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        {canInlineAllow && (
          <div className="assistant-chat-setup-card" role="status">
            <p>
              <strong>Allow {providerLabel}</strong>
              <span>
                Sends your SQL draft, table structures, and attached diagnostics. Result rows and
                passwords are never sent.
              </span>
            </p>
            <div className="assistant-chat-setup-actions">
              <button
                type="button"
                className="primary-button"
                disabled={allowing}
                onClick={async () => {
                  if (!installedId || !onAllowInstalled) return;
                  setAllowing(true);
                  setError('');
                  try {
                    const problem = await onAllowInstalled(installedId);
                    if (problem) setError(problem);
                  } finally {
                    if (alive.current) setAllowing(false);
                  }
                }}
              >
                {allowing ? 'Allowing…' : `Allow ${providerLabel}`}
              </button>
              <button type="button" className="subtle-button" onClick={onConfigure}>
                AI settings
              </button>
            </div>
          </div>
        )}
        {!canInlineAllow && showAuthBanner && installedId && (
          <div className="assistant-chat-auth-banner" role="status">
            <div>
              <strong>Sign in required</strong>
              <span>{authWarning}</span>
            </div>
            <div className="assistant-chat-auth-actions">
              <button
                type="button"
                className="subtle-button"
                title={`Copy ${loginCommands[installedId]}`}
                onClick={() => {
                  void api.copyText(loginCommands[installedId]).then((reply) => {
                    if (reply.ok) setCopiedLogin(true);
                  });
                }}
              >
                {copiedLogin ? <Check size={12} /> : <Copy size={12} />}
                <code>{loginCommands[installedId]}</code>
              </button>
              {onRefreshAi && (
                <button
                  type="button"
                  className="icon-button"
                  aria-label="Refresh AI status"
                  title="Refresh status"
                  onClick={() => void onRefreshAi()}
                >
                  <RefreshCw size={12} />
                </button>
              )}
            </div>
          </div>
        )}
        {!canInlineAllow && !showAuthBanner && !ready && (
          <p className="assistant-chat-availability">
            {unavailableReason || 'Choose a ready model to start chatting.'}
            <button type="button" onClick={onConfigure}>
              Set up AI
            </button>
          </p>
        )}
        {error && (
          <p className="assistant-chat-error" role="alert">
            {error}
          </p>
        )}
        <div className="assistant-chat-input">
          {provider.kind !== 'local' && pickerOpen && context?.hasDataSource && (
            <AssistantContextPicker
              tables={availableTables}
              selectedKeys={conversation.pinnedTables}
              sourceName={context.sourceName}
              onChange={setPinnedTables}
              onClose={() => setPickerOpen(false)}
            />
          )}
          {context && (
            <div className="assistant-chat-attachments">
              {provider.kind !== 'local' && context.hasDataSource && (
                <div className="assistant-context-chip-group">
                  <button
                    type="button"
                    className={`assistant-context-chip assistant-context-tables-chip ${pinnedRelations.length ? 'active' : ''}`}
                    aria-label="Select table structures for AI context"
                    aria-expanded={pickerOpen}
                    disabled={busy}
                    onClick={() => setPickerOpen((open) => !open)}
                  >
                    <Database size={12} aria-hidden="true" />
                    <span>
                      {pinnedRelations.length
                        ? `${pinnedRelations.length} ${pinnedRelations.length === 1 ? 'table' : 'tables'}`
                        : availableTables.length
                          ? `All tables (${availableTables.length})`
                          : 'Auto schema'}
                    </span>
                  </button>
                  {pinnedRelations.length > 0 && (
                    <button
                      type="button"
                      className="assistant-context-chip-clear"
                      aria-label="Reset table context to Auto"
                      title="Reset to Auto schema"
                      disabled={busy}
                      onClick={() => setPinnedTables([])}
                    >
                      <X size={11} />
                    </button>
                  )}
                </div>
              )}
              <span className="assistant-context-chip" title={context.documentName}>
                <FileCode2 size={12} aria-hidden="true" />
                <span>{context.request.selectedSql ? 'Selection' : context.documentName}</span>
              </span>
              {context.errorContext && (
                <label className={`assistant-context-chip toggle ${includeError ? 'active' : ''}`}>
                  <input
                    type="checkbox"
                    aria-label="Include database error in AI chat"
                    checked={includeError}
                    disabled={busy}
                    onChange={(event) => toggleAttachment('error', event.currentTarget.checked)}
                  />
                  Error
                </label>
              )}
              {context.planContext && (
                <label className={`assistant-context-chip toggle ${includePlan ? 'active' : ''}`}>
                  <input
                    type="checkbox"
                    aria-label="Include query plan in AI chat"
                    checked={includePlan}
                    disabled={busy}
                    onChange={(event) => toggleAttachment('plan', event.currentTarget.checked)}
                  />
                  {planPreview && planPreview !== context.planContext ? 'Plan summary' : 'Plan'}
                </label>
              )}
              <button
                type="button"
                className={`assistant-context-chip assistant-context-inspect-chip ${inspectOpen ? 'active' : ''}`}
                aria-label="Review what will be sent"
                aria-expanded={inspectOpen}
                title="Preview prompt context"
                onClick={() => setInspectOpen((open) => !open)}
              >
                <Eye size={12} aria-hidden="true" />
                <span>Inspect</span>
              </button>
            </div>
          )}
          <textarea
            ref={composer}
            aria-label="AI chat message"
            placeholder={
              context?.request.selectedSql ? 'Ask about the selection…' : 'Ask about this query…'
            }
            rows={3}
            maxLength={6000}
            value={conversation.draft}
            disabled={!context}
            onChange={(event) =>
              changeConversation(scope, (current) => ({ ...current, draft: event.target.value }))
            }
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                event.preventDefault();
                event.stopPropagation();
                void send();
              }
            }}
          />
          <div className="assistant-chat-composer-actions">
            <span id="ai-chat-send-scope">
              {provider.kind === 'local'
                ? 'On this Mac'
                : context?.hasDataSource
                  ? `${destination} · SQL & schema`
                  : `${destination} · SQL & chat`}
            </span>
            <kbd aria-label="Command Return">⌘↵</kbd>
            {busy ? (
              <button
                type="button"
                className="subtle-button"
                disabled={canceling}
                onClick={() => void cancel()}
              >
                <CircleStop size={14} />
                {canceling ? 'Stopping…' : 'Stop'}
              </button>
            ) : (
              <button
                className="primary-button"
                type="submit"
                aria-label="Send AI message"
                aria-describedby={provider.kind !== 'local' ? 'ai-chat-send-scope' : undefined}
                disabled={!ready || !context || !conversation.draft.trim()}
              >
                <ArrowUp size={14} />
                Send
              </button>
            )}
          </div>
        </div>
      </form>
    </section>
  );
}
