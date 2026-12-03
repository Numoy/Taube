import { sqlStatementNode } from './sqlAnalysis';
import type { EditorState } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';
import {
  commonSqlType,
  inferArgumentType,
  inferExpressionType,
  inferRoutineResult,
  normalizeSqlType,
} from './sqlTypeInference';
import type { SchemaInfo, TableInfo, RoutineInfo } from '../../shared/types';

export interface SqlToken {
  kind: string;
  text: string;
  from: number;
  to: number;
  children?: SqlToken[];
}
export interface SqlName {
  name: string;
  quoted: boolean;
}
export interface ScopeColumn {
  name: string;
  dataType: string;
  originalName?: string;
}
export interface ScopeRelation {
  name: string;
  columns: ScopeColumn[];
  table?: TableInfo;
  from: number;
  alias: boolean;
  kind: 'table' | 'cte' | 'derived' | 'function';
}
export interface SqlScope {
  from: number;
  to: number;
  tokens: SqlToken[];
  relations: ScopeRelation[];
  ctes: Map<string, ScopeRelation>;
  parent?: SqlScope;
  outputs: ScopeColumn[];
  projection?: { name: string | null; dataType: string; rawType?: string }[];
  subqueries?: Map<number, SqlScope>;
}
export interface SqlScopeModel {
  scopes: SqlScope[];
  tokens: SqlToken[];
  leaves: SqlToken[];
}
export interface SchemaIndex {
  metadata: SchemaInfo | null;
  tables: Map<string, TableInfo>;
  tablesBySchema: Map<string, TableInfo[]>;
  searchPath: string[];
  schemas: string[];
  routinesByName?: Map<string, RoutineInfo[]>;
}

const boundaries = new Set(
  'where group having order union intersect except limit offset fetch returning window for set values conflict'.split(
    ' ',
  ),
);
const reserved = new Set(
  'select from join left right inner outer full cross natural on using as where group by having order union intersect except all distinct limit offset fetch for with recursive materialized not only lateral into update insert delete set values returning window when then else end case and or is null true false asc desc'.split(
    ' ',
  ),
);
export function tokenWord(token: SqlToken | undefined): string {
  return token && token.kind !== 'QuotedIdentifier' && /^[a-z_]+$/i.test(token.text)
    ? token.text.toLowerCase()
    : '';
}
export function tokenName(token: SqlToken | undefined): SqlName | null {
  if (!token) return null;
  if (token.kind === 'QuotedIdentifier')
    return {
      name: token.text
        .slice(1, token.text.endsWith('"') && token.text.length > 1 ? -1 : undefined)
        .replaceAll('""', '"'),
      quoted: true,
    };
  if (
    ['Identifier', 'Keyword', 'Type', 'Builtin'].includes(token.kind) &&
    !reserved.has(tokenWord(token))
  )
    return { name: token.text.toLowerCase(), quoted: false };
  return null;
}
const tableKey = (schema: string, table: string) => JSON.stringify([schema, table]);
export function indexSchema(metadata: SchemaInfo | null): SchemaIndex {
  const tablesBySchema = new Map<string, TableInfo[]>();
  for (const table of metadata?.tables ?? []) {
    const tables = tablesBySchema.get(table.schema) ?? [];
    tables.push(table);
    tablesBySchema.set(table.schema, tables);
  }
  const routinesByName = new Map<string, RoutineInfo[]>();
  for (const routine of metadata?.routines ?? []) {
    const routines = routinesByName.get(routine.name) ?? [];
    routines.push(routine);
    routinesByName.set(routine.name, routines);
  }
  return {
    metadata,
    tablesBySchema,
    routinesByName,
    tables: new Map(
      metadata?.tables.map((table) => [tableKey(table.schema, table.name), table]) ?? [],
    ),
    searchPath: metadata?.searchPath ?? [],
    schemas: [
      ...new Set([
        ...(metadata?.schemas ?? []),
        ...(metadata?.routines.map((routine) => routine.schema) ?? []),
        ...(metadata?.types?.map((type) => type.schema) ?? []),
      ]),
    ],
  };
}
function children(node: SyntaxNode, state: EditorState): SqlToken[] {
  const result: SqlToken[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.type.isError || child.from === child.to) continue;
    if (child.name === 'CompositeIdentifier' || child.name === 'Statement')
      result.push(...children(child, state));
    else if (child.name === 'Parens' || child.name === 'Braces' || child.name === 'Brackets')
      result.push({
        kind: 'group',
        text: state.sliceDoc(child.from, child.to),
        from: child.from,
        to: child.to,
        children: children(child, state).filter(
          (token) => !['(', ')', '[', ']', '{', '}'].includes(token.text),
        ),
      });
    else
      result.push({
        kind: child.name,
        text: state.sliceDoc(child.from, child.to),
        from: child.from,
        to: child.to,
      });
  }
  const merged: SqlToken[] = [];
  for (const token of result) {
    const previous = merged.at(-1);
    if (
      previous?.kind === 'QuotedIdentifier' &&
      token.kind === 'QuotedIdentifier' &&
      previous.to === token.from
    ) {
      previous.text += token.text;
      previous.to = token.to;
    } else merged.push(token);
  }
  return merged;
}
function semantic(tokens: SqlToken[]) {
  return tokens.filter((token) => !token.kind.endsWith('Comment') && token.text !== ';');
}
function flatten(tokens: SqlToken[]): SqlToken[] {
  return tokens.flatMap((token) =>
    token.children
      ? [
          { kind: 'delimiter', text: token.text[0], from: token.from, to: token.from + 1 },
          ...flatten(token.children),
          ...([')', ']', '}'].includes(token.text.at(-1) ?? '')
            ? [{ kind: 'delimiter', text: token.text.at(-1)!, from: token.to - 1, to: token.to }]
            : []),
        ]
      : [token],
  );
}
function pathAt(tokens: SqlToken[], from: number) {
  const path: SqlName[] = [];
  let index = from;
  for (;;) {
    const name = tokenName(tokens[index]);
    if (!name) break;
    path.push(name);
    index++;
    if (tokens[index]?.text !== '.' || !tokenName(tokens[index + 1])) break;
    index++;
  }
  return { path, end: index };
}
function tableRelation(
  path: SqlName[],
  ctes: Map<string, ScopeRelation>,
  index: SchemaIndex,
): ScopeRelation | null {
  if (path.length === 1 && ctes.has(path[0].name)) return { ...ctes.get(path[0].name)!, from: 0 };
  const table =
    path.length === 2
      ? index.tables.get(tableKey(path[0].name, path[1].name))
      : path.length === 1
        ? index.searchPath
            .map((schema) => index.tables.get(tableKey(schema, path[0].name)))
            .find(Boolean)
        : undefined;
  return table
    ? {
        name: table.name,
        columns: table.columns.map((column) => ({
          name: column.name,
          originalName: column.name,
          dataType: column.dataType,
        })),
        table,
        from: 0,
        alias: false,
        kind: 'table',
      }
    : null;
}
function queryGroup(token: SqlToken) {
  return (
    token.children && ['select', 'with', 'values'].includes(tokenWord(semantic(token.children)[0]))
  );
}
function namesIn(token: SqlToken | undefined): string[] {
  return token?.children
    ? semantic(token.children).flatMap((token) =>
        tokenName(token)?.name ? [tokenName(token)!.name] : [],
      )
    : [];
}
function renameColumns(columns: ScopeColumn[], names: string[]) {
  return Array.from({ length: Math.max(columns.length, names.length) }, (_, index) => ({
    ...columns[index],
    name: names[index] ?? columns[index].name,
    dataType: columns[index]?.dataType ?? 'expression',
  }));
}
function split(tokens: SqlToken[], separator: (token: SqlToken) => boolean): SqlToken[][] {
  const result: SqlToken[][] = [[]];
  for (const token of tokens) {
    if (separator(token)) result.push([]);
    else result.at(-1)!.push(token);
  }
  return result;
}
export function visibleRelations(scope: SqlScope | undefined, position: number): ScopeRelation[] {
  const result: ScopeRelation[] = [];
  const seen = new Set<string>();
  for (let current = scope; current; current = current.parent) {
    const clause = current === scope ? clauseAt(current, position) : '';
    for (const relation of current.relations) {
      if ((clause === 'on' || clause === 'using') && relation.from > position) continue;
      if (!seen.has(relation.name)) {
        result.push(relation);
        seen.add(relation.name);
      }
    }
  }
  return result;
}
export function clauseAt(scope: SqlScope, position: number): string {
  let clause = '';
  for (const token of scope.tokens) {
    if (token.from >= position) break;
    const word = tokenWord(token);
    if (
      [
        'select',
        'from',
        'join',
        'where',
        'having',
        'on',
        'using',
        'returning',
        'set',
        'values',
        'limit',
        'offset',
        'into',
        'update',
        'group',
        'order',
        'window',
        'call',
      ].includes(word)
    )
      clause = word;
  }
  return clause;
}
export function expectsRelation(scope: SqlScope | undefined, position: number): boolean {
  if (!scope) return false;
  let expecting = false;
  let clause = '';
  for (const token of scope.tokens) {
    if (token.from >= position) break;
    const word = tokenWord(token);
    if (['from', 'join', 'into', 'update'].includes(word)) {
      expecting = true;
      clause = 'relation';
    } else if (['on', 'using', ...boundaries].includes(word)) {
      expecting = false;
      clause = word;
    } else if (clause === 'relation' && token.text === ',') expecting = true;
    else if (expecting && !['only', 'lateral'].includes(word) && token.text !== '.')
      expecting = false;
  }
  return expecting;
}
function distinctFrom(tokens: SqlToken[], at: number) {
  return (
    tokenWord(tokens[at]) === 'from' &&
    tokenWord(tokens[at - 1]) === 'distinct' &&
    (tokenWord(tokens[at - 2]) === 'is' ||
      (tokenWord(tokens[at - 2]) === 'not' && tokenWord(tokens[at - 3]) === 'is'))
  );
}
function queryColumns(scope: SqlScope | undefined, aliases: string[] = []): ScopeColumn[] {
  const projection = scope?.projection ?? scope?.outputs ?? [];
  return projection.flatMap((column, at) =>
    aliases[at] || column.name
      ? [{ name: aliases[at] ?? column.name!, dataType: column.dataType }]
      : [],
  );
}
export function analyzeSqlScopes(
  state: EditorState,
  position: number,
  index: SchemaIndex,
): SqlScopeModel {
  const statement = sqlStatementNode(state, position);
  if (!statement) return { scopes: [], tokens: [], leaves: [] };
  const raw = children(statement, state);
  const tokens = semantic(raw);
  const scopes: SqlScope[] = [];
  const subqueries = new Map<number, SqlScope>();
  function analyze(
    input: SqlToken[],
    parent: SqlScope | undefined,
    inherited: Map<string, ScopeRelation>,
    end: number,
    recursiveTarget?: { relation: ScopeRelation; aliases: string[] },
  ): SqlScope | undefined {
    const tokens = semantic(input);
    const ctes = new Map(inherited);
    let start = 0;
    if (tokenWord(tokens[start]) === 'with') {
      start++;
      const recursive = tokenWord(tokens[start]) === 'recursive';
      if (recursive) start++;
      for (;;) {
        const name = tokenName(tokens[start]);
        if (!name) break;
        start++;
        const aliases = namesIn(tokens[start]);
        if (tokens[start]?.children) start++;
        if (tokenWord(tokens[start]) !== 'as') break;
        start++;
        if (tokenWord(tokens[start]) === 'not') start++;
        if (tokenWord(tokens[start]) === 'materialized') start++;
        const body = tokens[start];
        if (!body?.children) break;
        const relation: ScopeRelation = {
          name: name.name,
          columns: aliases.map((name) => ({ name, dataType: 'CTE column' })),
          from: tokens[start].from,
          alias: false,
          kind: 'cte',
        };
        if (recursive) ctes.set(name.name, relation);
        const child = analyze(
          body.children,
          parent,
          new Map(ctes),
          body.to - 1,
          recursive ? { relation, aliases } : undefined,
        );
        if (child) subqueries.set(body.from, child);
        const output = queryColumns(child, aliases);
        relation.columns.splice(0, relation.columns.length, ...output);
        ctes.set(name.name, relation);
        start++;
        if (tokens[start]?.text !== ',') break;
        start++;
      }
    }
    const arms = split(tokens.slice(start), (token) =>
      ['union', 'intersect', 'except'].includes(tokenWord(token)),
    );
    let first: SqlScope | undefined;
    const armScopes: SqlScope[] = [];
    for (const arm of arms) {
      const body = arm.filter(
        (token, index) => index !== 0 || !['all', 'distinct'].includes(tokenWord(token)),
      );
      if (!body.length) continue;
      const scope: SqlScope = {
        from: body[0].from,
        to: arm.at(-1)?.to ?? end,
        tokens: body,
        relations: [],
        ctes: new Map(ctes),
        parent,
        outputs: [],
        projection: [],
        subqueries,
      };
      const nextArm = arms[arms.indexOf(arm) + 1]?.[0];
      scope.to = nextArm ? nextArm.from - 1 : end;
      scopes.push(scope);
      armScopes.push(scope);
      first ??= scope;
      const handled = new Set<SqlToken>();
      let inFrom = false;
      let expecting = false;
      let introduction = '';
      for (let at = 0; at < body.length; at++) {
        const token = body[at];
        const word = tokenWord(token);
        if (['from', 'join', 'update', 'into'].includes(word) && !distinctFrom(body, at)) {
          inFrom = true;
          expecting = true;
          introduction = word;
          continue;
        }
        if (boundaries.has(word)) {
          inFrom = false;
          expecting = false;
          continue;
        }
        if (!inFrom) continue;
        if (word === 'on' || word === 'using') {
          expecting = false;
          continue;
        }
        if (token.text === ',') {
          expecting = true;
          continue;
        }
        if (!expecting) continue;
        let lateral = false;
        if (word === 'lateral') {
          lateral = true;
          at++;
        }
        if (tokenWord(body[at]) === 'only') at++;
        const source = body[at];
        if (!source) break;
        let relation: ScopeRelation;
        let scalarFunction = false;
        if (queryGroup(source)) {
          const outer = lateral ? { ...scope, relations: [...scope.relations] } : undefined;
          const child = analyze(source.children!, outer, new Map(ctes), source.to - 1);
          handled.add(source);
          if (child) subqueries.set(source.from, child);
          relation = {
            name: '',
            columns: queryColumns(child),
            from: source.from,
            alias: false,
            kind: 'derived',
          };
          at++;
        } else {
          const path = pathAt(body, at);
          if (!path.path.length) {
            expecting = false;
            continue;
          }
          relation = tableRelation(path.path, ctes, index) ?? {
            name: path.path.at(-1)!.name,
            columns: [],
            from: source.from,
            alias: false,
            kind: 'table',
          };
          at = path.end;
          if (body[at]?.children) {
            if (!(tokenWord(body[0]) === 'insert' && introduction === 'into')) {
              const argumentScope = { ...scope, relations: [...scope.relations] };
              function argumentQueries(tokens: SqlToken[]) {
                for (const token of tokens)
                  if (token.children) {
                    if (queryGroup(token)) {
                      const child = analyze(
                        token.children,
                        argumentScope,
                        new Map(ctes),
                        token.to - 1,
                      );
                      if (child) subqueries.set(token.from, child);
                      handled.add(token);
                    } else argumentQueries(token.children);
                  }
              }
              argumentQueries(body[at].children!);
              const result = inferRoutineResult(
                body.slice(body.indexOf(source), at + 1),
                argumentScope,
                index,
              );
              scalarFunction = result.scalar;
              relation = { ...relation, columns: result.columns, kind: 'function' };
            }
            at++;
            if (tokenWord(body[at]) === 'with' && tokenWord(body[at + 1]) === 'ordinality') {
              relation.columns.push({ name: 'ordinality', dataType: 'bigint' });
              at += 2;
            }
          }
        }
        if (tokenWord(body[at]) === 'as') at++;
        const alias = tokenName(body[at]);
        if (alias) {
          relation = {
            ...relation,
            name: alias.name,
            alias: true,
            columns: scalarFunction
              ? relation.columns.map((column, at) =>
                  at === 0 ? { ...column, name: alias.name } : column,
                )
              : relation.columns,
          };
          at++;
        }
        const aliases = namesIn(body[at]);
        if (aliases.length) {
          const derived = queryGroup(source) ? subqueries.get(source.from) : undefined;
          relation = {
            ...relation,
            columns: derived
              ? queryColumns(derived, aliases)
              : renameColumns(relation.columns, aliases),
          };
          at++;
        }
        if (relation.name) scope.relations.push({ ...relation, from: source.from });
        expecting = false;
        at--;
      }
      function nested(tokens: SqlToken[]) {
        for (const token of tokens)
          if (token.children && !handled.has(token)) {
            if (queryGroup(token)) {
              const child = analyze(token.children, scope, new Map(ctes), token.to - 1);
              if (child) subqueries.set(token.from, child);
            } else nested(token.children);
          }
      }
      nested(body);
      const select = body.findIndex((token) => tokenWord(token) === 'select');
      const from = body.findIndex(
        (token, at) => at > select && tokenWord(token) === 'from' && !distinctFrom(body, at),
      );
      const stop =
        from >= 0
          ? from
          : body.findIndex((token, at) => at > select && boundaries.has(tokenWord(token)));
      const projections = select >= 0 ? body.slice(select + 1, stop < 0 ? body.length : stop) : [];
      const expressions = split(projections, (token) => token.text === ',');
      function outputName(expression: SqlToken[]): { name: string | null; value: SqlToken[] } {
        const as = expression.findLastIndex((token) => tokenWord(token) === 'as');
        if (as >= 0)
          return {
            name: tokenName(expression[as + 1])?.name ?? null,
            value: expression.slice(0, as),
          };
        const path = pathAt(expression, 0);
        if (path.path.length && path.end === expression.length)
          return { name: path.path.at(-1)!.name, value: expression };
        if (
          expression.length > 1 &&
          tokenName(expression.at(-1)) &&
          expression.at(-2)?.kind !== 'Operator' &&
          !['.', ':', '::'].includes(expression.at(-2)?.text ?? '') &&
          !['collate', 'over'].includes(tokenWord(expression.at(-2))) &&
          expression.at(-2)!.to < expression.at(-1)!.from &&
          (!expression.some((token) => token.text === '::' || token.text === ':') ||
            (inferExpressionType(expression, scope, index) === 'expression' &&
              inferExpressionType(expression.slice(0, -1), scope, index) !== 'expression'))
        )
          return { name: tokenName(expression.at(-1))!.name, value: expression.slice(0, -1) };
        const cast = expression.findIndex(
          (token, at) =>
            token.text === '::' || (token.text === ':' && expression[at + 1]?.text === ':'),
        );
        if (cast > 0)
          return { name: outputName(expression.slice(0, cast)).name, value: expression };
        const collate = expression.findIndex((token) => tokenWord(token) === 'collate');
        if (collate > 0)
          return { name: outputName(expression.slice(0, collate)).name, value: expression };
        if (tokenWord(expression[0]) === 'cast' && expression[1]?.children) {
          const inner = expression[1].children;
          const as = inner.findIndex((token) => tokenWord(token) === 'as');
          return { name: as > 0 ? outputName(inner.slice(0, as)).name : null, value: expression };
        }
        if (path.path.length && expression[path.end]?.children) {
          const tail = expression.slice(path.end + 1);
          if (
            tail.every((token, at) =>
              at % 2
                ? !!token.children || !!tokenName(token)
                : ['filter', 'over'].includes(tokenWord(token)),
            ) &&
            tail.length % 2 === 0
          )
            return { name: path.path.at(-1)!.name, value: expression };
        }
        return { name: null, value: expression };
      }
      for (const rawExpression of expressions) {
        const expression = rawExpression.filter(
          (token, at) => at !== 0 || !['all', 'distinct'].includes(tokenWord(token)),
        );
        if (!expression.length) continue;
        const star = expression.findIndex((token) => token.text === '*');
        if (
          (star === 0 && expression.length === 1) ||
          (star === 2 &&
            expression.length === 3 &&
            !!tokenName(expression[0]) &&
            expression[1].text === '.')
        ) {
          const qualifier = tokenName(expression[star - 2]);
          scope.projection!.push(
            ...scope.relations
              .filter((relation) => !qualifier || relation.name === qualifier.name)
              .flatMap((relation) => relation.columns),
          );
        } else {
          const output = outputName(expression);
          scope.projection!.push({
            name: output.name,
            dataType: inferExpressionType(output.value, scope, index),
            rawType: inferArgumentType(output.value, scope, index),
          });
        }
      }
      if (tokenWord(body[0]) === 'values') {
        const rows = body.slice(1).filter((token) => token.children);
        const columns = rows.map((row) =>
          split(semantic(row.children!), (token) => token.text === ','),
        );
        const count = columns[0]?.length ?? 0;
        for (let at = 0; at < count; at++)
          scope.projection!.push({
            name: `column${at + 1}`,
            dataType: columns.some((row) => row.length !== count)
              ? 'expression'
              : commonSqlType(columns.map((row) => inferArgumentType(row[at], scope, index))),
          });
      }
      scope.outputs = scope.projection!.flatMap((column) =>
        column.name ? [{ name: column.name, dataType: column.dataType }] : [],
      );
      if (recursiveTarget && armScopes.length === 1)
        recursiveTarget.relation.columns.splice(
          0,
          recursiveTarget.relation.columns.length,
          ...queryColumns(scope, recursiveTarget.aliases),
        );
    }
    if (first?.projection && armScopes.length > 1) {
      const merged = first.projection.map((column, at) => {
        let type = armScopes.some((scope) => scope.projection?.length !== first!.projection!.length)
          ? 'expression'
          : commonSqlType(
              armScopes.map(
                (scope) => scope.projection![at].rawType ?? scope.projection![at].dataType,
              ),
            );
        if (recursiveTarget && normalizeSqlType(type) !== normalizeSqlType(column.dataType))
          type = 'expression';
        return { ...column, dataType: type };
      });
      first.projection = merged;
      first.outputs = merged.flatMap((column) =>
        column.name ? [{ name: column.name, dataType: column.dataType }] : [],
      );
    }
    return first;
  }
  analyze(tokens, undefined, new Map(), Math.max(statement.to, position));
  return { scopes, tokens, leaves: flatten(raw) };
}
export function scopeAt(model: SqlScopeModel, position: number): SqlScope | undefined {
  return model.scopes
    .filter((scope) => scope.from <= position && scope.to >= position)
    .sort((a, b) => a.to - a.from - (b.to - b.from))[0];
}
