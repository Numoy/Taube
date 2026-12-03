import { EditorState } from '@codemirror/state';
import { PostgreSQL, sql } from '@codemirror/lang-sql';
import { sqlExecutionOptions } from '../editor/sqlStatements';
import type { PinnedResultRecipe, QueryResult, StatementResult } from '../../shared/types';

export function pinnedOriginalSql(recipe: PinnedResultRecipe): string {
  return recipe.originalSql || recipe.sql;
}

export function coldPinnedResults(recipes: PinnedResultRecipe[] = []) {
  const result: QueryResult | null = recipes.length
    ? {
        statements: recipes.map(() => ({
          command: 'SELECT',
          columns: [],
          rows: [],
          rowCount: 0,
          truncated: false,
        })),
        durationMs: 0,
        notices: [],
      }
    : null;
  return {
    result,
    coldResultRecipes: recipes.map((recipe) => recipe.id),
    resultIds: recipes.map((recipe) => `local:${recipe.id}`),
    resultRecipeIds: recipes.map((recipe) => recipe.id),
    resultSqls: Object.fromEntries(
      recipes.map((recipe, index) => [index, pinnedOriginalSql(recipe)]),
    ),
    resultCaptions: Object.fromEntries(recipes.map((recipe, index) => [index, recipe.caption])),
    resultTitles: Object.fromEntries(
      recipes.flatMap((recipe, index) => (recipe.title ? [[index, recipe.title]] : [])),
    ),
    pinnedResults: recipes.map((_, index) => index),
    retainedResults: recipes.map((_, index) => index),
    hiddenResults: [],
  };
}

export function orderedPinnedRecipes(tab: {
  pinnedResultRecipes?: PinnedResultRecipe[];
  resultRecipeIds?: (string | null)[];
  hiddenResults?: number[];
  pinnedResults?: number[];
}) {
  return (tab.resultRecipeIds ?? []).flatMap((id, index) => {
    const recipe = tab.pinnedResultRecipes?.find((item) => item.id === id);
    return recipe && tab.pinnedResults?.includes(index) && !tab.hiddenResults?.includes(index)
      ? [recipe]
      : [];
  });
}

export function resultStatementSqls(query: string, count: number): string[] {
  const statements = sqlExecutionOptions(
    EditorState.create({ doc: query, extensions: [sql({ dialect: PostgreSQL })] }),
  ).statements;
  return statements.length === count
    ? statements.map((statement) => statement.sql)
    : Array.from({ length: count }, () => query);
}

export function pinnedRecipesAfterPage(
  tab: { pinnedResultRecipes?: PinnedResultRecipe[]; resultRecipeIds?: (string | null)[] },
  index: number,
  statement: StatementResult,
) {
  const recipeId = tab.resultRecipeIds?.[index];
  const page = statement.page;
  if (!recipeId || !page) return tab.pinnedResultRecipes;
  return tab.pinnedResultRecipes?.map((recipe) =>
    recipe.id === recipeId && recipe.spec
      ? {
          ...recipe,
          spec: {
            ...recipe.spec,
            offset: page.offset,
            limit: page.limit,
            sort: page.sort.flatMap((order) =>
              statement.columns[order.column]
                ? [{ ...order, column: statement.columns[order.column].name }]
                : [],
            ),
            filters: page.filters?.flatMap((filter) =>
              statement.columns[filter.column]
                ? [{ ...filter, column: statement.columns[filter.column].name }]
                : [],
            ),
          },
        }
      : recipe,
  );
}
