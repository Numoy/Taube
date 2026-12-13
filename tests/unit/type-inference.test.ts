import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { PostgreSQL, sql } from '@codemirror/lang-sql';
import type { SchemaInfo } from '../../src/shared/types';
import { analyzeSqlScopes, indexSchema, scopeAt } from '../../src/renderer/editor/completionScope';
import { completionExpectedTypes } from '../../src/renderer/editor/completionContext';
import {
  commonSqlType,
  inferExpressionType,
  matchingRoutineCandidates,
  normalizeSqlType,
  parseRoutineArguments,
  typeCompatibility,
} from '../../src/renderer/editor/sqlTypeInference';
const column = (name: string, dataType: string) => ({
  name,
  dataType,
  nullable: true,
  primaryKey: false,
});
const metadata: SchemaInfo = {
  schemas: ['public'],
  searchPath: ['public'],
  tables: [
    {
      schema: 'public',
      name: 'orders',
      kind: 'table',
      columns: [
        column('id', 'integer'),
        column('amount', 'numeric'),
        column('label', 'text'),
        column('active', 'boolean'),
        column('ids', 'integer[]'),
        column('doc', 'jsonb'),
        column('created', 'timestamp without time zone'),
      ],
    },
    {
      schema: 'public',
      name: 'customers',
      kind: 'table',
      columns: [column('id', 'bigint'), column('label', 'text')],
    },
  ],
  types: [{ schema: 'public', name: 'mood', kind: 'enum', values: ['happy', 'sad'] }],
  routines: [
    { schema: 'public', name: 'overloaded', arguments: 'value integer', returnType: 'integer' },
    { schema: 'public', name: 'overloaded', arguments: 'value text', returnType: 'text' },
    { schema: 'public', name: 'ambiguous', arguments: 'value numeric', returnType: 'numeric' },
    { schema: 'public', name: 'ambiguous', arguments: 'value bigint', returnType: 'bigint' },
    {
      schema: 'public',
      name: 'named',
      arguments: "first integer, second text DEFAULT 'x,y'",
      returnType: 'boolean',
    },
    {
      schema: 'public',
      name: 'range_element',
      arguments: 'value anyrange',
      returnType: 'anyelement',
    },
    { schema: 'public', name: 'enum_identity', arguments: 'value anyenum', returnType: 'anyenum' },
    { schema: 'public', name: 'identity', arguments: 'value anyelement', returnType: 'anyelement' },
    {
      schema: 'public',
      name: 'array_element',
      arguments: 'value anyarray',
      returnType: 'anyelement',
    },
    {
      schema: 'public',
      name: 'identitypair',
      arguments: 'first anyelement, second anyelement',
      returnType: 'anyelement',
    },
    {
      schema: 'public',
      name: 'identitythree',
      arguments: 'first anyelement, second anyelement, third anyelement',
      returnType: 'anyelement',
    },
    {
      schema: 'public',
      name: 'enumconstraint',
      arguments: 'first anyelement, second anyenum',
      returnType: 'anyelement',
    },
    {
      schema: 'public',
      name: 'polychoice',
      arguments: 'first anyelement, second anyelement',
      returnType: 'anyelement',
    },
    {
      schema: 'public',
      name: 'polychoice',
      arguments: 'first anyarray, second anyelement',
      returnType: 'anyelement',
    },
    {
      schema: 'public',
      name: 'compatiblethree',
      arguments: 'first anycompatible, second anycompatible, third anycompatible',
      returnType: 'anycompatible',
    },
    {
      schema: 'public',
      name: 'concretepair',
      arguments: 'first integer, second anyelement',
      returnType: 'anyelement',
    },
    {
      schema: 'public',
      name: 'nonarraypair',
      arguments: 'first anyelement, second anynonarray',
      returnType: 'anyelement',
    },
    {
      schema: 'public',
      name: 'enumpair',
      arguments: 'first anyenum, second anyenum',
      returnType: 'anyenum',
    },
    {
      schema: 'public',
      name: 'modepair',
      arguments: 'INOUT first anyelement, OUT ignored text, IN second anyelement',
      returnType: 'record',
    },
    {
      schema: 'public',
      name: 'polymorphic_variadic',
      arguments: 'first anyelement, VARIADIC rest anyarray',
      returnType: 'anyelement',
    },
    {
      schema: 'public',
      name: 'compatible',
      arguments: 'first anycompatible, second anycompatible',
      returnType: 'anycompatible',
    },
    {
      schema: 'public',
      name: 'ambiguous_pair',
      arguments: 'input integer, OUT id integer, OUT label text',
      returnType: 'record',
    },
    {
      schema: 'public',
      name: 'ambiguous_pair',
      arguments: 'input numeric, OUT id bigint, OUT active boolean',
      returnType: 'record',
    },
    {
      schema: 'public',
      name: 'pair',
      arguments: 'input integer, OUT id integer, OUT label text',
      returnType: 'record',
    },
    { schema: 'public', name: 'order_rows', arguments: '', returnType: 'SETOF public.orders' },
    {
      schema: 'public',
      name: 'variadic_sum',
      arguments: 'VARIADIC values integer[]',
      returnType: 'bigint',
    },
    {
      schema: 'pg_catalog',
      name: 'array_append',
      arguments: 'anycompatiblearray, anycompatible',
      returnType: 'anycompatiblearray',
    },
    {
      schema: 'pg_catalog',
      name: 'array_prepend',
      arguments: 'anycompatible, anycompatiblearray',
      returnType: 'anycompatiblearray',
    },
    {
      schema: 'pg_catalog',
      name: 'array_agg',
      arguments: 'anynonarray',
      returnType: 'anyarray',
      kind: 'aggregate',
    },
    {
      schema: 'pg_catalog',
      name: 'sum',
      arguments: 'integer',
      returnType: 'bigint',
      kind: 'aggregate',
    },
    {
      schema: 'pg_catalog',
      name: 'sum',
      arguments: 'numeric',
      returnType: 'numeric',
      kind: 'aggregate',
    },
    {
      schema: 'pg_catalog',
      name: 'max',
      arguments: 'numeric',
      returnType: 'numeric',
      kind: 'aggregate',
    },
    {
      schema: 'pg_catalog',
      name: 'row_number',
      arguments: '',
      returnType: 'bigint',
      kind: 'window',
    },
  ],
};
function analyze(query: string, position = query.length) {
  const state = EditorState.create({ doc: query, extensions: [sql({ dialect: PostgreSQL })] });
  const index = indexSchema(metadata);
  return { index, model: analyzeSqlScopes(state, position, index) };
}
function expected(marked: string) {
  const position = marked.indexOf('|'),
    query = marked.replace('|', '');
  const { model, index } = analyze(query, position);
  return completionExpectedTypes(scopeAt(model, position), position, index);
}
function outputs(query: string) {
  const { model } = analyze(query);
  return scopeAt(model, query.length)?.outputs ?? [];
}
function types(query: string) {
  return outputs(query).map((column) => column.dataType);
}
function expression(value: string) {
  const query = `SELECT ${value} AS result FROM orders o;`;
  return outputs(query).find((column) => column.name === 'result')?.dataType;
}

describe('PostgreSQL expression and query type inference', () => {
  it('normalizes server aliases, modifiers and array forms without merging unrelated types', () => {
    expect(normalizeSqlType('pg_catalog.int4')).toBe('integer');
    expect(normalizeSqlType('numeric(12, 2)')).toBe('numeric');
    expect(normalizeSqlType('varchar(30)[]')).toBe('character varying[]');
    expect(normalizeSqlType('int4[][]')).toBe('integer[]');
    expect(normalizeSqlType('expression')).toBeNull();
    expect(typeCompatibility('integer', 'numeric')).toBe(2);
    expect(typeCompatibility('numeric', 'integer')).toBe(-1);
    expect(typeCompatibility('text', 'integer')).toBe(-1);
    expect(commonSqlType(['unknown', 'integer', 'numeric'])).toBe('numeric');
    expect(commonSqlType(['text', 'integer'])).toBe('expression');
  });
  it('infers integer boundaries, decimals, strings, booleans and explicit casts', () => {
    expect(
      types(
        "SELECT 1 AS i, 2147483648 AS b, 999999999999999999999 AS n, 1.5 AS d, 'hello' AS t, true AS flag",
      ),
    ).toEqual(['integer', 'bigint', 'numeric', 'numeric', 'text', 'boolean']);
    expect(expression('o.id::text')).toBe('text');
    expect(expression('cast(o.amount as double precision)')).toBe('double precision');
    expect(expression('o.id::numeric(12,2)')).toBe('numeric');
    expect(
      outputs('SELECT id::double precision, created::timestamp with time zone FROM orders'),
    ).toEqual([
      { name: 'id', dataType: 'double precision' },
      { name: 'created', dataType: 'timestamp with time zone' },
    ]);
    expect(expression('missing::text')).toBe('expression');
    expect(expression('o.id::missing_type')).toBe('expression');
  });
  it('propagates arithmetic, predicates and CASE/COALESCE common types conservatively', () => {
    expect(expression('o.amount * 2 + o.id')).toBe('numeric');
    expect(expression('o.id > 0')).toBe('boolean');
    expect(expression('o.id ^ 2')).toBe('double precision');
    expect(expression('1::real ^ 2::real')).toBe('double precision');
    expect(expression('1::real % 2::real')).toBe('expression');
    expect(expression('nullif(o.id, 2::bigint)')).toBe('integer');
    expect(expression('nullif(o.id, 2::numeric)')).toBe('numeric');
    expect(expression('o.active AND o.id BETWEEN 1 AND 4')).toBe('boolean');
    expect(expression('o.id IN (1, 2, 3)')).toBe('boolean');
    expect(expression('o.id IS DISTINCT FROM 1')).toBe('boolean');
    expect(expression("CASE WHEN o.active THEN 'high' ELSE 'low' END")).toBe('text');
    expect(expression('CASE WHEN o.active THEN o.amount ELSE 0 END + 1')).toBe('numeric');
    expect(expression('coalesce(NULL, o.amount, 0)')).toBe('numeric');
    expect(expression("coalesce(o.id, 'text'::text)")).toBe('expression');
    expect(expression("CASE WHEN o.id THEN 'invalid' ELSE 'other' END")).toBe('expression');
    expect(expression('o.id + o.label')).toBe('expression');
  });
  it.each([
    ['o.created::date + o.id', 'date'],
    ['o.id + o.created::date', 'date'],
    ['o.created::date - o.created::date', 'integer'],
    ["o.created + '2 days'::interval", 'timestamp without time zone'],
    ['o.created - o.created', 'interval'],
    ["'2 days'::interval / 2", 'interval'],
    ['o.ids || ARRAY[2, 3]', 'integer[]'],
    ['o.doc || o.doc', 'jsonb'],
    ['o.ids && ARRAY[1, 2]', 'boolean'],
    ["o.label ILIKE 'bird%'", 'boolean'],
    ["o.id ILIKE 'bird%'", 'expression'],
  ])('infers the PostgreSQL result type of %s', (sql, expected) => {
    expect(expression(sql)).toBe(expected);
  });
  it('resolves function overloads, unknown literals, defaults, named args and polymorphic bindings', () => {
    expect(expression('overloaded(o.id)')).toBe('integer');
    expect(expression("overloaded('literal')")).toBe('text');
    expect(expression('ambiguous(o.id)')).toBe('expression');
    expect(expression('named(second => o.label, first => o.id)')).toBe('boolean');
    expect(expression('named(o.id)')).toBe('boolean');
    expect(expression('identity(o.amount)')).toBe('numeric');
    expect(expression('array_element(o.ids)')).toBe('integer');
    expect(expression('compatible(o.id, o.amount)')).toBe('numeric');
    expect(expression('variadic_sum(1, 2, 3)')).toBe('bigint');
    expect(expression('overloaded(o.active)')).toBe('expression');
    expect(expression('range_element(o.id)')).toBe('expression');
    expect(expression('enum_identity(o.id)')).toBe('expression');
    expect(expression("enum_identity('happy'::mood)")).toBe('mood');
  });
  it('parses real signature modes, quoted names, defaults and variadic inputs', () => {
    expect(
      parseRoutineArguments('IN "input key" integer, OUT label text, VARIADIC extras text[]'),
    ).toEqual([
      { name: 'input key', dataType: 'integer', mode: 'in', optional: false },
      { name: 'label', dataType: 'text', mode: 'out', optional: false },
      { name: 'extras', dataType: 'text[]', mode: 'variadic', optional: true },
    ]);
    expect(
      parseRoutineArguments("value numeric(12,2) DEFAULT round(1.2, 1), other text DEFAULT 'a,b'"),
    ).toHaveLength(2);
    const index = indexSchema(metadata);
    expect(matchingRoutineCandidates(['named'], ['expression'], index, true)).toHaveLength(1);
    expect(matchingRoutineCandidates(['named'], ['expression'], index)).toHaveLength(0);
    expect(matchingRoutineCandidates(['named'], ['integer'], index)).toHaveLength(1);
  });
  it('infers aggregates/windows/filter while rejecting invalid routine decorators and known incompatible fallback args', () => {
    expect(expression('sum(o.id)')).toBe('bigint');
    expect(expression('array_agg(o.id)')).toBe('integer[]');
    expect(expression('max(o.amount) FILTER (WHERE o.active) OVER ()')).toBe('numeric');
    expect(expression('row_number() OVER (ORDER BY o.id)')).toBe('bigint');
    expect(expression('row_number()')).toBe('expression');
    expect(expression('lower(o.label) OVER ()')).toBe('expression');
    expect(expression('lower(o.id)')).toBe('expression');
    expect(expression('length(o.id)')).toBe('expression');
    expect(expression('round(1)')).toBe('double precision');
    const catalog: SchemaInfo = {
      ...metadata,
      routines: [
        ...metadata.routines,
        {
          schema: 'pg_catalog',
          name: 'round',
          arguments: 'double precision',
          returnType: 'double precision',
        },
        { schema: 'pg_catalog', name: 'round', arguments: 'numeric', returnType: 'numeric' },
      ],
    };
    const query = 'SELECT round(1) AS value, round(1.5) AS decimal FROM orders';
    const state = EditorState.create({ doc: query, extensions: [sql({ dialect: PostgreSQL })] });
    expect(
      analyzeSqlScopes(state, query.length, indexSchema(catalog)).scopes[0].outputs.map(
        (column) => column.dataType,
      ),
    ).toEqual(['double precision', 'numeric']);
    expect(expression('min(1, 2)')).toBe('expression');
    expect(expression('min(true)')).toBe('expression');
    expect(expression("generate_series('x'::text, 'y'::text)")).toBe('expression');
  });
  it('preserves each chained CTE/derived output type and scalar-subquery type without naming operands', () => {
    expect(
      types(
        'WITH a AS (SELECT id, amount * 2 AS total, id::text AS key FROM orders), b AS (SELECT total + 1 AS adjusted FROM a) SELECT b.adjusted AS result FROM b',
      ),
    ).toEqual(['numeric']);
    expect(expression('(SELECT max(x.amount) FROM orders x)')).toBe('numeric');
    expect(expression('(SELECT 1)')).toBe('integer');
    expect(expression('(SELECT 1, 2)')).toBe('expression');
    expect(outputs('SELECT d.id FROM (SELECT id::text FROM orders) d')).toEqual([
      { name: 'id', dataType: 'text' },
    ]);
    expect(outputs('SELECT * FROM (SELECT amount * 2 FROM orders) d')).toEqual([]);
    expect(outputs('SELECT abs(id) + 1 FROM orders')).toEqual([]);
    expect(outputs('SELECT id * FROM orders')).toEqual([]);
  });
  it('merges UNION/VALUES output positions and seeds recursive CTE references from the anchor', () => {
    expect(
      types('WITH x AS (SELECT NULL AS value UNION ALL SELECT 1) SELECT value FROM x'),
    ).toEqual(['integer']);
    expect(types('WITH x AS (SELECT 1 AS value UNION ALL SELECT 2.5) SELECT value FROM x')).toEqual(
      ['numeric'],
    );
    expect(
      types("WITH x AS (SELECT 1 AS value UNION ALL SELECT 'bad'::text) SELECT value FROM x"),
    ).toEqual(['expression']);
    expect(
      types(
        'WITH RECURSIVE n(value) AS (SELECT 1 UNION ALL SELECT value + 1 FROM n WHERE value < 4) SELECT value FROM n',
      ),
    ).toEqual(['integer']);
    expect(types('SELECT v.x FROM (VALUES (1),(2.5)) v(x)')).toEqual(['numeric']);
  });
  it('infers array constructors/subscripts, JSON operators and temporal arithmetic', () => {
    expect(expression('ARRAY[1, 2, 3]')).toBe('integer[]');
    expect(expression('o.ids[1]')).toBe('integer');
    expect(expression('o.ids[1:2]')).toBe('integer[]');
    expect(expression("o.doc ->> 'name'")).toBe('text');
    expect(expression("o.created + interval '1 day'")).toBe('timestamp without time zone');
    expect(expression("date '2026-01-01' - date '2025-01-01'")).toBe('integer');
  });
  it('infers quantified array/subquery comparisons while rejecting incompatible or nonscalar operands', () => {
    expect(expression('o.id = ANY(o.ids)')).toBe('boolean');
    expect(expression('o.id > ALL(ARRAY[1, 2])')).toBe('boolean');
    expect(expression('o.id <> SOME(SELECT id FROM customers)')).toBe('boolean');
    expect(expression('o.label = ANY(o.ids)')).toBe('expression');
    expect(expression('o.id = ANY(o.id)')).toBe('expression');
    expect(expression('o.id = ANY(SELECT id, label FROM customers)')).toBe('expression');
    expect(expression("o.label LIKE ANY(ARRAY['a%', 'b%'])")).toBe('boolean');
  });
  it('propagates time-zone conversion types through nested and chained expressions', () => {
    expect(expression("o.created AT TIME ZONE 'UTC'")).toBe('timestamp with time zone');
    expect(expression("(o.created AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Berlin'")).toBe(
      'timestamp without time zone',
    );
    expect(expression("CURRENT_TIMESTAMP AT TIME ZONE 'UTC'")).toBe('timestamp without time zone');
    expect(expression('o.created AT LOCAL')).toBe('timestamp with time zone');
    expect(expression('o.created AT TIME ZONE 12')).toBe('expression');
    expect(expression("o.id AT TIME ZONE 'UTC'")).toBe('expression');
  });
  it('resolves nearest lexical columns and keeps ambiguous/invalid/malformed expressions unknown without crashing', () => {
    expect(types('SELECT (SELECT id FROM customers c) AS inner_id FROM orders o')).toEqual([
      'bigint',
    ]);
    expect(types('SELECT id FROM customers c JOIN orders o ON c.id = o.id')).toEqual([
      'expression',
    ]);
    expect(types('SELECT (SELECT o.id FROM customers c) AS outer_id FROM orders o')).toEqual([
      'integer',
    ]);
    expect(expression('CASE WHEN o.active ELSE 1 END')).toBe('expression');
    expect(expression('named(second =>)')).toBe('expression');
    expect(expression('coalesce(o.id, missing)')).toBe('expression');
    const query = 'SELECT o.id FROM orders o';
    const { index, model } = analyze(query);
    const scope = scopeAt(model, query.length)!;
    expect(inferExpressionType([], scope, index)).toBe('expression');
  });
  it('exposes scalar/OUT/composite table-function outputs, aliases and ordinality', () => {
    expect(types('SELECT p.id, p.label FROM pair(1) p')).toEqual(['integer', 'text']);
    expect(types('SELECT p.id, p.label FROM ambiguous_pair(NULL) p')).toEqual([
      'expression',
      'expression',
    ]);
    expect(types('SELECT x.x FROM identity(1) AS x')).toEqual(['integer']);
    expect(types('SELECT x.x FROM identity((SELECT 1)) AS x')).toEqual(['integer']);
    expect(types('SELECT x.x FROM orders o, identity((SELECT o.amount)) AS x')).toEqual([
      'numeric',
    ]);
    expect(types('SELECT x.x FROM identity((SELECT o.amount)) AS x, orders o')).toEqual([
      'expression',
    ]);
    expect(types('SELECT r.amount FROM order_rows() r')).toEqual(['numeric']);
    expect(
      types('SELECT x.value, x.ordinality FROM unnest(ARRAY[1,2]) WITH ORDINALITY x(value)'),
    ).toEqual(['integer', 'bigint']);
  });
  it('instantiates polymorphic scalar and array parameter expectations from sibling arguments', () => {
    expect(expected('SELECT identitypair(o.id, |) FROM orders o')).toEqual(['integer']);
    expect(expected('SELECT identitypair(|, o.amount) FROM orders o')).toEqual(['numeric']);
    expect(expected('SELECT identitypair(o.id, o.la|bel) FROM orders o')).toEqual(['integer']);
    expect(expected('SELECT array_append(o.ids, |) FROM orders o')).toEqual(['integer']);
    expect(expected('SELECT array_prepend(o.id, |) FROM orders o')).toEqual(['integer[]']);
    expect(expected('SELECT array_prepend(|, o.ids) FROM orders o')).toEqual(['integer']);
    expect(expected('SELECT compatible(o.id, |) FROM orders o')).toEqual(['integer']);
  });
  it('keeps unbound, incompatible and constrained polymorphic expectations unknown', () => {
    expect(expected('SELECT identitypair(NULL, |) FROM orders o')).toEqual([]);
    expect(expected('SELECT identitypair(missing, |) FROM orders o')).toEqual([]);
    expect(expected('SELECT concretepair(o.id, |) FROM orders o')).toEqual([]);
    expect(expected('SELECT identitythree(o.id, |, o.label) FROM orders o')).toEqual([]);
    expect(expected('SELECT nonarraypair(o.ids, |) FROM orders o')).toEqual([]);
    expect(expected('SELECT enumpair(o.id, |) FROM orders o')).toEqual([]);
    expect(expected('SELECT enumconstraint(o.id, |) FROM orders o')).toEqual([]);
    expect(expected('SELECT polychoice(o.ids, |) FROM orders o')).toEqual([]);
    expect(expected('SELECT compatiblethree(o.id, |, o.label) FROM orders o')).toEqual([]);
    expect(expected("SELECT enumpair('happy'::mood, |) FROM orders o")).toEqual(['mood']);
    expect(expected('SELECT array_append(o.id, |) FROM orders o')).toEqual([]);
    expect(expected('SELECT range_element(|) FROM orders o')).toEqual([]);
  });
  it('maps named and INOUT parameters before instantiating types while preserving declared signatures', () => {
    expect(expected('SELECT identitypair(second => |, first => o.id) FROM orders o')).toEqual([
      'integer',
    ]);
    expect(expected('SELECT identitypair(second => o.amount, first => |) FROM orders o')).toEqual([
      'numeric',
    ]);
    expect(expected('SELECT modepair(o.id, |) FROM orders o')).toEqual(['integer']);
    expect(expected('SELECT identitypair(first => o.id, |) FROM orders o')).toEqual([]);
    expect(expected('SELECT identitypair(first => o.id, first => |) FROM orders o')).toEqual([]);
    const match = matchingRoutineCandidates(
      ['identitypair'],
      ['integer', 'expression'],
      indexSchema(metadata),
      true,
    )[0];
    expect(match.parameterTypes).toEqual(['integer', 'integer']);
    expect(match.arguments.map((argument) => argument.dataType)).toEqual([
      'anyelement',
      'anyelement',
    ]);
    expect(match.routine.arguments).toBe('first anyelement, second anyelement');
  });
  it('supports explicit VARIADIC array calls and distinguishes array from expanded element expectations', () => {
    expect(expression('variadic_sum(VARIADIC ARRAY[1, 2, 3])')).toBe('bigint');
    expect(expression('polymorphic_variadic(1, 2, 3)')).toBe('integer');
    expect(expression('polymorphic_variadic(1, VARIADIC ARRAY[2, 3])')).toBe('integer');
    expect(expression('polymorphic_variadic(1, VARIADIC ARRAY[2::text])')).toBe('expression');
    expect(expression('variadic_sum(VARIADIC 1)')).toBe('expression');
    expect(expression('variadic_sum(VARIADIC ARRAY[1], 2)')).toBe('expression');
    expect(expected('SELECT polymorphic_variadic(o.id, |) FROM orders o')).toEqual(['integer']);
    expect(expected('SELECT polymorphic_variadic(o.id, VARIADIC |) FROM orders o')).toEqual([
      'integer[]',
    ]);
    expect(expected('SELECT variadic_sum(VARIADIC |) FROM orders o')).toEqual(['integer[]']);
    expect(expected('SELECT variadic_sum(1, |) FROM orders o')).toEqual(['integer']);
  });
  it('matches schema-qualified PostGIS geometry/geography types across routine arguments', () => {
    expect(typeCompatibility('public.geometry(Point,4326)', 'geometry')).toBe(3);
    expect(typeCompatibility('extensions.geography(Polygon,4326)', 'public.geography')).toBe(3);
    expect(typeCompatibility('public.geometry', 'text')).toBe(-1);
  });
});
