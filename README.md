<p align="center">
  <img src="images/thor-ui-logo.png" alt="THOR UI" width="640">
</p>

# THOR Forensic Lab UI

Local Electron + React + TypeScript app to configure, run and monitor THOR `--lab` scans of mounted evidence directories on Windows and Linux (developed and exercised on macOS).

## What it does
- **Set up THOR on first start.** A setup dialog asks for the folder that holds the THOR program and, if that folder has no license file, for a Forensic Lab license to import. THOR is not bundled.
- **Scans** are listed with state, findings, scan issues, threads, memory and an **Open** button. Several scans run at the same time, each in its own results folder.
- **CPU budget.** One number says how many threads all scans may use together. A new scan starts with that many threads, the budget caps what running scans use between them, and it can be changed while they run. See [Threads and the CPU budget](#threads-and-the-cpu-budget).
- **Activity** tab of a scan: what every thread is working on, memory and CPU over time, and a way to **skip an element** a thread is stuck on without stopping the scan. See [Skipping an element](#skipping-an-element-a-thread-is-stuck-on).
- **Audit trail** (very detailed, 400 MB to 8 GB per scanned system) can be switched on in Settings. The other outputs (JSON log, HTML report, text log, CSV) are always written.

## Demo
<p align="center">
  <a href="docs/demo/thor-ui-demo.mp4"><img src="docs/demo/thor-ui-demo-poster.jpg" alt="Play the demo video: THOR UI scanning a mounted Windows 11 disk image" width="860"></a>
</p>

A five-minute tour ([watch the video](docs/demo/thor-ui-demo.mp4), 7 MB, no sound): a Windows 11 disk image is mounted read-only and scanned with real THOR through the app. It shows the first-run set-up, pointing the app at the mounted folders and mapping them back to `C:\`, live progress and findings, what every thread is doing, two scans sharing the CPU budget, triage down to the reasons and the raw record, scan issues, the exact THOR command, the results folder and Settings. Nothing is mocked. The captions and callouts are drawn into the recording by `scripts/demo/` (see [scripts/demo/README.md](scripts/demo/README.md)), which can record it again against another image.

## Screenshots
Taken from the running app (`docs/screenshots/`, the scripts that produce them are listed under *Testing the real app*).

| | |
| --- | --- |
| ![Scans with the CPU budget](docs/screenshots/24-scans-cpu-budget.png) | ![Memory and CPU over time](docs/screenshots/25-activity-charts.png) |
| Two scans sharing a CPU budget of 8 threads | Memory and CPU of one scan; the limit follows the budget |
| ![What the threads are doing](docs/screenshots/26-activity-workers.png) | ![First-run setup](docs/screenshots/22-setup-license-needed.png) |
| What each thread is working on (real THOR) | First start: THOR folder, then a license |
| ![A thread that may be hanging](docs/screenshots/27-activity-hanging-simulated.png) | ![Skip dialog](docs/screenshots/28-skip-dialog-simulated.png) |
| An element in progress for 21 minutes (simulated scanner) | Skip the entry or the whole archive (simulated scanner) |

## Run
```bash
npm install
npm run dev        # development
npm test           # unit tests, simulated-scanner tests and design-token contrast tests
npm run build && npm start
```
On the first start a setup dialog asks for the THOR folder and, if there is none in it, a license (see below).

## First start
Without a THOR folder, or with a THOR folder that holds no `.lic` file, the app opens a **Set up THOR** dialog:

1. *THOR program folder* – choose the folder with the THOR executable. The app runs `thor --version` to check it.
2. *Forensic Lab license* – if the folder has no license file, or THOR rejects it, import one. A Forensic Lab license is bound to a host name, so the dialog names this workstation. The file is copied into the THOR folder and checked by running THOR on an empty folder.

"Set up later" closes it for this session; Settings has the same controls. The dialog stays until it is closed, so a license THOR does not accept is explained rather than silently dropped.

## Threads and the CPU budget
THOR can do two things about its CPU use, and neither is "change the number of threads of a running scan":

| What | When | Effect |
| --- | --- | --- |
| `--threads N` | at start only | Number of worker threads. Fixed for the life of the scan. |
| CPU limit (`--cpu-limit` at start, `SetCPULimit` afterwards) | any time, over THOR's command channel | A **system-wide** ceiling, 15 to 100 %: THOR pauses its work while the whole computer is busier than this. |

(Measured numbers are in [docs/integration-note.md](docs/integration-note.md).) So the app has one setting, the **CPU budget** in threads, which defaults to all cores:

- A new scan starts with that many threads (unless you chose a number for it on the New scan page) and with the CPU limit the budget stands for (budget ÷ cores, e.g. 8 of 15 threads is 53 %).
- Every running scan gets the same limit, so the scans share the budget. Two scans each take about half; a third takes a share from both. When one ends the others get the CPU back. Nothing has to be rebalanced by hand.
- Changing the budget on the Scans page (or in Settings) sets the new limit on all running scans at once. The scan page shows the limit as a line next to the CPU use.
- Scans whose threads add up to more than the cores of the computer are flagged: they share the budget, so each runs slower than it would alone.

A scan whose limit is *lower* than another's would be starved while the other is busy, so the app never sets different limits. The live channel is THOR's hidden `--command-pipe` option (the ThorCommand interface); builds without it, or a connection that never opens, leave the scan with the limit it started with, and the scan page says so. `THORLAB_NO_COMMAND=1` turns the channel off.

## Skipping an element a thread is stuck on
**Activity** lists the threads, longest-running first, with the element, how long THOR has been on it, its size and, when THOR names one, the step it is on. An element that has been in progress for **15 minutes** is marked *Hanging?* (after 5 minutes the time turns amber); the header of the scan and the Scans table point at it too. **Skip** asks THOR to stop working on that element and carries on with the rest of the scan. For something inside an archive the dialog offers the entry or the whole archive.

THOR does not log a skipped element, so the app records it itself, at once and before it says the skip worked: a *Skipped by you* entry under Scan issues (the scan then ends as *Completed with issues*), a line in `skipped-elements.jsonl` in the scan's folder, and the run manifest.

## Results of a scan
Each scan has its own folder under the results folder, with explicit file names so the app never has to guess them from THOR's host-name-and-time-stamp defaults:

| File | Content |
| --- | --- |
| `thor.jsonl` | THOR's JSON log; the app reads findings from it |
| `thor.html`, `thor.log` | HTML report and text log |
| `thor.csv` | file hashes and scores (THOR's `--csv`) |
| `audit.jsonl.gz` | audit trail, only when switched on (Settings, or per scan under Advanced) |
| `progress.jsonl` | THOR's progress stream |
| `usage.jsonl` | CPU and memory samples of the scan, taken every few seconds from outside THOR |
| `skipped-elements.jsonl` | elements skipped by the user, only when there are any |
| `run.json`, `process-output.txt` | the app's manifest and THOR's console output |

## Portable builds
`electron-builder.yml` defines the release packages (Windows portable `.exe` and `.zip`, Linux AppImage and `.zip`, macOS `.zip`). Packaged builds run in strict portable mode: settings and results live in a `ThorLabData` folder beside the application and nothing is written to the user profile. GitHub Actions builds, launches and drafts releases (`.github/workflows/`). Everything is described in [docs/releasing.md](docs/releasing.md).

```bash
npm run pack        # unpacked app for this OS in dist/
npm run dist:mac    # or dist:win / dist:linux, built on that OS
npm run smoke       # starts the unpacked build and checks it
```

## Layout
- `src/main/` – scanner integration: `args.ts` (RunConfig → THOR arguments), `pathmap.ts` (`--path-remap`, scope validation), `runner.ts` (queue, lifecycle, cancel, restore, CPU budget, skipping), `command/` (the live channel to THOR: `cert.ts`, `proto.ts`, `channel.ts`), `usage.ts` (CPU and memory sampling), `workers.ts` (what the threads are doing), `progress.ts` (progress stream), `tailer.ts` (incremental JSONL reader), `events.ts` (finding vs. scan issue), `findings.ts` (sort/filter/snapshot index), `detail.ts` (on-demand reads of one finding by log offset, reasons paging), `thor.ts` (version, license files and probe, hidden-flag checks), `paths.ts` (portable mode, free disk space), `localpath.ts`
- `src/shared/` – types and pure helpers shared with the UI (`format`, `issues`, `contrast`, `resources` for the budget, `workers` for levels and the hanging rule, `chart` for chart geometry)
- `src/renderer/` – UI. `styles/tokens.css` (design tokens), `ui/` (reusable components, including `SetupDialog`, `CpuBudget` and the charts), `pages/` (Scans, New scan, Settings, scan detail with `run/` tabs), `lib/` (router, store, hooks)
- `docs/integration-note.md` – verified scanner interfaces and open items
- `docs/screenshots/` – screenshots of the running app
- `docs/demo/` – the demo video and its poster image, recorded by `scripts/demo/`

## Design system
Visual direction follows the Nextron reference slides: near-black blue-green surfaces, cyan as the single brand accent, cool white / blue-grey text, condensed headings, outlined icons, restrained borders.

- Tokens live in `src/renderer/styles/tokens.css` and are checked by `tests/design-tokens.test.ts` (WCAG contrast of text, controls, focus, semantic colours). Replace the sampled starting values with approved Nextron tokens when available.
- Fonts: Roboto, Roboto Condensed and Roboto Mono (SIL OFL), bundled locally through `@fontsource` so the app works offline. They stand in for the Nextron typeface; swap them in `src/renderer/main.tsx` and `tokens.css`.
- Icons: `lucide-react` (outlined). Every status uses icon + label + colour together. Severity icons differ in shape (shield / triangle / circle).
- No logo asset is bundled; the header uses the application name as text.
- Focus is a white 2 px ring, deliberately different from the cyan used for active navigation and selected rows.

## Testing the real app
`scripts/capture.mjs` launches the built Electron app with Playwright against real THOR, using an isolated user-data folder (it never touches your settings or results), and writes screenshots to `docs/screenshots/`. It starts real scans of local folders (read-only) and needs a THOR folder with a license for this workstation:

```bash
npm run build
THOR_DIR=~/Downloads/thor-osx-11.0.0 node scripts/capture.mjs
```
It also records layout measurements at 1366×768, 1280×800, 1440×900 and 1920×1080 and measures the contrast of the rendered text. `scripts/e2e-lib.mjs` holds the shared helpers.

Two shorter scripts cover states that need no real scan: `scripts/capture-states.mjs` (the first-run setup dialog end to end, unavailable license, a clean Completed run, an Interrupted run; it uses small shell-script stand-ins for THOR, the license one emitting the log records the real THOR wrote for a mismatched host) and `scripts/capture-newscan.mjs` (the filled New scan form).

Against real THOR: `scripts/capture-progress.mjs` (progress stream), `scripts/capture-resources.mjs` (two scans sharing a CPU budget, changing it live, the charts, and skipping a real element) and `scripts/e2e-outputs.mjs` (audit trail from Settings, CSV). `scripts/capture-workers.mjs` shows a stuck thread with a **simulated** scanner (`tests/helpers/fake-thor.cjs`), because real THOR does not hang on demand; its screenshots show the interface, not THOR results.

`scripts/demo/record.mjs` records the demo video the same way, with on-screen annotations; it needs the app built, a THOR folder with a license for this workstation and a mounted image. See [scripts/demo/README.md](scripts/demo/README.md).

## Configuration switches
- `THORLAB_PORTAL=1` – shows Customer Portal license retrieval in Settings. It is implemented but not yet verified against a live account, so it is off by default and the UI points to license import instead.
- `THORLAB_NO_COMMAND=1` – starts scans without the live command channel: the CPU limit is then fixed when a scan starts and elements cannot be skipped.
- `THORLAB_USER_DATA`, `THORLAB_E2E_HIDDEN` – used by the test harness only.
