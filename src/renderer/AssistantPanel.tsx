import { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, ArrowUpRight, Braces, ListTree, Wrench, ArrowUp, Check, ChevronDown, CircleStop, Copy, Database, FileCode2, LoaderCircle, Plus, Settings2, Sparkles, X } from 'lucide-react';
import type { AiChatPhase, AiChatRequest, AiChatResponse, AiProvider } from '../shared/ai';
import { api } from './api';
import { AssistantDiff } from './AssistantDiff';
import { AssistantSources } from './AssistantSources';
import { AssistantSql } from './AssistantSql';
import { AssistantMessage } from './AssistantMessage';
import type { AssistantReference } from './assistantReferences';
import { flattenQueryPlan, parseQueryPlan, queryPlanWarnings } from './queryPlan';
import { applyAssistantChanges, assistantChanges } from './assistantReview';
import { appendAssistantTurn, prepareAssistantConversation, assistantResponseProse, emptyAssistantConversation, updateAssistantTurn, type AssistantConversation, type AssistantConversationTurn, type AssistantPanelContext } from './assistantConversation';
import './assistant-panel.css';

export type { AssistantPanelContext } from './assistantConversation';

type Attachment = 'error' | 'plan';
type DraftConversation<Target> = AssistantConversation<Target> & { starterAttachment?: Attachment };

const planLimit = 8000;
const utf8 = new TextEncoder();

function chatPlanAttachment(raw: string | null | undefined): string | null {
  if (!raw || (raw.length <= planLimit && utf8.encode(raw).length <= planLimit)) return raw ?? null;
  const plan = parseQueryPlan(raw);
  if (!plan) return null;
  const nodes = flattenQueryPlan(plan.roots);
  const lines = [`Query plan summary · ${nodes.length} operations`];
  if (plan.planningTime !== null) lines.push(`Planning time: ${plan.planningTime} ms`);
  if (plan.executionTime !== null) lines.push(`Execution time: ${plan.executionTime} ms`);
  let bytes = utf8.encode(lines.join('\n')).length;
  for (const [index, node] of nodes.entries()) {
    const fields = [`${node.id} ${node.type.slice(0, 128)}`];
    if (node.relation) fields.push(node.relation.slice(0, 256));
    if (node.totalCost !== null) fields.push(`total cost ${node.totalCost}`);
    if (node.estimatedRows !== null) fields.push(`estimated rows ${node.estimatedRows}`);
    if (node.actualRows !== null) fields.push(`actual rows ${node.actualRows}`);
    if (node.actualTime !== null) fields.push(`actual total time ${node.actualTime} ms`);
    if (node.loops !== null) fields.push(`loops ${node.loops}`);
    fields.push(...queryPlanWarnings(node));
    const line = fields.join(' · ');
    const nextBytes = bytes + 1 + utf8.encode(line).length;
    const omitted = `${nodes.length - index} additional operations omitted.`;
    if (nextBytes + 1 + omitted.length > planLimit) {
      lines.push(omitted);
      break;
    }
    lines.push(line);
    bytes = nextBytes;
  }
  return lines.join('\n');
}

const phaseLabels = { prepare: 'Connecting and reading schema…', schema: 'Reading database schema…', discover: 'Finding relevant tables…', inspect: 'Inspecting relevant tables…', generate: 'Thinking…', review: 'Reviewing query logic…', validate: 'Checking SQL…', repair: 'Correcting SQL…' } satisfies Record<AiChatPhase | 'prepare', string>;

export interface AssistantPanelProps<Target> {
  context: AssistantPanelContext<Target> | null;
  getContext(prompt?: string): AssistantPanelContext<Target> | null;
  prepareContext?(snapshot: AssistantPanelContext<Target>, isCurrent: () => boolean): Promise<{ context: AssistantPanelContext<Target>; release?: () => Promise<void> }>;
  provider: AiProvider | null;
  providerLabel: string;
  recipient?: string;
  ready: boolean;
  unavailableReason?: string;
  visible: boolean;
  requestScopeKey?: string;
  onConfigure(): void;
  onHide(): void;
  onApply(target: Target, sql: string): string | undefined;
  onOpenConsole(target: Target, sql: string): string | undefined;
  onRevealReference(target: Target, reference: AssistantReference): void;
  onBeforeSend?(): Promise<void>;
  onBusyChange?(busy: boolean): void;
}

function CapturedContext<Target>({ turn }: { turn: AssistantConversationTurn<Target> }) {
  const { context, response } = turn;
  const tables = response?.contextTables ?? [];
  const inspected = response?.schemaInspected;
  return <details className="assistant-chat-turn-context">
    <summary>Context used<ChevronDown size={11} /></summary>
    <div>
      <p>{context.projectName} · {context.sourceName}</p>
      <p>{context.documentName} · {context.request.selectedSql ? 'Selected SQL' : 'Current SQL'} · {context.schemaTargetLabel ?? 'PostgreSQL'}</p>
      <pre>{context.request.currentSql || 'Empty SQL draft'}</pre>
      {response ? <p>
        {inspected ? 'Database schema inspected' : 'Database schema was not inspected'}
        {inspected && response.catalogTableCount != null && ` · ${response.catalogTableCount} tables found`}.{' '}
        {tables.length} table {tables.length === 1 ? 'definition' : 'definitions'} supplied for the final answer.
      </p> : <p>Database schema is read when a data source is selected.</p>}
      {turn.attachedError && <details><summary>Database error included</summary><pre>{context.errorContext}</pre></details>}
      {turn.attachedPlan && <details><summary>Query plan included</summary><pre>{context.planContext}</pre></details>}
    </div>
  </details>;
}

function AssistantProposal<Target>({ turn, onApply, onOpenConsole }: Pick<AssistantPanelProps<Target>, 'onApply' | 'onOpenConsole'> & { turn: AssistantConversationTurn<Target> }) {
  const response = turn.response!;
  const original = turn.context.request.currentSql;
  const changes = assistantChanges(original, response.sql!);
  const [selected, setSelected] = useState(() => new Set(changes.map(change => change.id)));
  const [error, setError] = useState('');
  const [applied, setApplied] = useState(false);
  const [copied, setCopied] = useState(false);
  const preview = applyAssistantChanges(original, changes, selected);
  const partial = selected.size !== changes.length;
  const incompleteCheck = !!turn.context.request.connectionId && (!response.schemaInspected || !response.validated) && !response.validationError;
  const invalid = !!response.validationError || incompleteCheck;
  const accept = (action: (target: Target, sql: string) => string | undefined, applying: boolean) => {
    const error = action(turn.context.target, preview);
    setError(error ?? '');
    if (!error && applying) setApplied(true);
  };
  return <section className="assistant-chat-proposal" aria-label="SQL proposal">
    <div className="assistant-chat-proposal-heading"><FileCode2 size={14} /><strong>Proposed SQL</strong></div>
    <pre aria-label="Proposed SQL"><AssistantSql sql={preview} /></pre>
    {original.trim() && changes.length > 0 && <details><summary>Review {changes.length} {changes.length === 1 ? 'change' : 'changes'}<ChevronDown size={13} /></summary><AssistantDiff changes={changes} selected={selected} onChange={value => { setSelected(value); setApplied(false); setCopied(false); setError(''); }} /></details>}
    <p className={`assistant-chat-validation ${invalid ? 'invalid' : ''}`} role="status">{response.validationError ? `Database check failed: ${response.validationError}` : incompleteCheck ? 'The database check did not finish. Send the request again.' : partial ? 'Selected changes have not been checked against PostgreSQL. SQL was not executed.' : response.validated ? 'Syntax and references checked by PostgreSQL. Query logic is not verified. SQL was not executed.' : 'Not checked against PostgreSQL. Review before running. SQL was not executed.'}</p>
    <div className="assistant-chat-proposal-actions"><button className="primary-button" disabled={invalid || applied || !selected.size || preview === original} onClick={() => accept(onApply, true)}>{applied ? <><Check size={13} />Applied</> : 'Apply changes'}</button><button className="subtle-button" disabled={invalid || !preview.trim()} onClick={() => accept(onOpenConsole, false)}>New console</button><button className="icon-button" aria-label="Copy proposed SQL" title={copied ? 'Copied' : 'Copy SQL'} onClick={() => { void api.copyText(preview).then(reply => { if (reply.ok) setCopied(true); else setError(reply.error.message); }); }}>{copied ? <Check size={13} /> : <Copy size={13} />}</button></div>
    {error && <p className="assistant-chat-error" role="alert">{error}</p>}
  </section>;
}

export function AssistantPanel<Target>(props: AssistantPanelProps<Target>) {
  const { context, provider, providerLabel, ready, unavailableReason, visible, onConfigure, onHide, onApply, onOpenConsole } = props;
  const scope = context?.scopeKey ?? '';
  const requestScopeKey = props.requestScopeKey ?? scope;
  const providerKey = JSON.stringify(provider);
  const latest = useRef(props); latest.current = props;
  const [conversations, setConversations] = useState<Record<string, DraftConversation<Target>>>({});
  const conversationsRef = useRef(conversations); conversationsRef.current = conversations;
  const [busy, setBusy] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const [error, setError] = useState('');
  const [completedTurnId, setCompletedTurnId] = useState<string | null>(null);
  const pending = useRef<{ id: string; scope: string; requestScopeKey: string; providerKey: string; canceled: boolean } | null>(null);
  const alive = useRef(true);
  const composer = useRef<HTMLTextAreaElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const followOutput = useRef(true);
  const streamReady = useRef<Promise<void>>(Promise.resolve());
  const conversation: DraftConversation<Target> = conversations[scope] ?? emptyAssistantConversation<Target>();
  const includeError = conversation.includeError || conversation.starterAttachment === 'error';
  const includePlan = conversation.includePlan || conversation.starterAttachment === 'plan';
  const planPreview = useMemo(() => includePlan ? chatPlanAttachment(context?.planContext) : null, [includePlan, context?.planContext]);
  const changeConversation = (key: string, update: (current: DraftConversation<Target>) => DraftConversation<Target>) => {
    setConversations(previous => {
      const next = { ...previous, [key]: update(previous[key] ?? emptyAssistantConversation<Target>()) };
      for (const expired of Object.keys(next).filter(item => item !== key && item !== pending.current?.scope).slice(0, Math.max(0, Object.keys(next).length - 24))) delete next[expired];
      conversationsRef.current = next;
      return next;
    });
  };

  useEffect(() => {
    alive.current = true;
    let stop: (() => void) | undefined;
    streamReady.current = api.onAiChatDelta(event => {
      const operation = pending.current;
      if (!alive.current || !operation || operation.canceled || operation.id !== event.requestId) return;
      if (latest.current.context?.scopeKey !== operation.scope || (latest.current.requestScopeKey ?? latest.current.context?.scopeKey) !== operation.requestScopeKey || JSON.stringify(latest.current.provider) !== operation.providerKey) return;
      changeConversation(operation.scope, current => updateAssistantTurn(current, operation.id, { text: event.phase === 'inspect' || event.phase === 'review' ? '' : event.text, ...(event.phase ? { phase: event.phase } : {}) }));
    }).then(value => { if (alive.current) stop = value; else value(); }).catch(() => { throw new Error('AI response streaming could not connect. Reopen BirdSQL to retry.'); });
    void streamReady.current.catch(() => undefined);
    return () => {
      alive.current = false; stop?.();
      if (pending.current) { pending.current.canceled = true; void api.cancelAssistant(pending.current.id); }
      latest.current.onBusyChange?.(false);
    };
  }, []);

  useEffect(() => {
    setError('');
    followOutput.current = true;
    const operation = pending.current;
    if (operation && (operation.scope !== scope || operation.requestScopeKey !== requestScopeKey || operation.providerKey !== providerKey) && !operation.canceled) void cancel();
  }, [scope, providerKey, requestScopeKey]);

  useEffect(() => { setCompletedTurnId(null); }, [visible, scope, providerKey, requestScopeKey]);

  useEffect(() => {
    if (visible && followOutput.current && transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [conversation, visible]);

  async function cancel() {
    const operation = pending.current;
    if (!operation || operation.canceled) return;
    operation.canceled = true;
    setCanceling(true);
    changeConversation(operation.scope, current => updateAssistantTurn(current, operation.id, { state: 'canceled' }));
    const reply = await api.cancelAssistant(operation.id);
    if (alive.current && !reply.ok) setError(reply.error.message);
  }

  async function send() {
    const selectedProvider = latest.current.provider;
    if (pending.current || !latest.current.ready || !selectedProvider) return;
    const draft = conversationsRef.current[latest.current.context?.scopeKey ?? '']?.draft ?? '';
    let captured: AssistantPanelContext<Target> | null;
    try { captured = latest.current.getContext(draft); }
    catch (error) { setError(error instanceof Error ? error.message : 'The query context changed. Try sending again.'); return; }
    if (!captured) { setError('Open a SQL console to start a conversation.'); return; }
    const current: DraftConversation<Target> = conversationsRef.current[captured.scopeKey] ?? emptyAssistantConversation<Target>();
    let history: Pick<AiChatRequest, 'messages' | 'previousRelations'>;
    try { history = prepareAssistantConversation(current.turns, current.draft, captured.scopeKey); }
    catch (error) { setError(error instanceof Error ? error.message : 'The message could not be prepared.'); return; }
    const attachedError = (current.includeError || current.starterAttachment === 'error') && !!captured.errorContext;
    const attachedPlan = (current.includePlan || current.starterAttachment === 'plan') && !!captured.planContext;
    const planContext = attachedPlan ? chatPlanAttachment(captured.planContext) : null;
    if (attachedPlan && !planContext) { setError('This plan is too large to summarize. Clear the Plan attachment to send this message.'); return; }
    const snapshot = structuredClone({ ...captured, errorContext: attachedError ? captured.errorContext : null, planContext });
    const operation = { id: crypto.randomUUID(), scope: snapshot.scopeKey, requestScopeKey: latest.current.requestScopeKey ?? snapshot.scopeKey, providerKey: JSON.stringify(latest.current.provider), canceled: false };
    pending.current = operation;
    const prepareContext = latest.current.prepareContext;
    const beforeSend = latest.current.onBeforeSend;
    const isCurrent = () => alive.current && pending.current === operation && !operation.canceled && latest.current.context?.scopeKey === operation.scope && (latest.current.requestScopeKey ?? latest.current.context?.scopeKey) === operation.requestScopeKey && JSON.stringify(latest.current.provider) === operation.providerKey;
    const markCanceled = () => { if (alive.current) changeConversation(operation.scope, value => updateAssistantTurn(value, operation.id, { state: 'canceled' })); };
    let release: (() => Promise<void>) | undefined;
    setBusy(true); setCanceling(false); setError(''); followOutput.current = true;
    latest.current.onBusyChange?.(true);
    const turn: AssistantConversationTurn<Target> = { id: operation.id, prompt: history.messages.at(-1)!.content, context: snapshot, attachedError, attachedPlan, state: 'working', text: '', phase: prepareContext ? 'prepare' : 'generate' };
    changeConversation(operation.scope, value => ({ ...appendAssistantTurn(value, turn), starterAttachment: undefined }));
    const restoreFailedDraft = (message: string) => changeConversation(operation.scope, value => ({
      ...updateAssistantTurn(value, operation.id, { state: 'error', error: message }),
      draft: value.draft || turn.prompt,
      starterAttachment: value.draft ? value.starterAttachment : current.starterAttachment,
    }));
    try {
      await streamReady.current;
      if (!isCurrent()) { markCanceled(); return; }
      await beforeSend?.();
      if (!isCurrent()) { markCanceled(); return; }
      let prepared = snapshot;
      if (prepareContext) {
        const preparation = await prepareContext(snapshot, isCurrent);
        release = preparation.release;
        if (!isCurrent()) { markCanceled(); return; }
        prepared = preparation.context;
        changeConversation(operation.scope, value => updateAssistantTurn(value, operation.id, { context: prepared, phase: prepared.request.connectionId ? 'schema' : 'generate' }));
      }
      const request: AiChatRequest = { ...prepared.request, ...history, errorContext: turn.attachedError ? snapshot.errorContext : null, planContext: turn.attachedPlan ? snapshot.planContext : null };
      const reply = await api.aiChat(operation.id, selectedProvider, request);
      if (!isCurrent()) { markCanceled(); return; }
      if (!reply.ok) {
        restoreFailedDraft(reply.error.message);
        return;
      }
      const response: AiChatResponse = reply.value;
      changeConversation(operation.scope, value => updateAssistantTurn(value, operation.id, { state: 'complete', text: assistantResponseProse(response.text, response.sql), response }));
      if (latest.current.visible) setCompletedTurnId(operation.id);
    } catch (error) {
      if (isCurrent()) restoreFailedDraft(error instanceof Error ? error.message : 'The AI request could not be completed.');
      else markCanceled();
    } finally {
      try { await release?.(); }
      catch (error) { if (alive.current && latest.current.context?.scopeKey === operation.scope) setError(error instanceof Error ? error.message : 'The temporary AI database connection could not close.'); }
      finally {
        if (pending.current === operation) {
          pending.current = null;
          if (alive.current) { setBusy(false); setCanceling(false); latest.current.onBusyChange?.(false); }
        }
      }
    }
  }

  function suggest(draft: string, attachment?: Attachment) {
    changeConversation(scope, current => ({ ...current, draft, starterAttachment: attachment }));
    composer.current?.focus();
  }

  function toggleAttachment(attachment: Attachment, checked: boolean) {
    changeConversation(scope, current => ({
      ...current,
      [attachment === 'plan' ? 'includePlan' : 'includeError']: checked,
      starterAttachment: current.starterAttachment === attachment ? undefined : current.starterAttachment,
    }));
  }

  function mentionTable(name: string) {
    const draft = conversation.draft;
    const next = `${draft}${draft && !/\s$/.test(draft) ? ' ' : ''}${name}`;
    if (next.length > 6000) {
      setError('Shorten your message to make room for the table name.');
      return;
    }
    setError('');
    changeConversation(scope, current => ({ ...current, draft: next }));
    composer.current?.focus();
  }

  const hasSql = !!context?.request.currentSql.trim();
  const destination = provider?.kind === 'installed' ? providerLabel : 'Cloud';
  const starters = [
    ...(context?.errorContext ? [{
      label: 'Fix current error', icon: Wrench, attachment: 'error' as const,
      prompt: 'Fix this SQL using the attached database error. Explain the correction.',
    }] : []),
    ...(context?.planContext ? [{
      label: 'Explain query plan', icon: Activity, attachment: 'plan' as const,
      prompt: 'Explain the attached PostgreSQL query plan. Identify the most expensive operations and distinguish estimates from measured execution times.',
    }] : []),
    ...(context?.hasDataSource ? [{
      label: 'Explore schema', icon: ListTree, attachment: undefined,
      prompt: 'Use the database catalog to describe the main tables in this schema and how they relate. Name the actual tables, key columns and declared foreign keys you inspected.',
    }] : []),
    ...(hasSql ? [
      { label: 'Explain this SQL', icon: FileCode2, attachment: undefined, prompt: 'Explain this SQL and point out any important caveats.' },
      { label: 'Improve query', icon: Braces, attachment: undefined, prompt: 'Improve this query while preserving its result. Explain the changes.' },
    ] : []),
  ];

  const previousMessages = useMemo(() => {
    if (!provider || provider.kind === 'local' || !conversation.draft.trim() || !conversation.turns.length) return [];
    try { return prepareAssistantConversation(conversation.turns, conversation.draft, scope).messages.slice(0, -1); }
    catch { return []; }
  }, [provider?.kind, conversation.draft, conversation.turns, scope]);

  if (!provider) return null;
  const contextPreview = context && <details className={provider.kind === 'local' ? 'assistant-chat-context' : 'assistant-chat-context assistant-chat-sharing'}>
    <summary title="Review the context for your next message">
      {provider.kind !== 'local' && <strong>What will be sent</strong>}
      <Database size={13} aria-hidden="true" />
      <span className="assistant-chat-source" title={`${context.projectName} / ${context.sourceName}`}>{context.sourceName}</span>
      {provider.kind === 'local' && context.schemaTargetLabel && <code title={context.schemaTargetLabel}>{context.schemaTargetLabel}</code>}
      <ChevronDown size={13} aria-hidden="true" />
    </summary>
    <div className="assistant-chat-context-details">
      {provider.kind !== 'local' && <p><strong>To {props.recipient ?? providerLabel}</strong></p>}
      <p>{context.projectName} / {context.sourceName}{provider.kind !== 'local' && context.schemaTargetLabel && ` · ${context.schemaTargetLabel}`}</p>
      <p><FileCode2 size={12} />{context.documentName} · {context.request.selectedSql ? 'Selected SQL' : 'Current SQL'}</p>
      <pre>{context.request.currentSql || 'Empty SQL draft'}</pre>
      {context.hasDataSource && <p>{provider.kind === 'local'
        ? 'BirdSQL searches the selected database’s catalog on this Mac. The final answer uses selected table definitions. Result rows are excluded.'
        : 'Discovery may send table names, column names and relationships from across the database, plus selected definitions, comments and enum values. To review or repair SQL, the provider can receive generated SQL and PostgreSQL validation diagnostics.'}</p>}
      {includeError && context.errorContext && <details><summary>Database error included</summary><pre>{context.errorContext}</pre></details>}
      {includePlan && context.planContext && <details><summary>Query plan included</summary><pre>{planPreview ?? 'This plan is too large to summarize.'}</pre></details>}
      <p>{provider.kind === 'local' && 'Processed on this Mac. '}Up to four recent completed turns with this provider in this console are included.</p>
      {provider.kind === 'installed' && provider.provider === 'codex' && <p>Codex may also send your global CLI instructions, such as <code>~/.codex/AGENTS.md</code>, to its configured service.</p>}
      {previousMessages.length > 0 && <details>
        <summary>Earlier messages included ({previousMessages.length})</summary>
        {previousMessages.map((message, index) => <div key={index}><strong>{message.role === 'user' ? 'You' : providerLabel}</strong><pre>{message.content}</pre></div>)}
      </details>}
      {provider.kind !== 'local' && <p>SQL literals, comments and attached errors or plans may contain sensitive values. BirdSQL adds no connection credentials or result rows.</p>}
    </div>
  </details>;

  return <section className="assistant-chat" aria-label="AI chat" hidden={!visible}>
    <header className="assistant-chat-heading">
      <Sparkles size={16} aria-hidden="true" />
      <div className="assistant-chat-identity">
        <strong>AI chat</strong>
        <span className="assistant-chat-provider" title={providerLabel}>
          <i className={ready ? 'ready' : ''} aria-hidden="true" />{providerLabel}
        </span>
      </div>
      <button className="icon-button" aria-label="New AI chat" title="New chat for this console" disabled={busy || !context} onClick={() => { changeConversation(scope, () => emptyAssistantConversation<Target>()); setError(''); composer.current?.focus(); }}><Plus size={15} /></button>
      <button className="icon-button" aria-label="Configure AI" title="Configure AI" onClick={onConfigure}><Settings2 size={15} /></button>
      <button className="icon-button" aria-label="Hide AI chat" title="Hide AI chat" onClick={onHide}><X size={15} /></button>
    </header>
    {provider.kind === 'local' && contextPreview}
    <span className="assistant-chat-completion-status" aria-live="polite" aria-atomic="true">
      {visible && completedTurnId && conversation.turns.at(-1)?.id === completedTurnId ? 'BirdSQL’s reply is ready in the conversation.' : ''}
    </span>
    <div className="assistant-chat-transcript" ref={transcript} role="log" aria-label="AI conversation" aria-live="off" onScroll={event => { const element = event.currentTarget; followOutput.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80; }}>
      {!conversation.turns.length && <div className="assistant-chat-empty">
        <h2>{context?.request.selectedSql ? 'Ask about your selection' : 'Ask about your SQL'}</h2>
        {starters.length ? <div className="assistant-chat-starters">
          {starters.map(({ label, icon: Icon, prompt, attachment }) =>
            <button type="button" key={label} disabled={busy} onClick={() => suggest(prompt, attachment)}>
              <Icon size={15} aria-hidden="true" /><span>{label}</span><ArrowUpRight size={13} aria-hidden="true" />
            </button>
          )}
        </div> : <p>{context ? 'Describe the query you want to write.' : 'Open a SQL console to begin.'}</p>}
      </div>}
      {conversation.omitted > 0 && <p className="assistant-chat-history-note">Earlier messages were cleared from this conversation.</p>}
      {conversation.turns.map(turn => <article className="assistant-chat-turn" key={turn.id}>
        <div className="assistant-chat-user">
          <strong>You</strong><p>{turn.prompt}</p>
          <small>{turn.context.documentName} · {turn.context.request.selectedSql ? 'Selected SQL' : 'Current SQL'}{turn.attachedError ? ' · Error attached' : ''}{turn.attachedPlan ? ' · Plan attached' : ''}</small>
          <CapturedContext turn={turn} />
        </div>
        <div className="assistant-chat-answer">
          <strong><Sparkles size={13} />BirdSQL</strong>
          {turn.text && <AssistantMessage text={turn.text}
            tables={turn.state === 'complete' && turn.response?.schemaInspected ? turn.response.contextTables : undefined}
            complete={turn.response?.catalogTableCount === turn.response?.contextTables.length}
            onReveal={ref => props.onRevealReference(turn.context.target, ref)} />}
          {turn.state === 'working' && <p className="assistant-chat-working" role="status"><LoaderCircle size={13} className="spin" />{turn.phase && turn.phase !== 'generate' ? phaseLabels[turn.phase] : turn.text ? 'Writing…' : 'Thinking…'}</p>}
          {turn.state === 'canceled' && <p className="assistant-chat-history-note">Stopped. This response was not applied.</p>}
          {turn.error && <p className="assistant-chat-error" role="alert">{turn.error}</p>}
          {turn.state === 'complete' && turn.response && <>
            <AssistantSources tables={turn.response.contextTables} onMention={mentionTable} />
            {turn.response.validationError && !turn.response.sql && <p className="assistant-chat-validation invalid" role="status">Database check failed: {turn.response.validationError}</p>}
            {turn.response.sql && <AssistantProposal turn={turn} onApply={onApply} onOpenConsole={onOpenConsole} />}
          </>}
        </div>
      </article>)}
    </div>
    {provider.kind !== 'local' && contextPreview}
    <form className="assistant-chat-composer" onSubmit={event => { event.preventDefault(); void send(); }}>
      {!ready && <p className="assistant-chat-availability">{unavailableReason || 'Choose a ready model to start chatting.'}<button type="button" onClick={onConfigure}>Set up AI</button></p>}
      {error && <p className="assistant-chat-error" role="alert">{error}</p>}
      <div className="assistant-chat-input">
        {context && <div className="assistant-chat-attachments">
          <span title={context.documentName}><FileCode2 size={12} aria-hidden="true" /><span>{context.request.selectedSql ? 'Selection' : context.documentName}</span></span>
          {context.errorContext && <label><input type="checkbox" aria-label="Include database error in AI chat" checked={includeError} disabled={busy} onChange={event => toggleAttachment('error', event.currentTarget.checked)} />Error</label>}
          {context.planContext && <label><input type="checkbox" aria-label="Include query plan in AI chat" checked={includePlan} disabled={busy} onChange={event => toggleAttachment('plan', event.currentTarget.checked)} />{planPreview && planPreview !== context.planContext ? 'Plan summary' : 'Plan'}</label>}
        </div>}
        <textarea ref={composer} aria-label="AI chat message" placeholder={context?.request.selectedSql ? 'Ask about the selection…' : 'Ask about this query…'} rows={3} maxLength={6000} value={conversation.draft} disabled={!context} onChange={event => changeConversation(scope, current => ({ ...current, draft: event.target.value }))} onKeyDown={event => { if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); void send(); } }} />
        <div className="assistant-chat-composer-actions">
          <span id="ai-chat-send-scope">{provider.kind === 'local' ? 'On this Mac' : context?.hasDataSource ? `${destination} receives SQL and chat. Discovery may send all table and column names.` : `${destination} receives SQL and chat.`}</span>
          <kbd aria-label="Command Return">⌘↵</kbd>
          {busy
            ? <button type="button" className="subtle-button" disabled={canceling} onClick={() => void cancel()}><CircleStop size={14} />{canceling ? 'Stopping…' : 'Stop'}</button>
            : <button className="primary-button" type="submit" aria-label="Send AI message" aria-describedby={provider.kind !== 'local' ? 'ai-chat-send-scope' : undefined} disabled={!ready || !context || !conversation.draft.trim()}><ArrowUp size={14} />Send</button>}
        </div>
      </div>
    </form>
  </section>;
}
