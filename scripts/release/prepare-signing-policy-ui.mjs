import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';

const pin = JSON.parse(readFileSync('.birdsql-signing.json', 'utf8'));
if (
  pin.name !== 'BirdSQL Local Signing' ||
  !/^[A-Fa-f0-9]{40}$/.test(pin.identity) ||
  !pin.keychain?.startsWith('/')
)
  throw new Error('Invalid dedicated signing identity.');
const directory = resolve('.tools/signing-policy');
const bundle = join(directory, 'BirdSQL Signing Setup.app');
mkdirSync(join(bundle, 'Contents/MacOS'), { recursive: true, mode: 0o700 });
const argumentsText = JSON.stringify(['signing-key-access', 'harden', pin.identity, pin.keychain]);
const original = readFileSync('scripts/release/SigningKeyAccess.swift', 'utf8');
if (!original.includes('let arguments = CommandLine.arguments'))
  throw new Error('The reviewed key-policy entry point changed.');
writeFileSync(
  join(directory, 'Policy.swift'),
  original
    .replace('@main\n', '')
    .replace('let arguments = CommandLine.arguments', `let arguments = ${argumentsText}`),
);
writeFileSync(
  join(directory, 'main.swift'),
  `import AppKit
import Darwin

freopen(${JSON.stringify(join(directory, 'result.log'))}, "w", stdout)
freopen(${JSON.stringify(join(directory, 'error.log'))}, "w", stderr)
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 520, height: 160), styleMask: [.titled, .closable], backing: .buffered, defer: false)
window.title = "BirdSQL Signing Setup"
let message = NSTextField(wrappingLabelWithString: "Approve the macOS request for BirdSQL Local Signing. This protects the signing key; it does not read database passwords.")
message.frame = NSRect(x: 24, y: 28, width: 472, height: 96)
window.contentView?.addSubview(message)
window.center()
window.makeKeyAndOrderFront(nil)
app.activate(ignoringOtherApps: true)
DispatchQueue.global().async {
    do {
        try SigningKeyAccess.main()
        fflush(stdout)
        DispatchQueue.main.async { message.stringValue = "BirdSQL signing-key protection saved. This window can be closed." }
    } catch {
        FileHandle.standardError.write(Data("Signing-key protection failed.\\n".utf8))
        exit(1)
    }
}
app.run()
`,
);
writeFileSync(
  join(bundle, 'Contents/Info.plist'),
  '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>local.birdsql.signing-policy</string><key>CFBundleExecutable</key><string>signing-key-access</string><key>CFBundleName</key><string>BirdSQL Signing Setup</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>',
);
execFileSync(
  '/usr/bin/swiftc',
  [
    '-module-cache-path',
    join(directory, 'cache'),
    join(directory, 'Policy.swift'),
    join(directory, 'main.swift'),
    '-o',
    join(bundle, 'Contents/MacOS/signing-key-access'),
  ],
  { stdio: 'inherit' },
);
console.log(bundle);
