import { describe, expect, it } from 'vitest';
import { planSql } from '../../src/renderer/editor/planExecution';

describe('explicit query plan execution', () => {
  it('estimates by default and executes only the explicitly requested ANALYZE mode', () => {
    const query = 'WITH x AS (SELECT 1) SELECT * FROM x;';
    expect(planSql(query)).toBe(`EXPLAIN (FORMAT JSON) ${query}`);
    expect(planSql(query, true)).toBe(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${query}`);
    expect(planSql("SELECT ';'; -- trailing comment")).toContain("FORMAT JSON) SELECT ';';");
  });
  it('refuses scripts, existing EXPLAIN, and unsupported control statements', () => {
    for (const sql of [
      'SELECT 1; DELETE FROM customers;',
      'EXPLAIN ANALYZE SELECT 1;',
      'COMMIT;',
      "DO $$BEGIN RAISE NOTICE 'x'; END$$;",
      '',
      '-- comment only',
    ])
      expect(() => planSql(sql, true)).toThrow();
  });
});
