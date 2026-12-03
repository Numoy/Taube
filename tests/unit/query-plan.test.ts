import { describe, expect, it } from 'vitest';
import {
  compareQueryPlans,
  flattenQueryPlan,
  parseQueryPlan,
  queryPlanWarnings,
} from '../../src/renderer/editor/queryPlan';

const estimate = [
  {
    Plan: {
      'Node Type': 'Limit',
      'Startup Cost': 0,
      'Total Cost': 42,
      'Plan Rows': 10,
      Plans: [
        {
          'Node Type': 'Seq Scan',
          Schema: 'public',
          'Relation Name': 'orders',
          'Startup Cost': 0,
          'Total Cost': 420,
          'Plan Rows': 1000,
          Filter: '(total > 100)',
        },
      ],
    },
    'Planning Time': 0.3,
  },
];
const measured = [
  {
    Plan: {
      'Node Type': 'Sort',
      'Startup Cost': 20,
      'Total Cost': 42,
      'Plan Rows': 10,
      'Actual Rows': 1000,
      'Actual Total Time': 3,
      'Actual Loops': 2,
      'Sort Space Type': 'Disk',
      'Shared Hit Blocks': 20,
    },
    'Planning Time': 0.5,
    'Execution Time': 6.2,
  },
];

describe('PostgreSQL query plan model', () => {
  it('recognizes a JSON cell and an EXPLAIN statement without mistaking ordinary results for plans', () => {
    const statement = {
      columns: [{ name: 'QUERY PLAN', dataTypeId: 114 }],
      rows: [[JSON.stringify(estimate)]],
    };
    const parsed = parseQueryPlan({ statements: [statement] });
    expect(parsed?.roots[0].children[0]).toMatchObject({
      id: '0.0',
      type: 'Seq Scan',
      relation: 'public.orders',
      estimatedRows: 1000,
      actualRows: null,
    });
    expect(parsed?.measured).toBe(false);
    expect(flattenQueryPlan(parsed!.roots)).toHaveLength(2);
    expect(parseQueryPlan({ ...statement, columns: [{ name: 'payload' }] })).toBeNull();
    expect(parseQueryPlan({ statements: [statement, statement] })).toBeNull();
    expect(parseQueryPlan('Seq Scan on orders (cost=0..1)')).toBeNull();
  });
  it('preserves measured per-loop values and includes buffers in node details', () => {
    const parsed = parseQueryPlan(measured)!;
    expect(parsed).toMatchObject({ measured: true, planningTime: 0.5, executionTime: 6.2 });
    expect(parsed.roots[0]).toMatchObject({
      actualRows: 1000,
      actualTime: 3,
      loops: 2,
      details: { 'Shared Hit Blocks': 20 },
    });
    expect(queryPlanWarnings(parsed.roots[0])).toEqual([
      'Row estimate differs by 100× (underestimated).',
      'Sort spilled to disk.',
    ]);
  });
  it('handles never-executed and zero-row estimates without dividing by zero', () => {
    const node = parseQueryPlan(measured)!.roots[0];
    expect(queryPlanWarnings({ ...node, loops: 0 })).toEqual(['This node was never executed.']);
    expect(queryPlanWarnings({ ...node, estimatedRows: 0, details: {} })).toEqual([
      'Estimated 0 rows; observed 1,000 rows per loop.',
    ]);
    expect(queryPlanWarnings({ ...node, actualRows: 0, estimatedRows: 1, details: {} })).toEqual(
      [],
    );
  });
  it('compares only matching metrics and never sums inclusive child costs', () => {
    expect(compareQueryPlans(parseQueryPlan(estimate)!, parseQueryPlan(measured)!)).toEqual([
      { metric: 'Planning time', baseline: 0.3, current: 0.5, unit: 'ms' },
      { metric: 'Estimated total cost', baseline: 42, current: 42, unit: '' },
      { metric: 'Estimated output rows', baseline: 10, current: 10, unit: '' },
    ]);
    const before = parseQueryPlan(measured)!;
    const after = { ...before, executionTime: 3.1 };
    expect(compareQueryPlans(before, after)[0]).toEqual({
      metric: 'Execution time',
      baseline: 6.2,
      current: 3.1,
      unit: 'ms',
    });
  });
  it('rejects malformed or excessively deep input and preserves unknown node types', () => {
    for (const value of [
      null,
      [],
      {},
      [{ Plan: {} }],
      [{ Plan: { 'Node Type': 'Scan', Plans: {} } }],
      [{ Plan: { 'Node Type': 'Scan', Plans: [null] } }],
    ])
      expect(parseQueryPlan(value)).toBeNull();
    let Plan: Record<string, unknown> = { 'Node Type': 'Scan' };
    for (let at = 0; at < 102; at++) Plan = { 'Node Type': 'Append', Plans: [Plan] };
    expect(parseQueryPlan([{ Plan }])).toBeNull();
    expect(
      parseQueryPlan([{ Plan: { 'Node Type': 'Future PostgreSQL Node', 'Total Cost': -1 } }])
        ?.roots[0].totalCost,
    ).toBeNull();
  });
});
