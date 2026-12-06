export interface WebsiteRelease {
  version: string;
  architecture: string;
  filename: string;
  updateFilename: string;
  sha256: string;
  updateSHA256: string;
  updateEndpoint: string;
  updateURL: string;
  minimumMacOS: string;
}
export function createWebsiteAssets(output: string, release: WebsiteRelease): string;
