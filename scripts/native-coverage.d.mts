export function checkReportFreshness(sourceRoot: string, binary: string, profile: string): void;
export function resolveCoverageBinary(
  before: Map<string, number>,
  after: Map<string, number>,
): string;
export function summarizeNativeCoverage(
  sourceRoot: string,
  productionReport: string,
  suiteReport: string,
): {
  lcov: string;
  summary: {
    covered: number;
    total: number;
    percent: number;
    baseline: number;
    target: number;
    files: { path: string; covered: number; total: number }[];
  };
};
