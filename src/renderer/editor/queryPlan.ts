export interface QueryPlanNode {
  id: string;
  type: string;
  relation: string | null;
  estimatedRows: number | null;
  startupCost: number | null;
  totalCost: number | null;
  actualRows: number | null;
  actualTime: number | null;
  loops: number | null;
  children: QueryPlanNode[];
  details: Record<string, unknown>;
}
export interface QueryPlanDocument {
  roots: QueryPlanNode[];
  measured: boolean;
  planningTime: number | null;
  executionTime: number | null;
  raw: unknown;
}
export interface QueryPlanComparison {
  metric: string;
  baseline: number;
  current: number;
  unit: string;
}
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const number = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

function unwrap(value: unknown): unknown {
  if (record(value) && Array.isArray(value.statements)) {
    const candidates = value.statements.filter(
      (statement) =>
        record(statement) &&
        Array.isArray(statement.columns) &&
        statement.columns.some((column) => record(column) && column.name === 'QUERY PLAN'),
    );
    return candidates.length === 1 ? unwrap(candidates[0]) : null;
  }
  if (record(value) && Array.isArray(value.columns) && Array.isArray(value.rows)) {
    const column = value.columns.findIndex(
      (column) => record(column) && column.name === 'QUERY PLAN',
    );
    if (column < 0 || value.rows.length !== 1 || !Array.isArray(value.rows[0])) return null;
    return unwrap(value.rows[0][column]);
  }
  if (typeof value === 'string') {
    if (value.length > 8 * 1024 * 1024) return null;
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }
  return value;
}

export function parseQueryPlan(value: unknown): QueryPlanDocument | null {
  const raw = unwrap(value);
  const entries = Array.isArray(raw) ? raw : [raw];
  if (
    !entries.length ||
    entries.length > 100 ||
    entries.some((entry) => !record(entry) || !record(entry.Plan))
  )
    return null;
  let count = 0;
  function node(value: unknown, id: string, depth: number): QueryPlanNode | null {
    if (
      !record(value) ||
      typeof value['Node Type'] !== 'string' ||
      !value['Node Type'] ||
      depth > 100 ||
      ++count > 10_000
    )
      return null;
    const children: QueryPlanNode[] = [];
    if (value.Plans !== undefined && !Array.isArray(value.Plans)) return null;
    for (const [at, child] of ((value.Plans ?? []) as unknown[]).entries()) {
      const parsed = node(child, `${id}.${at}`, depth + 1);
      if (!parsed) return null;
      children.push(parsed);
    }
    const relation =
      typeof value['Relation Name'] === 'string'
        ? [value.Schema, value['Relation Name']]
            .filter((part) => typeof part === 'string')
            .join('.')
        : null;
    return {
      id,
      type: value['Node Type'],
      relation,
      estimatedRows: number(value['Plan Rows']),
      startupCost: number(value['Startup Cost']),
      totalCost: number(value['Total Cost']),
      actualRows: number(value['Actual Rows']),
      actualTime: number(value['Actual Total Time']),
      loops: number(value['Actual Loops']),
      children,
      details: Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'Plans')),
    };
  }
  const roots = entries.map((entry, at) =>
    node((entry as Record<string, unknown>).Plan, String(at), 0),
  );
  if (roots.some((root) => !root)) return null;
  const planRoots = roots as QueryPlanNode[];
  const sum = (key: string) =>
    entries.every((entry) => number((entry as Record<string, unknown>)[key]) !== null)
      ? entries.reduce(
          (sum: number, entry) => sum + number((entry as Record<string, unknown>)[key])!,
          0,
        )
      : null;
  const nodes = flattenQueryPlan(planRoots);
  return {
    roots: planRoots,
    measured: nodes.some((node) => node.actualRows !== null || node.actualTime !== null),
    planningTime: sum('Planning Time'),
    executionTime: sum('Execution Time'),
    raw,
  };
}

export function flattenQueryPlan(roots: QueryPlanNode[]): QueryPlanNode[] {
  return roots.flatMap((node) => [node, ...flattenQueryPlan(node.children)]);
}

export function queryPlanWarnings(node: QueryPlanNode): string[] {
  const warnings: string[] = [];
  if (node.loops === 0) return ['This node was never executed.'];
  if (node.actualRows !== null && node.estimatedRows !== null) {
    const smallest = Math.min(node.actualRows, node.estimatedRows),
      largest = Math.max(node.actualRows, node.estimatedRows);
    if (largest >= 10 && (smallest === 0 || largest / smallest >= 10))
      warnings.push(
        smallest === 0
          ? `Estimated ${node.estimatedRows.toLocaleString()} rows; observed ${node.actualRows.toLocaleString()} rows per loop.`
          : `Row estimate differs by ${(largest / smallest).toLocaleString(undefined, { maximumFractionDigits: 1 })}× (${node.actualRows > node.estimatedRows ? 'underestimated' : 'overestimated'}).`,
      );
  }
  if (node.details['Sort Space Type'] === 'Disk') warnings.push('Sort spilled to disk.');
  if (number(node.details['Hash Batches']) !== null && number(node.details['Hash Batches'])! > 1)
    warnings.push('Hash operation used multiple batches.');
  return warnings;
}

export function compareQueryPlans(
  baseline: QueryPlanDocument,
  current: QueryPlanDocument,
): QueryPlanComparison[] {
  const output: QueryPlanComparison[] = [];
  const add = (metric: string, before: number | null, after: number | null, unit: string) => {
    if (before !== null && after !== null)
      output.push({ metric, baseline: before, current: after, unit });
  };
  add('Execution time', baseline.executionTime, current.executionTime, 'ms');
  add('Planning time', baseline.planningTime, current.planningTime, 'ms');
  const sum = (plan: QueryPlanDocument, field: 'totalCost' | 'estimatedRows') =>
    plan.roots.every((node) => node[field] !== null)
      ? plan.roots.reduce((value, node) => value + node[field]!, 0)
      : null;
  add('Estimated total cost', sum(baseline, 'totalCost'), sum(current, 'totalCost'), '');
  add('Estimated output rows', sum(baseline, 'estimatedRows'), sum(current, 'estimatedRows'), '');
  return output;
}
