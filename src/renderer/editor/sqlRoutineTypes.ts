import type { RoutineInfo } from '../../shared/types';
import { registeredExtensionUnqualifiedTypes } from '../extensions/registry';
import type { SchemaIndex, SqlToken } from './completionScope';

export interface RoutineArgument {
  name: string | null;
  dataType: string;
  mode: 'in' | 'out' | 'inout' | 'variadic';
  optional: boolean;
}
export interface RoutineMatch {
  routine: RoutineInfo;
  arguments: RoutineArgument[];
  parameterTypes: string[];
  score: number;
  returnType: string;
}
export const unknown = 'expression';
const aliases: Record<string, string> = {
  int: 'integer',
  int2: 'smallint',
  int4: 'integer',
  int8: 'bigint',
  float4: 'real',
  float8: 'double precision',
  float: 'double precision',
  bool: 'boolean',
  decimal: 'numeric',
  varchar: 'character varying',
  char: 'character',
  bpchar: 'character',
  timestamptz: 'timestamp with time zone',
  timestamp: 'timestamp without time zone',
  timetz: 'time with time zone',
  time: 'time without time zone',
  varbit: 'bit varying',
};
export const numeric = ['smallint', 'integer', 'bigint', 'numeric', 'real', 'double precision'];
export const textTypes = new Set(['text', 'character', 'character varying', 'name', 'citext']);
export const temporal = new Set([
  'date',
  'time without time zone',
  'time with time zone',
  'timestamp without time zone',
  'timestamp with time zone',
  'interval',
]);
const polymorphic = new Set([
  'any',
  'anyelement',
  'anyarray',
  'anynonarray',
  'anyenum',
  'anyrange',
  'anymultirange',
  'anycompatible',
  'anycompatiblearray',
  'anycompatiblenonarray',
  'anycompatiblerange',
  'anycompatiblemultirange',
]);
export const builtInTypes = new Set([
  ...numeric,
  ...textTypes,
  ...temporal,
  'boolean',
  'bytea',
  'json',
  'jsonb',
  'uuid',
  'xml',
  'bit',
  'bit varying',
  'money',
  'oid',
  'regclass',
  'regtype',
  'record',
  'void',
  'tsvector',
  'tsquery',
  'inet',
  'cidr',
  'macaddr',
  'macaddr8',
  'point',
  'line',
  'lseg',
  'box',
  'path',
  'polygon',
  'circle',
]);
export const word = (token: SqlToken | undefined) =>
  token && token.kind !== 'QuotedIdentifier' ? token.text.toLowerCase() : '';
export function name(token: SqlToken | undefined): string | null {
  if (
    !token ||
    !['Identifier', 'QuotedIdentifier', 'Keyword', 'Type', 'Builtin'].includes(token.kind)
  )
    return null;
  return token.kind === 'QuotedIdentifier'
    ? token.text.slice(1, token.text.endsWith('"') ? -1 : undefined).replaceAll('""', '"')
    : token.text.toLowerCase();
}
export function clean(tokens: SqlToken[]) {
  return tokens.filter((token) => !token.kind.endsWith('Comment') && token.text !== ';');
}
function pieces(text: string, delimiter = ','): string[] {
  const result: string[] = [];
  let start = 0,
    depth = 0,
    quote = '';
  for (let at = 0; at < text.length; at++) {
    const character = text[at];
    if (quote) {
      if (character === quote) {
        if (text[at + 1] === quote) at++;
        else quote = '';
      }
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if ('(['.includes(character)) depth++;
    if (')]'.includes(character)) depth--;
    if (!depth && character === delimiter) {
      result.push(text.slice(start, at).trim());
      start = at + 1;
    }
  }
  result.push(text.slice(start).trim());
  return result;
}
function signatureWords(text: string): string[] {
  return text.match(/(?:"(?:[^"]|"")*"|[^\s"])+/g) ?? [];
}
export function normalizeSqlType(input: string): string | null {
  let value = input
    .trim()
    .replace(/^setof\s+/i, '')
    .replace(/\([^()]*\)/g, '')
    .replace(/\s*\.\s*/g, '.')
    .replace(/\s*\[\s*\]/g, '[]')
    .replace(/\s+/g, ' ');
  if (!value || ['expression', 'unknown', 'CTE column', 'value type'].includes(value)) return null;
  const array = value.endsWith('[]');
  if (array) value = value.replace(/(?:\[\])+$/, '');
  if (!value.includes('"')) value = value.toLowerCase().replace(/^pg_catalog\./, '');
  value = aliases[value] ?? value;
  return value + (array ? '[]' : '');
}
export function typeCompatibility(actual: string, expected: string): number {
  const from = normalizeSqlType(actual),
    to = normalizeSqlType(expected);
  if (!from || !to || polymorphic.has(from) || polymorphic.has(to)) return 0;
  if (from === to) return 3;
  const unqualifiedFrom = from.includes('.') ? from.slice(from.lastIndexOf('.') + 1) : from;
  const unqualifiedTo = to.includes('.') ? to.slice(to.lastIndexOf('.') + 1) : to;
  if (
    unqualifiedFrom === unqualifiedTo &&
    registeredExtensionUnqualifiedTypes().has(unqualifiedFrom)
  )
    return 3;
  if (from.endsWith('[]') || to.endsWith('[]'))
    return from.endsWith('[]') && to.endsWith('[]')
      ? typeCompatibility(from.slice(0, -2), to.slice(0, -2))
      : -1;
  if (numeric.includes(from) && numeric.includes(to))
    return numeric.indexOf(from) <= numeric.indexOf(to) ? 2 : -1;
  if (textTypes.has(from) && textTypes.has(to)) return 2;
  if (
    (from === 'date' && to.startsWith('timestamp')) ||
    (from === 'timestamp without time zone' && to === 'timestamp with time zone')
  )
    return 2;
  return -1;
}
export function commonSqlType(types: string[]): string {
  if (types.some((type) => type === unknown || type === 'CTE column')) return unknown;
  const values = types.map(normalizeSqlType).filter((type): type is string => !!type);
  if (!values.length) return 'text';
  if (values.every((type) => type === values[0])) return values[0];
  if (values.every((type) => type.endsWith('[]'))) {
    const element = commonSqlType(values.map((type) => type.slice(0, -2)));
    return element === unknown ? unknown : `${element}[]`;
  }
  if (values.every((type) => numeric.includes(type)))
    return numeric[Math.max(...values.map((type) => numeric.indexOf(type)))];
  if (values.every((type) => textTypes.has(type))) return 'text';
  if (values.every((type) => type === 'date' || type.startsWith('timestamp')))
    return values.includes('timestamp with time zone')
      ? 'timestamp with time zone'
      : 'timestamp without time zone';
  return unknown;
}
export function parseRoutineArguments(signature: string): RoutineArgument[] {
  if (!signature.trim()) return [];
  return pieces(signature).map((part) => {
    const match = /^(?:(INOUT|IN|OUT|VARIADIC)\s+)?(.*)$/i.exec(part)!;
    const mode = (match[1]?.toLowerCase() ?? 'in') as RoutineArgument['mode'];
    const body = match[2];
    const words = signatureWords(body);
    let defaultAt = words.findIndex((value) => value.toLowerCase() === 'default' || value === '=');
    if (defaultAt < 0) defaultAt = words.length;
    const declaration = words.slice(0, defaultAt);
    const entire = normalizeSqlType(declaration.join(' '));
    const unnamed =
      declaration.length === 1 ||
      (!!entire && (builtInTypes.has(entire.replace(/\[\]$/, '')) || polymorphic.has(entire)));
    const parameter = unnamed ? null : (declaration.shift() ?? null);
    return {
      name: parameter
        ? parameter.startsWith('"')
          ? parameter.slice(1, -1).replaceAll('""', '"')
          : parameter.toLowerCase()
        : null,
      dataType: normalizeSqlType(declaration.join(' ')) ?? unknown,
      mode,
      optional: defaultAt < words.length || mode === 'variadic',
    };
  });
}
export function routinePool(path: string[], index: SchemaIndex): RoutineInfo[] {
  const name = path.at(-1);
  const pathOrder = index.searchPath.includes('pg_catalog')
    ? index.searchPath
    : ['pg_catalog', ...index.searchPath];
  const routines =
    index.routinesByName?.get(name ?? '') ??
    index.metadata?.routines.filter((routine) => routine.name === name) ??
    [];
  const eligible = routines.filter(
    (routine) =>
      routine.kind !== 'procedure' &&
      (path.length === 2 ? routine.schema === path[0] : pathOrder.includes(routine.schema)),
  );
  const signatures = new Map<string, RoutineInfo>();
  for (const routine of eligible) {
    const signature = parseRoutineArguments(routine.arguments)
      .filter((argument) => argument.mode !== 'out')
      .map((argument) => `${argument.mode}:${argument.dataType}`)
      .join(',');
    const prior = signatures.get(signature);
    if (!prior || pathOrder.indexOf(routine.schema) < pathOrder.indexOf(prior.schema))
      signatures.set(signature, routine);
  }
  return [...signatures.values()];
}
export function resolveRoutineArguments(
  routine: RoutineInfo,
  argTypes: string[],
  index: SchemaIndex,
  allowIncomplete = false,
  variadicArray = false,
): RoutineMatch | null {
  const parsed = parseRoutineArguments(routine.arguments);
  const parameters = parsed.filter((argument) => argument.mode !== 'out');
  const variadic = parameters.at(-1)?.mode === 'variadic';
  const minimum = parameters.filter((argument) => !argument.optional).length;
  if (
    (!allowIncomplete && argTypes.length < minimum) ||
    (!variadic && argTypes.length > parameters.length) ||
    (variadicArray && (!variadic || argTypes.length !== parameters.length))
  )
    return null;
  const oldBinding: string[] = [],
    compatibleBinding: string[] = [];
  let score = 0;
  for (const [at, actual] of argTypes.entries()) {
    const parameter = parameters[Math.min(at, parameters.length - 1)];
    if (!parameter || (actual === unknown && !allowIncomplete)) return null;
    let expected = parameter.dataType;
    if (parameter.mode === 'variadic' && !variadicArray)
      expected =
        expected === 'anyarray'
          ? 'anyelement'
          : expected === 'anycompatiblearray'
            ? 'anycompatible'
            : expected.replace(/\[\]$/, '');
    const normalized = normalizeSqlType(actual);
    if (expected === 'any') continue;
    if (polymorphic.has(expected)) {
      if (
        ['anyrange', 'anymultirange', 'anycompatiblerange', 'anycompatiblemultirange'].includes(
          expected,
        )
      )
        return null;
      if (!normalized) continue;
      if (
        expected === 'anyenum' &&
        !index.metadata?.types?.some(
          (type) =>
            type.kind === 'enum' &&
            (normalizeSqlType(`${type.schema}.${type.name}`) === normalized ||
              (type.name === normalized && index.searchPath.includes(type.schema))),
        )
      )
        return null;
      if (
        (['anyarray', 'anycompatiblearray'].includes(expected) && !normalized.endsWith('[]')) ||
        (expected.endsWith('nonarray') && normalized.endsWith('[]'))
      )
        return null;
      const element = ['anyarray', 'anycompatiblearray'].includes(expected)
        ? normalized.slice(0, -2)
        : normalized;
      (expected.startsWith('anycompatible') ? compatibleBinding : oldBinding).push(element);
      score += 1;
    } else {
      const compatibility = typeCompatibility(actual, expected);
      if (compatibility < 0 || (actual === unknown && !allowIncomplete)) return null;
      score +=
        compatibility * 10 + (!normalized && actual !== unknown && textTypes.has(expected) ? 2 : 0);
    }
  }
  if (oldBinding.some((type) => type !== oldBinding[0])) return null;
  const compatible = compatibleBinding.length ? commonSqlType(compatibleBinding) : null;
  if (compatible === unknown) return null;
  const instantiate = (type: string) => {
    if (!polymorphic.has(type)) return type;
    if (
      type === 'any' ||
      ['anyrange', 'anymultirange', 'anycompatiblerange', 'anycompatiblemultirange'].includes(type)
    )
      return unknown;
    const binding = type.startsWith('anycompatible') ? compatible : oldBinding[0];
    if (!binding) return unknown;
    return ['anyarray', 'anycompatiblearray'].includes(type) ? `${binding}[]` : binding;
  };
  const parameterTypes = parameters.map((parameter) => instantiate(parameter.dataType));
  if (
    parameters.some(
      (parameter, at) =>
        (parameter.dataType.endsWith('nonarray') && parameterTypes[at].endsWith('[]')) ||
        (parameter.dataType === 'anyenum' &&
          parameterTypes[at] !== unknown &&
          !index.metadata?.types?.some(
            (type) =>
              type.kind === 'enum' &&
              (normalizeSqlType(`${type.schema}.${type.name}`) === parameterTypes[at] ||
                (type.name === parameterTypes[at] && index.searchPath.includes(type.schema))),
          )),
    )
  )
    return null;
  let returnType = normalizeSqlType(routine.returnType) ?? unknown;
  if (polymorphic.has(returnType)) {
    returnType = instantiate(returnType);
  }
  return { routine, arguments: parsed, parameterTypes, score, returnType };
}
export function matchingRoutineCandidates(
  path: string[],
  argTypes: string[],
  index: SchemaIndex,
  allowIncomplete = false,
  variadicArray = false,
): RoutineMatch[] {
  return routinePool(path, index)
    .flatMap((routine) => {
      const result = resolveRoutineArguments(
        routine,
        argTypes,
        index,
        allowIncomplete,
        variadicArray,
      );
      return result ? [result] : [];
    })
    .sort((a, b) => b.score - a.score);
}
