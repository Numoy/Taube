export interface DistributionConfig {
  channel: string;
  identity: string;
  teamId: string;
  arch: string;
  identifier: string;
  helper: string;
  notaryProfile: string;
  sourceHash: string;
  brokerHash: string;
}
export const distributionPin: string;
export const distributionHelper: string;
export function sha256(path: string): string;
export function validateDistributionConfig(
  config: DistributionConfig,
  arch?: string,
): DistributionConfig;
export function loadDistribution(root?: string): DistributionConfig;
export function distributionEnvironment(
  config: DistributionConfig,
  env: NodeJS.ProcessEnv,
  root?: string,
): NodeJS.ProcessEnv;
export function assertAccepted(response: { status?: string; id?: string }): string;
export function thirdPartyNotices(root: string, env: NodeJS.ProcessEnv): string;
export function inspectSignature(path: string): string;
export function verifyDistributionSignature(path: string, config: DistributionConfig): void;
