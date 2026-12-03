import {
  acceptCompletion,
  pickedCompletion,
  selectedCompletion,
  startCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  type CompletionSource,
} from '@codemirror/autocomplete';
import { Transaction, type EditorState } from '@codemirror/state';
import { isolateHistory } from '@codemirror/commands';
import type { EditorView } from '@codemirror/view';
import {
  analyzeSqlScopes,
  clauseAt,
  expectsRelation,
  indexSchema,
  scopeAt,
  tokenName,
  tokenWord,
  visibleRelations,
  type SqlScopeModel,
  type SqlToken,
} from './completionScope';
import type { SchemaInfo, TableInfo } from '../../shared/types';
import { completionExpectedTypes } from './completionContext';
import { completionFingerprint, type CompletionPersonalization } from './completionLearning';
import { normalizeSqlType, typeCompatibility } from './sqlTypeInference';
import { joinConditions, joinTargets } from './completionJoins';
import {
  buildSqlConfig,
  identifierSql,
  keywords,
  offlineFunctions,
  quoteIdentifier,
} from './completionData';

export { buildSqlConfig, identifierSql, quoteIdentifier };

const replaceTail = new WeakSet<EditorView>();
const dotRequests = new WeakMap<EditorView, boolean>();
const qualifierCompletions = new WeakMap<Completion, Target>();
const smartRequests = new WeakMap<EditorView, EditorState['doc']>();
const pendingRequests = new WeakMap<EditorView, { doc: EditorState['doc']; head: number }>();
export function dismissSqlCompletion(view: EditorView) {
  pendingRequests.delete(view);
  smartRequests.delete(view);
}
export function resumeSqlCompletion(view: EditorView): boolean {
  const request = pendingRequests.get(view);
  return (
    !!request &&
    view.hasFocus &&
    request.doc === view.state.doc &&
    request.head === view.state.selection.main.head &&
    startCompletion(view)
  );
}
export function acceptSqlCompletion(view: EditorView, replace = false): boolean {
  const pending = pendingRequests.get(view);
  if (replace) replaceTail.add(view);
  try {
    return acceptCompletion(view);
  } finally {
    replaceTail.delete(view);
    smartRequests.delete(view);
    if (pendingRequests.get(view) === pending) pendingRequests.delete(view);
  }
}
export function startSqlCompletion(view: EditorView, smart = false): boolean {
  if (smart) smartRequests.set(view, view.state.doc);
  else smartRequests.delete(view);
  pendingRequests.set(view, { doc: view.state.doc, head: view.state.selection.main.head });
  return startCompletion(view);
}
export function acceptSqlCompletionWithDot(view: EditorView, typed = false): boolean {
  const completion = selectedCompletion(view.state);
  const target = completion && qualifierCompletions.get(completion);
  if (
    !completion ||
    !target ||
    (target.quoted &&
      view.state.sliceDoc(view.state.selection.main.head, target.end).replace(/"$/, '').length > 0)
  )
    return false;
  dotRequests.set(view, typed);
  try {
    return acceptSqlCompletion(view);
  } finally {
    dotRequests.delete(view);
  }
}
interface Candidate {
  completion: Completion;
  parts?: string[];
  insert?: string;
  arguments?: string;
  dataType?: string;
  priority: number;
  functionName?: string;
  schema?: string;
  routineKind?: string;
  identity?: string;
  learningKey?: string;
  table?: TableInfo;
}
interface Target {
  from: number;
  to: number;
  end: number;
  prefix: string;
  quoted: boolean;
  selected: boolean;
  qualifiers: string[];
  before: SqlToken[];
}
function targetAt(context: CompletionContext, model: SqlScopeModel): Target | null {
  const blocked = context.tokenBefore(['String', 'LineComment', 'BlockComment', 'Bits', 'Bytes']);
  if (blocked && blocked.from < context.pos) return null;
  const selection = context.state.selection.main;
  const selected = !selection.empty && context.explicit;
  const pos = selected ? selection.from : context.pos;
  const leaf =
    model.leaves.find(
      (token) => token.from === pos && ['Identifier', 'QuotedIdentifier'].includes(token.kind),
    ) ?? model.leaves.find((token) => token.from < pos && token.to >= pos);
  if (
    !selected &&
    leaf &&
    (leaf.kind.endsWith('Comment') || ['String', 'Bits', 'Bytes'].includes(leaf.kind))
  )
    return null;
  const completable =
    leaf && ['Identifier', 'QuotedIdentifier', 'Keyword', 'Type', 'Builtin'].includes(leaf.kind);
  const quoted = !!completable && leaf.kind === 'QuotedIdentifier' && pos > leaf.from;
  const from = selected ? selection.from : completable ? leaf.from + (quoted ? 1 : 0) : pos;
  const to = selected ? selection.to : context.pos;
  const before = model.leaves.filter(
    (token) =>
      token.to <= (completable && !selected ? leaf.from : from) && !token.kind.endsWith('Comment'),
  );
  const qualifiers: string[] = [];
  for (let at = before.length - 1; before[at]?.text === '.'; at -= 2) {
    const name = tokenName(before[at - 1]);
    if (!name) break;
    qualifiers.unshift(name.name);
  }
  const raw = selected ? '' : context.state.sliceDoc(from, to);
  const prefix = quoted ? raw.replace(/"$/, '').replaceAll('""', '"') : raw;
  if (!context.explicit && !prefix && !qualifiers.length) return null;
  return {
    from,
    to,
    end: completable ? leaf.to : to,
    prefix,
    quoted,
    selected,
    qualifiers,
    before,
  };
}
function completionApply(
  candidate: Candidate,
  target: Target,
  onAccepted?: () => void,
): Completion['apply'] {
  return (view, completion, from, to) => {
    const tokenEnd = Math.min(view.state.doc.length, to + Math.max(0, target.end - target.to));
    let end = !target.selected && replaceTail.has(view) ? tokenEnd : to;
    let insert =
      candidate.insert ?? candidate.parts?.map(identifierSql).join('.') ?? completion.label;
    if (dotRequests.has(view) && candidate.parts?.length) {
      const partial =
        dotRequests.get(view) &&
        !target.qualifiers.length &&
        candidate.parts.length > 1 &&
        prefixScore(candidate.parts[0], target.prefix) >= 0;
      const parts = partial ? candidate.parts.slice(0, 1) : candidate.parts;
      if (target.quoted) {
        from--;
        insert = [...parts.slice(0, -1).map(identifierSql), quoteIdentifier(parts.at(-1)!)].join(
          '.',
        );
        end = tokenEnd;
      } else {
        insert = parts.map(identifierSql).join('.');
        end = to;
      }
      if (view.state.sliceDoc(end, end + 1) === '.') end++;
      insert += '.';
      view.dispatch({
        changes: { from, to: end, insert },
        selection: { anchor: from + insert.length },
        annotations: [
          pickedCompletion.of(completion),
          Transaction.userEvent.of('input.complete'),
          isolateHistory.of('full'),
        ],
        scrollIntoView: true,
      });
      if (!partial) onAccepted?.();
      startSqlCompletion(view);
      return;
    }
    if (target.quoted && candidate.parts?.length === 1) {
      const suffix = view.state.sliceDoc(end, tokenEnd);
      insert = candidate.parts[0].replaceAll('"', '""') + (suffix.endsWith('"') ? '' : '"');
      if (candidate.arguments !== undefined && suffix.length) {
        insert =
          candidate.parts[0].replaceAll('"', '""') + suffix + (suffix.endsWith('"') ? '' : '"');
        end += suffix.length;
      }
    } else if (target.quoted) {
      from--;
      if (candidate.arguments !== undefined && candidate.parts?.length) {
        const suffix = view.state.sliceDoc(end, tokenEnd);
        insert =
          candidate.parts.slice(0, -1).map(identifierSql).join('.') +
          '."' +
          candidate.parts.at(-1)!.replaceAll('"', '""') +
          suffix +
          (suffix.endsWith('"') ? '' : '"');
        end += suffix.length;
      } else if (view.state.sliceDoc(end, end + 1) === '"') end++;
    }
    if (
      !target.quoted &&
      candidate.arguments !== undefined &&
      candidate.parts?.length &&
      tokenEnd > end
    ) {
      const suffix = view.state.sliceDoc(end, tokenEnd);
      const name = candidate.parts.at(-1)!;
      const rendered = identifierSql(name);
      insert = [
        ...candidate.parts.slice(0, -1).map(identifierSql),
        rendered.startsWith('"') ? quoteIdentifier(name + suffix) : rendered + suffix,
      ].join('.');
      end = tokenEnd;
    }
    let anchor = from + insert.length;
    let head = anchor;
    if (candidate.arguments !== undefined) {
      const after = view.state.sliceDoc(end, Math.min(view.state.doc.length, end + 200));
      const existing = /^\s*\(/.exec(after);
      const countStar =
        candidate.schema === 'pg_catalog' &&
        candidate.routineKind === 'aggregate' &&
        candidate.functionName === 'count' &&
        !candidate.arguments;
      if (existing) {
        anchor += existing[0].length;
        if (!candidate.arguments && !countStar) {
          const close = /^\s*\)/.exec(after.slice(existing[0].length));
          if (close) anchor += close[0].length;
        }
        head = anchor;
      } else {
        insert += countStar ? '(*)' : '()';
        anchor = from + insert.length - (candidate.arguments || countStar ? 1 : 0);
        head = anchor;
        if (countStar) {
          anchor--;
        }
      }
    }
    view.dispatch({
      changes: { from, to: end, insert },
      selection: { anchor, head },
      annotations: [
        pickedCompletion.of(completion),
        Transaction.userEvent.of('input.complete'),
        isolateHistory.of('full'),
      ],
      scrollIntoView: true,
    });
    onAccepted?.();
  };
}
function prefixScore(label: string, prefix: string): number {
  if (!prefix) return 0;
  const candidate = label.toLocaleLowerCase(),
    input = prefix.toLocaleLowerCase();
  if (candidate === input) return 120;
  if (candidate.startsWith(input)) return 100;
  const part = candidate.split('.').at(-1)!;
  if (part.startsWith(input)) return 80;
  const words = label
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[._\s]+/)
    .filter(Boolean);
  if (
    words
      .map((word) => word[0])
      .join('')
      .toLowerCase()
      .startsWith(input)
  )
    return 60;
  let at = 0;
  for (const character of candidate) if (character === input[at]) at++;
  return at === input.length ? 10 : -1;
}
export function sqlCompletionSource(
  metadata: SchemaInfo | null,
  smartMode = false,
  personalization?: CompletionPersonalization,
): CompletionSource {
  const index = indexSchema(metadata);
  const path = index.searchPath.includes('pg_catalog')
    ? index.searchPath
    : ['pg_catalog', ...index.searchPath];
  const routines = metadata?.routines ?? [];
  const availableNames = new Set(
    routines.filter((routine) => routine.schema === 'pg_catalog').map((routine) => routine.name),
  );
  const catalog = [
    ...routines,
    ...offlineFunctions
      .filter(([name]) => !availableNames.has(name))
      .map(([name, arguments_, returnType]) => ({
        schema: 'pg_catalog',
        name,
        arguments: arguments_,
        returnType,
      })),
  ];
  const preferredSchemas = new Map<string, string>();
  for (const routine of catalog) {
    const current = preferredSchemas.get(routine.name);
    if (
      path.includes(routine.schema) &&
      (!current || path.indexOf(routine.schema) < path.indexOf(current))
    )
      preferredSchemas.set(routine.name, routine.schema);
  }
  const functionCandidates: Candidate[] = [];
  const functionKeys = new Set<string>();
  for (const routine of catalog) {
    const key = JSON.stringify([
      routine.schema,
      routine.name,
      routine.arguments,
      routine.returnType,
    ]);
    if (functionKeys.has(key)) continue;
    functionKeys.add(key);
    const accessible = preferredSchemas.get(routine.name) === routine.schema;
    const label = accessible ? routine.name : `${routine.schema}.${routine.name}`;
    const arguments_ =
      routine.schema === 'pg_catalog' &&
      'kind' in routine &&
      routine.kind === 'aggregate' &&
      routine.name === 'count' &&
      !routine.arguments
        ? '*'
        : routine.arguments;
    functionCandidates.push({
      completion: {
        label,
        type: 'function',
        detail: `(${arguments_}) → ${routine.returnType} · ${routine.schema}`,
        info: `${routine.schema}.${routine.name}(${arguments_}) → ${routine.returnType}`,
      },
      parts: accessible ? [routine.name] : [routine.schema, routine.name],
      identity: key,
      learningKey: completionFingerprint(['routine', key]),
      schema: routine.schema,
      routineKind: 'kind' in routine ? String(routine.kind) : 'function',
      arguments: routine.arguments,
      functionName: routine.name,
      dataType: routine.returnType,
      priority: 35 + (accessible ? Math.max(0, 12 - path.indexOf(routine.schema)) : -15),
    });
  }
  let lastDoc: EditorState['doc'] | null = null;
  let lastPosition = -1;
  let lastModel: SqlScopeModel | null = null;
  return (context) => {
    const state = context.state;
    let at = state.selection.main.empty ? context.pos : state.selection.main.from;
    if (lastDoc !== state.doc || !lastModel || lastPosition !== at) {
      lastModel = analyzeSqlScopes(state, at, index);
      lastDoc = state.doc;
      lastPosition = at;
    }
    const model = lastModel;
    const target = targetAt(context, model);
    if (!target) return null;
    at = target.qualifiers.length
      ? (target.before[target.before.length - target.qualifiers.length * 2]?.from ?? target.from)
      : target.from - (target.quoted ? 1 : 0);
    const scope = scopeAt(model, context.pos);
    const smart = smartMode || (!!context.view && smartRequests.get(context.view) === state.doc);
    let relations = visibleRelations(scope, context.pos);
    const relationContext = expectsRelation(scope, at);
    let clause = scope ? clauseAt(scope, at) : '';
    const valuesAt = scope?.tokens.findIndex((token) => tokenWord(token) === 'values') ?? -1;
    const insertColumns =
      scope &&
      tokenWord(scope.tokens[0]) === 'insert' &&
      scope.tokens.find((token, index) => token.children && (valuesAt < 0 || index < valuesAt));
    if (insertColumns && insertColumns.from < context.pos && insertColumns.to >= context.pos)
      clause = 'insertcolumns';
    if (clause === 'using')
      relations = scope?.relations.filter((relation) => relation.from < context.pos) ?? [];
    const distance = (relation: (typeof relations)[number]) => {
      let level = 0;
      for (let current = scope; current; current = current.parent, level++)
        if (current.relations.includes(relation)) return level;
      return level;
    };
    const origin = (relation: (typeof relations)[number]) => [
      relation.kind,
      relation.table
        ? [relation.table.schema, relation.table.name]
        : relation.columns.map((column) => [column.name, column.dataType]),
      relations
        .filter(
          (value) =>
            value.table?.schema === relation.table?.schema &&
            value.table?.name === relation.table?.name,
        )
        .indexOf(relation),
    ];
    const joined = scope?.relations.filter((relation) => relation.from < context.pos).at(-1);
    const candidates: Candidate[] = [];
    const add = (
      label: string,
      type: string,
      parts: string[] | undefined,
      detail: string,
      priority: number,
      dataType?: string,
      learningIdentity?: unknown,
    ): Candidate => {
      const candidate = {
        completion: { label, type, detail },
        parts,
        priority,
        dataType,
        learningKey: learningIdentity ? completionFingerprint(learningIdentity) : undefined,
      };
      candidates.push(candidate);
      return candidate;
    };
    const previous = target.qualifiers.length
      ? target.before.slice(0, -target.qualifiers.length * 2)
      : target.before;
    const last = previous.at(-1)?.text;
    let castGroup = false;
    if (tokenWord(previous.at(-1)) === 'as') {
      let depth = 0;
      for (let at = previous.length - 2; at >= 0; at--) {
        if (previous[at].text === ')') depth++;
        if (previous[at].text === '(') {
          if (!depth) {
            castGroup = tokenWord(previous[at - 1]) === 'cast';
            break;
          }
          depth--;
        }
      }
    }
    const cast = last === '::' || (last === ':' && previous.at(-2)?.text === ':') || castGroup;
    if (cast) {
      const aliases = [
        'smallint',
        'integer',
        'bigint',
        'decimal',
        'numeric',
        'real',
        'double precision',
        'text',
        'varchar',
        'character varying',
        'char',
        'character',
        'boolean',
        'bytea',
        'date',
        'time',
        'time without time zone',
        'time with time zone',
        'timestamp',
        'timestamp without time zone',
        'timestamp with time zone',
        'interval',
        'bit',
        'bit varying',
        'json',
        'jsonb',
        'uuid',
      ];
      const actualTypes = metadata?.types ?? [];
      const types = [
        ...actualTypes,
        ...(!target.qualifiers.length && !target.quoted
          ? aliases
              .filter(
                (name) =>
                  !actualTypes.some((type) => type.schema === 'pg_catalog' && type.name === name),
              )
              .map((name) => ({ schema: 'pg_catalog', name, kind: 'SQL type alias', values: [] }))
          : []),
      ];
      const preferred = new Map<string, string>();
      for (const type of types) {
        const current = preferred.get(type.name);
        if (
          path.includes(type.schema) &&
          (!current || path.indexOf(type.schema) < path.indexOf(current))
        )
          preferred.set(type.name, type.schema);
      }
      for (const type of types)
        if (
          !target.qualifiers.length ||
          (target.qualifiers.length === 1 && type.schema === target.qualifiers[0])
        ) {
          const accessible = preferred.get(type.name) === type.schema;
          const parts =
            target.qualifiers.length || accessible ? [type.name] : [type.schema, type.name];
          if (type.kind === 'SQL type alias')
            candidates.push({
              completion: { label: type.name, type: 'type', detail: type.kind },
              insert: type.name,
              priority: 95,
            });
          else
            add(
              parts.join('.'),
              'type',
              parts,
              `${type.kind}${type.values.length ? ` · ${type.values.join(', ')}` : ''}`,
              accessible ? 90 : 50,
            );
        }
    } else if (target.qualifiers.length) {
      const qualifier = target.qualifiers;
      const relation =
        qualifier.length === 1
          ? relations.find((relation) => relation.name === qualifier[0])
          : relations.find(
              (relation) =>
                !relation.alias &&
                relation.table?.schema === qualifier[0] &&
                relation.table.name === qualifier[1],
            );
      if (relation && !relationContext)
        for (const column of relation.columns)
          add(
            column.name,
            'property',
            [column.name],
            `${relation.name} · ${column.dataType}`,
            100,
            column.dataType,
            ['column', origin(relation), column.originalName ?? column.name, column.dataType],
          );
      else if (qualifier.length === 1 && index.schemas.includes(qualifier[0])) {
        if (relationContext)
          for (const table of index.tablesBySchema.get(qualifier[0]) ?? [])
            add(table.name, 'class', [table.name], `${table.schema} · ${table.kind}`, 95).table =
              table;
        for (const routine of functionCandidates)
          if (
            routine.schema === qualifier[0] &&
            (clause === 'call'
              ? routine.routineKind === 'procedure'
              : routine.routineKind !== 'procedure')
          )
            candidates.push({
              ...routine,
              completion: { ...routine.completion, label: routine.functionName! },
              parts: [routine.functionName!],
            });
      }
    } else if (clause === 'call') {
      candidates.push(
        ...functionCandidates.filter((candidate) => candidate.routineKind === 'procedure'),
      );
    } else if (relationContext) {
      for (const name of index.schemas) add(name, 'namespace', [name], 'schema', 35);
      for (const relation of scope?.ctes.values() ?? [])
        add(relation.name, 'class', [relation.name], 'common table expression', 130);
      const preferred = new Map<string, string>();
      for (const schema of index.searchPath)
        for (const table of index.tablesBySchema.get(schema) ?? [])
          if (!preferred.has(table.name)) preferred.set(table.name, schema);
      for (const table of metadata?.tables ?? []) {
        const accessible =
          preferred.get(table.name) === table.schema && !scope?.ctes.has(table.name);
        const parts = accessible ? [table.name] : [table.schema, table.name];
        add(
          parts.join('.'),
          'class',
          parts,
          `${table.schema} · ${table.kind}`,
          accessible ? 100 - index.searchPath.indexOf(table.schema) : 65,
        ).table = table;
      }
    } else {
      const expressionContext = [
        'select',
        'where',
        'having',
        'on',
        'using',
        'group',
        'order',
        'returning',
        'set',
        'values',
        'insertcolumns',
      ].includes(clause);
      if (expressionContext) {
        const allColumns = relations.flatMap((relation) =>
          relation.columns.map((column) => ({ relation, column })),
        );
        const nearest = new Map<string, number>();
        for (const { relation, column } of allColumns)
          nearest.set(
            column.name,
            Math.min(nearest.get(column.name) ?? Infinity, distance(relation)),
          );
        const columns = allColumns.filter(
          ({ relation, column }) => distance(relation) === nearest.get(column.name),
        );
        for (const { relation, column } of columns) {
          if (
            clause === 'using' &&
            !relations
              .filter((other) => other !== relation)
              .some((other) => other.columns.some((value) => value.name === column.name))
          )
            continue;
          const ambiguous =
            !['using', 'insertcolumns'].includes(clause) &&
            columns.filter((value) => value.column.name === column.name).length > 1;
          const parts = ambiguous ? [relation.name, column.name] : [column.name];
          add(
            parts.join('.'),
            'property',
            parts,
            `${relation.name} · ${column.dataType}`,
            90 - Math.min(3, distance(relation)) * 25,
            column.dataType,
            ['column', origin(relation), column.originalName ?? column.name, column.dataType],
          );
        }
        if (!['using', 'insertcolumns'].includes(clause)) {
          for (const relation of relations)
            add(
              relation.name,
              'variable',
              [relation.name],
              `${relation.kind} alias`,
              45 - Math.min(3, distance(relation)) * 10,
            );
          candidates.push(
            ...functionCandidates.filter((candidate) => candidate.routineKind !== 'procedure'),
          );
          if (['order', 'group'].includes(clause))
            for (const column of scope?.outputs ?? [])
              add(
                column.name,
                'property',
                [column.name],
                `result column · ${column.dataType}`,
                105,
                column.dataType,
              );
        }
        let conditionAt = target.before.length - 1;
        while (target.before[conditionAt]?.text === '(') conditionAt--;
        const following = model.leaves.find(
          (token) => token.from >= target.to && !token.kind.endsWith('Comment'),
        );
        const emptyCondition =
          !target.quoted &&
          target.end <= target.to &&
          (!following ||
            [';', ')'].includes(following.text) ||
            [
              'and',
              'or',
              'where',
              'join',
              'left',
              'right',
              'inner',
              'full',
              'cross',
              'natural',
              'group',
              'having',
              'order',
              'limit',
              'offset',
              'returning',
              'union',
              'intersect',
              'except',
              'window',
              'for',
            ].includes(tokenWord(following)));
        const currentJoin = scope?.tokens.findLast(
          (token) => tokenWord(token) === 'join' && token.from < (joined?.from ?? 0),
        );
        const comma =
          scope?.tokens.findLast(
            (token) => token.text === ',' && token.from < (currentJoin?.from ?? 0),
          )?.from ?? -1;
        const joinRelations = relations.filter(
          (relation) => scope?.relations.includes(relation) && relation.from > comma,
        );
        if (clause === 'on' && emptyCondition && tokenWord(target.before[conditionAt]) === 'on')
          for (const condition of joinConditions(metadata, joinRelations, joined, identifierSql)) {
            candidates.push({
              completion: { label: condition.label, type: 'property', detail: condition.detail },
              insert: condition.insert,
              identity: condition.identity,
              priority: 150,
            });
          }
      }
      for (const keyword of clause === 'insertcolumns'
        ? []
        : (keywords[clause || 'start'] ?? keywords.from))
        candidates.push({
          completion: { label: keyword, type: 'keyword' },
          insert: keyword,
          priority: 10,
        });
    }
    if (relationContext && clause === 'join') {
      const targets = joinTargets(metadata, scope, at, identifierSql);
      for (const candidate of candidates)
        if (
          candidate.table &&
          targets.some(
            (target) =>
              target.table.schema === candidate.table!.schema &&
              target.table.name === candidate.table!.name,
          )
        )
          candidate.priority += 25;
      const joinAt =
        scope?.tokens.findLastIndex((token) => tokenWord(token) === 'join' && token.to <= at) ?? -1;
      const modifiers: string[] = [];
      for (let index = joinAt - 1; index >= 0; index--) {
        const word = tokenWord(scope?.tokens[index]);
        if (!['natural', 'cross', 'left', 'right', 'inner', 'outer', 'full'].includes(word)) break;
        modifiers.push(word);
      }
      const next = model.leaves.find(
        (token) => token.from >= target.end && !token.kind.endsWith('Comment'),
      );
      const followingName = tokenName(next);
      const hasContinuation =
        next && (['as', 'on', 'using'].includes(tokenWord(next)) || followingName);
      if (
        smart &&
        !target.quoted &&
        target.end <= target.to &&
        target.qualifiers.length <= 1 &&
        !hasContinuation &&
        !modifiers.some((word) => ['cross', 'natural'].includes(word))
      )
        for (const joined of targets) {
          if (target.qualifiers.length && target.qualifiers[0] !== joined.table.schema) continue;
          const accessible =
            index.searchPath.find((schema) =>
              index.tablesBySchema.get(schema)?.some((table) => table.name === joined.table.name),
            ) === joined.table.schema && !scope?.ctes.has(joined.table.name);
          const parts =
            target.qualifiers.length || accessible
              ? [joined.table.name]
              : [joined.table.schema, joined.table.name];
          const insert = `${parts.map(identifierSql).join('.')} AS ${identifierSql(joined.alias)} ON ${joined.condition}`;
          candidates.push({
            completion: {
              label: parts.join('.'),
              type: 'class',
              detail: `AS ${identifierSql(joined.alias)} ON ${joined.condition}`,
              info: joined.detail,
            },
            insert,
            identity: joined.identity,
            priority: 150,
          });
        }
    }
    const expected =
      relationContext || cast || ['insertcolumns', 'using', 'call'].includes(clause)
        ? []
        : completionExpectedTypes(scope, at, index);
    const callContext: unknown[] = [];
    let layer = scope?.tokens ?? [];
    for (;;) {
      const groupAt = layer.findIndex(
        (token) => token.children && token.from < at && token.to >= at,
      );
      if (groupAt < 0) break;
      const name = tokenName(layer[groupAt - 1]);
      if (name)
        callContext.push([
          name.name,
          layer[groupAt - 2]?.text === '.' ? tokenName(layer[groupAt - 3])?.name : null,
          layer[groupAt].children!.filter((token) => token.to <= at && token.text === ',').length,
        ]);
      layer = layer[groupAt].children!;
    }
    const learningContext = personalization
      ? completionFingerprint([
          'v1',
          clause || 'start',
          relationContext,
          cast,
          target.qualifiers.length
            ? relations.find((relation) => relation.name === target.qualifiers[0])
              ? origin(relations.find((relation) => relation.name === target.qualifiers[0])!)
              : target.qualifiers
            : null,
          relations.map(origin),
          expected.map(normalizeSqlType).sort(),
          callContext,
        ])
      : '';
    const seen = new Set<string>();
    const options = candidates
      .map((candidate) => {
        const match = prefixScore(candidate.completion.label, target.prefix);
        const compatibility =
          match >= 0 && candidate.dataType
            ? Math.max(0, ...expected.map((type) => typeCompatibility(candidate.dataType!, type)))
            : 0;
        const boost =
          compatibility === 3 ? (smart ? 250 : 90) : compatibility > 0 ? (smart ? 200 : 65) : 0;
        const learnable = !['keyword', 'variable'].includes(candidate.completion.type ?? '');
        candidate.learningKey ??= learnable
          ? completionFingerprint([
              candidate.completion.type,
              candidate.identity ??
                candidate.parts ??
                candidate.insert ??
                candidate.completion.label,
              candidate.dataType ?? null,
            ])
          : undefined;
        const learned =
          learnable && candidate.learningKey
            ? Math.max(
                0,
                Math.min(20, personalization?.score(learningContext, candidate.learningKey) ?? 0),
              )
            : 0;
        return { candidate, match, score: match * 5 + candidate.priority + boost + learned };
      })
      .filter((value) => value.match >= 0)
      .sort((a, b) => b.score - a.score)
      .flatMap(({ candidate }) => {
        const key =
          candidate.identity ??
          JSON.stringify([
            candidate.completion.label,
            candidate.completion.type,
            clause === 'using' ? '' : candidate.completion.detail,
          ]);
        if (seen.has(key)) return [];
        seen.add(key);
        const completion = {
          ...candidate.completion,
          apply: completionApply(
            candidate,
            target,
            candidate.learningKey && personalization
              ? () => personalization.select(learningContext, candidate.learningKey!)
              : undefined,
          ),
        };
        if (
          candidate.parts?.length &&
          ['namespace', 'class', 'variable'].includes(candidate.completion.type ?? '')
        )
          qualifierCompletions.set(completion, target);
        return [completion];
      });
    return { from: target.from, to: target.to, options, filter: false } satisfies CompletionResult;
  };
}
export function extraCompletionSource(metadata: SchemaInfo | null): CompletionSource {
  return sqlCompletionSource(metadata);
}
