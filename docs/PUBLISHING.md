# Publishing Phonect

Phonect ships through two channels:

1. **npm** — `npm install -g phonect` / `npx phonect` (all platforms).
2. **GitHub Releases** — installer downloads (Windows `.exe`, macOS
   `.dmg`, Linux `.AppImage`/`.deb`) built by GitHub Actions.

npm publishing is done by the repository owner (it needs an npm login
with a one-time pass). The GitHub Actions workflows are already in the
repository; note the automation that maintains this repo cannot write
`.github/workflows/*` through its GitHub connection (`403 Resource not
accessible by integration`), so workflow changes are applied by the
owner in the GitHub web UI.

## 1. Publish to npm

The package is published as `phonect` on npm
(https://www.npmjs.com/package/phonect). Publishing a new version needs
the owner's npm account:

```bash
# one time: create an account at https://www.npmjs.com/signup
npm login                 # sign in (2FA code if enabled)

cd phonect
npm test && npm run check # also enforced by prepublishOnly
npm publish --access public
```

Then anyone can install it:

```bash
npm install -g --allow-scripts=phonect,electron phonect
phonect
# or: npx phonect
```

For later versions: bump `version` in `package.json` (or
`npm version patch|minor|major`), then `npm publish` again. npm does not
allow re-publishing the same version.

What the npm package contains: the Electron app (`src/`), the
`phonect` command (`bin/phonect.js`), Phonect's own proprietary engine
(host code plus the device server jar, embedded as
`engine-src/dist/phonect-server.jar.b64` and materialized on install —
no engine download), and a `postinstall` script that verifies the
Electron runtime, fetches pinned checksum-verified bundled adb, and creates the app icon. System adb is only a fallback. `prepublishOnly` refuses
to publish if the shipped jar does not byte-match the committed `.b64`,
so a stale jar can never be published.
(Electron sits in `optionalDependencies`: npm installs it by default for
the CLI, while electron-builder refuses to package apps that list
Electron under plain `dependencies`.)

## 2. Downloadable installer builds

The workflows live in `.github/workflows/` (`ci.yml`, `daily.yml`,
`release.yml`). Every push to `main` (or **Actions → Release → Run
workflow**) builds Windows x64, macOS Apple Silicon (`macos-latest`) +
Intel (`macos-15-intel`) and Linux x64 installers with electron-builder,
materializes the engine server jar from the committed `.b64`, attaches
SHA-256 checksums, and publishes them as the `v<version>` GitHub
Release. If a workflow file itself must change, apply the edit in the
GitHub web UI (the maintainer automation cannot write workflow files).

Note: the release is created/updated for the version in
`package.json`; bump the version for a new release.

## 3. Build installers locally (optional)

```bash
npm ci
node scripts/prepare-publish.mjs  # materialize engine server jar from .b64
npm run icon       # generate assets/icon.png
npm run dist:linux # or dist:win / dist:mac on that OS
```

Artifacts land in `release/`. Windows and macOS installers must be
built on their own OS (or by the GitHub Actions workflow above).
