# Releasing THOR UI

Portable builds for Windows, Linux and macOS are produced by GitHub Actions (`.github/workflows/`). This guide covers what is
built, how "portable" works, how to cut a release, how to add signing later, and what has to be checked on real hardware
before a draft release is published.

## What a release contains

| Platform | Artifacts | Notes |
| --- | --- | --- |
| Windows x64 | `thor-ui-<v>-win-x64.zip` | The unpacked app: extract it into its own folder and run `thor-ui.exe`. |
| Linux x64 | `thor-ui-<v>-linux-x64.zip` | The unpacked app: extract it into its own folder and run `thor-ui`. |
| macOS arm64 | `thor-ui-<v>-mac-arm64.zip` | Contains `THOR UI.app`. |
| all | `SHA256SUMS.txt`, build-provenance attestation | Verify downloads before use. |

Releases up to 0.3.2 also carried two single files, `thor-ui.exe` (a self-extracting portable executable that unpacks to a temp folder
on every start, a few seconds slower, and that some antivirus products flag) and `thor-ui.AppImage` (needs FUSE 2). They were dropped so
that every system has one kind of download. `src/main/paths.ts` still finds the data folder when the app is started from either, so a
target for them can be added back in `electron-builder.yml` and in `release.yml` (the smoke test takes the path of any executable).

THOR itself is not bundled: the analyst points the app at their own THOR folder in Settings. Adding more targets (Windows/Linux
arm64, macOS x64) is a one-line change in `electron-builder.yml` and the matrix in `release.yml`; THOR's binary names are the
same on every architecture.

## Portable mode (strict)

A packaged build keeps **everything beside the application**, in a `ThorLabData` folder, and writes nothing to the user profile:

- settings, the browser profile and logs: `ThorLabData/`
- default results folder: `ThorLabData/results/`
- paths that point inside the application folder (for example the THOR folder next to the app) are saved relative to it, so
  the whole folder can be copied to another drive or get a new drive letter and everything still resolves; earlier runs are
  restored from wherever their folder now lives

"Beside the application" means: the folder of the unpacked executable (Windows, Linux) or of the `.app` bundle (macOS). Someone who
used a single file of an earlier release moves the `ThorLabData` folder that was beside it into the folder of the unpacked app.
Consequences:

- The location must be writable. If it is not, the app says so and quits instead of silently writing to the profile.
- macOS: do not run the app straight from the download. Gatekeeper runs quarantined apps from a read-only temporary copy; move
  the `.app` to its own folder in Finder first. Avoid `/Applications` (a `ThorLabData` folder would be created there).
- Development runs (`npm run dev`) are not portable; they use the normal user-data folder.

Checked on macOS with `scripts/portable-check.mjs` (see *Local builds*): data folder placement, relative settings, moving the folder,
restoring a run, a read-only location, and no files left in `~/Library`. Not yet checked on Windows and Linux.

## Cutting a release

1. Set the new version in `package.json` (artifact names and the tag check use it) and write the release notes in `docs/releases/v<version>.md`
   (the draft release uses that file; without it GitHub generates notes from the merged pull requests). Merge to `main` once CI is green.
   A pull request that changes `electron-builder.yml`, `package.json`, the smoke test or `release.yml` also runs `release.yml`, which builds and
   launches every package without releasing anything. It does not cover code signing: electron-builder skips signing in every pull request
   build, which is why step 2 exists.
2. Rehearse on `main`: run the Release workflow by hand (`gh workflow run release.yml --ref main`, or Actions → Release → Run workflow). It takes
   the same path as a tag build, signing included when the secrets exist, and releases nothing. Wait for it to pass. Its last job (checksums,
   attestation, draft release) runs only for a tag, so the tag itself is the first run of that job.
3. Tag the commit on `main` and push the tag: `git tag v0.1.0 && git push origin v0.1.0`.
4. `release.yml` builds each platform on its own OS, runs the tests, **launches every package** (`scripts/smoke-test.mjs`), uploads the artifacts and drafts a GitHub Release with the notes, the assets and `SHA256SUMS.txt`.
5. Do the validation below on real machines. Publish the draft only afterwards (mark it a pre-release if it should not become "latest").

`workflow_dispatch` builds the same artifacts without creating a release (download them from the run).

## What the pipelines check, and what they cannot

- `ci.yml` (every push and pull request): type check and unit tests on Ubuntu, Windows and macOS; then packages the app on each OS and
  starts it. The start-up check renders the real UI, calls the preload bridge and one IPC round trip, and fails on any console error.
  It works with the release fuses on.
- Not covered: real THOR scans. THOR is licensed software and is not available to CI. The scenarios in `scripts/capture*.mjs` run on a
  workstation with THOR and a license for that host.

## Signing (switched off until secrets exist)

Unsigned builds work but trigger SmartScreen (Windows) and Gatekeeper (macOS) warnings. Add these repository secrets to sign;
`release.yml` already passes them to the right job and does nothing when they are empty.

| Secret | Platform | Purpose |
| --- | --- | --- |
| `MAC_CSC_LINK`, `MAC_CSC_KEY_PASSWORD` | macOS | Developer ID Application certificate (`.p12`, base64) and its password |
| `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` | macOS | Notarization (turns on `-c.mac.notarize=true`) |
| `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD` | Windows | Authenticode certificate (`.pfx`) and its password |

Azure Trusted Signing is an alternative for Windows; it needs `win.azureSignOptions` in `electron-builder.yml` and Azure secrets,
which are not wired yet. A stable macOS signing identity matters beyond Gatekeeper: macOS ties the Full Disk Access grant that
THOR needs to the app's identity, so unsigned rebuilds lose it. Unsigned macOS builds are ad-hoc signed so they launch on Apple
silicon; users remove the quarantine flag (`xattr -dr com.apple.quarantine "THOR UI.app"`) or open via right-click.

Hardening to do when convenient: pin the actions in the workflows to commit SHAs (Dependabot is configured for them), and enable
`electronFuses.enableEmbeddedAsarIntegrityValidation` after testing it on all three platforms.

## Local builds

```bash
npm run pack          # unpacked app for this OS into dist/ (fast; used by CI)
npm run dist:mac      # or dist:win / dist:linux: the release artifacts for that platform (build on that OS)
npm run smoke         # starts the unpacked build and checks it (Linux: xvfb-run -a npm run smoke)
```

Portable-mode end-to-end check (macOS/Linux): build with the debugger fuse on, then run the script against that build.

```bash
npx electron-builder --dir -c.electronFuses.enableNodeCliInspectArguments=true -c.directories.output=/tmp/unfused
node scripts/portable-check.mjs "/tmp/unfused/mac-arm64/THOR UI.app/Contents/MacOS/THOR UI"
```

Cross-building from macOS works for the Linux `zip` and the Windows `zip`.

## App icons

electron-builder takes the icons from `build/` as they are: `icon.icns` (macOS), `icon.ico` (Windows: the exe) and
`icons/<size>x<size>.png` (Linux). The app also shows `icons/512x512.png` as its window icon on Linux and Windows. All of them are generated from `build/icon-source.png` by `node scripts/make-icons.mjs` (ImageMagick 7 and, for the `.icns`,
macOS's `iconutil`). Run it only when the artwork changes and commit the results. macOS gets a rounded shape with margin and shadow
(its icon grid); Windows and Linux fill their canvas.

A Linux executable cannot carry an icon the way a Windows `.exe` does, and the unpacked Linux `.zip` has no launcher entry, so there the
window shows `icons/512x512.png`, which the app loads.

## Validation before publishing a draft (real hardware, real THOR)

Windows (`.zip`):

- [ ] Starts from a USB drive and from a folder with spaces; `ThorLabData` appears beside it; nothing in `%AppData%`.
- [ ] Settings → THOR folder → license check accepts a license for that host.
- [ ] Scan with a `C:\` mapping on a mounted image: findings show `C:\…`; log is read **while THOR is still writing it** and the
      final counts equal the log (file sharing is the main open Windows risk).
- [ ] The progress bar moves (`progress.jsonl` is read while THOR writes it) and shows the reached coverage after a cancel.
- [ ] Cancel: THOR is terminated (no graceful signal on Windows), the run shows Cancelled with partial results.
- [ ] Copy the folder to another drive letter: settings and earlier runs still resolve.

Linux (`zip`) on Ubuntu 22.04 and 24.04 and the distribution the lab uses:

- [ ] Ubuntu 24.04+ restricts the Chromium sandbox for unpackaged apps. If the window does not open, use the `zip`, run
      `sudo chown root chrome-sandbox && sudo chmod 4755 chrome-sandbox` once, or start with `--no-sandbox` (acceptable here because the app
      only loads its own local UI).
- [ ] Scan of a mounted image with `/` mapping; the progress bar moves; cancel (SIGINT) keeps partial results and the reached coverage.

macOS (arm64):

- [ ] Opens after moving the `.app` out of Downloads; Full Disk Access granted to the app; scan with `C:` mapping.
- [ ] Unsigned: the quarantine/right-click steps above work; signed: no warning.
