# Maintenance

Phonect is maintained as a complete, production-ready product. Quality is
checked continuously, not only at release time:

- **Every push / pull request** — CI runs the static checks and the full unit
  test suite on Windows, macOS and Linux
  ([`.github/workflows/ci.yml`](../.github/workflows/ci.yml)).
- **Every day** — the daily workflow re-runs the same checks on all three
  operating systems, so breakage from upstream changes (Node, Electron,
  runners) is caught within 24 hours even when no code changed
  ([`.github/workflows/daily.yml`](../.github/workflows/daily.yml)).
- **Dependencies** — Dependabot opens update pull requests daily for npm
  packages and GitHub Actions
  ([`.github/dependabot.yml`](../.github/dependabot.yml)); each one must pass
  CI on all platforms before merging.
- **Releases** — every push to `main` builds and publishes installers for
  Windows, macOS (Intel + Apple Silicon) and Linux with SHA-256 checksums
  ([`.github/workflows/release.yml`](../.github/workflows/release.yml)).

## Daily routine

1. Check the daily workflow result; fix any platform failure first.
2. Review new issues and Dependabot pull requests; reproduce, fix, add a
   regression test.
3. Run `npm run check` and `npm test` locally before pushing.
4. Keep commit messages short and in English (for example `fix wifi pairing`,
   `add recording option`).
5. Push to `main`; CI and the release build verify and publish automatically.

## Rules

- All documentation and UI text is in English.
- Screenshots in `docs/screenshots/` are regenerated from the real app with
  `npm run shots` whenever the interface changes.
- No feature ships without tests for its core logic.
- Mirroring uses Phonect's own proprietary engine (`engine-src/`). The
  committed `engine-src/dist/phonect-server.jar.b64` is the source of
  truth for the server jar: CI and npm publish materialize the jar from
  it (`scripts/prepare-publish.mjs`) instead of rebuilding Java, which
  needs an Android SDK that runners do not reliably provide. After
  changing the Java server, rebuild it locally
  (`sh engine-src/build-server.sh`), run `npm run engine:embed`, and
  commit the refreshed `.b64`. adb is the user's system install.
