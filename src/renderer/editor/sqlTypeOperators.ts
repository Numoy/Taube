import type { SchemaIndex, SqlToken } from './completionScope';
import {
  builtInTypes,
  commonSqlType,
  normalizeSqlType,
  numeric,
  temporal,
  textTypes,
  typeCompatibility,
  unknown,
} from './sqlRoutineTypes';

export function castType(tokens: SqlToken[], index: SchemaIndex): string {
  const text = tokens
    .map((token) => (token.children && token.text.startsWith('(') ? '' : token.text))
    .join(' ');
  const normalized = normalizeSqlType(text);
  if (!normalized) return unknown;
  const element = normalized.replace(/\[\]$/, '');
  if (builtInTypes.has(element)) return normalized;
  const exists =
    index.metadata?.types?.some(
      (type) =>
        normalizeSqlType(`${type.schema}.${type.name}`) === element ||
        (type.name === element &&
          (index.searchPath.includes(type.schema) || type.schema === 'pg_catalog')),
    ) ||
    index.metadata?.tables.some((table) =>
      table.columns.some(
        (column) => normalizeSqlType(column.dataType)?.replace(/\[\]$/, '') === element,
      ),
    );
  return exists ? normalized : unknown;
}

export function booleanType(type: string) {
  return type === 'boolean' || type === 'unknown';
}

export function comparable(first: string, second: string) {
  return (
    first !== unknown &&
    second !== unknown &&
    (typeCompatibility(first, second) >= 0 || typeCompatibility(second, first) >= 0)
  );
}

export function binaryType(operator: string, first: string, second: string): string {
  if (first === unknown || second === unknown) return unknown;
  if (['or', 'and'].includes(operator))
    return booleanType(first) && booleanType(second) ? 'boolean' : unknown;
  if (
    [
      '=',
      '<>',
      '!=',
      '<',
      '>',
      '<=',
      '>=',
      'like',
      'ilike',
      '~',
      '~*',
      '!~',
      '!~*',
      'is distinct from',
      'is not distinct from',
    ].includes(operator)
  ) {
    if (
      ['like', 'ilike', '~', '~*', '!~', '!~*'].includes(operator) &&
      ![first, second].every((type) => type === 'unknown' || textTypes.has(type))
    )
      return unknown;
    return comparable(first, second) ? 'boolean' : unknown;
  }
  if (['->', '->>', '#>', '#>>'].includes(operator))
    return ['json', 'jsonb'].includes(first) &&
      (second === 'unknown' || ['integer', 'text', 'text[]'].includes(second))
      ? operator.endsWith('>>')
        ? 'text'
        : first
      : unknown;
  if (['@>', '<@', '&&'].includes(operator))
    return comparable(first, second) && (first.endsWith('[]') || first === 'jsonb')
      ? 'boolean'
      : unknown;
  if (operator === '||') {
    if (first.endsWith('[]') && second.endsWith('[]')) return commonSqlType([first, second]);
    if (first === 'jsonb' && second === 'jsonb') return 'jsonb';
    return [first, second].some((type) => textTypes.has(type) || type === 'unknown') &&
      ![first, second].some((type) => type.endsWith('[]'))
      ? 'text'
      : unknown;
  }
  const common = commonSqlType([first, second]);
  if (numeric.includes(common))
    return operator === '%' && ['real', 'double precision'].includes(common)
      ? unknown
      : operator === '^' && common !== 'numeric'
        ? 'double precision'
        : common;
  if (operator === '+' || operator === '-') {
    if (first === 'date' && ['smallint', 'integer'].includes(second)) return 'date';
    if (operator === '+' && second === 'date' && ['smallint', 'integer'].includes(first))
      return 'date';
    if (operator === '-' && first === 'date' && second === 'date') return 'integer';
    if (first === 'interval' && second === 'interval') return 'interval';
    if (second === 'interval' && temporal.has(first))
      return first === 'date' ? 'timestamp without time zone' : first;
    if (operator === '-' && first.startsWith('timestamp') && second.startsWith('timestamp'))
      return 'interval';
  }
  if (
    (operator === '*' &&
      ((first === 'interval' && numeric.includes(second)) ||
        (second === 'interval' && numeric.includes(first)))) ||
    (operator === '/' && first === 'interval' && numeric.includes(second))
  )
    return 'interval';
  return unknown;
}

export function fallbackRoutine(path: string[], types: string[]): string {
  if ((path.length > 1 && path[0] !== 'pg_catalog') || types.some((type) => type === unknown))
    return unknown;
  const routine = path.at(-1)!;
  const first = types[0];
  if (routine === 'count') return types.length === 1 ? 'bigint' : unknown;
  if (routine === 'sum' && types.length === 1)
    return ['smallint', 'integer'].includes(first)
      ? 'bigint'
      : first === 'bigint'
        ? 'numeric'
        : numeric.includes(first) || first === 'interval' || first === 'money'
          ? first
          : unknown;
  if (routine === 'avg' && types.length === 1)
    return ['smallint', 'integer', 'bigint', 'numeric'].includes(first)
      ? 'numeric'
      : ['real', 'double precision'].includes(first)
        ? 'double precision'
        : first === 'interval'
          ? 'interval'
          : unknown;
  if (
    ['min', 'max'].includes(routine) &&
    types.length === 1 &&
    (numeric.includes(first) ||
      textTypes.has(first) ||
      temporal.has(first) ||
      ['uuid', 'money', 'inet'].includes(first))
  )
    return first;
  if (
    ['lead', 'lag'].includes(routine) &&
    types.length >= 1 &&
    types.length <= 3 &&
    first &&
    first !== 'unknown' &&
    (types.length < 2 || ['smallint', 'integer', 'unknown'].includes(types[1])) &&
    (types.length < 3 || typeCompatibility(types[2], first) >= 0)
  )
    return first;
  if (
    (['first_value', 'last_value'].includes(routine) &&
      types.length === 1 &&
      first !== 'unknown') ||
    (routine === 'nth_value' &&
      types.length === 2 &&
      first !== 'unknown' &&
      ['smallint', 'integer', 'unknown'].includes(types[1]))
  )
    return first;
  if (
    ['lower', 'upper', 'trim', 'btrim', 'ltrim', 'rtrim'].includes(routine) &&
    types.length >= 1 &&
    types.length <= 2 &&
    types.every((type) => type === 'unknown' || textTypes.has(type))
  )
    return 'text';
  if (
    ['substring', 'substr'].includes(routine) &&
    types.length >= 2 &&
    types.length <= 3 &&
    (textTypes.has(first) || first === 'unknown') &&
    types.slice(1).every((type) => ['smallint', 'integer', 'unknown'].includes(type))
  )
    return 'text';
  if (['concat', 'concat_ws', 'format'].includes(routine) && types.length) return 'text';
  if (
    routine === 'string_agg' &&
    types.length === 2 &&
    types.every((type) => textTypes.has(type) || type === 'unknown')
  )
    return 'text';
  if (
    ['length', 'char_length', 'character_length', 'octet_length'].includes(routine) &&
    types.length === 1 &&
    (textTypes.has(first) || first === 'bytea' || first === 'unknown')
  )
    return 'integer';
  if (
    (routine === 'array_length' &&
      first?.endsWith('[]') &&
      types.length === 2 &&
      ['smallint', 'integer', 'unknown'].includes(types[1])) ||
    (routine === 'cardinality' && first?.endsWith('[]') && types.length === 1) ||
    (routine === 'ntile' &&
      types.length === 1 &&
      ['smallint', 'integer', 'unknown'].includes(first))
  )
    return 'integer';
  if (routine === 'abs' && types.length === 1 && numeric.includes(first)) return first;
  if (['round', 'ceil', 'ceiling', 'floor', 'trunc'].includes(routine) && numeric.includes(first)) {
    if (types.length === 1)
      return ['real', 'double precision'].includes(first) ||
        (routine === 'round' && ['smallint', 'integer', 'bigint'].includes(first))
        ? 'double precision'
        : first === 'numeric'
          ? 'numeric'
          : unknown;
    if (
      ['round', 'trunc'].includes(routine) &&
      types.length === 2 &&
      !['real', 'double precision'].includes(first) &&
      ['smallint', 'integer', 'unknown'].includes(types[1])
    )
      return 'numeric';
  }
  if (['row_number', 'rank', 'dense_rank'].includes(routine) && !types.length) return 'bigint';
  if (['percent_rank', 'cume_dist'].includes(routine) && !types.length) return 'double precision';
  if (
    ['bool_and', 'bool_or', 'every'].includes(routine) &&
    types.length === 1 &&
    booleanType(first)
  )
    return 'boolean';
  if (routine === 'array_agg' && types.length === 1 && first !== 'unknown')
    return first.endsWith('[]') ? first : `${first}[]`;
  if (['json_agg', 'json_object_agg', 'json_build_object', 'json_build_array'].includes(routine))
    return 'json';
  if (
    ['jsonb_agg', 'jsonb_object_agg', 'jsonb_build_object', 'jsonb_build_array'].includes(routine)
  )
    return 'jsonb';
  if (routine === 'unnest' && first?.endsWith('[]')) return first.slice(0, -2);
  if (routine === 'generate_series' && types.length >= 2 && types.length <= 3) {
    const common = commonSqlType(types.slice(0, 2));
    return ['integer', 'bigint', 'numeric'].includes(common) &&
      (types.length === 2 || typeCompatibility(types[2], common) >= 0)
      ? common
      : common.startsWith('timestamp') && types.length === 3 && types[2] === 'interval'
        ? common
        : unknown;
  }
  if (
    ['now', 'transaction_timestamp', 'statement_timestamp', 'clock_timestamp'].includes(routine) &&
    !types.length
  )
    return 'timestamp with time zone';
  return unknown;
}
