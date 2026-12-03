import { expect, it } from 'vitest';
import { recoverGridEdits } from '../../src/renderer/grid/gridRecovery';
import type { StatementResult } from '../../src/shared/types';

it('preserves only changed originals and unsent operations without database capabilities', () => {
  const result: StatementResult = {
    command: 'SELECT',
    columns: [
      { name: 'id', dataTypeId: 23 },
      { name: 'note', dataTypeId: 25 },
    ],
    rows: [
      ['1', 'first'],
      ['2', 'second'],
      ['3', 'untouched'],
    ],
    rowCount: 3,
    truncated: false,
    edit: {
      token: 'private-capability',
      resultId: 'result-id',
      schema: 'public',
      table: 'birds',
      columns: [],
    },
  };
  const recovered = recoverGridEdits(
    result,
    {
      updated: { 0: { 1: { kind: 'value', value: '🦆 edited' } } },
      deleted: [1],
      inserted: [{ id: 'new-1', cells: [{ kind: 'default' }, { kind: 'null' }] }],
      nextId: 2,
    },
    'SELECT * FROM birds',
  );
  expect(recovered?.originals).toEqual({ 0: ['1', 'first'], 1: ['2', 'second'] });
  expect(recovered?.changes).toEqual([
    { kind: 'delete', row: 1 },
    {
      kind: 'update',
      row: 0,
      values: [{ column: 1, value: { kind: 'value', value: '🦆 edited' } }],
    },
    { kind: 'insert', values: [{ column: 1, value: { kind: 'null' } }] },
  ]);
  expect(JSON.stringify(recovered)).not.toContain('private-capability');
  expect(JSON.stringify(recovered)).not.toContain('untouched');
});
