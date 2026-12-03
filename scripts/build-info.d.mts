export interface BuildInfo {
  version: string;
  revision: string;
  dirty: boolean;
  sourceHash: string;
}
export function readBuildInfo(root?: string, options?: { allowSourceArchive?: boolean }): BuildInfo;
export function verifyBuildInfo(app: string, record: BuildInfo): void;
