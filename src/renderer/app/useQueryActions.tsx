import { useState, type RefObject } from 'react';
import type { ImportedSource } from '../../shared/types';
import { AnalyzeConfirmation } from '../editor/AnalyzeConfirmation';
import { sessionIdentity } from '../connections/connectionIdentity';
import type { EditorHandle } from '../editor/Editor';
import ExecutionChooser from '../editor/ExecutionChooser';
import { planSql } from '../editor/planExecution';
import type { Preferences } from '../components/preferences';
import { QueryParameters } from '../editor/QueryParameters';
import type { RelatedRecordRequest } from '../grid/relatedRecords';
import { sqlParameters } from '../editor/sqlParameters';
import type { SqlExecution, SqlExecutionOptions } from '../editor/sqlStatements';
import type { WorkspaceTab } from './workspaceTab';

interface QueryTarget {
  tabId: string;
  sourceId: string | null;
  schemaName: string | null;
}

export interface ExecutionRequest extends QueryTarget {
  execution: SqlExecution;
  origin?: 'table';
  recipeId?: string;
  table?: { schema: string; name: string; related?: RelatedRecordRequest };
}

type Action = 'run' | 'explain' | 'analyze';
interface Choice {
  target: QueryTarget;
  options: SqlExecutionOptions;
  action: Action;
}
interface AnalyzeRequest {
  target: QueryTarget;
  execution: SqlExecution;
  generation: number;
  identity: string;
  sourceName: string;
}
interface ParameterRequest {
  target: QueryTarget;
  execution: SqlExecution;
  names: string[];
  proceed(execution: SqlExecution): void;
}

interface QueryActionOptions {
  active: WorkspaceTab | null;
  editor: RefObject<EditorHandle | null>;
  tabsRef: RefObject<WorkspaceTab[]>;
  profilesRef: RefObject<ImportedSource[]>;
  projectGeneration: RefObject<number>;
  executionBehavior: Preferences['executionBehavior'];
  canRun(): boolean;
  runExecution(request: ExecutionRequest): Promise<void>;
  openPlanTab(
    sql: string,
    sourceId: string | null,
    schema: string | null,
    analyze: boolean,
  ): string | undefined;
  setStatusError(message: string): void;
}

export function useQueryActions({
  active,
  editor,
  tabsRef,
  profilesRef,
  projectGeneration,
  executionBehavior,
  canRun,
  runExecution,
  openPlanTab,
  setStatusError,
}: QueryActionOptions) {
  const target: QueryTarget | null = active && {
    tabId: active.id,
    sourceId: active.dataSourceId ?? null,
    schemaName: active.schemaName ?? null,
  };
  const [analyzeRequest, setAnalyzeRequest] = useState<AnalyzeRequest | null>(null);
  const [parameterRequest, setParameterRequest] = useState<ParameterRequest | null>(null);
  const [executionChooser, setExecutionChooser] = useState<Choice | null>(null);

  function explainExecution(execution: SqlExecution, owner: QueryTarget, analyze: boolean) {
    let sql: string;
    try {
      sql = planSql(execution.sql, analyze);
    } catch (error) {
      setStatusError(error instanceof Error ? error.message : 'This SQL cannot be explained.');
      return;
    }
    const tabId = openPlanTab(sql, owner.sourceId, owner.schemaName, analyze);
    if (tabId) void runExecution({ ...owner, tabId, execution: { sql, offset: 0 } });
  }

  function requestAnalyze(execution: SqlExecution, owner: QueryTarget) {
    const source = profilesRef.current.find((item) => item.id === owner.sourceId);
    if (!source) {
      setStatusError('Choose a data source before analyzing SQL.');
      return;
    }
    try {
      planSql(execution.sql, true);
    } catch (error) {
      setStatusError(error instanceof Error ? error.message : 'This SQL cannot be analyzed.');
      return;
    }
    setAnalyzeRequest({
      execution,
      target: owner,
      generation: projectGeneration.current,
      identity: sessionIdentity(source.config),
      sourceName: source.config.name,
    });
  }

  function confirmAnalyze() {
    const request = analyzeRequest;
    setAnalyzeRequest(null);
    if (!request) return;
    const source = profilesRef.current.find((item) => item.id === request.target.sourceId);
    if (
      projectGeneration.current !== request.generation ||
      !source ||
      sessionIdentity(source.config) !== request.identity ||
      !tabsRef.current.some((tab) => tab.id === request.target.tabId)
    ) {
      setStatusError('The project or data source changed. Review Analyze again.');
      return;
    }
    explainExecution(request.execution, request.target, true);
  }

  function withParameters(execution: SqlExecution, owner: QueryTarget, action: Action) {
    function proceed(bound: SqlExecution) {
      if (action === 'analyze') requestAnalyze(bound, owner);
      else if (action === 'explain') explainExecution(bound, owner, false);
      else void runExecution({ ...owner, execution: bound });
    }
    const names = [...new Set(sqlParameters(execution.sql).map((parameter) => parameter.name))];
    if (names.length) setParameterRequest({ target: owner, execution, names, proceed });
    else proceed(execution);
  }

  function start(action: Action, script = false) {
    if (!canRun() || !target || active?.definition) return;
    editor.current?.dismissCompletion();
    const options = editor.current?.executionOptions();
    if (!options) return;
    let execution = options.selection;
    if (script) execution = options.script;
    else if (!execution && action === 'run' && executionBehavior === 'script')
      execution = options.script;
    else if (!execution && action === 'run' && executionBehavior === 'statement')
      execution = options.current;
    else if (!execution && options.candidates.length === 1) execution = options.candidates[0];
    if (execution?.sql.trim()) withParameters(execution, target, action);
    else if (!execution && options.candidates.length > 1)
      setExecutionChooser({ options, target, action });
    else
      setStatusError(
        `Nothing to ${action === 'run' ? 'run' : 'explain'}. Place the caret inside a statement or select SQL.`,
      );
  }

  function chooseExecution() {
    if (!canRun() || !target || active?.definition) return;
    editor.current?.dismissCompletion();
    const options = editor.current?.executionOptions();
    if (options) setExecutionChooser({ options, target, action: 'run' });
  }

  function executeChoice(chosen: SqlExecution) {
    if (!executionChooser) return;
    setExecutionChooser(null);
    withParameters(chosen, executionChooser.target, executionChooser.action);
  }

  function executeParameters(sql: string) {
    if (!parameterRequest) return;
    setParameterRequest(null);
    parameterRequest.proceed({ ...parameterRequest.execution, sql });
  }

  return {
    run: (scope: 'statement' | 'all' = 'statement') => start('run', scope === 'all'),
    explain: (analyze = false) => start(analyze ? 'analyze' : 'explain'),
    chooseExecution,
    analyzeRequest,
    executionChooser,
    parameterRequest,
    confirmAnalyze,
    executeChoice,
    executeParameters,
    cancelAnalyze: () => setAnalyzeRequest(null),
    closeChooser: () => setExecutionChooser(null),
    cancelParameters: () => setParameterRequest(null),
    preview: (range: SqlExecution | null) => editor.current?.previewExecution(range),
  };
}

export function QueryExecutionDialogs({
  actions,
}: {
  actions: ReturnType<typeof useQueryActions>;
}) {
  const { analyzeRequest, executionChooser, parameterRequest } = actions;
  return (
    <>
      {analyzeRequest && (
        <AnalyzeConfirmation
          statement={analyzeRequest.execution.sql}
          sourceName={analyzeRequest.sourceName}
          onCancel={actions.cancelAnalyze}
          onConfirm={actions.confirmAnalyze}
        />
      )}
      {executionChooser && (
        <ExecutionChooser
          options={executionChooser.options}
          onPreview={actions.preview}
          onClose={actions.closeChooser}
          onExecute={actions.executeChoice}
        />
      )}
      {parameterRequest && (
        <QueryParameters
          key={`${parameterRequest.target.tabId}:${parameterRequest.names.join('\0')}`}
          sql={parameterRequest.execution.sql}
          names={parameterRequest.names}
          scope={parameterRequest.target.tabId}
          onCancel={actions.cancelParameters}
          onRun={actions.executeParameters}
        />
      )}
    </>
  );
}
