import type { RoutineInfo } from '../shared/types';
import type { SchemaIndex, ScopeColumn, SqlScope, SqlToken } from './completionScope';

export interface RoutineArgument { name: string | null; dataType: string; mode: 'in' | 'out' | 'inout' | 'variadic'; optional: boolean }
export interface RoutineMatch { routine: RoutineInfo; arguments: RoutineArgument[]; parameterTypes: string[]; score: number; returnType: string }
const unknown = 'expression';
const aliases: Record<string, string> = { int: 'integer', int2: 'smallint', int4: 'integer', int8: 'bigint', float4: 'real', float8: 'double precision', float: 'double precision', bool: 'boolean', decimal: 'numeric', varchar: 'character varying', char: 'character', bpchar: 'character', timestamptz: 'timestamp with time zone', timestamp: 'timestamp without time zone', timetz: 'time with time zone', time: 'time without time zone', varbit: 'bit varying' };
const numeric = ['smallint', 'integer', 'bigint', 'numeric', 'real', 'double precision'];
const textTypes = new Set(['text', 'character', 'character varying', 'name', 'citext']);
const temporal = new Set(['date', 'time without time zone', 'time with time zone', 'timestamp without time zone', 'timestamp with time zone', 'interval']);
const polymorphic = new Set(['any', 'anyelement', 'anyarray', 'anynonarray', 'anyenum', 'anyrange', 'anymultirange', 'anycompatible', 'anycompatiblearray', 'anycompatiblenonarray', 'anycompatiblerange', 'anycompatiblemultirange']);
const builtInTypes = new Set([...numeric, ...textTypes, ...temporal, 'boolean', 'bytea', 'json', 'jsonb', 'uuid', 'xml', 'bit', 'bit varying', 'money', 'oid', 'regclass', 'regtype', 'record', 'void', 'tsvector', 'tsquery', 'inet', 'cidr', 'macaddr', 'macaddr8', 'point', 'line', 'lseg', 'box', 'path', 'polygon', 'circle']);
const word = (token: SqlToken | undefined) => token && token.kind !== 'QuotedIdentifier' ? token.text.toLowerCase() : '';
function name(token: SqlToken | undefined): string | null {
  if (!token || !['Identifier', 'QuotedIdentifier', 'Keyword', 'Type', 'Builtin'].includes(token.kind)) return null;
  return token.kind === 'QuotedIdentifier' ? token.text.slice(1, token.text.endsWith('"') ? -1 : undefined).replaceAll('""', '"') : token.text.toLowerCase();
}
function clean(tokens: SqlToken[]) { return tokens.filter(token => !token.kind.endsWith('Comment') && token.text !== ';'); }
function pieces(text: string, delimiter = ','): string[] {
  const result: string[] = [];
  let start = 0, depth = 0, quote = '';
  for (let at = 0; at < text.length; at++) {
    const character = text[at];
    if (quote) { if (character === quote) { if (text[at + 1] === quote) at++; else quote = ''; } continue; }
    if (character === '"' || character === "'") { quote = character; continue; }
    if ('(['.includes(character)) depth++;
    if (')]'.includes(character)) depth--;
    if (!depth && character === delimiter) { result.push(text.slice(start, at).trim()); start = at + 1; }
  }
  result.push(text.slice(start).trim());
  return result;
}
function signatureWords(text: string): string[] {
  return text.match(/(?:"(?:[^"]|"")*"|[^\s"])+/g) ?? [];
}
export function normalizeSqlType(input: string): string | null {
  let value = input.trim().replace(/^setof\s+/i, '').replace(/\([^()]*\)/g, '').replace(/\s*\.\s*/g, '.').replace(/\s*\[\s*\]/g, '[]').replace(/\s+/g, ' ');
  if (!value || ['expression', 'unknown', 'CTE column', 'value type'].includes(value)) return null;
  const array = value.endsWith('[]');
  if (array) value = value.replace(/(?:\[\])+$/, '');
  if (!value.includes('"')) value = value.toLowerCase().replace(/^pg_catalog\./, '');
  value = aliases[value] ?? value;
  return value + (array ? '[]' : '');
}
export function typeCompatibility(actual: string, expected: string): number {
  const from = normalizeSqlType(actual), to = normalizeSqlType(expected);
  if (!from || !to || polymorphic.has(from) || polymorphic.has(to)) return 0;
  if (from === to) return 3;
  if (from.endsWith('[]') || to.endsWith('[]')) return from.endsWith('[]') && to.endsWith('[]') ? typeCompatibility(from.slice(0, -2), to.slice(0, -2)) : -1;
  if (numeric.includes(from) && numeric.includes(to)) return numeric.indexOf(from) <= numeric.indexOf(to) ? 2 : -1;
  if (textTypes.has(from) && textTypes.has(to)) return 2;
  if (from === 'date' && to.startsWith('timestamp') || from === 'timestamp without time zone' && to === 'timestamp with time zone') return 2;
  return -1;
}
export function commonSqlType(types: string[]): string {
  if (types.some(type => type === unknown || type === 'CTE column')) return unknown;
  const values = types.map(normalizeSqlType).filter((type): type is string => !!type);
  if (!values.length) return 'text';
  if (values.every(type => type === values[0])) return values[0];
  if (values.every(type => type.endsWith('[]'))) { const element = commonSqlType(values.map(type => type.slice(0, -2))); return element === unknown ? unknown : `${element}[]`; }
  if (values.every(type => numeric.includes(type))) return numeric[Math.max(...values.map(type => numeric.indexOf(type)))];
  if (values.every(type => textTypes.has(type))) return 'text';
  if (values.every(type => type === 'date' || type.startsWith('timestamp'))) return values.includes('timestamp with time zone') ? 'timestamp with time zone' : 'timestamp without time zone';
  return unknown;
}
export function parseRoutineArguments(signature: string): RoutineArgument[] {
  if (!signature.trim()) return [];
  return pieces(signature).map(part => {
    const match = /^(?:(INOUT|IN|OUT|VARIADIC)\s+)?(.*)$/i.exec(part)!;
    const mode = (match[1]?.toLowerCase() ?? 'in') as RoutineArgument['mode'];
    const body = match[2];
    const words = signatureWords(body);
    let defaultAt = words.findIndex(value => value.toLowerCase() === 'default' || value === '=');
    if (defaultAt < 0) defaultAt = words.length;
    const declaration = words.slice(0, defaultAt);
    const entire = normalizeSqlType(declaration.join(' '));
    const unnamed = declaration.length === 1 || !!entire && (builtInTypes.has(entire.replace(/\[\]$/, '')) || polymorphic.has(entire));
    const parameter = unnamed ? null : declaration.shift() ?? null;
    return { name: parameter ? parameter.startsWith('"') ? parameter.slice(1, -1).replaceAll('""', '"') : parameter.toLowerCase() : null, dataType: normalizeSqlType(declaration.join(' ')) ?? unknown, mode, optional: defaultAt < words.length || mode === 'variadic' };
  });
}
function resolveColumn(tokens: SqlToken[], scope: SqlScope): string {
  const names: string[] = [];
  for (let at = 0; at < tokens.length; at++) { if (at % 2) { if (tokens[at].text !== '.') return unknown; } else { const value = name(tokens[at]); if (!value) return unknown; names.push(value); } }
  if (!names.length || tokens.length % 2 === 0) return unknown;
  for (let current: SqlScope | undefined = scope; current; current = current.parent) {
    const relations = current.relations;
    if (names.length === 2) {
      const relation = relations.find(relation => relation.name === names[0]);
      if (relation) { const columns = relation.columns.filter(column => column.name === names[1]); return columns.length === 1 ? normalizeSqlType(columns[0].dataType) ?? unknown : unknown; }
    } else if (names.length === 3) {
      const relation = relations.find(relation => !relation.alias && relation.table?.schema === names[0] && relation.table.name === names[1]);
      if (relation) { const columns = relation.columns.filter(column => column.name === names[2]); return columns.length === 1 ? normalizeSqlType(columns[0].dataType) ?? unknown : unknown; }
    } else if (names.length === 1) {
      const column = relations.flatMap(relation => relation.columns).filter(column => column.name === names[0]);
      if (column.length) return column.length === 1 ? normalizeSqlType(column[0].dataType) ?? unknown : unknown;
    }
  }
  return unknown;
}
function routinePool(path: string[], index: SchemaIndex): RoutineInfo[] {
  const name = path.at(-1);
  const pathOrder = index.searchPath.includes('pg_catalog') ? index.searchPath : ['pg_catalog', ...index.searchPath];
  const routines = index.routinesByName?.get(name ?? '') ?? index.metadata?.routines.filter(routine => routine.name === name) ?? [];
  const eligible = routines.filter(routine => routine.kind !== 'procedure' && (path.length === 2 ? routine.schema === path[0] : pathOrder.includes(routine.schema)));
  const signatures = new Map<string, RoutineInfo>();
  for (const routine of eligible) {
    const signature = parseRoutineArguments(routine.arguments).filter(argument => argument.mode !== 'out').map(argument => `${argument.mode}:${argument.dataType}`).join(',');
    const prior = signatures.get(signature);
    if (!prior || pathOrder.indexOf(routine.schema) < pathOrder.indexOf(prior.schema)) signatures.set(signature, routine);
  }
  return [...signatures.values()];
}
export function resolveRoutineArguments(routine: RoutineInfo, argTypes: string[], index: SchemaIndex, allowIncomplete = false, variadicArray = false): RoutineMatch | null {
  const parsed = parseRoutineArguments(routine.arguments);
  const parameters = parsed.filter(argument => argument.mode !== 'out');
  const variadic = parameters.at(-1)?.mode === 'variadic';
  const minimum = parameters.filter(argument => !argument.optional).length;
  if (!allowIncomplete && argTypes.length < minimum || !variadic && argTypes.length > parameters.length || variadicArray && (!variadic || argTypes.length !== parameters.length)) return null;
  const oldBinding: string[] = [], compatibleBinding: string[] = [];
  let score = 0;
  for (const [at, actual] of argTypes.entries()) {
    const parameter = parameters[Math.min(at, parameters.length - 1)];
    if (!parameter || actual === unknown && !allowIncomplete) return null;
    let expected = parameter.dataType;
    if (parameter.mode === 'variadic' && !variadicArray) expected = expected === 'anyarray' ? 'anyelement' : expected === 'anycompatiblearray' ? 'anycompatible' : expected.replace(/\[\]$/, '');
    const normalized = normalizeSqlType(actual);
    if (expected === 'any') continue;
    if (polymorphic.has(expected)) {
      if (['anyrange', 'anymultirange', 'anycompatiblerange', 'anycompatiblemultirange'].includes(expected)) return null;
      if (!normalized) continue;
      if (expected === 'anyenum' && !index.metadata?.types?.some(type => type.kind === 'enum' && (normalizeSqlType(`${type.schema}.${type.name}`) === normalized || type.name === normalized && index.searchPath.includes(type.schema)))) return null;
      if (['anyarray', 'anycompatiblearray'].includes(expected) && !normalized.endsWith('[]') || expected.endsWith('nonarray') && normalized.endsWith('[]')) return null;
      const element = ['anyarray', 'anycompatiblearray'].includes(expected) ? normalized.slice(0, -2) : normalized;
      (expected.startsWith('anycompatible') ? compatibleBinding : oldBinding).push(element);
      score += 1;
    } else {
      const compatibility = typeCompatibility(actual, expected);
      if (compatibility < 0 || actual === unknown && !allowIncomplete) return null;
      score += compatibility * 10 + (!normalized && actual !== unknown && textTypes.has(expected) ? 2 : 0);
    }
  }
  if (oldBinding.some(type => type !== oldBinding[0])) return null;
  const compatible = compatibleBinding.length ? commonSqlType(compatibleBinding) : null;
  if (compatible === unknown) return null;
  const instantiate = (type: string) => {
    if (!polymorphic.has(type)) return type;
    if (type === 'any' || ['anyrange', 'anymultirange', 'anycompatiblerange', 'anycompatiblemultirange'].includes(type)) return unknown;
    const binding = type.startsWith('anycompatible') ? compatible : oldBinding[0];
    if (!binding) return unknown;
    return ['anyarray', 'anycompatiblearray'].includes(type) ? `${binding}[]` : binding;
  };
  const parameterTypes = parameters.map(parameter => instantiate(parameter.dataType));
  if (parameters.some((parameter, at) => parameter.dataType.endsWith('nonarray') && parameterTypes[at].endsWith('[]') || parameter.dataType === 'anyenum' && parameterTypes[at] !== unknown && !index.metadata?.types?.some(type => type.kind === 'enum' && (normalizeSqlType(`${type.schema}.${type.name}`) === parameterTypes[at] || type.name === parameterTypes[at] && index.searchPath.includes(type.schema))))) return null;
  let returnType = normalizeSqlType(routine.returnType) ?? unknown;
  if (polymorphic.has(returnType)) {
    returnType = instantiate(returnType);
  }
  return { routine, arguments: parsed, parameterTypes, score, returnType };
}
export function matchingRoutineCandidates(path: string[], argTypes: string[], index: SchemaIndex, allowIncomplete = false, variadicArray = false): RoutineMatch[] {
  return routinePool(path, index).flatMap(routine => { const result = resolveRoutineArguments(routine, argTypes, index, allowIncomplete, variadicArray); return result ? [result] : []; }).sort((a, b) => b.score - a.score);
}
function list(tokens: SqlToken[]): SqlToken[][] {
  const result: SqlToken[][] = [[]];
  let caseDepth = 0;
  for (const token of tokens) { if (word(token) === 'case') caseDepth++; if (word(token) === 'end') caseDepth--; if (!caseDepth && token.text === ',') result.push([]); else result.at(-1)!.push(token); }
  return result.filter(value => value.length);
}
function identifierPath(tokens: SqlToken[]): string[] | null {
  const result: string[] = [];
  for (let at = 0; at < tokens.length; at++) { if (at % 2) { if (tokens[at].text !== '.') return null; } else { const value = name(tokens[at]); if (!value) return null; result.push(value); } }
  return tokens.length % 2 ? result : null;
}
function castType(tokens: SqlToken[], index: SchemaIndex): string {
  const text = tokens.map(token => token.children && token.text.startsWith('(') ? '' : token.text).join(' ');
  const normalized = normalizeSqlType(text);
  if (!normalized) return unknown;
  const element = normalized.replace(/\[\]$/, '');
  if (builtInTypes.has(element)) return normalized;
  const exists = index.metadata?.types?.some(type => normalizeSqlType(`${type.schema}.${type.name}`) === element || type.name === element && (index.searchPath.includes(type.schema) || type.schema === 'pg_catalog')) || index.metadata?.tables.some(table => table.columns.some(column => normalizeSqlType(column.dataType)?.replace(/\[\]$/, '') === element));
  return exists ? normalized : unknown;
}
function booleanType(type: string) { return type === 'boolean' || type === 'unknown'; }
function comparable(first: string, second: string) { return first !== unknown && second !== unknown && (typeCompatibility(first, second) >= 0 || typeCompatibility(second, first) >= 0); }
function binaryType(operator: string, first: string, second: string): string {
  if (first === unknown || second === unknown) return unknown;
  if (['or', 'and'].includes(operator)) return booleanType(first) && booleanType(second) ? 'boolean' : unknown;
  if (['=', '<>', '!=', '<', '>', '<=', '>=', 'like', 'ilike', '~', '~*', '!~', '!~*', 'is distinct from', 'is not distinct from'].includes(operator)) {
    if (['like', 'ilike', '~', '~*', '!~', '!~*'].includes(operator) && ![first, second].every(type => type === 'unknown' || textTypes.has(type))) return unknown;
    return comparable(first, second) ? 'boolean' : unknown;
  }
  if (['->', '->>', '#>', '#>>'].includes(operator)) return ['json', 'jsonb'].includes(first) && (second === 'unknown' || ['integer', 'text', 'text[]'].includes(second)) ? operator.endsWith('>>') ? 'text' : first : unknown;
  if (['@>', '<@', '&&'].includes(operator)) return comparable(first, second) && (first.endsWith('[]') || first === 'jsonb') ? 'boolean' : unknown;
  if (operator === '||') {
    if (first.endsWith('[]') && second.endsWith('[]')) return commonSqlType([first, second]);
    if (first === 'jsonb' && second === 'jsonb') return 'jsonb';
    return [first, second].some(type => textTypes.has(type) || type === 'unknown') && ![first, second].some(type => type.endsWith('[]')) ? 'text' : unknown;
  }
  const common = commonSqlType([first, second]);
  if (numeric.includes(common)) return operator === '%' && ['real', 'double precision'].includes(common) ? unknown : operator === '^' && common !== 'numeric' ? 'double precision' : common;
  if (operator === '+' || operator === '-') {
    if (first === 'date' && ['smallint', 'integer'].includes(second)) return 'date';
    if (operator === '+' && second === 'date' && ['smallint', 'integer'].includes(first)) return 'date';
    if (operator === '-' && first === 'date' && second === 'date') return 'integer';
    if (first === 'interval' && second === 'interval') return 'interval';
    if (second === 'interval' && temporal.has(first)) return first === 'date' ? 'timestamp without time zone' : first;
    if (operator === '-' && first.startsWith('timestamp') && second.startsWith('timestamp')) return 'interval';
  }
  if (operator === '*' && (first === 'interval' && numeric.includes(second) || second === 'interval' && numeric.includes(first)) || operator === '/' && first === 'interval' && numeric.includes(second)) return 'interval';
  return unknown;
}
function fallbackRoutine(path: string[], types: string[]): string {
  if (path.length > 1 && path[0] !== 'pg_catalog' || types.some(type => type === unknown)) return unknown;
  const routine = path.at(-1)!;
  const first = types[0];
  if (routine === 'count') return types.length === 1 ? 'bigint' : unknown;
  if (routine === 'sum' && types.length === 1) return ['smallint', 'integer'].includes(first) ? 'bigint' : first === 'bigint' ? 'numeric' : numeric.includes(first) || first === 'interval' || first === 'money' ? first : unknown;
  if (routine === 'avg' && types.length === 1) return ['smallint', 'integer', 'bigint', 'numeric'].includes(first) ? 'numeric' : ['real', 'double precision'].includes(first) ? 'double precision' : first === 'interval' ? 'interval' : unknown;
  if (['min', 'max'].includes(routine) && types.length === 1 && (numeric.includes(first) || textTypes.has(first) || temporal.has(first) || ['uuid', 'money', 'inet'].includes(first))) return first;
  if (['lead', 'lag'].includes(routine) && types.length >= 1 && types.length <= 3 && first && first !== 'unknown' && (types.length < 2 || ['smallint', 'integer', 'unknown'].includes(types[1])) && (types.length < 3 || typeCompatibility(types[2], first) >= 0)) return first;
  if (['first_value', 'last_value'].includes(routine) && types.length === 1 && first !== 'unknown' || routine === 'nth_value' && types.length === 2 && first !== 'unknown' && ['smallint', 'integer', 'unknown'].includes(types[1])) return first;
  if (['lower', 'upper', 'trim', 'btrim', 'ltrim', 'rtrim'].includes(routine) && types.length >= 1 && types.length <= 2 && types.every(type => type === 'unknown' || textTypes.has(type))) return 'text';
  if (['substring', 'substr'].includes(routine) && types.length >= 2 && types.length <= 3 && (textTypes.has(first) || first === 'unknown') && types.slice(1).every(type => ['smallint', 'integer', 'unknown'].includes(type))) return 'text';
  if (['concat', 'concat_ws', 'format'].includes(routine) && types.length) return 'text';
  if (routine === 'string_agg' && types.length === 2 && types.every(type => textTypes.has(type) || type === 'unknown')) return 'text';
  if (['length', 'char_length', 'character_length', 'octet_length'].includes(routine) && types.length === 1 && (textTypes.has(first) || first === 'bytea' || first === 'unknown')) return 'integer';
  if (routine === 'array_length' && first?.endsWith('[]') && types.length === 2 && ['smallint', 'integer', 'unknown'].includes(types[1]) || routine === 'cardinality' && first?.endsWith('[]') && types.length === 1 || routine === 'ntile' && types.length === 1 && ['smallint', 'integer', 'unknown'].includes(first)) return 'integer';
  if (routine === 'abs' && types.length === 1 && numeric.includes(first)) return first;
  if (['round', 'ceil', 'ceiling', 'floor', 'trunc'].includes(routine) && numeric.includes(first)) {
    if (types.length === 1) return ['real', 'double precision'].includes(first) || routine === 'round' && ['smallint', 'integer', 'bigint'].includes(first) ? 'double precision' : first === 'numeric' ? 'numeric' : unknown;
    if (['round', 'trunc'].includes(routine) && types.length === 2 && !['real', 'double precision'].includes(first) && ['smallint', 'integer', 'unknown'].includes(types[1])) return 'numeric';
  }
  if (['row_number', 'rank', 'dense_rank'].includes(routine) && !types.length) return 'bigint';
  if (['percent_rank', 'cume_dist'].includes(routine) && !types.length) return 'double precision';
  if (['bool_and', 'bool_or', 'every'].includes(routine) && types.length === 1 && booleanType(first)) return 'boolean';
  if (routine === 'array_agg' && types.length === 1 && first !== 'unknown') return first.endsWith('[]') ? first : `${first}[]`;
  if (['json_agg', 'json_object_agg', 'json_build_object', 'json_build_array'].includes(routine)) return 'json';
  if (['jsonb_agg', 'jsonb_object_agg', 'jsonb_build_object', 'jsonb_build_array'].includes(routine)) return 'jsonb';
  if (routine === 'unnest' && first?.endsWith('[]')) return first.slice(0, -2);
  if (routine === 'generate_series' && types.length >= 2 && types.length <= 3) { const common = commonSqlType(types.slice(0, 2)); return ['integer', 'bigint', 'numeric'].includes(common) && (types.length === 2 || typeCompatibility(types[2], common) >= 0) ? common : common.startsWith('timestamp') && types.length === 3 && types[2] === 'interval' ? common : unknown; }
  if (['now', 'transaction_timestamp', 'statement_timestamp', 'clock_timestamp'].includes(routine) && !types.length) return 'timestamp with time zone';
  return unknown;
}
function functionParts(tokens: SqlToken[]) {
  const group = tokens.findIndex(token => token.children && token.text.startsWith('('));
  const path = group > 0 ? identifierPath(tokens.slice(0, group)) : null;
  return path ? { path, group, args: clean(tokens[group].children!) } : null;
}
function callTypes(tokens: SqlToken[], scope: SqlScope, index: SchemaIndex, depth: number) {
  const parts = functionParts(tokens);
  if (!parts) return null;
  let args = parts.args;
  if (['distinct', 'all'].includes(word(args[0]))) args = args.slice(1);
  const order = args.findIndex(token => word(token) === 'order');
  if (order >= 0) args = args.slice(0, order);
  const arguments_ = list(args);
  const variadicAt = arguments_.findIndex(argument => word(argument[0]) === 'variadic');
  const variadicArray = variadicAt >= 0;
  if (variadicArray && (variadicAt !== arguments_.length - 1 || arguments_.some((argument, at) => at !== variadicAt && word(argument[0]) === 'variadic'))) return { ...parts, type: unknown, matches: [] as RoutineMatch[] };
  const types = arguments_.map(argument => inferRaw(word(argument[0]) === 'variadic' ? argument.slice(1) : argument, scope, index, depth + 1));
  const names = arguments_.map(argument => argument[1]?.text === '=>' || argument[1]?.text === ':=' ? name(argument[0]) : null);
  const values = arguments_.map((argument, at) => inferRaw(names[at] ? argument.slice(2) : word(argument[0]) === 'variadic' ? argument.slice(1) : argument, scope, index, depth + 1));
  const star = args.length === 1 && args[0].text === '*';
  let matches = matchingRoutineCandidates(parts.path, names.some(Boolean) ? [] : types, index, false, variadicArray);
  if (names.some(Boolean)) matches = routinePool(parts.path, index).flatMap(routine => {
    const parameters = parseRoutineArguments(routine.arguments).filter(argument => argument.mode !== 'out');
    const arranged: string[] = [];
    for (let at = 0; at < values.length; at++) { const position = names[at] ? parameters.findIndex(parameter => parameter.name === names[at]) : at; if (position < 0 || arranged[position]) return []; arranged[position] = values[at]; }
    if (Array.from(arranged).some(value => !value)) return [];
    const match = resolveRoutineArguments(routine, arranged, index, false, variadicArray);
    return match ? [match] : [];
  }).sort((a, b) => b.score - a.score);
  if (star) matches = routinePool(parts.path, index).filter(routine => routine.schema === 'pg_catalog' && routine.name === 'count' && routine.kind === 'aggregate' && !parseRoutineArguments(routine.arguments).length).map(routine => ({ routine, arguments: [], parameterTypes: [], score: 100, returnType: 'bigint' }));
  if (parts.path.at(-1) === 'round' && types.length === 1 && ['smallint', 'integer', 'bigint'].includes(types[0])) { const preferred = matches.find(match => match.routine.schema === 'pg_catalog' && match.returnType === 'double precision'); if (preferred && preferred.score === matches[0]?.score) matches = [preferred]; }
  let output = matches.length ? [...new Set(matches.filter(match => match.score === matches[0].score).map(match => match.returnType))] : [];
  if (output.length !== 1) output = [matches.length ? unknown : routinePool(parts.path, index).length ? unknown : fallbackRoutine(parts.path, star ? ['unknown'] : types)];
  const decorators = tokens.slice(parts.group + 1);
  let over = false, filter = false;
  for (let at = 0; at < decorators.length; at++) {
    const token = word(decorators[at]);
    if (token === 'over' && (decorators[at + 1]?.children || name(decorators[at + 1]))) { over = true; at++; }
    else if (token === 'filter' && decorators[at + 1]?.children) { const condition = clean(decorators[++at].children!); if (word(condition[0]) !== 'where' || !booleanType(inferRaw(condition.slice(1), scope, index, depth + 1))) return { ...parts, type: unknown, matches }; filter = true; }
    else return { ...parts, type: unknown, matches };
  }
  const kinds = matches.map(match => match.routine.kind ?? 'function');
  const aggregateFallback = ['count', 'sum', 'avg', 'min', 'max', 'array_agg', 'json_agg', 'jsonb_agg', 'string_agg', 'bool_and', 'bool_or', 'every'].includes(parts.path.at(-1)!);
  const windowFallback = ['row_number', 'rank', 'dense_rank', 'percent_rank', 'cume_dist', 'ntile', 'lead', 'lag', 'first_value', 'last_value', 'nth_value'].includes(parts.path.at(-1)!);
  if (kinds.includes('window') && !over || windowFallback && !over || over && !(kinds.some(kind => kind === 'aggregate' || kind === 'window') || !matches.length && (aggregateFallback || windowFallback)) || filter && !(kinds.includes('aggregate') || !matches.length && aggregateFallback)) return { ...parts, type: unknown, matches };
  return { ...parts, type: output[0], matches };
}
function inferCase(tokens: SqlToken[], scope: SqlScope, index: SchemaIndex, depth: number): string {
  if (word(tokens.at(-1)) !== 'end') return unknown;
  const markers: { word: string; at: number }[] = [];
  let nested = 0;
  for (let at = 1; at < tokens.length - 1; at++) { const token = word(tokens[at]); if (token === 'case') nested++; if (token === 'end') nested--; if (!nested && ['when', 'then', 'else'].includes(token)) markers.push({ word: token, at }); }
  const firstWhen = markers.find(marker => marker.word === 'when')?.at;
  if (firstWhen === undefined) return unknown;
  const operand = firstWhen > 1 ? inferRaw(tokens.slice(1, firstWhen), scope, index, depth + 1) : null;
  const results: string[] = [];
  for (let at = 0; at < markers.length; at++) {
    const marker = markers[at], end = markers[at + 1]?.at ?? tokens.length - 1;
    const type = inferRaw(tokens.slice(marker.at + 1, end), scope, index, depth + 1);
    if (marker.word === 'when') { if (markers[at + 1]?.word !== 'then') return unknown; if (operand !== null ? !comparable(operand, type) : !booleanType(type)) return unknown; }
    if (marker.word === 'then' || marker.word === 'else') results.push(type);
  }
  return results.length ? commonSqlType(results) : unknown;
}
function inferRaw(input: SqlToken[], scope: SqlScope, index: SchemaIndex, depth = 0): string {
  const tokens = clean(input);
  if (!tokens.length || depth > 32 || tokens.length > 2048) return unknown;
  if (word(tokens[0]) === 'case' && word(tokens.at(-1)) === 'end') return inferCase(tokens, scope, index, depth);
  const top: number[] = [];
  let caseDepth = 0;
  for (let at = 0; at < tokens.length; at++) { if (word(tokens[at]) === 'case') caseDepth++; if (word(tokens[at]) === 'end') caseDepth--; if (!caseDepth) top.push(at); }
  for (const operators of [['or'], ['and'], ['=', '<>', '!=', '<', '>', '<=', '>=', 'like', 'ilike', '~', '~*', '!~', '!~*', 'is', 'in', 'between', '@>', '<@', '&&'], ['||'], ['+', '-'], ['*', '/', '%'], ['^'], ['->', '->>', '#>', '#>>']]) {
    let between = false;
    const positions = top.filter(at => { const token = word(tokens[at]); if (token === 'between') between = true; if (operators[0] === 'and' && token === 'and' && between) { between = false; return false; } return at > 0 && operators.includes(token) && !['Operator', 'Punctuation'].includes(tokens[at - 1].kind); });
    const at = positions.at(-1);
    if (at === undefined) continue;
    const operator = word(tokens[at]);
    const leftEnd = word(tokens[at - 1]) === 'not' ? at - 1 : at;
    const first = inferRaw(tokens.slice(0, leftEnd), scope, index, depth + 1);
    if (operator === 'is') {
      let after = at + 1;
      if (word(tokens[after]) === 'not') after++;
      if (['null', 'true', 'false', 'unknown'].includes(word(tokens[after])) && after === tokens.length - 1) return first !== unknown && (word(tokens[after]) === 'null' || booleanType(first)) ? 'boolean' : unknown;
      if (word(tokens[after]) === 'distinct' && word(tokens[after + 1]) === 'from') return binaryType('is distinct from', first, inferRaw(tokens.slice(after + 2), scope, index, depth + 1));
      return unknown;
    }
    if (operator === 'between') { const and = top.find(position => position > at && word(tokens[position]) === 'and'); return and !== undefined && comparable(first, inferRaw(tokens.slice(at + 1, and), scope, index, depth + 1)) && comparable(first, inferRaw(tokens.slice(and + 1), scope, index, depth + 1)) ? 'boolean' : unknown; }
    if (operator === 'in') { const group = tokens[at + 1]; if (!group?.children || at + 2 !== tokens.length) return unknown; const query = scope.subqueries?.get(group.from); const types = query ? [query.projection?.length === 1 ? query.projection[0].dataType : unknown] : list(group.children).map(value => inferRaw(value, scope, index, depth + 1)); return types.length && types.every(type => comparable(first, type)) ? 'boolean' : unknown; }
    if (['=', '<>', '!=', '<', '>', '<=', '>=', 'like', 'ilike', '~', '~*', '!~', '!~*'].includes(operator) && ['any', 'all', 'some'].includes(word(tokens[at + 1]))) {
      const group = tokens[at + 2];
      if (!group?.children || at + 3 !== tokens.length) return unknown;
      const query = scope.subqueries?.get(group.from);
      const array = query ? null : inferRaw(group.children, scope, index, depth + 1);
      const element = query ? query.projection?.length === 1 ? query.projection[0].dataType : unknown : array?.endsWith('[]') ? array.slice(0, -2) : unknown;
      return binaryType(operator, first, element);
    }
    return binaryType(operator, first, inferRaw(tokens.slice(at + 1), scope, index, depth + 1));
  }
  const zone = top.findLast(at => word(tokens[at]) === 'at' && (word(tokens[at + 1]) === 'local' || word(tokens[at + 1]) === 'time' && word(tokens[at + 2]) === 'zone'));
  if (zone !== undefined && zone > 0) {
    const local = word(tokens[zone + 1]) === 'local';
    if (local && zone + 2 !== tokens.length) return unknown;
    const value = inferRaw(tokens.slice(0, zone), scope, index, depth + 1);
    const target = local ? 'text' : inferRaw(tokens.slice(zone + 3), scope, index, depth + 1);
    if (target !== 'unknown' && target !== 'interval' && !textTypes.has(target)) return unknown;
    return value === 'timestamp without time zone' ? 'timestamp with time zone' : value === 'timestamp with time zone' ? 'timestamp without time zone' : value === 'time with time zone' ? value : unknown;
  }
  for (let at = tokens.length - 2; at > 0; at--) if (tokens[at].text === '::' || tokens[at].text === ':' && tokens[at + 1]?.text === ':') {
    const value = inferRaw(tokens.slice(0, at), scope, index, depth + 1);
    return value === unknown ? unknown : castType(tokens.slice(at + (tokens[at].text === '::' ? 1 : 2)), index);
  }
  if (['+', '-', 'not'].includes(word(tokens[0]))) { const type = inferRaw(tokens.slice(1), scope, index, depth + 1); return word(tokens[0]) === 'not' ? booleanType(type) ? 'boolean' : unknown : numeric.includes(type) ? type : unknown; }
  if (word(tokens[0]) === 'exists' && tokens[1]?.children && tokens.length === 2) return scope.subqueries?.has(tokens[1].from) ? 'boolean' : unknown;
  if (word(tokens[0]) === 'cast' && tokens[1]?.children && tokens.length === 2) { const body = clean(tokens[1].children); const as = body.findIndex(token => word(token) === 'as'); return as > 0 && inferRaw(body.slice(0, as), scope, index, depth + 1) !== unknown ? castType(body.slice(as + 1), index) : unknown; }
  if (word(tokens[0]) === 'array' && tokens[1]?.children && tokens.length === 2) {
    const query = scope.subqueries?.get(tokens[1].from);
    const element = query ? query.projection?.length === 1 ? query.projection[0].dataType : unknown : commonSqlType(list(tokens[1].children).map(value => inferRaw(value, scope, index, depth + 1)));
    return element === unknown ? unknown : `${element}[]`;
  }
  if (tokens.at(-1)?.children && tokens.at(-1)!.text.startsWith('[')) {
    const array = inferRaw(tokens.slice(0, -1), scope, index, depth + 1), subscript = tokens.at(-1)!.children!;
    if (!array.endsWith('[]')) return unknown;
    if (subscript.some(token => token.text === ':')) return array;
    return ['smallint', 'integer', 'bigint', 'unknown'].includes(inferRaw(subscript, scope, index, depth + 1)) ? array.slice(0, -2) : unknown;
  }
  if (tokens.length === 1) {
    const token = tokens[0];
    if (token.children) { const query = scope.subqueries?.get(token.from); return query ? query.projection?.length === 1 ? query.projection[0].dataType : unknown : inferRaw(token.children, scope, index, depth + 1); }
    if (token.kind === 'Number') { if (/[.e]/i.test(token.text)) return 'numeric'; try { const value = BigInt(token.text); return value <= 2147483647n && value >= -2147483648n ? 'integer' : value <= 9223372036854775807n && value >= -9223372036854775808n ? 'bigint' : 'numeric'; } catch { return unknown; } }
    if (token.kind === 'String' || word(token) === 'null') return 'unknown';
    if (token.kind === 'Bool' || ['true', 'false'].includes(word(token))) return 'boolean';
    if (['current_date'].includes(word(token))) return 'date';
    if (['current_timestamp', 'current_time', 'localtimestamp', 'localtime'].includes(word(token))) return word(token).includes('time') && !word(token).includes('timestamp') ? word(token) === 'current_time' ? 'time with time zone' : 'time without time zone' : word(token) === 'localtimestamp' ? 'timestamp without time zone' : 'timestamp with time zone';
  }
  if (tokens.at(-1)?.kind === 'String' && tokens.length > 1) return castType(tokens.slice(0, -1), index);
  const collate = top.find(at => word(tokens[at]) === 'collate');
  if (collate !== undefined) { const type = inferRaw(tokens.slice(0, collate), scope, index, depth + 1); return textTypes.has(type) ? type : unknown; }
  const call = functionParts(tokens);
  if (call && ['coalesce', 'greatest', 'least', 'nullif'].includes(call.path.at(-1)!) && call.path.length === 1 && tokens.length === call.group + 1) {
    const types = list(call.args).map(argument => inferRaw(argument, scope, index, depth + 1));
    return call.path[0] === 'nullif' ? types.length === 2 && comparable(types[0], types[1]) ? types[0] === 'unknown' ? commonSqlType(types) : numeric.includes(types[0]) && types[1] === 'numeric' ? 'numeric' : types[0] : unknown : types.length ? commonSqlType(types) : unknown;
  }
  return callTypes(tokens, scope, index, depth)?.type ?? resolveColumn(tokens, scope);
}
export function inferArgumentType(tokens: SqlToken[], scope: SqlScope, index: SchemaIndex): string { return inferRaw(tokens, scope, index); }
export function inferExpressionType(tokens: SqlToken[], scope: SqlScope, index: SchemaIndex): string { const type = inferRaw(tokens, scope, index); return type === 'unknown' ? 'text' : type; }
export function inferRoutineResult(tokens: SqlToken[], scope: SqlScope, index: SchemaIndex): { columns: ScopeColumn[]; scalar: boolean } {
  const result = callTypes(tokens, scope, index, 0);
  if (!result || result.type === unknown) return { columns: [], scalar: false };
  const match = result.matches[0];
  const tied = result.matches.filter(candidate => candidate.score === match?.score);
  const shapes = tied.map(candidate => JSON.stringify(candidate.arguments.filter(argument => argument.mode === 'out' || argument.mode === 'inout').map(argument => [argument.name, argument.dataType])));
  if (new Set(shapes).size > 1) return { columns: [], scalar: false };
  const outputs = match?.arguments.filter(argument => argument.mode === 'out' || argument.mode === 'inout') ?? [];
  if (outputs.length) return { columns: outputs.flatMap(argument => argument.name ? [{ name: argument.name, dataType: argument.dataType }] : []), scalar: false };
  const tableType = result.type.replace(/^setof\s+/i, '');
  const table = index.metadata?.tables.find(table => normalizeSqlType(`${table.schema}.${table.name}`) === tableType || table.name === tableType && index.searchPath.includes(table.schema));
  if (table) return { columns: table.columns.map(column => ({ name: column.name, originalName: column.name, dataType: normalizeSqlType(column.dataType) ?? unknown })), scalar: false };
  return result.type === 'record' || result.type === 'void' ? { columns: [], scalar: false } : { columns: [{ name: result.path.at(-1)!, dataType: result.type }], scalar: true };
}

export function inferRoutineColumns(tokens: SqlToken[], scope: SqlScope, index: SchemaIndex): ScopeColumn[] { return inferRoutineResult(tokens, scope, index).columns; }
