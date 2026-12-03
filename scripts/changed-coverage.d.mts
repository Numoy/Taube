export function changedCoverage(
  root: string,
  base: string,
  report: string,
): { total: number; covered: number; missing: string[] };
