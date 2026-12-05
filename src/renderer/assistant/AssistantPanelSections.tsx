import { useState } from 'react';
import { Check, ChevronDown, Copy, Database, FileCode2 } from 'lucide-react';
import type { AiChatMessage, AiChatPhase, AiProvider } from '../../shared/ai';
import { api } from '../api';
import { flattenQueryPlan, parseQueryPlan, queryPlanWarnings } from '../editor/queryPlan';
import { AssistantDiff } from './AssistantDiff';
import { AssistantSql } from './AssistantSql';
import type { AssistantConversationTurn, AssistantPanelContext } from './assistantConversation';
import { applyAssistantChanges, assistantChanges } from './assistantReview';

const planLimit = 8000;
const utf8 = new TextEncoder();

export function chatPlanAttachment(raw: string | null | undefined): string | null {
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

export const phaseLabels = {
  prepare: 'Connecting and reading schema…',
  schema: 'Reading database schema…',
  discover: 'Finding relevant tables…',
  inspect: 'Inspecting relevant tables…',
  generate: 'Thinking…',
  review: 'Reviewing query logic…',
  validate: 'Checking SQL…',
  repair: 'Correcting SQL…',
} satisfies Record<AiChatPhase | 'prepare', string>;

export function CapturedContext<Target>({ turn }: { turn: AssistantConversationTurn<Target> }) {
  const { context, response } = turn;
  const tables = response?.contextTables ?? [];
  const inspected = response?.schemaInspected;
  const pinned = context.request.pinnedRelations ?? [];
  return (
    <details className="assistant-chat-turn-context">
      <summary>
        Context used
        <ChevronDown size={11} />
      </summary>
      <div>
        <p>
          {context.projectName} · {context.sourceName}
        </p>
        <p>
          {context.documentName} · {context.request.selectedSql ? 'Selected SQL' : 'Current SQL'} ·{' '}
          {context.schemaTargetLabel ?? 'PostgreSQL'}
        </p>
        <pre>{context.request.currentSql || 'Empty SQL draft'}</pre>
        {pinned.length > 0 && (
          <p>Pinned tables: {pinned.map((table) => `${table.schema}.${table.name}`).join(', ')}</p>
        )}
        {response ? (
          <p>
            {inspected ? 'Database schema inspected' : 'Database schema was not inspected'}
            {inspected &&
              response.catalogTableCount != null &&
              ` · ${response.catalogTableCount} tables found`}
            . {tables.length} table {tables.length === 1 ? 'definition' : 'definitions'} supplied
            for the final answer.
          </p>
        ) : (
          <p>Database schema is read when a data source is selected.</p>
        )}
        {turn.attachedError && (
          <details>
            <summary>Database error included</summary>
            <pre>{context.errorContext}</pre>
          </details>
        )}
        {turn.attachedPlan && (
          <details>
            <summary>Query plan included</summary>
            <pre>{context.planContext}</pre>
          </details>
        )}
      </div>
    </details>
  );
}

export function AssistantProposal<Target>({
  turn,
  onApply,
  onOpenConsole,
}: {
  turn: AssistantConversationTurn<Target>;
  onApply(target: Target, sql: string): string | undefined;
  onOpenConsole(target: Target, sql: string): string | undefined;
}) {
  const response = turn.response!;
  const original = turn.context.request.currentSql;
  const changes = assistantChanges(original, response.sql!);
  const [selected, setSelected] = useState(() => new Set(changes.map((change) => change.id)));
  const [error, setError] = useState('');
  const [applied, setApplied] = useState(false);
  const [copied, setCopied] = useState(false);
  const preview = applyAssistantChanges(original, changes, selected);
  const partial = selected.size !== changes.length;
  const incompleteCheck =
    !!turn.context.request.connectionId &&
    (!response.schemaInspected || !response.validated) &&
    !response.validationError;
  const invalid = !!response.validationError || incompleteCheck;
  const accept = (
    action: (target: Target, sql: string) => string | undefined,
    applying: boolean,
  ) => {
    const error = action(turn.context.target, preview);
    setError(error ?? '');
    if (!error && applying) setApplied(true);
  };
  return (
    <section className="assistant-chat-proposal" aria-label="SQL proposal">
      <div className="assistant-chat-proposal-heading">
        <FileCode2 size={14} />
        <strong>Proposed SQL</strong>
      </div>
      <pre aria-label="Proposed SQL">
        <AssistantSql sql={preview} />
      </pre>
      {original.trim() && changes.length > 0 && (
        <details>
          <summary>
            Review {changes.length} {changes.length === 1 ? 'change' : 'changes'}
            <ChevronDown size={13} />
          </summary>
          <AssistantDiff
            changes={changes}
            selected={selected}
            onChange={(value) => {
              setSelected(value);
              setApplied(false);
              setCopied(false);
              setError('');
            }}
          />
        </details>
      )}
      <p className={`assistant-chat-validation ${invalid ? 'invalid' : ''}`} role="status">
        {response.validationError
          ? `Database check failed: ${response.validationError}`
          : incompleteCheck
            ? 'The database check did not finish. Send the request again.'
            : partial
              ? 'Selected changes have not been checked against PostgreSQL. SQL was not executed.'
              : response.validated
                ? 'Syntax and references checked by PostgreSQL. Query logic is not verified. SQL was not executed.'
                : 'Not checked against PostgreSQL. Review before running. SQL was not executed.'}
      </p>
      <div className="assistant-chat-proposal-actions">
        <button
          className="primary-button"
          disabled={invalid || applied || !selected.size || preview === original}
          onClick={() => accept(onApply, true)}
        >
          {applied ? (
            <>
              <Check size={13} />
              Applied
            </>
          ) : (
            'Apply changes'
          )}
        </button>
        <button
          className="subtle-button"
          disabled={invalid || !preview.trim()}
          onClick={() => accept(onOpenConsole, false)}
        >
          New console
        </button>
        <button
          className="icon-button"
          aria-label="Copy proposed SQL"
          title={copied ? 'Copied' : 'Copy SQL'}
          onClick={() => {
            void api.copyText(preview).then((reply) => {
              if (reply.ok) setCopied(true);
              else setError(reply.error.message);
            });
          }}
        >
          {copied ? <Check size={13} /> : <Copy size={13} />}
        </button>
      </div>
      {error && (
        <p className="assistant-chat-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

export function AssistantContextPreview<Target>({
  context,
  provider,
  providerLabel,
  recipient,
  includeError,
  includePlan,
  planPreview,
  pinnedTables,
  previousMessages,
}: {
  context: AssistantPanelContext<Target>;
  provider: AiProvider;
  providerLabel: string;
  recipient?: string;
  includeError: boolean;
  includePlan: boolean;
  planPreview: string | null;
  pinnedTables?: { schema: string; name: string }[];
  previousMessages: AiChatMessage[];
}) {
  return (
    <div
      className={
        provider.kind === 'local'
          ? 'assistant-chat-context'
          : 'assistant-chat-context assistant-chat-sharing'
      }
      role="region"
      aria-label="What will be sent"
    >
      <div className="assistant-chat-context-header">
        <strong>{provider.kind === 'local' ? 'Context preview' : 'What will be sent'}</strong>
        <span
          className="assistant-chat-source"
          title={`${context.projectName} / ${context.sourceName}`}
        >
          <Database size={12} aria-hidden="true" />
          {context.sourceName}
        </span>
        {context.schemaTargetLabel && (
          <code title={context.schemaTargetLabel}>{context.schemaTargetLabel}</code>
        )}
      </div>
      <div className="assistant-chat-context-details">
        {provider.kind !== 'local' && (
          <p>
            <strong>To {recipient ?? providerLabel}</strong>
          </p>
        )}
        <p>
          <FileCode2 size={12} />
          {context.documentName} · {context.request.selectedSql ? 'Selected SQL' : 'Current SQL'}
        </p>
        <pre>{context.request.currentSql || 'Empty SQL draft'}</pre>
        {context.hasDataSource && (
          <p>
            {pinnedTables && pinnedTables.length > 0
              ? `Pinned table structures (${pinnedTables.length}): ${pinnedTables.map((t) => `${t.schema}.${t.name}`).join(', ')}.`
              : provider.kind === 'local'
                ? 'BirdSQL searches the selected database’s catalog on this Mac. The final answer uses selected table definitions. Result rows are excluded.'
                : 'Auto includes full table structures (columns, types, keys, foreign keys, comments, enums) from the connected catalog that fit the budget. Result rows and passwords are excluded.'}
          </p>
        )}
        {includeError && context.errorContext && (
          <details>
            <summary>Database error included</summary>
            <pre>{context.errorContext}</pre>
          </details>
        )}
        {includePlan && context.planContext && (
          <details>
            <summary>Query plan included</summary>
            <pre>{planPreview ?? 'This plan is too large to summarize.'}</pre>
          </details>
        )}
        <p>
          {provider.kind === 'local' && 'Processed on this Mac. '}Up to four recent completed turns
          with this provider in this console are included.
        </p>
        {provider.kind === 'installed' && provider.provider === 'codex' && (
          <p>
            Codex may also send your global CLI instructions, such as{' '}
            <code>~/.codex/AGENTS.md</code>, to its configured service.
          </p>
        )}
        {previousMessages.length > 0 && (
          <details>
            <summary>Earlier messages included ({previousMessages.length})</summary>
            {previousMessages.map((message, index) => (
              <div key={index}>
                <strong>{message.role === 'user' ? 'You' : providerLabel}</strong>
                <pre>{message.content}</pre>
              </div>
            ))}
          </details>
        )}
        {provider.kind !== 'local' && (
          <p>
            SQL literals, comments and attached errors or plans may contain sensitive values.
            BirdSQL adds no connection credentials or result rows.
          </p>
        )}
      </div>
    </div>
  );
}
