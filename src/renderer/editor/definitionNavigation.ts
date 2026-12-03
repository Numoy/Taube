import type { ObjectDefinition, ObjectDefinitionTarget, SchemaInfo } from '../../shared/types';
import type { SqlSymbol } from './sqlNavigation';

export function definitionTarget(symbol: SqlSymbol): ObjectDefinitionTarget | null {
  if (!symbol.schema) return null;
  if (symbol.kind === 'column' && symbol.table)
    return {
      kind: 'column',
      schema: symbol.schema,
      table: symbol.table,
      name: symbol.columnInfo?.name ?? symbol.name,
    };
  if (symbol.kind === 'table' || (symbol.kind === 'alias' && symbol.tableInfo))
    return { kind: 'table', schema: symbol.schema, name: symbol.tableInfo?.name ?? symbol.name };
  if (symbol.kind === 'routine' && symbol.routineInfo)
    return {
      kind: 'routine',
      schema: symbol.schema,
      name: symbol.name,
      arguments: symbol.routineInfo.arguments,
      routineKind: symbol.routineInfo.kind ?? 'function',
    };
  if (symbol.kind === 'type') return { kind: 'type', schema: symbol.schema, name: symbol.name };
  return null;
}

export function definitionKey(sourceTarget: string, target: ObjectDefinitionTarget): string {
  return JSON.stringify([
    sourceTarget,
    target.kind === 'column' ? 'table' : target.kind,
    target.schema,
    target.kind === 'column' ? target.table : target.name,
    target.arguments ?? '',
    target.routineKind ?? '',
  ]);
}

export function definitionSymbol(
  target: ObjectDefinitionTarget,
  metadata: SchemaInfo | null,
): SqlSymbol {
  const table = metadata?.tables.find(
    (table) =>
      table.schema === target.schema &&
      table.name === (target.kind === 'column' ? target.table : target.name),
  );
  const column =
    target.kind === 'column'
      ? table?.columns.find((column) => column.name === target.name)
      : undefined;
  const routine =
    target.kind === 'routine'
      ? (metadata?.routines.find(
          (routine) =>
            routine.schema === target.schema &&
            routine.name === target.name &&
            routine.arguments === target.arguments &&
            (routine.kind ?? 'function') === (target.routineKind ?? 'function'),
        ) ?? {
          schema: target.schema,
          name: target.name,
          arguments: target.arguments ?? '',
          returnType: 'unknown',
          kind: target.routineKind ?? 'function',
        })
      : undefined;
  const type =
    target.kind === 'type'
      ? metadata?.types?.find((type) => type.schema === target.schema && type.name === target.name)
      : undefined;
  return {
    id: JSON.stringify([
      target.kind,
      target.schema,
      target.name,
      target.table,
      target.arguments,
      target.routineKind,
    ]),
    kind: target.kind,
    name: target.name,
    schema: target.schema,
    table: target.kind === 'column' ? target.table : table?.name,
    tableInfo: table,
    columnInfo: column,
    routineInfo: routine,
    typeInfo: type,
    dataType: column?.dataType ?? routine?.returnType,
  };
}

export function definitionDeclarations(definition: ObjectDefinition, metadata: SchemaInfo | null) {
  return definition.declarations
    .filter(
      (declaration) =>
        Number.isInteger(declaration.from) &&
        Number.isInteger(declaration.to) &&
        declaration.from >= 0 &&
        declaration.to > declaration.from &&
        declaration.to <= definition.sql.length,
    )
    .map((declaration) => ({
      from: declaration.from,
      to: declaration.to,
      symbol: definitionSymbol(declaration.target, metadata),
    }));
}
