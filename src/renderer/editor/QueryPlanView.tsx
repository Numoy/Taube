import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, GitCompareArrows, X } from 'lucide-react';
import {
  compareQueryPlans,
  flattenQueryPlan,
  parseQueryPlan,
  queryPlanWarnings,
  type QueryPlanDocument,
  type QueryPlanNode,
} from './queryPlan';
import './query-plan.css';

export interface QueryPlanViewProps {
  value: unknown;
  query?: string;
  baseline?: QueryPlanDocument | null;
  onBaselineChange?: (plan: QueryPlanDocument | null) => void;
  onClose?: () => void;
}
const formatted = (value: number | null, suffix = '') =>
  value === null
    ? '—'
    : `${value.toLocaleString(undefined, { maximumFractionDigits: 3 })}${suffix}`;
const detailValue = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value));

export function QueryPlanView({
  value,
  query,
  baseline,
  onBaselineChange,
  onClose,
}: QueryPlanViewProps) {
  const plan = useMemo(() => parseQueryPlan(value), [value]);
  const [selectedId, setSelectedId] = useState('0');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [tab, setTab] = useState<'plan' | 'raw' | 'compare'>('plan');
  const [localBaseline, setLocalBaseline] = useState<QueryPlanDocument | null>(null);
  const comparison = baseline === undefined ? localBaseline : baseline;
  const nodes = plan ? flattenQueryPlan(plan.roots) : [];
  const selected = nodes.find((node) => node.id === selectedId) ?? nodes[0];
  if (!plan)
    return (
      <section className="query-plan" aria-label="Query plan">
        <p role="status">This result does not contain a supported PostgreSQL JSON plan.</p>
        {onClose && <button onClick={onClose}>Close plan</button>}
      </section>
    );
  function saveBaseline(next: QueryPlanDocument | null) {
    setLocalBaseline(next);
    onBaselineChange?.(next);
  }
  function toggle(id: string) {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function visible(roots: QueryPlanNode[], depth = 0): { node: QueryPlanNode; depth: number }[] {
    return roots.flatMap((node) => [
      { node, depth },
      ...(collapsed.has(node.id) ? [] : visible(node.children, depth + 1)),
    ]);
  }
  const visibleNodes = visible(plan.roots);
  const warningCount = nodes.filter((node) => queryPlanWarnings(node).length).length;
  const comparisons = comparison ? compareQueryPlans(comparison, plan) : [];
  return (
    <section className="query-plan" aria-label="Query plan">
      <header className="query-plan-header">
        <div>
          <strong>Query plan</strong>
          <span>
            {plan.measured ? 'Measured with ANALYZE' : 'Estimates only · no execution measurements'}
          </span>
        </div>
        {onClose && (
          <button className="icon-button" aria-label="Close query plan" onClick={onClose}>
            <X size={16} />
          </button>
        )}
      </header>
      <div className="query-plan-summary">
        <div>
          <span>Estimated cost</span>
          <strong>
            {formatted(
              plan.roots.every((node) => node.totalCost !== null)
                ? plan.roots.reduce((sum, node) => sum + node.totalCost!, 0)
                : null,
            )}
          </strong>
        </div>
        <div>
          <span>Planning</span>
          <strong>{formatted(plan.planningTime, ' ms')}</strong>
        </div>
        <div>
          <span>Execution</span>
          <strong>{formatted(plan.executionTime, ' ms')}</strong>
        </div>
        <div>
          <span>Plan nodes</span>
          <strong>
            {nodes.length}
            {warningCount > 0 && <small>{warningCount} with observations</small>}
          </strong>
        </div>
      </div>
      <div className="query-plan-toolbar">
        <div role="tablist" aria-label="Query plan views">
          {(['plan', 'raw', 'compare'] as const).map((name, index, list) => (
            <button
              key={name}
              id={`query-plan-tab-${name}`}
              role="tab"
              tabIndex={tab === name ? 0 : -1}
              aria-selected={tab === name}
              aria-controls={`query-plan-panel-${name}`}
              onClick={() => setTab(name)}
              onKeyDown={(event) => {
                const nextIndex =
                  event.key === 'ArrowRight'
                    ? (index + 1) % list.length
                    : event.key === 'ArrowLeft'
                      ? (index - 1 + list.length) % list.length
                      : event.key === 'Home'
                        ? 0
                        : event.key === 'End'
                          ? list.length - 1
                          : -1;
                if (nextIndex < 0) return;
                event.preventDefault();
                setTab(list[nextIndex]);
                const tabs =
                  event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
                    '[role="tab"]',
                  );
                tabs?.[nextIndex]?.focus();
              }}
            >
              {name === 'plan' ? 'Plan tree' : name === 'raw' ? 'Raw JSON' : 'Compare'}
            </button>
          ))}
        </div>
        <button
          onClick={() => {
            saveBaseline(plan);
            setTab('compare');
          }}
        >
          <GitCompareArrows size={14} />
          Use as baseline
        </button>
      </div>
      {tab === 'plan' && (
        <div
          id="query-plan-panel-plan"
          className="query-plan-body"
          role="tabpanel"
          aria-labelledby="query-plan-tab-plan"
        >
          <div className="query-plan-tree-scroll">
            <div className="query-plan-tree-heading" aria-hidden="true">
              <span>Operation</span>
              <span>Est. rows</span>
              <span>Actual rows / loop</span>
              <span>Time / loop</span>
            </div>
            <div
              role="tree"
              aria-label="Execution plan operations"
              className="query-plan-tree"
              onKeyDown={(event) => {
                const at = visibleNodes.findIndex(({ node }) => node.id === selected.id);
                let target: QueryPlanNode | undefined;
                if (event.key === 'ArrowDown')
                  target = visibleNodes[Math.min(visibleNodes.length - 1, at + 1)]?.node;
                else if (event.key === 'ArrowUp') target = visibleNodes[Math.max(0, at - 1)]?.node;
                else if (event.key === 'Home') target = visibleNodes[0]?.node;
                else if (event.key === 'End') target = visibleNodes.at(-1)?.node;
                else if (event.key === 'ArrowRight' && selected.children.length) {
                  if (collapsed.has(selected.id)) toggle(selected.id);
                  else target = selected.children[0];
                } else if (event.key === 'ArrowLeft') {
                  if (selected.children.length && !collapsed.has(selected.id)) toggle(selected.id);
                  else target = nodes.find((node) => node.children.includes(selected));
                } else return;
                event.preventDefault();
                if (target) {
                  setSelectedId(target.id);
                  const id = target.id,
                    tree = event.currentTarget;
                  requestAnimationFrame(() =>
                    tree.querySelector<HTMLElement>(`[data-plan-id="${id}"]`)?.focus(),
                  );
                }
              }}
            >
              {visibleNodes.map(({ node, depth }) => (
                <div
                  key={node.id}
                  role="treeitem"
                  aria-level={depth + 1}
                  aria-selected={selected.id === node.id}
                  aria-expanded={node.children.length ? !collapsed.has(node.id) : undefined}
                  tabIndex={selected.id === node.id ? 0 : -1}
                  data-plan-id={node.id}
                  className={`query-plan-node ${selected.id === node.id ? 'selected' : ''}`}
                  onClick={() => setSelectedId(node.id)}
                  onFocus={() => setSelectedId(node.id)}
                  onDoubleClick={() => {
                    if (node.children.length) toggle(node.id);
                  }}
                >
                  <span
                    className="query-plan-operation"
                    style={{ paddingLeft: `${Math.min(depth, 12) * 16 + 8}px` }}
                  >
                    {node.children.length ? (
                      <button
                        aria-label={`${collapsed.has(node.id) ? 'Expand' : 'Collapse'} ${node.type}`}
                        tabIndex={-1}
                        onClick={(event) => {
                          event.stopPropagation();
                          setSelectedId(node.id);
                          toggle(node.id);
                        }}
                      >
                        {collapsed.has(node.id) ? (
                          <ChevronRight size={14} />
                        ) : (
                          <ChevronDown size={14} />
                        )}
                      </button>
                    ) : (
                      <span className="query-plan-leaf" />
                    )}
                    <span>
                      <strong>{node.type}</strong>
                      {node.relation && <small>{node.relation}</small>}
                    </span>
                    {queryPlanWarnings(node).length > 0 && (
                      <span className="query-plan-observation" aria-label="Has observations">
                        !
                      </span>
                    )}
                  </span>
                  <span>{formatted(node.estimatedRows)}</span>
                  <span>{formatted(node.actualRows)}</span>
                  <span>{formatted(node.actualTime, ' ms')}</span>
                </div>
              ))}
            </div>
          </div>
          {selected && (
            <aside className="query-plan-details" aria-label="Selected plan operation">
              <h3>{selected.type}</h3>
              {selected.relation && <p>{selected.relation}</p>}
              {queryPlanWarnings(selected).map((warning) => (
                <p key={warning} className="query-plan-warning">
                  {warning}
                </p>
              ))}
              {selected.loops !== null && (
                <p className="query-plan-note">
                  Rows and time are averages per loop. This operation ran{' '}
                  {formatted(selected.loops)} times. Parent times include child work.
                </p>
              )}
              <dl>
                {Object.entries(selected.details).map(([key, value]) => (
                  <div key={key}>
                    <dt>{key}</dt>
                    <dd>{detailValue(value)}</dd>
                  </div>
                ))}
              </dl>
            </aside>
          )}
        </div>
      )}
      {tab === 'raw' && (
        <div
          id="query-plan-panel-raw"
          className="query-plan-raw"
          role="tabpanel"
          aria-labelledby="query-plan-tab-raw"
        >
          {query && (
            <details>
              <summary>SQL statement</summary>
              <pre>{query}</pre>
            </details>
          )}
          <pre tabIndex={0}>{JSON.stringify(plan.raw, null, 2)}</pre>
        </div>
      )}
      {tab === 'compare' && (
        <div
          id="query-plan-panel-compare"
          className="query-plan-comparison"
          role="tabpanel"
          aria-labelledby="query-plan-tab-compare"
        >
          {comparison ? (
            <>
              <div className="query-plan-comparison-heading">
                <p>
                  Compared with your saved baseline. Measurements depend on data, cache state, and
                  server load.
                </p>
                <button onClick={() => saveBaseline(null)}>Clear baseline</button>
              </div>
              {comparison.measured !== plan.measured && (
                <p className="query-plan-warning">
                  One plan contains estimates only. Only metrics available in both plans are
                  compared.
                </p>
              )}
              <table>
                <thead>
                  <tr>
                    <th>Metric</th>
                    <th>Baseline</th>
                    <th>Current</th>
                    <th>Change</th>
                  </tr>
                </thead>
                <tbody>
                  {comparisons.map((item) => (
                    <tr key={item.metric}>
                      <th scope="row">{item.metric}</th>
                      <td>{formatted(item.baseline, item.unit && ` ${item.unit}`)}</td>
                      <td>{formatted(item.current, item.unit && ` ${item.unit}`)}</td>
                      <td>
                        {item.current > item.baseline ? '+' : ''}
                        {formatted(item.current - item.baseline, item.unit && ` ${item.unit}`)}
                        {item.baseline > 0 &&
                          ` (${((item.current / item.baseline - 1) * 100).toFixed(1)}%)`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="query-plan-comparison-shapes">
                <div>
                  <h3>Baseline operations</h3>
                  <ol>
                    {flattenQueryPlan(comparison.roots).map((node) => (
                      <li key={node.id}>
                        {node.type}
                        {node.relation && ` · ${node.relation}`}
                      </li>
                    ))}
                  </ol>
                </div>
                <div>
                  <h3>Current operations</h3>
                  <ol>
                    {nodes.map((node) => (
                      <li key={node.id}>
                        {node.type}
                        {node.relation && ` · ${node.relation}`}
                      </li>
                    ))}
                  </ol>
                </div>
              </div>
            </>
          ) : (
            <div className="query-plan-comparison-empty">
              <GitCompareArrows size={24} />
              <h3>Compare two plans</h3>
              <p>
                Save this plan as a baseline, then run Explain again after changing your query. This
                does not execute SQL.
              </p>
              <button onClick={() => saveBaseline(plan)}>Use this plan as baseline</button>
            </div>
          )}
        </div>
      )}
      <footer className="query-plan-footer">
        Costs are PostgreSQL planner units, not milliseconds.{' '}
        {plan.measured
          ? 'ANALYZE executed the statement to collect measurements.'
          : 'Use the separate Analyze action when you want measured timings.'}
      </footer>
    </section>
  );
}
