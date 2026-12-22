import { describe, expect, it } from 'vitest';
import { buildSelectedText, copyFormatLabel } from '../../src/renderer/grid/gridClipboardHelpers';
import { emptyGridDraft, gridDisplayRows } from '../../src/renderer/grid/gridDrafts';
import {
  computeColumnStats,
  computeSelectionStats,
  formatStatNumber,
  parseStatNumber,
} from '../../src/renderer/grid/gridStats';
import { buildChartSeries, classifyChartColumns } from '../../src/renderer/grid/chartData';
import type { StatementResult } from '../../src/shared/types';

describe('grid extractors, statistics, and chart series', () => {
  const statement: StatementResult = {
    command: 'SELECT',
    columns: [
      { name: 'id', dataTypeId: 23, dataType: 'integer' },
      { name: 'category', dataTypeId: 25, dataType: 'text' },
      { name: 'amount', dataTypeId: 1700, dataType: 'numeric' },
    ],
    rows: [
      ['1', 'Alpha', '10'],
      ['2', 'Beta|Pipe', '25.5'],
      ['3', 'Alpha', '14.5'],
      ['4', null, null],
    ],
    rowCount: 4,
    truncated: false,
    edit: {
      token: 'tok-1',
      resultId: 'res-1',
      schema: 'public',
      table: 'orders',
      columns: [
        { name: 'id', nullable: false, hasDefault: true, generated: false, primaryKey: true },
        {
          name: 'category',
          nullable: true,
          hasDefault: false,
          generated: false,
          primaryKey: false,
        },
        { name: 'amount', nullable: true, hasDefault: false, generated: false, primaryKey: false },
      ],
    },
  };

  it('formats selections as SQL INSERT, SQL UPDATE, SQL IN, Markdown, JSON, and NDJSON', () => {
    const draft = emptyGridDraft();
    const rows = gridDisplayRows(statement.rows, draft);
    const context = { columns: statement.columns, editable: statement.edit };

    expect(copyFormatLabel('tsv')).toBe('TSV');
    expect(copyFormatLabel('csv')).toBe('CSV');
    expect(copyFormatLabel('sql-insert')).toBe('SQL INSERT');
    expect(copyFormatLabel('sql-update')).toBe('SQL UPDATE');
    expect(copyFormatLabel('sql-in')).toBe('SQL IN (...)');
    expect(copyFormatLabel('markdown')).toBe('Markdown');
    expect(copyFormatLabel('json')).toBe('JSON');
    expect(copyFormatLabel('ndjson')).toBe('NDJSON');

    const escapedStatement: StatementResult = {
      ...statement,
      rows: [['5', 'line1\nline2\\end', '9']],
    };
    const escapedRows = gridDisplayRows(escapedStatement.rows, draft);
    const escapedInsert = buildSelectedText(
      [escapedRows[0]],
      [0, 1],
      draft,
      escapedStatement.rows,
      'sql-insert',
      context,
    );
    expect(escapedInsert).toContain("E'line1\\nline2\\\\end'");

    const insertSql = buildSelectedText(
      [rows[0], rows[3]],
      [0, 1, 2],
      draft,
      statement.rows,
      'sql-insert',
      context,
    );
    expect(insertSql).toContain(
      'INSERT INTO "public"."orders" ("id", "category", "amount") VALUES (\'1\', \'Alpha\', \'10\');',
    );
    expect(insertSql).toContain("VALUES ('4', NULL, NULL);");

    const updateSql = buildSelectedText(
      [rows[0], rows[1]],
      [1, 2],
      draft,
      statement.rows,
      'sql-update',
      context,
    );
    expect(updateSql).toContain(
      'UPDATE "public"."orders" SET "category" = \'Alpha\', "amount" = \'10\' WHERE "id" = \'1\';',
    );

    const inList = buildSelectedText(
      [rows[0], rows[1]],
      [0],
      draft,
      statement.rows,
      'sql-in',
      context,
    );
    expect(inList).toBe("('1', '2')");

    const tupleIn = buildSelectedText(
      [rows[0], rows[1]],
      [0, 1],
      draft,
      statement.rows,
      'sql-in',
      context,
    );
    expect(tupleIn).toBe("(('1', 'Alpha'), ('2', 'Beta|Pipe'))");

    const markdown = buildSelectedText(
      [rows[1], rows[3]],
      [0, 1],
      draft,
      statement.rows,
      'markdown',
      context,
    );
    expect(markdown).toContain('| id | category |');
    expect(markdown).toContain('Beta\\|Pipe');
    expect(markdown).toContain('*NULL*');
    const escapedMarkdown = buildSelectedText(
      [escapedRows[0]],
      [0, 1],
      draft,
      escapedStatement.rows,
      'markdown',
      context,
    );
    expect(escapedMarkdown).toContain('line1<br>line2\\\\end');

    const json = JSON.parse(
      buildSelectedText([rows[0], rows[3]], [0, 1], draft, statement.rows, 'json', context),
    ) as Record<string, string | null>[];
    expect(json).toEqual([
      { id: '1', category: 'Alpha' },
      { id: '4', category: null },
    ]);

    const ndjsonLines = buildSelectedText(
      [rows[0], rows[1]],
      [0, 2],
      draft,
      statement.rows,
      'ndjson',
      context,
    ).split('\n');
    expect(ndjsonLines).toHaveLength(2);
    expect(JSON.parse(ndjsonLines[1])).toEqual({ id: '2', amount: '25.5' });
  });

  it('computes column and selection statistics accurately without queries', () => {
    const draft = emptyGridDraft();
    const rows = gridDisplayRows(statement.rows, draft);
    expect(parseStatNumber('  -42.5 ')).toBe(-42.5);
    expect(parseStatNumber('abc')).toBeNull();
    expect(formatStatNumber(1234)).toBe('1,234');
    expect(formatStatNumber(0.00001)).toContain('e-');
    expect(formatStatNumber(Number.NaN)).toBe('—');

    const amountStats = computeColumnStats(statement, rows, draft, 2);
    expect(amountStats.total).toBe(4);
    expect(amountStats.nonNull).toBe(3);
    expect(amountStats.nullCount).toBe(1);
    expect(amountStats.min).toBe(10);
    expect(amountStats.max).toBe(25.5);
    expect(amountStats.sum).toBe(50);
    expect(amountStats.median).toBe(14.5);

    const catStats = computeColumnStats(statement, rows, draft, 1);
    expect(catStats.distinctCount).toBe(2);
    expect(catStats.topValues[0]).toMatchObject({ value: 'Alpha', count: 2 });

    const selStats = computeSelectionStats(statement, [rows[0], rows[1], rows[3]], [2], draft);
    expect(selStats.cellCount).toBe(3);
    expect(selStats.nullCount).toBe(1);
    expect(selStats.numericCount).toBe(2);
    expect(selStats.sum).toBe(35.5);
    expect(selStats.mean).toBe(17.75);
  });

  it('classifies chart columns and builds bar, line, scatter, and histogram series', () => {
    const classification = classifyChartColumns(statement, statement.rows);
    expect(classification.numericColumns).toEqual([0, 2]);
    expect(classification.categoryColumns).toEqual([1]);
    expect(classification.defaultX).toBe(1);
    expect(classification.defaultY).toBe(0);

    const grouped = buildChartSeries({
      statement,
      rows: statement.rows,
      kind: 'bar',
      xColumn: 1,
      yColumn: 2,
      aggregation: 'sum',
    });
    expect(grouped.points).toHaveLength(2);
    expect(grouped.points[0]).toMatchObject({ label: 'Alpha', y: 24.5 });
    expect(grouped.skipped).toBe(1);

    const counted = buildChartSeries({
      statement,
      rows: statement.rows,
      kind: 'line',
      xColumn: 1,
      yColumn: 2,
      aggregation: 'count',
    });
    expect(counted.points.find((p) => p.label === 'Alpha')?.y).toBe(2);

    const scatter = buildChartSeries({
      statement,
      rows: statement.rows,
      kind: 'scatter',
      xColumn: 0,
      yColumn: 2,
      aggregation: 'none',
    });
    expect(scatter.points).toHaveLength(3);
    expect(scatter.skipped).toBe(1);

    const hist = buildChartSeries({
      statement,
      rows: statement.rows,
      kind: 'histogram',
      xColumn: 1,
      yColumn: 2,
      aggregation: 'none',
      bins: 4,
    });
    expect(hist.points).toHaveLength(4);
    expect(hist.points.reduce((acc, p) => acc + p.y, 0)).toBe(3);

    const emptyHist = buildChartSeries({
      statement,
      rows: [['1', 'Alpha', 'not-a-number']],
      kind: 'histogram',
      xColumn: 1,
      yColumn: 2,
      aggregation: 'none',
    });
    expect(emptyHist.points).toEqual([]);
    expect(emptyHist.skipped).toBe(1);

    const rowOrderWithSkip = buildChartSeries({
      statement,
      rows: [
        ['1', 'Alpha', '10'],
        ['2', 'Beta', 'not-a-number'],
      ],
      kind: 'bar',
      xColumn: 1,
      yColumn: 2,
      aggregation: 'none',
    });
    expect(rowOrderWithSkip.points).toHaveLength(1);
    expect(rowOrderWithSkip.skipped).toBe(1);
    expect(rowOrderWithSkip.minX).toBe(-1);
    expect(rowOrderWithSkip.maxX).toBe(1);

    const emptyBar = buildChartSeries({
      statement,
      rows: [['1', 'Alpha', 'nan']],
      kind: 'bar',
      xColumn: 1,
      yColumn: 2,
      aggregation: 'none',
    });
    expect(emptyBar.points).toEqual([]);
  });
});
