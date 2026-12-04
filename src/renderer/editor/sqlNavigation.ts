import type { EditorState } from '@codemirror/state';
import { sqlDocumentAnalysis, sqlStatementNode } from './sqlAnalysis';
import type {
  ColumnInfo,
  DatabaseTypeInfo,
  RoutineInfo,
  SchemaInfo,
  TableInfo,
} from '../../shared/types';
import {
  analyzeSqlScopes,
  clauseAt,
  indexSchema,
  scopeAt,
  tokenName,
  tokenWord,
  type SchemaIndex,
  type ScopeColumn,
  type ScopeRelation,
  type SqlScope,
  type SqlScopeModel,
  type SqlToken,
} from './completionScope';
import {
  inferArgumentType,
  matchingRoutineCandidates,
  normalizeSqlType,
  parseRoutineArguments,
  resolveRoutineArguments,
  type RoutineMatch,
} from './sqlTypeInference';

export interface SqlSymbol {
  id: string;
  kind: 'table' | 'column' | 'routine' | 'type' | 'alias' | 'cte';
  name: string;
  schema?: string;
  table?: string;
  dataType?: string;
  detail?: string;
  tableInfo?: TableInfo;
  columnInfo?: ColumnInfo;
  routineInfo?: RoutineInfo;
  typeInfo?: DatabaseTypeInfo;
  range?: { from: number; to: number };
}
interface Container {
  tokens: SqlToken[];
  parent?: Container;
  group?: SqlToken;
}
const range = (token: SqlToken) => ({ from: token.from, to: token.to });
const sameRange = (first: { from: number; to: number } | undefined, second: SqlToken) =>
  first?.from === second.from && first.to === second.to;
const identity = (...parts: unknown[]) => JSON.stringify(parts);
const clean = (tokens: SqlToken[]) =>
  tokens.filter((token) => !token.kind.endsWith('Comment') && token.text !== ';');
function containers(tokens: SqlToken[], parent?: Container, group?: SqlToken): Container[] {
  const current = { tokens, parent, group };
  return [
    current,
    ...tokens.flatMap((token) =>
      token.children ? containers(token.children, current, token) : [],
    ),
  ];
}
function pathAt(tokens: SqlToken[], at: number) {
  let from = at,
    to = at;
  while (from >= 2 && tokens[from - 1].text === '.' && tokenName(tokens[from - 2])) from -= 2;
  while (tokens[to + 1]?.text === '.' && tokenName(tokens[to + 2])) to += 2;
  return {
    tokens: tokens.slice(from, to + 1),
    names: tokens
      .slice(from, to + 1)
      .filter((_, at) => at % 2 === 0)
      .map((token) => tokenName(token)!.name),
    from,
    to,
  };
}
function relationDeclaration(relation: ScopeRelation, all: Container[]) {
  const container = all.find((container) =>
    container.tokens.some((token) => token.from === relation.from),
  );
  if (!container) return null;
  const source = container.tokens.findIndex((token) => token.from === relation.from);
  let at = source;
  if (container.tokens[at].children) at++;
  else {
    const path = pathAt(container.tokens, at);
    at = path.to + 1;
    if (container.tokens[at]?.children) at++;
    if (
      tokenWord(container.tokens[at]) === 'with' &&
      tokenWord(container.tokens[at + 1]) === 'ordinality'
    )
      at += 2;
  }
  if (tokenWord(container.tokens[at]) === 'as') at++;
  const alias =
    relation.alias && tokenName(container.tokens[at])?.name === relation.name
      ? container.tokens[at++]
      : undefined;
  const columns =
    alias && container.tokens[at]?.children
      ? clean(container.tokens[at].children!).filter((token) => tokenName(token))
      : [];
  return { source: container.tokens[source], alias, columns };
}
function cteDeclaration(relation: ScopeRelation, all: Container[]) {
  const container = all.find((container) =>
    container.tokens.some((token) => token.from === relation.from && token.children),
  );
  if (!container) return null;
  const at = container.tokens.findIndex((token) => token.from === relation.from);
  let as = at - 1;
  while (as >= 0 && ['materialized', 'not'].includes(tokenWord(container.tokens[as]))) as--;
  if (tokenWord(container.tokens[as]) !== 'as') return null;
  let name = as - 1;
  const columns = container.tokens[name]?.children
    ? clean(container.tokens[name--].children!).filter((token) => tokenName(token))
    : [];
  return tokenName(container.tokens[name])?.name === relation.name
    ? { name: container.tokens[name], columns }
    : null;
}
function projectionRange(
  scope: SqlScope | undefined,
  name: string,
): { from: number; to: number } | undefined {
  if (!scope) return undefined;
  const select = scope.tokens.findIndex((token) => tokenWord(token) === 'select');
  if (select < 0) return undefined;
  const matches: SqlToken[] = [];
  let expression: SqlToken[] = [];
  const inspect = () => {
    const as = expression.findLastIndex((token) => tokenWord(token) === 'as');
    if (as >= 0 && tokenName(expression[as + 1])?.name === name) matches.push(expression[as + 1]);
    else if (tokenName(expression.at(-1))?.name === name) matches.push(expression.at(-1)!);
  };
  for (const token of scope.tokens.slice(select + 1)) {
    if (
      ['from', 'where', 'group', 'having', 'order', 'limit', 'offset', 'window', 'for'].includes(
        tokenWord(token),
      )
    )
      break;
    if (token.text === ',') {
      inspect();
      expression = [];
    } else expression.push(token);
  }
  inspect();
  return matches.length === 1 ? range(matches[0]) : undefined;
}
function tableSymbol(table: TableInfo): SqlSymbol {
  return {
    id: identity('table', table.schema, table.name),
    kind: 'table',
    name: table.name,
    schema: table.schema,
    table: table.name,
    detail: table.kind,
    tableInfo: table,
  };
}
function relationSymbol(
  relation: ScopeRelation,
  scope: SqlScope,
  all: Container[],
): SqlSymbol | null {
  if (relation.kind === 'cte' && !relation.alias) {
    const definition = scope.ctes.get(relation.name),
      declaration = definition && cteDeclaration(definition, all);
    return {
      id: identity('cte', relation.name, declaration?.name.from),
      kind: 'cte',
      name: relation.name,
      detail: 'Common table expression',
      range: declaration ? range(declaration.name) : undefined,
    };
  }
  if (!relation.alias && relation.table) return tableSymbol(relation.table);
  const declaration = relationDeclaration(relation, all);
  return declaration?.alias
    ? {
        id: identity('alias', relation.name, declaration.alias.from),
        kind: 'alias',
        name: relation.name,
        schema: relation.table?.schema,
        table: relation.table?.name,
        tableInfo: relation.table,
        detail: `${relation.kind} alias`,
        range: range(declaration.alias),
      }
    : null;
}
function columnSymbol(
  column: ScopeColumn,
  relation: ScopeRelation,
  scope: SqlScope,
  model: SqlScopeModel,
  all: Container[],
): SqlSymbol {
  const source = relation.table?.columns.filter(
    (candidate) => candidate.name === column.originalName,
  );
  const columnInfo = source?.length === 1 ? source[0] : undefined;
  const declaration = relationDeclaration(relation, all);
  const renamed = declaration?.columns[relation.columns.indexOf(column)];
  const definition =
    relation.kind === 'cte'
      ? scope.ctes.get(
          relation.alias ? (tokenName(declaration?.source)?.name ?? '') : relation.name,
        )
      : undefined;
  const cte = definition && cteDeclaration(definition, all);
  const cteColumn = cte?.columns[relation.columns.indexOf(column)];
  const query = model.scopes
    .find((candidate) => candidate === scope)
    ?.subqueries?.get(definition?.from ?? relation.from);
  const local = renamed
    ? range(renamed)
    : cteColumn
      ? range(cteColumn)
      : !columnInfo
        ? (projectionRange(query, column.name) ??
          (declaration?.alias ? range(declaration.alias) : cte ? range(cte.name) : undefined))
        : undefined;
  return {
    id: identity(
      'column',
      relation.table?.schema,
      relation.table?.name,
      column.originalName ?? column.name,
      local?.from,
      relation.name,
      relation.from,
    ),
    kind: 'column',
    name: column.name,
    schema: relation.table?.schema,
    table: relation.table?.name,
    dataType: column.dataType,
    detail: columnInfo
      ? `${relation.table!.schema}.${relation.table!.name}.${columnInfo.name}${relation.alias ? ` · ${relation.name}` : ''}`
      : `${relation.name} · projected column`,
    tableInfo: relation.table,
    columnInfo,
    range: local,
  };
}
function lexicalRelations(scope: SqlScope, position: number): ScopeRelation[] {
  const clause = clauseAt(scope, position);
  if (!['on', 'using'].includes(clause)) return scope.relations;
  const join = scope.tokens.findLast(
    (token) => tokenWord(token) === 'join' && token.from < position,
  );
  const branch =
    scope.tokens.findLast((token) => token.text === ',' && token.from < (join?.from ?? position))
      ?.to ?? -Infinity;
  return scope.relations.filter((relation) => relation.from >= branch && relation.from < position);
}
function resolveColumn(
  names: string[],
  scope: SqlScope,
  position: number,
  model: SqlScopeModel,
  all: Container[],
): SqlSymbol[] {
  for (let current: SqlScope | undefined = scope; current; current = current.parent) {
    const relations = current === scope ? lexicalRelations(current, position) : current.relations;
    const matching =
      names.length === 1
        ? relations
        : relations.filter((relation) =>
            names.length === 2
              ? relation.name === names[0]
              : !relation.alias &&
                relation.table?.schema === names[0] &&
                relation.table.name === names[1],
          );
    const columns = matching.flatMap((relation) =>
      relation.columns
        .filter((column) => column.name === names.at(-1))
        .map((column) => columnSymbol(column, relation, current!, model, all)),
    );
    if (columns.length || (names.length > 1 && matching.length)) return columns;
  }
  return [];
}
function splitArguments(tokens: SqlToken[]): SqlToken[][] {
  const result: SqlToken[][] = [[]];
  let depth = 0;
  for (const token of clean(tokens)) {
    if (tokenWord(token) === 'case') depth++;
    if (tokenWord(token) === 'end') depth--;
    if (token.text === ',' && depth === 0) result.push([]);
    else result.at(-1)!.push(token);
  }
  return result.filter((part) => part.length);
}
function routineSymbols(
  names: string[],
  group: SqlToken,
  scope: SqlScope | undefined,
  index: SchemaIndex,
  procedure: boolean,
): SqlSymbol[] {
  if (!scope || names.length > 2) return [];
  const parts = splitArguments(group.children ?? []);
  const named = parts.map((part) =>
    ['=>', ':='].includes(part[1]?.text) ? (tokenName(part[0])?.name ?? null) : null,
  );
  const variadic = parts.some((part) => tokenWord(part[0]) === 'variadic');
  const types = parts.map((part, at) =>
    inferArgumentType(
      named[at] ? part.slice(2) : tokenWord(part[0]) === 'variadic' ? part.slice(1) : part,
      scope,
      index,
    ),
  );
  let matches: RoutineMatch[];
  const star = parts.length === 1 && parts[0].length === 1 && parts[0][0].text === '*';
  if (star) {
    if (procedure || names.at(-1) !== 'count' || (names.length === 2 && names[0] !== 'pg_catalog'))
      return [];
    matches = (index.routinesByName?.get('count') ?? [])
      .filter(
        (routine) =>
          routine.schema === 'pg_catalog' &&
          routine.kind === 'aggregate' &&
          !parseRoutineArguments(routine.arguments).length,
      )
      .map((routine) => ({
        routine,
        arguments: [],
        parameterTypes: [],
        score: 100,
        returnType: normalizeSqlType(routine.returnType) ?? routine.returnType,
      }));
  } else if (!procedure && !named.some(Boolean))
    matches = matchingRoutineCandidates(names, types, index, true, variadic);
  else {
    const path = index.searchPath.includes('pg_catalog')
      ? index.searchPath
      : ['pg_catalog', ...index.searchPath];
    const routines = (index.routinesByName?.get(names.at(-1)!) ?? []).filter(
      (routine) =>
        (routine.kind === 'procedure') === procedure &&
        (names.length === 2 ? routine.schema === names[0] : path.includes(routine.schema)),
    );
    const preferred = new Map<string, RoutineInfo>();
    for (const routine of routines) {
      const signature = identity(
        parseRoutineArguments(routine.arguments).map((argument) => [
          argument.mode,
          argument.dataType,
        ]),
      );
      const prior = preferred.get(signature);
      if (!prior || path.indexOf(routine.schema) < path.indexOf(prior.schema))
        preferred.set(signature, routine);
    }
    matches = [...preferred.values()].flatMap((routine) => {
      const parameters = parseRoutineArguments(routine.arguments).filter(
        (argument) => argument.mode !== 'out',
      );
      const arranged = Array.from({ length: parameters.length }, () => 'expression');
      const seen = new Set<number>();
      let namedSeen = false;
      for (let at = 0; at < parts.length; at++) {
        if (namedSeen && !named[at]) return [];
        namedSeen ||= !!named[at];
        const position = named[at]
          ? parameters.findIndex((parameter) => parameter.name === named[at])
          : Math.min(at, parameters.length - 1);
        if (position < 0 || !parameters[position]) return [];
        if (seen.has(position)) {
          if (named[at] || parameters[position].mode !== 'variadic' || variadic) return [];
          arranged.push(types[at]);
          continue;
        }
        seen.add(position);
        arranged[position] = types[at];
      }
      if (parameters.some((parameter, at) => !parameter.optional && !seen.has(at))) return [];
      const match = resolveRoutineArguments(routine, arranged, index, true, variadic);
      return match ? [match] : [];
    });
  }
  matches = matches.filter(
    (match) =>
      parts.length >=
      match.arguments.filter((argument) => argument.mode !== 'out' && !argument.optional).length,
  );
  const best = Math.max(...matches.map((match) => match.score));
  return matches
    .filter((match) => match.score === best)
    .map((match) => ({
      id: identity(
        'routine',
        match.routine.schema,
        match.routine.name,
        match.routine.arguments,
        match.routine.returnType,
        match.routine.kind,
      ),
      kind: 'routine',
      name: match.routine.name,
      schema: match.routine.schema,
      dataType: match.returnType,
      detail: `${match.routine.arguments} → ${match.routine.returnType}`,
      routineInfo: match.routine,
    }));
}
function castSymbols(container: Container, at: number, index: SchemaIndex): SqlSymbol[] | null {
  const tokens = clean(container.tokens);
  at = tokens.indexOf(container.tokens[at]);
  let start = -1;
  for (let cursor = 0; cursor <= at; cursor++)
    if (
      tokens[cursor].text === '::' ||
      (tokens[cursor].text === ':' && tokens[cursor + 1]?.text === ':')
    )
      start = cursor + (tokens[cursor].text === '::' ? 1 : 2);
  if (container.parent && container.group) {
    const groupAt = container.parent.tokens.indexOf(container.group);
    if (tokenWord(container.parent.tokens[groupAt - 1]) === 'cast') {
      const as = tokens.findIndex((token) => tokenWord(token) === 'as');
      if (as >= 0 && at > as) start = as + 1;
    }
  }
  if (start < 0 || at < start) return null;
  let end = start;
  while (
    end < tokens.length &&
    ![',', ';', '::', '+', '-', '*', '/', '=', '<', '>'].includes(tokens[end].text) &&
    !['as', 'from', 'where', 'then', 'else', 'end', 'and', 'or', 'collate'].includes(
      tokenWord(tokens[end]),
    )
  )
    end++;
  if (at >= end) return null;
  const path = index.searchPath.includes('pg_catalog')
    ? index.searchPath
    : ['pg_catalog', ...index.searchPath];
  for (let limit = end; limit > start; limit--) {
    const fragment = tokens.slice(start, limit);
    const text = fragment
      .filter((token) => !token.children || token.text.startsWith('['))
      .map((token) => token.text)
      .join(' ');
    const normalized = normalizeSqlType(text);
    if (!normalized) continue;
    const typePath = pathAt(fragment, 0);
    const names = typePath.names;
    const scalar = normalized.replace(/\[\]$/, '');
    const candidates = (index.metadata?.types ?? []).filter((type) =>
      names.length === 2
        ? type.schema === names[0] &&
          type.name === names[1] &&
          typePath.to + 1 === fragment.filter((token) => !token.children).length
        : fragment[0].kind === 'QuotedIdentifier'
          ? type.name === names[0] && fragment.filter((token) => !token.children).length === 1
          : normalizeSqlType(type.name) === scalar || type.name === scalar,
    );
    const preferred =
      names.length === 1
        ? candidates
            .filter((type) => path.includes(type.schema))
            .sort((first, second) => path.indexOf(first.schema) - path.indexOf(second.schema))
            .slice(0, 1)
        : candidates;
    if (!preferred.length) continue;
    if (at >= limit) return null;
    return preferred.map((type) => ({
      id: identity('type', type.schema, type.name),
      kind: 'type',
      name: type.name,
      schema: type.schema,
      dataType: normalized,
      detail: type.kind,
      typeInfo: type,
    }));
  }
  return [];
}
function resolveModel(
  selection: { from: number; to: number; empty: boolean },
  index: SchemaIndex,
  model: SqlScopeModel,
  all: Container[],
): SqlSymbol[] {
  const position = selection.from;
  const leaf =
    model.leaves.find((token) => token.from === position && tokenName(token)) ??
    model.leaves.find((token) => token.from < position && token.to >= position);
  if (!leaf || !tokenName(leaf)) return [];
  const container = all.find((container) =>
    container.tokens.some((token) => token.from === leaf.from && token.to === leaf.to),
  );
  if (!container) return [];
  const at = container.tokens.findIndex(
    (token) => token.from === leaf.from && token.to === leaf.to,
  );
  const path = pathAt(container.tokens, at);
  if (
    !selection.empty &&
    !(selection.from === leaf.from && selection.to === leaf.to) &&
    !(selection.from === path.tokens[0].from && selection.to === path.tokens.at(-1)!.to) &&
    !(
      leaf.kind === 'QuotedIdentifier' &&
      selection.from === leaf.from + 1 &&
      selection.to === leaf.to - 1
    )
  )
    return [];
  const wholePath =
    !selection.empty &&
    selection.from === path.tokens[0].from &&
    selection.to === path.tokens.at(-1)!.to;
  if (path.names.length > 3 || (path.names.length === 3 && at === path.from && !wholePath))
    return [];
  const types = castSymbols(container, at, index);
  if (types) return path.names.length > 1 && at === path.from && !wholePath ? [] : types;
  const scope =
    scopeAt(model, position) ??
    model.scopes.find((scope) =>
      [...scope.ctes.values()].some(
        (relation) => cteDeclaration(relation, all)?.name.from === leaf.from,
      ),
    );
  for (const current of model.scopes) {
    for (const cte of current.ctes.values()) {
      const declaration = cteDeclaration(cte, all);
      if (sameRange((declaration && range(declaration.name)) || undefined, leaf))
        return [
          {
            id: identity('cte', cte.name, leaf.from),
            kind: 'cte',
            name: cte.name,
            detail: 'Common table expression',
            range: range(leaf),
          },
        ];
      const column = declaration?.columns.findIndex((column) => column.from === leaf.from) ?? -1;
      if (column >= 0)
        return [
          {
            id: identity('column', cte.name, leaf.from),
            kind: 'column',
            name: tokenName(leaf)!.name,
            dataType: cte.columns[column]?.dataType,
            detail: `${cte.name} · CTE column`,
            range: range(leaf),
          },
        ];
    }
    for (const relation of current.relations) {
      const declaration = relationDeclaration(relation, all);
      if (declaration?.alias?.from === leaf.from) {
        const symbol = relationSymbol(relation, current, all);
        return symbol ? [symbol] : [];
      }
      const column = declaration?.columns.findIndex((column) => column.from === leaf.from) ?? -1;
      if (column >= 0 && relation.columns[column])
        return [columnSymbol(relation.columns[column], relation, current, model, all)];
      if (declaration?.source.from === path.tokens[0].from && !declaration.source.children) {
        if (path.names.length > 1 && at === path.from && !wholePath) return [];
        if (relation.kind === 'function') break;
        const symbol = relation.table
          ? tableSymbol(relation.table)
          : relationSymbol(
              { ...relation, alias: false, name: tokenName(path.tokens.at(-1))!.name },
              current,
              all,
            );
        return symbol ? [symbol] : [];
      }
    }
  }
  const group = container.tokens[path.to + 1];
  if (
    group?.children &&
    group.text.startsWith('(') &&
    path.names.length > 1 &&
    at === path.from &&
    !wholePath
  )
    return [];
  if (group?.children && group.text.startsWith('('))
    return routineSymbols(
      path.names,
      group,
      scope,
      index,
      tokenWord(container.tokens[path.from - 1]) === 'call',
    );
  if (!scope) return [];
  if (
    at < path.to &&
    (selection.empty ||
      selection.from !== path.tokens[0].from ||
      selection.to !== path.tokens.at(-1)!.to)
  ) {
    const qualifier = path.names.length === 3 ? path.names[1] : path.names[0];
    for (let current: SqlScope | undefined = scope; current; current = current.parent) {
      const relations = lexicalRelations(current, position).filter((relation) =>
        path.names.length === 3
          ? !relation.alias &&
            relation.table?.schema === path.names[0] &&
            relation.table.name === qualifier
          : relation.name === qualifier,
      );
      if (relations.length)
        return relations.flatMap((relation) => {
          const symbol = relationSymbol(relation, current!, all);
          return symbol ? [symbol] : [];
        });
    }
    return [];
  }
  const localOutput = scope.outputs.find((column) => column.name === path.names[0]);
  const declaration = localOutput && projectionRange(scope, localOutput.name);
  if (
    path.names.length === 1 &&
    localOutput &&
    ((sameRange(declaration, leaf) &&
      (tokenWord(container.tokens[at - 1]) === 'as' ||
        (!!container.tokens[at - 1] &&
          container.tokens[at - 1].to < leaf.from &&
          !['select', 'distinct', 'all'].includes(tokenWord(container.tokens[at - 1])) &&
          container.tokens[at - 1].text !== ','))) ||
      ['order', 'group'].includes(clauseAt(scope, position)))
  ) {
    const local: SqlSymbol = {
      id: identity('column', localOutput.name, declaration?.from),
      kind: 'column',
      name: localOutput.name,
      dataType: localOutput.dataType,
      detail: 'Result column',
      range: declaration,
    };
    if (clauseAt(scope, position) !== 'group') return [local];
    const source = resolveColumn(path.names, scope, position, model, all);
    return source.length ? source : [local];
  }
  return resolveColumn(path.names, scope, position, model, all);
}

export interface SqlSymbolResolver {
  resolve(from: number, to?: number): SqlSymbol[];
  identifiers(): { from: number; to: number }[];
}
export function createSqlSymbolResolver(
  state: EditorState,
  metadata: SchemaInfo | null,
): SqlSymbolResolver {
  const index = indexSchema(metadata);
  const tree = sqlDocumentAnalysis(state).tree;
  const cache = new Map<number, { model: SqlScopeModel; all: Container[] }>();
  function modelAt(position: number) {
    const node = sqlStatementNode(state, position);
    const key = node?.from ?? -position - 1;
    let cached = cache.get(key);
    if (!cached) {
      const model = analyzeSqlScopes(state, position, index);
      cached = { model, all: containers(model.tokens) };
      cache.set(key, cached);
    }
    return cached;
  }
  return {
    resolve(from, to = from) {
      if (from < 0 || to < from || to > state.doc.length) return [];
      const { model, all } = modelAt(from);
      return resolveModel({ from, to, empty: from === to }, index, model, all);
    },
    identifiers() {
      const identifiers: { from: number; to: number }[] = [];
      for (let statement = tree.topNode.firstChild; statement; statement = statement.nextSibling) {
        if (statement.name !== 'Statement' || statement.from === statement.to) continue;
        const { model } = modelAt(Math.min(statement.from + 1, statement.to));
        for (const leaf of model.leaves)
          if (tokenName(leaf)) identifiers.push({ from: leaf.from, to: leaf.to });
      }
      return identifiers;
    },
  };
}
export function resolveSqlSymbols(state: EditorState, metadata: SchemaInfo | null): SqlSymbol[] {
  return createSqlSymbolResolver(state, metadata).resolve(
    state.selection.main.from,
    state.selection.main.to,
  );
}
