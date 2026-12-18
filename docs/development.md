# Development

Building, packaging, testing, and how the source is laid out.

- [Building from source](#building-from-source)
- [Portable builds](#portable-builds)
- [Configuration switches](#configuration-switches)
- [Source layout](#source-layout)
- [Design system](#design-system)
- [Tests](#tests)

## Building from source

```bash
npm install
npm run dev        # development
npm test           # unit tests, simulated-scanner tests and design-token contrast tests
npm run build && npm start
```

On the first start a setup dialog asks for the THOR folder and, if there is none in it, a license ([details](setup.md#first-start)).

## Portable builds

`electron-builder.yml` defines the release packages: `.zip` archives for Windows, Linux and macOS. Packaged builds run in strict portable mode: settings and results live in a `ThorLabData` folder beside the application, and nothing is written to the user profile. GitHub Actions builds, launches and drafts releases (`.github/workflows/`). Everything is described in [releasing.md](releasing.md).

```bash
npm run pack        # unpacked app for this OS in dist/
npm run dist:mac    # or dist:win / dist:linux, built on that OS
npm run smoke       # starts the unpacked build and checks it
```

## Configuration switches

**Packaged builds read only two:**

- `THORLAB_NO_COMMAND=1` starts scans without the live command channel. The CPU limit is then fixed when a scan starts, and elements cannot be skipped.
- `THORLAB_SPLASH=0` or `1`: the logo the application shows in the middle of the window when it starts (a video, under four seconds), before it fades out; a click or a key skips it. `0` starts without it. `1` shows it even where it is off by default: with the hidden window of the test harness (`scripts/e2e-splash.mjs` uses that) and with the smoke test.

**Test hooks, development builds only:**

- `THORLAB_PORTAL_URL`, `THORLAB_UPDATE_URL` point the Customer Portal and update-server requests at stand-ins (`scripts/e2e-setup.mjs`). Packaged builds ignore them, so an API key can never be redirected.
- `THORLAB_USER_DATA=<absolute folder>` keeps the settings and the browser profile in that folder instead of the default one. The default results folder does not move with it: choose another in Settings, or name it in that folder's `settings.json`.
- `THORLAB_E2E_HIDDEN` keeps the window hidden, and with it the logo at the start.
- `THORLAB_STANDIN`, and `ELECTRON_RENDERER_URL`, which `npm run dev` sets.

So an environment variable can neither load another page with the bridge to the main process, nor move the settings, nor hide the window of a packaged build. `scripts/smoke-test.mjs` checks that on every packaged build CI makes.

**Locked down in packaged builds:**

- The menu has no Reload and no developer tools, and the developer tools cannot be opened. A development build keeps both under **View**.
- Spellchecking is off (its dictionary would be downloaded from Google). Every permission a page could ask for (camera, location, notifications from the page) is refused.

**The boundary between the page and the main process:**

- Only the application's own page in its own window can call the main process. A call from anything else is refused and logged.
- Another THOR folder (whose program the app runs), and a license file to import or to download THOR for, are taken only when they were chosen in the app's own dialogs, not as a path the page names. *Open folder* for the THOR folder opens a folder, never a file.
- What the page sends for a scan, a search or a page of findings is checked for type and size before it is used.
- A handover export is refused inside an evidence directory, also when the destination is reached through a link or spelled in another case.

## Source layout

- `src/main/`: scanner integration.
  - `args.ts`: RunConfig → THOR arguments, in lab or file scan mode
  - `pathmap.ts`: `--path-remap`, scope validation
  - `runner.ts`: queue, lifecycle, cancel, restore, CPU budget, skipping
  - `command/`: the live channel to THOR (`cert.ts`, `proto.ts`, `channel.ts`)
  - `usage.ts`: CPU and memory sampling. `workers.ts`: what the threads are doing. `progress.ts`: progress stream
  - `tailer.ts`: incremental JSONL reader. `events.ts`: finding vs. scan issue. `findings.ts`: sort/filter/snapshot index
  - `detail.ts`: on-demand reads of one finding by log offset, reasons paging
  - `thor.ts`: version, license files and probe, hidden-flag checks
  - `paths.ts`: portable mode, free disk space. `localpath.ts`
- `src/shared/`: types and pure helpers shared with the UI: `mode` (lab and file scan mode), `format`, `issues`, `contrast`, `resources` (the budget), `workers` (levels and the hanging rule), `chart` (chart geometry).
- `src/renderer/`: the UI. `styles/tokens.css` (design tokens), `ui/` (reusable components, including `SetupDialog`, `CpuBudget` and the charts), `pages/` (Scans, New scan, Settings, scan detail with `run/` tabs), `lib/` (router, store, hooks).
- `docs/integration-note.md`: verified scanner interfaces and open items.
- `docs/screenshots/`: screenshots of the running app.
- `scripts/demo/`: the recorder behind the demo video in the README. The video itself is hosted on GitHub, not in the repository.

## Design system

The visual direction follows the Nextron reference slides: near-black blue-green surfaces, cyan as the single brand accent, cool white and blue-grey text, condensed headings, outlined icons, restrained borders.

- **Tokens** live in `src/renderer/styles/tokens.css` and are checked by `tests/design-tokens.test.ts` (WCAG contrast of text, controls, focus, semantic colours). Replace the sampled starting values with approved Nextron tokens when available.
- **Fonts:** Roboto, Roboto Condensed and Roboto Mono (SIL OFL), bundled locally through `@fontsource` so the app works offline. They stand in for the Nextron typeface; swap them in `src/renderer/main.tsx` and `tokens.css`.
- **Icons:** `lucide-react` (outlined). Every status uses icon, label and colour together. Severity icons differ in shape (shield, triangle, circle).
- No logo asset is bundled; the header uses the application name as text.
- **Focus** is a white 2 px ring, deliberately different from the cyan of active navigation and selected rows.

## Tests

### Unit tests, and what CI runs

`npm test` runs the unit and integration tests.

- The suites of the scan lifecycle (queue, start, live log, progress, cancel, restore, the command channel, the license and flag checks, workflow scans) run a simulated scanner in THOR's place (`tests/helpers/fake-thor.cjs`, `simple-thor.cjs`) on macOS, Linux and Windows.
  - On macOS and Linux, behind shell wrappers under THOR's program names.
  - On Windows, which cannot start a script as a program, through a stand-in file that `src/main/standin.ts` starts (`tests/helpers/standin-thor.ts`). The built app does the same when a test harness sets `THORLAB_STANDIN=1`; a packaged build never does.
- Still on macOS and Linux only: a scanner that ignores SIGINT and SIGTERM, a program file without the execute permission, THOR's program names on those systems, and the workflow engine suite (it runs bash scripts).
- The tests that attach disk images with root or administrator rights run on CI, and elsewhere only with `THOR_UI_PRIVILEGED_TESTS=1`.
- An end-to-end script copies an earlier real scan from `~/Documents/THOR Lab Results` when one can be read (or the one `REAL_RUN` names). Without one it uses fixtures.

### Driving the real app

The scripts launch the built Electron app with Playwright, with an isolated user-data folder: they never touch your settings or results. Run `npm run build` first. `scripts/e2e-lib.mjs` holds the shared helpers; its `launch()` waits until the earlier scans are loaded.

**With real THOR** (`THOR_DIR=<THOR folder with a license for this workstation>`):

```bash
npm run build
THOR_DIR=~/Downloads/thor-osx-11.0.0 node scripts/capture.mjs
```

- `scripts/capture.mjs`: starts real scans of local folders (read-only) and writes screenshots to `docs/screenshots/`. It also records layout measurements at 1366×768, 1280×800, 1440×900 and 1920×1080 and measures the contrast of the rendered text.
- `scripts/capture-progress.mjs`: the progress stream.
- `scripts/capture-resources.mjs`: two scans sharing a CPU budget, changing it live, the charts, and skipping a real element.
- `scripts/e2e-outputs.mjs`: the audit trail from Settings, the CSV.
- `scripts/e2e-scan-steps.mjs` (`DATA=<folder to scan>`, default `/opt/homebrew/Cellar`; `SHOTS=<folder>` saves screenshots): a real scan with a CPU budget of 4 threads.
  - the step names on the scan page and in the Scans table, in THOR's order;
  - archiving with Undo and the Archived filter, still archived after a restart;
  - the order of the row's buttons, Delete turning red under the pointer, the Size column against the folder on disk, no horizontal scrolling at 1280 and 1440 pixels;
  - the delete question with *archive it instead*, *Keep it* and *Delete permanently*, and on macOS a folder that cannot be emptied, then deleted on the second try.
- `scripts/e2e-workflows-real.mjs`: the subdirectory example with real scans, and on macOS the image example with two disk images attached read-only with `hdiutil`, scanned, their reports published and detached by the cleanup step.
- `scripts/capture-workflows.mjs` (macOS): the workflow screenshots, from a real run on the demo images of `scripts/make-demo-images.mjs`. It also checks what THOR reports for each image.
- `scripts/capture-customflags.mjs`: the two custom flags screenshots.
- `scripts/e2e-lite.mjs`: against THOR Lite: the license check, the forms, a long scan with a second one queued behind it, results. Pointed at a full THOR folder it does the same in lab mode. `scripts/capture-lite.mjs` takes the Lite screenshots.
- `scripts/e2e-triage-real.mjs` (`REAL_RUN="<results folder of a finished scan>"`): hiding and marking against a copy of a real scan, compared with a count made straight from the log. `scripts/capture-triage.mjs` takes the four triage screenshots the same way.
- `scripts/e2e-filter-sets-real.mjs` (`REAL_RUN` and `REAL_RUN_2`, two finished scans of different images): filters set in the first, exported, imported into the second. The preview's counts are compared with the log lines that contain the texts and with the list after the import. With `OUT=docs/screenshots` it takes `50-triage-import-preview.png`.
- `scripts/e2e-matching-rules-real.mjs` (`REAL_RUN`, a finished scan): the Matching rules tab over a real log. The counts of every rule (findings, by level, the findings only it matched) are compared with a count of the log made without the app, and so is what hiding the matches of the noisiest rules hides. With `OUT=docs/screenshots` it takes `51-matching-rules.png`.
- `scripts/demo/record.mjs`: records the demo video with on-screen annotations. It needs a mounted image too. See [scripts/demo/README.md](../scripts/demo/README.md).

**With a stand-in scanner or no THOR at all.** CI runs all of these on Linux, and `e2e-quit` and `e2e-crash-mid-scan` on Windows too. [`ci.yml`](../.github/workflows/ci.yml) has the full list, including scripts not described here (`e2e-source-health`, `e2e-handover`, `e2e-cross-scan-search`, `e2e-queue-limit`, `e2e-new-scan-form`, `e2e-settings-page`, `e2e-evidence-text`, `e2e-triage-saving`, `e2e-findings-list`, `e2e-run-tabs`).

| Script | What it checks |
| --- | --- |
| `e2e-activity.mjs` | the list of threads is the last section, below the charts; THOR's own work is an internal task without Skip and not counted as a scan thread; a thread opening an archive skips the archive |
| `e2e-app-log.mjs` | the start and the listed scans are in `logs/app.log`; an unhandled error is written there and shown once; a crashed page is offered a reload; Copy diagnostics |
| `e2e-crash-mid-scan.mjs` | the main process is killed during a scan, THOR keeps scanning; at the next start the scan is Running and followed, cannot be deleted, and Cancel stops THOR |
| `e2e-customflags.mjs` | Settings → Advanced: refusals and why, how the text becomes arguments, THOR's answer, saving and discarding, the Add buttons, the banner on New scan, the flags at the end of a scan's command, a hand-edited settings file. With `THOR_DIR` (or `~/Downloads/thor11-macos-tp`) also against the real THOR, including a real scan with `--no-html --no-csv`; `SKIP_REAL=1` leaves that out |
| `e2e-excludes.mjs` | a pattern that matches the evidence directory is refused before the start; the command shows the patterns as typed; a folder name with a comma reaches THOR quoted; a file scan that looked at nothing is a scan issue |
| `e2e-filter-sets.mjs` | filter sets between two simulated scans of different images: Export (name, description, refused over a file of a scan), the preview of an import (new and skipped filters, what they would hide by level, Warnings said in a warning), Import, one Undo for all of it, the same file twice, a damaged file, a newer format version, a filter that is too short, a scan's `triage.json`, HTML in a file shown as text, all of it after a restart, and an import into a scan that is still running (findings that arrive later are hidden too) |
| `e2e-first-start.mjs` | keys on the start logo, *Set up THOR…* from three places, a malformed or hanging API key, no license issued while the update server cannot be reached, a license issued for a download that then fails, a THOR folder whose THOR does not start, a license file chosen before the folder, Cancel, a download that breaks off (macOS and Linux) |
| `e2e-ipc-boundary.mjs` | a THOR folder or license file the page names is refused, one chosen in the app's dialog is taken; a scan with arguments of the wrong kind is refused; paging out of bounds is clamped |
| `e2e-matching-rules.mjs` | the Matching rules tab over simulated scans: the counts of a rule by level and of the findings only it matched, search, type, sort, HTML in a rule name shown as text; the details of a rule (what hiding its matches does, findings another rule matched too and a finding THOR logged only some reasons of stay, the warning for Warnings, the rules that matched the same findings); Hide matches with Undo, saved in `triage.json`; the rule as a chip on the Findings tab, Review of what it hides, a finding marked relevant there; the rule actions on the reasons of a finding; the Hidden panel; a filter set with a rule, imported into another scan, with one Undo; all of it after a restart; and a rule deactivated while the scan runs |
| `e2e-missing-log.mjs` | the log of a finished scan is deleted: counts kept, marked partial with an error issue, not called clean, `run.json` not rewritten |
| `e2e-newscan.mjs` | the New scan form survives leaving the page and restarting; Clear form; damaged storage; a license without lab mode |
| `e2e-quit.mjs` | closing the window and Quit both ask first; Keep open keeps the scan; Cancel scans and exit stops THOR, then leaves |
| `e2e-results-folder.mjs` | a record cut short, another program's `run.json`, a copied scan folder: the window opens, the good scan is listed, the three folders are named with reasons, no `run.json` is written |
| `e2e-settings-file.mjs` | a file cut short is kept aside and both folders are recovered; values of the wrong kind take defaults and are named; a byte order mark is ignored; a failed first load shows a reason and Try again |
| `e2e-settings-folder.mjs` | a chosen THOR folder is saved at once and the license section describes it, also when an answer about the old folder is still on its way; an imported license goes into the folder in the field |
| `e2e-setup.mjs` | the setup downloads, with stand-ins for the portal and update server; THOR for a license that THOR then turns down, after which the dialog can still be closed |
| `e2e-single-instance.mjs` | a second start on the same profile ends at once, the first window is shown, the scan stays Running |
| `e2e-splash.mjs` | the logo is centred, plays once in under four seconds, fades out; a click or a key skips it; scripts that drive the window do not get it |
| `e2e-start-refusals.mjs` | Start while thor-util updates THOR is refused with the reason at the top; a results folder that cannot be created is named |
| `e2e-triage.mjs` | hiding and marking on a simulated finished scan (`scripts/triage-fixture.mjs`) and a running one: Copy and Filter out, the message and the Hidden button, Undo, the star, M, relevant first under every sort, what is saved, and all of it after a restart |
| `e2e-window-first.mjs` | 30 scans of 4,000 findings: the window says it is loading them, then lists all of them |
| `e2e-workflows.mjs` | a workflow built in the editor (Find folders, For each, THOR scan, Publish reports); one scan per folder with the Workflow label; a publication that runs into an existing file fails and its retry publishes without another scan; export and import; the app killed while a command sleeps, then *outcome unknown* |

All scripts are in `scripts/`. Also there:

- `capture-states.mjs`: the first-run setup dialog end to end, an unavailable license, a clean Completed run, an Interrupted run. Shell-script stand-ins for THOR; the license one emits the log records the real THOR wrote for a mismatched host.
- `capture-newscan.mjs`: the filled New scan form. `capture-version.mjs`: the version warning, with a stand-in THOR that reports 10.7.32.
- `capture-workers.mjs`: a stuck thread with a **simulated** scanner (`tests/helpers/fake-thor.cjs`), because real THOR does not hang on demand. Its screenshots show the interface, not THOR results.

The workflow engine itself is covered by `tests/workflow-*.test.ts`, with real shells and the simulated scanner.
