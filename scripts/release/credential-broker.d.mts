export function prepareCredentialBroker(env: NodeJS.ProcessEnv, root?: string): NodeJS.ProcessEnv;
export function packagedAppPath(
  args: string[],
  env: NodeJS.ProcessEnv,
  root?: string,
  arch?: string,
): string;
export function assertBundleNotRunning(bundle: string): void;
export function installCredentialBroker(bundle: string, env: NodeJS.ProcessEnv): void;
