export interface SupportDiagnostics {
  format: 'birdsql-diagnostics';
  version: 1;
  appVersion: string;
  revision: string | null;
  sourceHash: string | null;
  modifiedBuild: boolean | null;
  buildMode: 'development' | 'release';
  credentialStorage: 'signed-helper' | 'development-keychain' | 'unavailable';
  operatingSystem: string;
  operatingSystemVersion: string | null;
  architecture: string;
  memoryGb: number | null;
  localAiAvailable: boolean;
  localAiBusy: boolean;
  models: {
    id: string;
    ready: boolean;
    present: boolean;
    downloadedBytes: number;
    totalBytes: number;
  }[];
}
