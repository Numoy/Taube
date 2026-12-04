import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { sql } from '@codemirror/lang-sql';
import { CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import type { EditorView } from '@codemirror/view';
import { buildSqlConfig, sqlCompletionSource } from '../../src/renderer/editor/completion';
import {
  applyCompletionSelection,
  completionFingerprint,
  CompletionLearningStore,
} from '../../src/renderer/editor/completionLearning';
import { resolveSqlSymbols } from '../../src/renderer/editor/sqlNavigation';
import { sqlDocumentAnalysis } from '../../src/renderer/editor/sqlAnalysis';
import { sqlExecutionOptions } from '../../src/renderer/editor/sqlStatements';
import type { CompletionLearningState, SchemaInfo } from '../../src/shared/types';

const schema: SchemaInfo = {
  schemas: ['public'],
  searchPath: ['public'],
  routines: [],
  foreignKeys: [],
  tables: [
    {
      schema: 'public',
      name: 'items',
      kind: 'table',
      columns: [
        { name: 'id', dataType: 'integer', primaryKey: true, nullable: false },
        { name: 'title', dataType: 'text', primaryKey: false, nullable: false },
        { name: 'amount', dataType: 'numeric', primaryKey: false, nullable: false },
      ],
    },
  ],
};
const cases: [string, string, string][] = [
  ['CTE cast', 'WITH q AS (SELECT id::bigint AS value FROM items) SELECT q.| FROM q', 'bigint'],
  [
    'nested CTE',
    'WITH a AS (SELECT amount AS value FROM items), q AS (SELECT value FROM a) SELECT q.| FROM q',
    'numeric',
  ],
  [
    'recursive CTE',
    'WITH RECURSIVE q(value) AS (SELECT 1 UNION ALL SELECT value + 1 FROM q WHERE value < 3) SELECT q.| FROM q',
    'integer',
  ],
  ['derived UNION', 'SELECT q.| FROM (SELECT 1 AS value UNION ALL SELECT 1.5) q', 'numeric'],
  [
    'lateral correlation',
    'SELECT q.| FROM items i CROSS JOIN LATERAL (SELECT i.title AS value) q',
    'text',
  ],
  [
    'scalar subquery',
    'SELECT q.| FROM (SELECT (SELECT max(amount) FROM items) AS value) q',
    'numeric',
  ],
  [
    'window result',
    'SELECT q.| FROM (SELECT row_number() OVER (ORDER BY id) AS value FROM items) q',
    'bigint',
  ],
  ['aggregate array', 'SELECT q.| FROM (SELECT array_agg(id) AS value FROM items) q', 'integer[]'],
  [
    'CASE result',
    "SELECT q.| FROM (SELECT CASE WHEN id > 0 THEN title ELSE 'none' END AS value FROM items) q",
    'text',
  ],
  ['VALUES alias', 'SELECT q.| FROM (VALUES (1::bigint), (2::bigint)) q(value)', 'bigint'],
  [
    'coalesce result',
    'SELECT q.| FROM (SELECT coalesce(amount, 0) AS value FROM items) q',
    'numeric',
  ],
  ['quoted alias', 'SELECT "Q".| FROM (SELECT title AS value FROM items) "Q"', 'text'],
  [
    'quantified array',
    'SELECT q.| FROM (SELECT id = ANY(ARRAY[1, 2]) AS value FROM items) q',
    'boolean',
  ],
  [
    'quantified subquery',
    'SELECT q.| FROM (SELECT id = ANY(SELECT id FROM items) AS value FROM items) q',
    'boolean',
  ],
  [
    'time zone',
    "SELECT q.| FROM (SELECT CURRENT_TIMESTAMP AT TIME ZONE 'UTC' AS value) q",
    'timestamp without time zone',
  ],
  [
    'filtered aggregate',
    'SELECT q.| FROM (SELECT sum(amount) FILTER (WHERE id > 0) AS value FROM items) q',
    'numeric',
  ],
  [
    'CTE union coercion',
    'WITH a AS (SELECT NULL AS value UNION ALL SELECT id::bigint FROM items) SELECT a.| FROM a',
    'bigint',
  ],
  [
    'nested correlated scalar',
    'SELECT q.| FROM (SELECT (SELECT i.amount + max(j.amount) FROM items j WHERE j.id = i.id) AS value FROM items i) q',
    'numeric',
  ],
];

describe('SQL analysis query benchmark', () => {
  for (const [name, marked, dataType] of cases)
    it(name, () => {
      const position = marked.indexOf('|');
      const doc = marked.replace('|', '');
      const state = EditorState.create({
        doc,
        selection: { anchor: position },
        extensions: [sql(buildSqlConfig(schema))],
      });
      const result = sqlCompletionSource(schema)(
        new CompletionContext(state, position, true),
      ) as CompletionResult;
      const column = result.options.find((option) => option.label === 'value');
      expect(column?.detail).toContain(dataType);
      expect(
        result.options.filter((option) => option.type === 'property').map((option) => option.label),
      ).toEqual(['value']);
      expect(sqlDocumentAnalysis(state).diagnostics).toEqual([]);
      expect(sqlExecutionOptions(state).current.sql).toBe(doc);
      const selected = state.update({
        changes: { from: position, insert: 'value' },
        selection: { anchor: position + 2 },
      }).state;
      expect(resolveSqlSymbols(selected, schema).map((symbol) => symbol.dataType)).toContain(
        dataType,
      );
    });
  it('ranks compatible columns first across comparison and assignment contexts', () => {
    const cases: [string, string][] = [
      ['SELECT * FROM items WHERE id = |', 'id'],
      ['UPDATE items SET title = |', 'title'],
      ['INSERT INTO items(id, title, amount) VALUES (1, |, 0)', 'title'],
    ];
    for (const [marked, first] of cases) {
      const position = marked.indexOf('|');
      const state = EditorState.create({
        doc: marked.replace('|', ''),
        selection: { anchor: position },
        extensions: [sql(buildSqlConfig(schema))],
      });
      const result = sqlCompletionSource(
        schema,
        true,
      )(new CompletionContext(state, position, true)) as CompletionResult;
      expect(result.options[0].label).toBe(first);
    }
  });
  it('measures top-three accuracy and cold-document latency on realistic incomplete SQL', () => {
    const richer: SchemaInfo = {
      ...schema,
      routines: [
        { schema: 'public', name: 'lookup', arguments: 'value integer', returnType: 'integer' },
        { schema: 'public', name: 'lookup', arguments: 'value text', returnType: 'text' },
        {
          schema: 'public',
          name: 'choose',
          arguments: 'first anyelement, second anyelement',
          returnType: 'anyelement',
        },
      ],
      tables: [
        {
          ...schema.tables[0],
          columns: [
            ...schema.tables[0].columns,
            ...[
              ['active', 'boolean'],
              ['ids', 'integer[]'],
              ['created_at', 'timestamp without time zone'],
            ].map(([name, dataType]) => ({ name, dataType, primaryKey: false, nullable: true })),
          ],
        },
      ],
    };
    const scenarios: [string, string, string][] = [
      ['incomplete qualified prefix', 'SELECT i.ti| FROM items i', 'title'],
      ['boolean predicate', 'SELECT * FROM items WHERE |', 'active'],
      ['text comparison', 'SELECT * FROM items WHERE title = |', 'title'],
      ['integer comparison', 'SELECT * FROM items WHERE id = |', 'id'],
      ['array comparison', 'SELECT * FROM items WHERE id = ANY(|)', 'ids'],
      ['INSERT value position', 'INSERT INTO items (id, title, amount) VALUES (1, |, 0)', 'title'],
      ['UPDATE assignment', 'UPDATE items SET title = | WHERE id = 1', 'title'],
      ['coalesce type', 'SELECT coalesce(title, |) FROM items', 'title'],
      ['polymorphic argument', 'SELECT choose(amount, |) FROM items', 'amount'],
      [
        'named polymorphic argument',
        'SELECT choose(second => |, first => title) FROM items',
        'title',
      ],
      [
        'correlated alias',
        'SELECT * FROM items i WHERE EXISTS (SELECT 1 FROM items j WHERE j.id = i.|)',
        'id',
      ],
      [
        'CTE propagated type',
        'WITH q AS (SELECT title AS label, id FROM items) SELECT * FROM q WHERE label = |',
        'label',
      ],
      ['derived aggregate', 'SELECT q.| FROM (SELECT sum(amount) AS total FROM items) q', 'total'],
      [
        'lateral output',
        'SELECT q.| FROM items i CROSS JOIN LATERAL (SELECT i.title AS label) q',
        'label',
      ],
      [
        'overloaded result',
        'SELECT q.| FROM (SELECT lookup(title) AS label FROM items) q',
        'label',
      ],
      ['incomplete surrounding SQL', 'SELECT i.ti| FROM items i WHERE (', 'title'],
      [
        'quoted derived alias',
        'SELECT "Rows".la| FROM (SELECT title AS label FROM items) "Rows"',
        'label',
      ],
      ['result alias ordering', 'SELECT amount * 2 AS total FROM items ORDER BY to|', 'total'],
    ];
    const durations: number[] = [];
    let topOne = 0,
      topThree = 0;
    for (const [name, marked, expected] of scenarios) {
      const position = marked.indexOf('|'),
        doc = marked.replace('|', '');
      for (let repeat = 0; repeat < 10; repeat++) {
        const state = EditorState.create({
          doc,
          selection: { anchor: position },
          extensions: [sql(buildSqlConfig(richer))],
        });
        const started = performance.now();
        const result = sqlCompletionSource(richer)(
          new CompletionContext(state, position, true),
        ) as CompletionResult;
        durations.push(performance.now() - started);
        if (repeat === 0) {
          const first = result.options.slice(0, 3).map((option) => option.label);
          if (first[0] === expected) topOne++;
          if (first.includes(expected)) topThree++;
          expect(first, name).toContain(expected);
        }
      }
    }
    durations.sort((a, b) => a - b);
    const p95 = durations[Math.floor(durations.length * 0.95)];
    expect(topThree / scenarios.length).toBe(1);
    expect(topOne / scenarios.length).toBeGreaterThanOrEqual(0.8);
    expect(p95).toBeLessThan(100);
    console.info(
      `Completion benchmark: ${scenarios.length} contexts, top-1 ${topOne}/${scenarios.length}, top-3 ${topThree}/${scenarios.length}, p95 ${p95.toFixed(2)} ms over ${durations.length} cold-document requests.`,
    );
  });
  it('learns accepted suggestions across alias changes while keeping type compatibility ahead of habit', async () => {
    let saved: CompletionLearningState = {
      version: 1,
      revision: 0,
      enabled: true,
      contexts: [],
      seen: [],
    };
    const store = new CompletionLearningStore({
      loadCompletionLearning: async () => ({ ok: true, value: saved }),
      recordCompletionSelection: async (scope, context, candidate, selectionId) => {
        saved = applyCompletionSelection(saved, { scope, context, candidate, selectionId });
        return { ok: true, value: saved };
      },
      configureCompletionLearning: async () => ({ ok: true, value: saved }),
    });
    await store.load();
    const personal = store.scope(completionFingerprint('benchmark source'));
    const complete = (marked: string) => {
      const position = marked.indexOf('|');
      const state = EditorState.create({
        doc: marked.replace('|', ''),
        selection: { anchor: position },
        extensions: [sql(buildSqlConfig(schema))],
      });
      return {
        state,
        position,
        result: sqlCompletionSource(
          schema,
          false,
          personal,
        )(new CompletionContext(state, position, true)) as CompletionResult,
      };
    };
    const before = complete('SELECT i.| FROM items i');
    expect(before.result.options[0].label).toBe('id');
    const amount = before.result.options.find((option) => option.label === 'amount')!;
    const view = { state: before.state, dispatch() {} } as unknown as EditorView;
    if (typeof amount.apply !== 'function')
      throw new Error('Completion must record actual acceptance.');
    amount.apply(view, amount, before.result.from, before.position);
    await store.flush();
    expect(complete('SELECT renamed.| FROM items renamed').result.options[0].label).toBe('amount');
    expect(complete('SELECT i.| FROM items i WHERE id = 1').result.options[0].label).toBe('amount');
    expect(complete('SELECT * FROM items i WHERE i.title = i.|').result.options[0].label).toBe(
      'title',
    );
    expect(saved.contexts).toHaveLength(1);
    expect(JSON.stringify(saved)).not.toMatch(/items|SELECT|amount|renamed/);
  });

  it('analyzes large >100 KB SQL scripts linearly without quadratic slicing', () => {
    const stmt = 'SELECT id, title, amount FROM items WHERE id = 1;\n';
    const doc = stmt.repeat(2600);
    expect(doc.length).toBeGreaterThan(100_000);
    const state = EditorState.create({
      doc,
      extensions: [sql(buildSqlConfig(schema))],
    });
    const started = performance.now();
    const analysis = sqlDocumentAnalysis(state);
    const elapsed = performance.now() - started;
    expect(analysis.statements.length).toBe(2600);
    expect(elapsed).toBeLessThan(500);
  });
});
