export interface SchemaColumn {
  name: string;
  dataType: string;
  nullable: boolean;
  defaultExpression: string | null;
  identity: string;
  identityOptions: string | null;
  generated: string;
  collation: string | null;
}
export interface SchemaConstraint {
  name: string;
  kind: string;
  definition: string;
  columns: string[];
  referencedSchema: string | null;
  referencedTable: string | null;
  referencedColumns: string[];
  onUpdate: string;
  onDelete: string;
  match: string;
  deferrable: boolean;
  initiallyDeferred: boolean;
  validated: boolean;
}
export interface SchemaIndex {
  name: string;
  unique: boolean;
  method: string;
  columns: string[];
  definition: string;
  predicate: string | null;
  supported: boolean;
}
export interface SchemaTable {
  schema: string;
  name: string;
  kind: string;
  columns: SchemaColumn[];
  constraints: SchemaConstraint[];
  indexes: SchemaIndex[];
  warnings: string[];
}
export interface SchemaSnapshot {
  schema: string;
  database: string;
  serverVersion: string;
  capturedAt: string;
  tables: SchemaTable[];
  warnings: string[];
}
