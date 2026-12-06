# macOS installer design

The macOS installer uses a 720 × 480 Finder window with the BirdSQL app on the left and an Applications shortcut on the right. The light petrol-and-mint background explains the drag-to-install action and opening the copied app. Only those two items are visible. The disk uses BirdSQL's existing icon.

The artwork is in `branding/installer/background.svg`, with committed 1× and 2× PNG exports. The build combines those into a Retina TIFF. Release machines use the committed exports and do not need an image renderer. To regenerate them after editing the SVG, use librsvg:

```sh
rsvg-convert -w 720 -h 480 branding/installer/background.svg -o branding/installer/background.png
rsvg-convert -w 1440 -h 960 branding/installer/background.svg -o branding/installer/background@2x.png
```

The palette comes from BirdSQL's existing icon: petrol `#19434D`, pale mint `#E7F0ED`, teal `#398779`, and a light `#F5F9F8` surface. Helvetica Neue provides clear installation copy. Keep the icon centers at `(210, 250)` and `(510, 250)` when changing artwork; these are real Finder icons, not images painted into the background.

## Preview without a release certificate

```sh
yarn install --immutable
yarn installer:preview
```

Optionally pass a different existing signed `BirdSQL.app` path. The command copies that app into an ignored preview DMG under `verification/installer/`. It checks the app's content, permissions, symlinks and signature, preserves the source installation, and records the actual copied application version. The preview DMG is unsigned and must not be published as a release. Open it in Finder to review the layout, then eject it. No app launch or installation is required for a visual check.

## Release integration

`scripts/release/installer.mjs` uses the pinned, build-only `appdmg` dependency. The Yarn patch adapts its background image reader to the asynchronous file API in `image-size` 2. Finder metadata is written directly. Yarn permits compilation of its two native metadata dependencies, `fs-xattr` and `macos-alias`. Run `yarn installer:preview` on macOS to validate the mounted disk image after changing these dependencies.

The existing `yarn distribution notarize` workflow calls this builder after app notarization/stapling and before DMG signing/notarization. Signing, notarization, stapling and Gatekeeper checks run against a private attempt path; the final DMG is published atomically only after they pass. A failed attempt can be retried without overwriting a release. The builder stages a copy of the app, verifies the mounted compressed image against the original, and refuses to overwrite an existing installer. It verifies that only BirdSQL and the correct Applications link are visible. The release manifest records hashes for the Finder layout, Retina background and disk icon; `yarn distribution verify` compares them on a mounted image. Existing release manifests without the new layout record keep their historical verification behavior.

The signed application, credential helper, certificate pin, updater key and previously published releases are not modified by the styling step. Published releases remain immutable. Build and notarize a new release on the original signing Mac through [Distribution](DISTRIBUTION.md), then publish its versioned files using the established website workflow.
