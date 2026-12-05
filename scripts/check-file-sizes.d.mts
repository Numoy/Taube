export interface OversizedFile {
  path: string;
  lines: number;
}

export function findOversizedFiles(cwd?: string): OversizedFile[];

export function runFileSizeCheck(
  cwd?: string,
  io?: { log(message: string): void; error(message: string): void },
): number;
