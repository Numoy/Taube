export function verifyUpdaterSignature(
  bytes: Uint8Array,
  signature: string,
  publicKey: string,
  version: string,
): void;
export function updateManifest(
  version: string,
  url: string,
  signature: string,
  notes: string,
  date: string,
): {
  version: string;
  notes: string;
  pub_date: string;
  platforms: Record<string, { url: string; signature: string }>;
};

export interface UpdaterRelease {
  version: string;
  filename: string;
  sha256: string;
  notarizedAt: string;
}
export interface FinalizedUpdaterRelease extends UpdaterRelease {
  updateFilename: string;
  updateSHA256: string;
  updateURL: string;
  updateEndpoint: string;
}
export function verifyReleaseChecksums(output: string, release: FinalizedUpdaterRelease): void;
export function verifyUpdaterAssets(
  output: string,
  release: FinalizedUpdaterRelease,
  publicKey: string,
): ReturnType<typeof updateManifest>;
export function createUpdaterAssets(
  root: string,
  output: string,
  release: UpdaterRelease,
  config: {
    plugins?: {
      updater?: { endpoints?: string[]; pubkey?: string; requireSignedVersion?: boolean };
    };
  },
  args: string[],
): asserts release is FinalizedUpdaterRelease;
