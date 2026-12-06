export interface InstallerLayoutRecord {
  version: 1;
  dsStoreSHA256: string;
  backgroundSHA256: string;
  volumeIconSHA256: string;
}

export interface InstallerSpecification {
  title: string;
  icon: string;
  background: string;
  'icon-size': number;
  window: { position: { x: number; y: number }; size: { width: number; height: number } };
  format: 'UDZO';
  filesystem: 'HFS+';
  contents: { x: number; y: number; type: 'file' | 'link'; path: string; name: string }[];
}

export function installerSpecification(root: string, app: string): InstallerSpecification;
export function verifyInstallerLayout(mountpoint: string, record: InstallerLayoutRecord): void;
export function createBrandedDmg(
  root: string,
  app: string,
  target: string,
  options: { version: string; minimumMacOS: string },
): Promise<InstallerLayoutRecord>;

export function publishInstaller<T>(
  target: string,
  prepare: (staged: string) => Promise<T>,
): Promise<T>;
