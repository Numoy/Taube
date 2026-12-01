export function verifyUpdaterSignature(bytes: Uint8Array, signature: string, publicKey: string, version: string): void;
export function updateManifest(version: string, url: string, signature: string, notes: string, date: string): { version: string; notes: string; pub_date: string; platforms: Record<string, { url: string; signature: string }> };
