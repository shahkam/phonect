# Publishing Phonect

Phonect ships through two channels:

1. **npm** — `npm install -g phonect` / `npx phonect` (all platforms).
2. **GitHub Releases** — installer downloads (Windows `.exe`, macOS
   `.dmg`, Linux `.AppImage`/`.deb`) built by GitHub Actions.

Both need one-time manual steps by the repository owner, because the
automation that maintains this repo cannot publish to npm and cannot
write GitHub Actions workflow files (the GitHub connection returns
`403 Resource not accessible by integration` for `.github/workflows/*` —
that is also why downloadable builds do not exist yet).

## 1. Publish to npm

The package name `phonect` was free on npm when last checked
(`npm view phonect` → 404). Publishing needs an npm account:

```bash
# one time: create an account at https://www.npmjs.com/signup
npm login                 # sign in (2FA code if enabled)

cd phonect
npm test && npm run check # also enforced by prepublishOnly
npm publish --access public
```

Then anyone can install it:

```bash
npm install -g phonect
phonect
# or: npx phonect
```

For later versions: bump `version` in `package.json` (or
`npm version patch|minor|major`), then `npm publish` again. npm does not
allow re-publishing the same version.

What the npm package contains: the Electron app (`src/`), the
`phonect` command (`bin/phonect.js`), and a `postinstall` script that
downloads the Phonect mirroring engine (checksum-verified) for the
user's platform. If the download fails, the install still succeeds and
the engine is fetched on first launch or via `phonect --fetch-engine`.
Set `PHONECT_SKIP_ENGINE=1` to skip the download during install.
(Electron sits in `optionalDependencies`: npm installs it by default for
the CLI, while electron-builder refuses to package apps that list
Electron under plain `dependencies`.)

## 2. Enable downloadable installer builds

The workflows already exist in this repository checkout under
`.github/workflows/` (`ci.yml`, `daily.yml`, `release.yml`) but must be
added to GitHub by hand once:

1. Open https://github.com/shahkam/phonect and sign in as the owner.
2. **Add file → Upload files**, and upload the three files keeping
   their paths:
   - `.github/workflows/ci.yml`
   - `.github/workflows/daily.yml`
   - `.github/workflows/release.yml`
   (Dragging the `.github` folder into the upload page keeps the paths.
   Alternatively use **Actions → New workflow → set up a workflow
   yourself** and paste each file's contents.)
3. Commit to `main`. That push triggers the **Release** workflow
   (it also runs on every later push to `main`, or manually via
   **Actions → Release → Run workflow**).
4. The workflow builds Windows x64, macOS arm64 + x64 and Linux x64
   installers with electron-builder, attaches SHA-256 checksums, and
   publishes them as the `v<version>` GitHub Release — the download
   links in the README then work.

Note: the release is created/updated for the version in
`package.json`; bump the version for a new release.

## 3. Build installers locally (optional)

```bash
npm ci
npm run engine     # fetch the Phonect engine + adb into ./engine
npm run icon       # generate assets/icon.png
npm run dist:linux # or dist:win / dist:mac on that OS
```

Artifacts land in `release/`. Windows and macOS installers must be
built on their own OS (or by the GitHub Actions workflow above).
