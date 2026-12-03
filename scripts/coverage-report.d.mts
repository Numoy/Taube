import type { CoverageMap } from 'istanbul-lib-coverage';
export function combinedCoverage(directory: string): Promise<CoverageMap>;
export function assertCoverageInventory(map: CoverageMap, root: string): void;
export function reportCoverage(
  map: CoverageMap,
  root: string,
  directory: string,
  floors: Record<string, number>,
): boolean;
