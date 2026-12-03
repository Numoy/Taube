import type { AppError, ObjectDefinition, ProjectTab, QueryResult } from '../../shared/types';

export interface WorkspaceTab extends ProjectTab {
  definition?: ObjectDefinition & { sourceTarget: string };
  result: QueryResult | null;
  error: AppError | null;
  resultSql?: string | null;
  resultTitles?: Record<number, string>;
  resultCaptions?: Record<number, string>;
  resultSequence?: number;
  hiddenResults?: number[];
  retainedResults?: number[];
  resultIds?: string[];
  pinnedResults?: number[];
  resultRecipeIds?: (string | null)[];
  resultSqls?: Record<number, string>;
  coldResultRecipes?: string[];
  restoreErrors?: Record<string, string>;
}

export function newTab(
  number: number,
  sql = 'SELECT current_database(), current_user;\n',
): WorkspaceTab {
  return {
    id: crypto.randomUUID(),
    name: `Query ${number}`,
    sql,
    savedSql: sql,
    path: null,
    result: null,
    error: null,
  };
}
