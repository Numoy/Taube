import { describe, expect, it } from 'vitest';
import {
  bindSqlParameters,
  parameterSql,
  sqlParameters,
} from '../../src/renderer/editor/sqlParameters';

const names = (sql: string) => sqlParameters(sql).map((parameter) => parameter.name);

describe('sqlParameters', () => {
  it('finds named parameters and ignores casts, assignments, slices and positional markers', () => {
    expect(names('SELECT * FROM t WHERE id = :id AND name=:name OR x IN (:ids) LIMIT :n')).toEqual([
      'id',
      'name',
      'ids',
      'n',
    ]);
    expect(
      names('SELECT a::text, b :: int, arr[1:n], arr[i:j], $1, f(x := 1), now()::date'),
    ).toEqual([]);
    expect(names('SELECT :a, :a, :b')).toEqual(['a', 'a', 'b']);
  });

  it('binds array constructor elements and leaves omitted slice bounds alone', () => {
    const sql = 'SELECT ARRAY[:n, :m], arr[:upper]';
    expect(
      bindSqlParameters(sql, { n: { mode: 'sql', text: '7' }, m: { mode: 'sql', text: '8' } }),
    ).toBe('SELECT ARRAY[7, 8], arr[:upper]');
    expect(
      names('SELECT aRrAy /* nested */ [[:a], [ :b ]], ARRAY[items[ :upper ]], $1, :last'),
    ).toEqual(['a', 'b', 'last']);
  });

  it('skips strings, quoted identifiers, comments and dollar-quoted bodies', () => {
    expect(names("SELECT ':no', 'it''s :no', E'a\\' :no', \":no\", :yes")).toEqual(['yes']);
    expect(names('-- :no\nSELECT /* :no /* nested :no */ :no */ :yes')).toEqual(['yes']);
    expect(names('DO $$ BEGIN PERFORM :no; END $$; SELECT $fn$ :no $fn$, :yes')).toEqual(['yes']);
    expect(names('SELECT $π$ :no $π$, :yes, arr[:upper], "unterminated :skip')).toEqual(['yes']);
    expect(names("SELECT 'unterminated :maybe")).toEqual(['maybe']);
  });

  it('binds from the end so offsets stay valid, preserves missing keys, and literals cannot break out', () => {
    const bindings = {
      id: { mode: 'sql' as const, text: '42' },
      name: { mode: 'value' as const, text: "O'Brien" },
      gone: { mode: 'null' as const, text: 'ignored' },
    };
    expect(
      bindSqlParameters(
        "SELECT ':id' WHERE id = :id AND name = :name AND x IS :gone AND id2 = :id",
        bindings,
      ),
    ).toBe("SELECT ':id' WHERE id = 42 AND name = 'O''Brien' AND x IS NULL AND id2 = 42");
    expect(bindSqlParameters('SELECT :id, :missing', bindings)).toBe('SELECT 42, :missing');
    expect(parameterSql({ mode: 'value', text: "a\\' OR 1=1 --" })).toBe(" E'a\\\\'' OR 1=1 --'");
    expect(parameterSql({ mode: 'value', text: '' })).toBe("''");
  });
});
