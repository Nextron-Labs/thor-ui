<p align="center">
  <img src="images/thor-ui-logo.png" alt="THOR UI" width="640">
</p>

# THOR UI

A desktop app for Windows, Linux and macOS that sets up, runs and watches THOR 11 scans of mounted evidence: findings, progress, CPU and memory, and what every thread is doing, all live in one window. [Workflows](docs/workflows.md), in beta, take it from one scan to many: find the disk images or take a host list, prepare each target with your own commands, scan it, publish the reports and clean up. It uses THOR's `--lab` mode (several scans at once) when the license has it, and it works with THOR Lite too ([how](#thor-lite-and-licenses-without-lab-mode)).

> **It works well only with THOR 11.** The app reads THOR 11's log format and starts THOR with the flag names of version 11, so earlier versions (10.x) are not supported: scans may not start, or may show no findings. See [THOR versions](#thor-versions).

https://github.com/user-attachments/assets/c2771cc7-400c-45b5-8f4c-e29f140583c3

A five-minute tour (no sound): a Windows 11 disk image is mounted read-only and scanned with real THOR through the app. Nothing is mocked.

How THOR UI, THOR and THOR Lite play together (an 84-second animation, no sound; the data in it is illustrative):

https://github.com/user-attachments/assets/3b411505-d6d8-4e44-9d2b-2e448443963d

## Why use it instead of the command line?

THOR on the command line is powerful, but a forensic lab run is long, and while it runs the console tells you little: lines scroll past, the findings are in a log you have to open or grep, and you cannot tell what the scanner is busy with or whether it is stuck. Running several images in parallel means several terminals competing for the same CPU. This app keeps THOR doing the scanning and adds what the console cannot give you:

- **One place for all your scans.** Queue, run, cancel and reopen scans of several images side by side. Each scan has its own results folder with predictable file names, and earlier scans are still listed after a restart. The Scans table shows how much disk space each scan's results take; archive the scans you are done with, or delete them ([details](#archiving-and-deleting-scans)).
- **See findings while the scan runs.** Alerts, warnings and notices appear as THOR logs them, sortable and filterable, each with its reasons and the raw record. No waiting for the HTML report, no `jq` on a JSONL file.
- **Know where the scan stands.** Progress, elapsed time, findings counts and scan issues at a glance, for every scan.
- **Control the CPU of running scans.** THOR fixes the number of threads at start. The app gives all scans one shared CPU budget that you can change while they run.
- **Rescue a scan instead of restarting it.** When one thread is stuck on a huge or pathological file, skip just that element and let the rest of the scan carry on.
- **Many targets, one workflow (beta).** A workflow finds the targets (files, folders, a host list), prepares each one with your own commands, scans it with THOR, publishes the reports and cleans up, with retries, pause and stop, and a record of every step ([details](#workflows)).
- **No command line to assemble.** A form builds the THOR call, including the path mapping of a mounted image back to `C:\` or `/`, checks it before the start, and shows the exact command it ran. Flags the form does not cover go under Settings → Advanced and are added to every scan ([details](#custom-flags-for-every-scan)).

## Features the command line does not have

| | Command line | THOR UI |
| --- | --- | --- |
| **Several scans** | one per terminal, managed by hand | a Scans list with state, findings, scan issues, threads and memory; a queue with a limit on concurrent scans |
| **CPU use** | `--threads` fixed at start; parallel scans fight over the cores | one **CPU budget** shared by all running scans, changeable live; overcommitted scans are flagged ([details](#threads-and-the-cpu-budget)) |
| **Performance** | none | **memory and CPU graphs** of every scan over time, with the active CPU limit drawn in |
| **What the threads do** | not visible | **Activity** lists every thread with the element it is on, for how long, its size and step; long-running elements are marked *Hanging?* |
| **A stuck element** | wait, or kill the whole scan | **Skip** that one element (or its whole archive) from one thread; the skip is recorded under Scan issues ([details](#skipping-an-element-a-thread-is-stuck-on)) |
| **Findings** | scroll the console, open the report, or grep the JSON log | live findings table: filter by level and module, search, sort by score; a details panel with reasons, context and raw JSON; a circled ! after the message when THOR reported an issue for that finding (for example a log line it had to cut off), which the tooltip and the top of the details spell out; **hide what is noise** (select text, Filter out) and **mark what matters** (relevant findings come first), both saved with the scan ([details](#hiding-noise-and-marking-what-matters)) |
| **Scan issues** | mixed into the log | errors and warnings about the scan itself, kept apart from findings; every object a kind of issue names can be listed and copied |
| **Progress** | text lines | a progress bar that counts files, never claims 100 % early, and keeps the reached coverage after a cancel; before the first file is done it says what THOR is doing: *Loading signatures*, *Counting files*, *Gathering file information* |
| **Evidence paths** | write `--path-remap` by hand | pick the mounted folder and its original location; findings show the original paths |
| **Many targets** | a shell loop around mount, scan, copy and unmount, restarted by hand when one fails | **workflows** (beta): find files or folders or take a host list, run your commands to prepare each target, scan, publish the reports without overwriting anything, clean up; failed items are skipped or wait for you, failed steps are retried without repeating what is still good, and a restart shows what was in progress ([details](#workflows)) |
| **Reproducibility** | your shell history | each scan keeps its configuration, the exact THOR command (copyable), THOR's console output and a manifest |
| **Set-up** | find THOR, place the license | a first-start dialog checks the THOR folder, imports and verifies the license, and finds out what it covers (Forensic Lab or THOR Lite) |

## Getting started

1. **Download** the build for your system from the [**Releases page**](https://github.com/Nextron-Labs/thor-ui/releases) (take the latest release). Take the archive for your system:

   | System | File |
   | --- | --- |
   | Windows x64 | `thor-ui-<version>-win-x64.zip` (contains `thor-ui.exe`) |
   | Linux x64 | `thor-ui-<version>-linux-x64.zip` (contains `thor-ui`) |
   | macOS (Apple silicon) | `thor-ui-<version>-mac-arm64.zip` (contains `THOR UI.app`) |

   Releases up to 0.3.2 also had a single file, `thor-ui.exe` and `thor-ui.AppImage`; they are gone, every system has the ZIP archive only.

   Check it against `SHA256SUMS.txt` from the same release (`sha256sum -c SHA256SUMS.txt`, on macOS `shasum -a 256 -c SHA256SUMS.txt`).
2. **Extract it into its own, writable folder.** Nothing is installed: the app keeps its settings and default results in a `ThorLabData` folder beside it. On macOS move the `.app` out of Downloads first (not into `/Applications`). If you used the single file of an earlier release, move the `ThorLabData` folder that was beside it into the folder you extracted, and the settings and earlier scans are found again.
3. **Start it.** The builds are not signed yet. On Windows, SmartScreen warns on the first start: *More info*, then *Run anyway*. On Linux, start `thor-ui` in the extracted folder (`chmod +x thor-ui` first if your archive tool dropped the permission). On macOS, open the app with a right-click, or run `xattr -dr com.apple.quarantine "THOR UI.app"`; grant it Full Disk Access if it has to read protected locations.
4. **Point it at THOR.** THOR is not included. You need **THOR 11** (earlier versions are not supported, see [THOR versions](#thor-versions)) and a license issued for this workstation's host name: a **Forensic Lab license** for lab mode, or THOR Lite's free license ([what changes without lab mode](#thor-lite-and-licenses-without-lab-mode)). The setup dialog asks for the THOR folder and, if it holds no license, for the license file ([details](#first-start)).
5. **Start a scan.** Mount the evidence read-only, open **New scan**, choose the mounted folder, optionally map it to its original location (`C:\`, `/`), and start. Findings, progress and Activity fill in while it runs. The form keeps what you entered, so the next scan starts from the same values, except the host name, the evidence directories and the original locations, which belong to the system just scanned and are cleared after each start (**Clear form** empties the rest, and can be undone).

Release notes for each version are in [docs/releases/](docs/releases/).

## THOR versions
The app is built for **THOR 11** and works well only with it:
- **The log.** It reads THOR 11's JSON log: structured records (`THOR assessment`, `THOR message`) with the schema of version 11. Earlier versions log in other formats (text by default, and JSON records of another shape), so findings would be missing or wrong.
- **The flags.** It starts THOR with the flag names of version 11, some of them new or renamed there (`--target-os`, `--path-remap`, `--file-size-limit`, `--deep`). A build that does not know a flag stops with a usage error, which fails the scan.
- **Two hidden flags.** Progress and what the threads are doing come from `--progress-output`, and the live CPU limit and skipping from `--command-pipe`. They are not part of THOR's documented options and may change between builds. Before each scan the app checks that the THOR it runs knows them; if not, or if THOR cannot set the channel up, the scan runs without those features.
- **Which builds were tried.** 11.0.0-dev.260609 and 11.0.0-dev.261013080655 (the full build and THOR Lite), on macOS with Apple silicon, and everything works with them, the live command channel included. That channel has two versions, which THOR does not announce: the app tells them apart by looking in the THOR executable and speaks the one it finds ([details](docs/integration-note.md)).

The app does not refuse another version, but it warns: Settings, the first-start dialog and the New scan page say when the THOR in the chosen folder is not version 11 (an older one "is not supported", a newer one "is newer than this app was tried with"). Scans can still be started.

| | |
| --- | --- |
| ![Version warning in Settings](docs/screenshots/32-version-warning-settings.png) | ![Version warning in the first-start dialog](docs/screenshots/34-version-warning-setup.png) |
| Settings, with a stand-in THOR 10.7.32 | The first-start dialog |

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
| ![A workflow in the editor](docs/screenshots/41-workflow-editor-command.png) | ![A workflow run](docs/screenshots/46-workflow-run-done.png) |
| A workflow in the editor: a mount command for each disk image (real THOR) | Its run: six images, one damaged and skipped, with an open action (real THOR) |

## Building from source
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
2. *License* – if the folder has no license file, or THOR rejects it, import one. A license is bound to a host name, so the dialog names this workstation. The file is copied into the THOR folder and checked by running THOR on an empty folder; that check also finds out what the license covers ([see below](#thor-lite-and-licenses-without-lab-mode)).

**No THOR and no license yet?** Enter a Customer Portal API key (portal: *My Settings › API Key*) in the setup dialog, or under Settings › License. The app then
1. looks for a Forensic Lab license for this workstation's host name and downloads it; if there is none, you pick a contract with free licenses and one license is issued (only after you click, since it uses contract capacity). Before it issues one, the app checks that the update server can be reached, so a proxy or firewall that keeps it away does not cost a license. Issuing itself cannot be cancelled once it has started (the portal may have issued the license when the answer is lost); everything before and after it can;
2. downloads THOR 11 for this platform, with signatures, from the update server (which asks for the MD5 hash of that license) into a `THOR` folder and uses it: `ThorLabData/THOR` beside the app in the portable (packaged) build, the app's user-data folder otherwise. The setup dialog and Settings show that folder (with an *Open folder* button) before and after the download, together with which edition, version and channel came down (the choice of channel included); the app keeps that note in the folder as `.thorlab-download.json`.

If THOR cannot be downloaded after a license was issued (the channel has no THOR 11 for it, the connection breaks off, Cancel), the license is kept in that `THOR` folder and the message says so and where. Trying again finds it in the portal and downloads it again; no further license is used, and the setup says it is the license issued earlier in the session.

A new download replaces the old package in that folder (the programs, `signatures`, `docs`, `tools`) and takes over everything else in it: licenses, `custom-signatures`, `config`, plugins, reports THOR wrote there. Where both have a file of the same name, the new package's wins. A download that was interrupted by closing the app leaves nothing behind: its staging folder is removed at the next start, and a previous THOR folder kept there for a rollback is put back.

Requests to the portal and the update server go through the system's proxy settings and certificate store, as a browser's do. A portal that does not answer within 30 seconds, or a lookup cancelled with *Cancel*, ends with a message. An API key with a character keys do not have (a space, a line break, a typographic quotation mark) is refused without being repeated on screen.

**A license file but no THOR?** Choose the license file in step 2 and click *Download THOR for this license* (Settings › License has the same). A license can only be told apart by asking, so the update server is asked for THOR first and, if the license is not valid for it, for THOR Lite. The first download the license is accepted for is used, and the app shows which edition, version and channel it got.

**Which channel.** The channel is your choice and nothing falls back to the other one on its own. By default the tech preview is used (`channel=techpreview`, thor-util's default). Tick *Development release* for the development version of the tech preview (`channel=development`, what `thor-util --dev` asks for). Both ask for `version=^11.0.0-0`, so THOR 10 is never taken. While THOR 11 is not in the tech preview itself, only the development release has it. Every request is `GET /api/v2/products/download?product=…&channel=…&version=^11.0.0-0&with=signatures-thor[-lite]&lic=<MD5 of the license file>`; if nothing is accepted, the message lists the answer for each. To use a THOR folder you already have instead (it may hold your own configuration and rules), choose that folder; the license file you chose is copied into it as soon as THOR in that folder starts, and the license step says so.

If a THOR folder is set and THOR in it starts, only the license is fetched. If THOR there does not start (a missing execute permission, a build for another system, a file the system holds back), THOR is downloaded into the app's own `THOR` folder and that folder is used; the other folder is left as it is. The key is used for these requests only and is never saved.

"Set up later" closes it; **Set up THOR…** opens it again (on the Scans page while there are no scans, in the banner on New scan, and under Settings › Scanner while THOR is not set up). The dialog stays until it is closed, so a license THOR does not accept is explained rather than silently dropped. It waits for the logo at the start: a key or a click that skips the logo does nothing else.

In **Settings**, a THOR folder you choose is used at once (as in the set-up dialog), so the scanner, the license and the signatures below it always belong to the folder in the field, and a license you import is copied into that folder and checked there. The other settings wait for **Save changes**.

## Keeping THOR and its signatures current

**Settings → Scanner** shows the age of the signature set in days (the screen at the start shows it too, under the logo; in Settings it turns amber after 14 days) and has two buttons that run `thor-util` in the THOR folder, with its last line shown while it works and its whole output afterwards:

- **Update signatures** runs `thor-util update`: the newest signatures only.
- **Upgrade THOR and signatures…** asks first, naming the program it replaces, the THOR folder and the channel, then runs `thor-util upgrade`: the THOR program files and the signatures; your configuration is kept. The result says what changed ("THOR: 11.0.0-dev.260527143559 → 11.0.0-rc.2. Signatures: 1.260531.53229 → 1.261012.161123."), and the license is checked again with the new program.

Upgrade always passes `--version ^11.0.0-0`. Without it thor-util takes the newest stable release, which is THOR 10 today and would replace THOR 11. With a version constraint thor-util looks in the stable channel, so while THOR 11 is only in the development release, tick *Development release* (the same choice as for the first download, `--dev`); without it the update server answers "No matching version found" and the app says what to do. Nothing falls back from one channel to the other on its own.

Both buttons are off while a scan runs, and the app refuses to start a scan while thor-util works, because it replaces files a scan uses; a scan that was already waiting in the queue stays there and starts when thor-util has finished, and a download from the setup dialog waits as well. Quitting while thor-util works asks first, as it does for running scans: stopping thor-util can leave the THOR folder half updated. *Stop* ends thor-util; run it again to finish. The buttons are also there when THOR in the folder does not start, since an upgrade is then the repair. In a THOR Lite folder the program is `thor-lite-util`; the app finds it through the package manifest. The owner of the license, which thor-util names in its output, is not shown.

## THOR Lite and licenses without lab mode
What the license covers decides how the app starts THOR. THOR checks its license against the flags it is started with and refuses a flag the license does not include ("The current license type doesn't allow lab mode scans. Only the Forensic Lab license supports this feature."), so the app asks THOR itself, once per THOR folder and set of license files, with small probe scans of an empty folder. A Forensic Lab license accepts `--lab`, `--overwrite-hostname` and `--path-remap` together, which takes one start. When THOR refuses, each flag is tried on its own, and a plain file scan shows that scanning works at all; refusals cost nothing, so checking THOR Lite takes one start (about 8 seconds). **Settings → License** lists the result with THOR's own reasons. Until THOR has answered (those first seconds, or while another THOR scan holds its lock), THOR Lite is already treated as what it is, without the options below; THOR's answer replaces that assumption as soon as it is there.

| | Forensic Lab license | THOR Lite, or any license without lab mode |
| --- | --- | --- |
| How THOR is started | `--lab` | `-a Filescan --deep --no-resource-check --cross-platform-paths --no-thordb --alert-reason-limit 0 --match-limit 0 --file-size-limit 200MB`: the file scan module with what lab mode switches on by itself (the "Filescan" fallback of the THOR manual) |
| Scans at the same time | up to the limit in Settings | one; further scans wait in the queue, because THOR refuses a second instance ("THOR already running") |
| Host name of the source system in the results | yes (`--overwrite-hostname`) | no. The name given to a scan is only used inside the app; THOR's results carry the name of this computer |
| Original locations of a mounted image | yes (`--path-remap`) | no. Findings show the paths as they are on this computer; *Source operating system* (`--target-os`) still applies the path style and excludes of Windows or Linux |
| Audit trail | yes (Settings) | not part of THOR Lite |
| Findings, progress, activity, CPU and memory, CSV, HTML and text report | yes | yes |

What the license lacks is not hidden. New scan and Settings show those options switched off, each with a line saying what it needs (for THOR Lite: the full THOR with a Forensic Lab license, and for the audit trail the full THOR) and the same text as a tooltip. Each ends with a *Compare scanners and licenses* link to [nextron-systems.com/compare-our-scanners](https://www.nextron-systems.com/compare-our-scanners/) (Nextron's comparison of LOKI, THOR Lite and THOR, and of the Standard and Forensic Lab licenses), which opens in your browser. It is the only address the app opens: the window refuses to open or visit any other (`src/shared/links.ts`). In **Settings → License** what is not included is shown in yellow, in the same size as what is included. With THOR Lite the **Scans** overview also carries a warning banner: it is only the free license, it does not allow commercial use, and it has limitations in functionality and in detection coverage (with *About this license* and the same *Compare scanners and licenses* link). A mapping or an audit trail choice kept from an earlier scan is not sent while it is switched off, and comes back with a license that allows it.

Without a Forensic Lab license the app therefore scans folders the way the manual describes for that case, and a scan shows its mode under *Configuration*. THOR Lite is recognized from the `docs/manifest.yml` of its package (`lite: true`, which also names the executable) or, without one, from an executable called `thor-lite-…`. Checked with THOR Lite and the full build, 11.0.0-rc.1 and 11.0.0-dev.261013080655, on macOS (Apple silicon); the Lite packages for Windows and Linux have not been tried yet. The measurements are in [docs/integration-note.md](docs/integration-note.md).

| | |
| --- | --- |
| ![New scan with THOR Lite](docs/screenshots/30-new-scan-lite.png) | ![What the license covers](docs/screenshots/31-settings-license-lite.png) |
| New scan with THOR Lite: file scan mode, a name instead of a host name, no original locations | Settings: what THOR Lite's license includes, in THOR's own words |

## Threads and the CPU budget
THOR can do two things about its CPU use, and neither is "change the number of threads of a running scan":

| What | When | Effect |
| --- | --- | --- |
| `--threads N` | at start only | Number of worker threads. Fixed for the life of the scan. |
| CPU limit (`--cpu-limit` at start, `SetCPULimit` afterwards) | any time, over THOR's command channel | A **system-wide** ceiling, 15 to 100 %: THOR pauses its work while the whole computer is busier than this. |

(Measured numbers are in [docs/integration-note.md](docs/integration-note.md).) So the app has one setting, the **CPU budget** in threads, which defaults to all cores:

- A new scan starts with its share of the budget in threads, unless you chose a number for it on the New scan page: the budget divided by the scans that run with it when THOR starts it (those running, those waiting to start, and the items its workflow runs at once), up to the limit of scans at a time, at least one. Alone it gets the whole budget; three scans of a workflow that runs three items at once get a third each. It starts with the CPU limit the budget stands for (budget ÷ cores, e.g. 8 of 15 threads is 53 %).
- Every running scan gets the same limit, so the scans share the budget. Two scans each take about half; a third takes a share from both. When one ends the others get the CPU back. Nothing has to be rebalanced by hand.
- Changing the budget on the Scans page (or in Settings) sets the new limit on all running scans at once. The scan page shows the limit as a line next to the CPU use.
- THOR cannot change the threads of a running scan, so a scan that started alone keeps the whole budget when others join it later. Scans whose threads then add up to more than the cores of the computer are flagged: they share the budget, so each runs slower than it would alone.
- THOR cannot be held below 15 %. On a computer with many cores a small budget gives more than it says (4 of 64 threads is 6 %; THOR is held to 15 %, about 9.6 cores), and the Scans page and Settings say so next to the budget. A budget that cannot be saved goes back to the one that applies.

A scan whose limit is *lower* than another's would be starved while the other is busy, so the app never sets different limits. The live channel is THOR's hidden `--command-pipe` option (the ThorCommand interface); builds without it, or a connection that never opens, leave the scan with the limit it started with, and the scan page says so. `THORLAB_NO_COMMAND=1` turns the channel off.

## Custom flags for every scan
**Settings → Advanced** takes the THOR flags that every new scan should get, for example `--sigma-threshold low --timeout 24`, or `--no-html --no-csv` for evidence so large that a CSV of every file hash is not wanted. They go to the **end** of THOR's command line, after everything the app sets, so a flag given twice takes its later value (this is how the presets of file scan mode, such as `--alert-reason-limit 0` and `--match-limit 0`, can be changed) and a list such as `--exclude-component` adds up. The text is split into arguments the way a shell splits a line, without escape characters: spaces and new lines separate arguments, quotes keep an argument with spaces together (`--stats-csv "C:\Case 12\stats.csv"`), and a backslash is an ordinary character, because Windows paths are full of them. THOR runs in its own folder, so name files with their full path. The page shows the arguments it makes of the text, one chip each.

| | |
| --- | --- |
| ![Custom flags in Settings](docs/screenshots/39-custom-flags-settings.png) | ![A flag THOR does not accept, on New scan](docs/screenshots/40-custom-flags-new-scan.png) |
| Settings → Advanced: the text, the arguments it makes and THOR's answer (real THOR) | New scan: a misspelled flag is found before a scan starts (real THOR) |

- **Common flags are one click away.** Under the text, eight flags that people ask for have an *Add* button, which puts the flag on a line of its own (and says *Added* when it is there): `--log-object "shim cache entry:all"`, which logs every Shim Cache entry as an info message and is what `--printshim` was in THOR 10 (THOR 11 has one flag for all object types, and `:all` after the colon means no limit); `--sigma-threshold low`, which loads the Sigma rules of low severity as well (lab and file scans are deep scans, which load medium and above by themselves, so `medium` would change nothing; THOR's own default is `high`); `--timestamp-utc`; `--truncate 0`, which stops THOR from cutting long values at 2048 characters; `--alert-reason-limit 0`, which shows every reason of a match in the reports instead of the first two (file scans have it on already, lab scans use THOR's default of 2); `--file-size-limit 256MB`, which reads the content of files up to 256 MB where lab and file scans stop at 200 MB (a limit typed on the New scan page, for one scan, wins over it; either way the limit is recorded with the scan and shown on its Configuration tab); and two that lab and file scans have switched on already, `--cross-platform-paths` and `--memory-dumps`, which the list says. `--wsl` is not offered: on Windows it adds the WSL distributions installed on the analysis computer itself, and it never looks into the WSL data of the evidence.
- **THOR checks the flags while they are typed.** THOR reads all its flags before it acts on any, so the app runs `thor --version <flags>`: a few milliseconds, no scan, no license. THOR prints its version when it understands every flag and otherwise stops with the problem in its own words, which the page shows: `unknown flag: --bogus`, `invalid argument "abc" for "--timeout" flag`, `flag needs an argument: --timeout`, and `Positional arguments specified, but THOR only uses flags: [B]` for an argument that belongs to no flag (usually a list written with spaces instead of commas). The same check runs before every scan starts, so one wrong flag stops a scan with a message on New scan (a red banner at the top, which a refused *Start* brings into view) and does not fail it after it started. Saving is possible even when THOR refuses the flags: a newer THOR may know them.
- **Flags the app sets itself are refused**, each with the place to set it instead: the evidence paths, original locations, exclusions, source host name and operating system, threads, the CPU limit (the CPU budget sets it and changes it while scans run), the audit trail, `--lab` and `--scan-id`; the result files the app reads (`--json`, `--no-json`, `--html`, `--text`, `--csv`, `--output-directory`) and the live view (`--progress-output`, `--command-pipe`); `--encryption-key`, because an encrypted log cannot be read; and the flags that only make THOR print something and stop (`--help`, `--fullhelp`, `--version`, `--list-*`, `--completions`, `--config-preview` and the like). THOR's aliases of these, among them its THOR 10 spellings (`--virtual-map`, `--jsonfile`, `--rebase-dir`, `--cpulimit` …), are refused too, and so is a refused short flag written together with another (`-xp`). `--no-html` and `--no-csv` are accepted: the scan then has no report and no CSV, and the app does not offer them.
- **Keys and passwords are refused** (`--vt-key`, `--management-center-token`, `--asgard-token`, `--portal-api-key`, `--remote-password`, and any flag whose name ends in token, password, secret or api-key). The text is saved as plain text in `settings.json` and every scan records its command line, and the app keeps secrets out of both. THOR reads such values from its own `config/thor.yml`, which it applies to every run (flags on the command line win over it), or from a YAML file of your own that you hand to it with `--config config/mythor.yml` (THOR runs in its own folder; it ignores a `--config` file that does not exist, without a word, so the check cannot catch a misspelled name). A default that never changes belongs in `thor.yml`.
- **Each scan keeps its own copy**, split into arguments, in its `run.json` and on its Configuration tab, and the effective command ends with them. Changing the setting does not change a scan that exists, and a scan that waits in the queue starts with what was set when it was created. Settings files and scans from before this existed work as they did.
- **A scan THOR refuses at the start** (the flag checked fine, but THOR stopped anyway) fails with THOR's sentence under Scan issues ("THOR did not accept its command line. It reported …") and, when custom flags were part of it, where to correct them.

(What THOR does with duplicated, malformed and stray flags was measured with the real thing and is in [docs/integration-note.md](docs/integration-note.md).)

## Evidence source checks

THOR UI checks each evidence directory when creating a scan, again before launching a queued scan, every 15 seconds while scanning, and at the end. The Activity tab shows the last check, including empty directories. A failed or changed source prevents launch. During a scan, a source counts as lost when two checks in a row fail (one slow answer of a busy disk is not enough; when the check at the end fails, it is repeated once two seconds later); a lost source becomes a persistent Scan issue and marks coverage as uncertain, even if it later returns. Up to 32 checks run at once; further ones wait for a free slot, so a scan with more evidence directories than that can be created. THOR continues until it finishes or you cancel it; automatic pause, retry and resume are not available.

Checks use a separate process with a five-second timeout, so an unresponsive mount does not block the app's event loop. They read directory metadata and one directory entry, without reading file contents or writing to evidence. The saved identity is the resolved path, device and directory inode/file ID. This can detect a mount disappearing or a directory being replaced; it is not a cryptographic evidence identity, and a filesystem may reuse identifiers or serve cached data. Files below a reachable root can still be unreadable. Mount loss before the first check cannot be distinguished from an intentionally empty directory without a previously saved identity.

## Skipping an element a thread is stuck on
**Activity** lists the threads, longest-running first, with the element, how long THOR has been on it, its size and, when THOR names one, the step it is on. An element that has been in progress for **15 minutes** is marked *Hanging?* (after 5 minutes the time turns amber); the header of the scan and the Scans table point at it too. **Skip** asks THOR to stop working on that element and carries on with the rest of the scan. For something inside an archive the dialog offers the entry or the whole archive.

**Scan issues** groups THOR's errors and warnings by kind ("Cannot read file …"). A group counts every distinct object its messages name, however many; *Show all* lists them in a scrolling list, and *Copy all paths* puts them on the clipboard, one per line: the answer to "which files were not examined?". The tab says while it reads, and says so when it cannot, instead of showing "No scan issues" in the meantime.

THOR does not log a skipped element, so the app records it itself, at once and before it says the skip worked: a *Skipped by you* entry under Scan issues (the scan then ends as *Completed with issues*), a line in `skipped-elements.jsonl` in the scan's folder, and the run manifest.

## Hiding noise and marking what matters
A scan of a whole system reports findings that nobody needs to look at twice (an administration tool that matches a rule, the same file in a dozen folders) among the ones that matter. Two decisions on the **Findings** tab take the first kind out of the way and keep the second in sight. Both are saved with the scan, and neither changes THOR's log or its reports.

| | |
| --- | --- |
| ![Selected text offers Copy and Filter out](docs/screenshots/35-triage-filter-out.png) | ![The message after Filter out](docs/screenshots/36-triage-message.png) |
| Select text in the list or in the details: Copy, or Filter out (a real scan of a Windows image) | The message says what was hidden, by level, and offers Undo and Review; it stays until it is closed |
| ![Filters that hide findings, and a relevant finding](docs/screenshots/37-triage-hidden-and-relevant.png) | ![The details of a relevant finding](docs/screenshots/38-triage-details.png) |
| Two filters hide 5,190 findings; the one finding marked relevant stays, first | THOR's level and score are tags, without an outline; the reasons, Relevant, Copy and Close are buttons |

**Filter out.** Select text anywhere in the findings, in the list or in the details of one, and a small menu appears beside it with **Copy** and **Filter out**. Filter out hides every finding of the scan that contains that text, now and as new ones arrive while the scan runs.
- The text is plain text, not case sensitive, at least three characters (a shorter one is found in far too many findings; the score, the level and the number of reasons are not text of a finding, and selecting them offers nothing). It is looked for in what the search box looks in: the path, name and folder of the object, THOR's message, the module, the rule names and the texts of the reasons, the first strings THOR matched, the line of a log finding, and the hashes of the file (a text of 8 or more characters; a few characters of a hash are found in half of all hashes by chance). It is not matched against THOR's score or level.
- A selection over several lines of a row, or on both sides of the "…" of a shortened path, becomes several parts, and a finding is hidden when it contains all of them.
- A message above the list says what happened, by level ("Hid 4,126 findings (14 Warnings, 4,112 Notices) that contain …"), with **Undo**, **Review** and, while the list of filters is closed, **Show filters**. A message with buttons stays until it is closed or the next message takes its place, so Undo can be reached however long the reading takes, also with the keyboard; a message without buttons goes by itself (after four seconds, a warning after ten). When it is closed with its X, the **Hidden** button lights up and rings for a moment: that is where the filters can be looked at, changed and removed. Undo and Review do not ring, because nothing is left to point at.
- In a finished scan a text that no finding contains is not kept as a filter (it would hide nothing); while a scan runs it is, for the findings still to come. Only the text of a finding offers Filter out: the labels and headings of the details do not.
- While a scan runs, an Alert or a Warning that arrives and that a filter hides at once is said in a banner above the list (*A filter hid 1 Alert that arrived since it was set*), with **Review**. It stays until it is looked at or put away.
- A finding is hidden when the text is in *any* of its reasons, also when another rule is its main reason. In the scan above, hiding the rule "WinSxS Executable File Creation By Non-System Process" also takes 8 Warnings of a malware persistence rule with it. That is why the message gives the levels, and why every filter can show what it hides (the eye in the list of filters): the list then holds exactly the findings that contain its text, sorted and searchable like any other, and marking one of them relevant brings it back.

**The Hidden button** in the filter bar says how many findings the text filters hide, like the chips beside it count findings. With a filter set it is amber, and the count beside the list reads "4,644 of 9,834 shown". It opens the list of filters (and lights up for a moment when a message about a filter is closed, to say so): each with what it hides by level in words ("7 Warnings, 7 Notices"), the eye, and an X that removes it. A field in that list takes a text typed or pasted, which is also how to set a filter without the pointer. **Remove all** (it asks first) and **Undo** are there too. Removing a filter lists its findings again, unless another filter hides them.

**Relevant.** The star at the start of a row (it shows where the pointer is; **M** does the same on the active row) and the **Mark relevant** button in the details mark a finding as relevant, and take the mark off again (the button then reads **Relevant** and is filled violet). A relevant finding is listed first whatever the sort, with a violet bar and tint, and a line under the last of them; among themselves the relevant findings follow the sort, and so do the others. The mark is your own information and is shown as such: THOR's score and level stay as THOR gave them, and the details say so. The header of the details keeps the two apart: THOR's level and score are tags (filled, no outline, nothing to click), and what you can do (the reasons, **Mark relevant**, Copy, Close) are buttons with an outline. The **Relevant** chip in the filter bar lists only these.

A mark does not move its row at once: the row stays where it is, with its star, until the list is sorted, filtered, searched or refreshed, and then the relevant findings come first. So the row under the cursor is still the one that was marked, and **M** again takes the mark off it (a key held down or a double click on a star counts once). **Reset view** in the filter bar clears the search, the level, the module and the chips; the text filters stay.

How the decisions work together:
- **A filter never hides a relevant finding.** Marking is a decision about that finding, a filter one about a text, and the finding you singled out should not disappear behind a broad text. A relevant finding that a filter would otherwise hide carries a small crossed eye, and the list of filters says how many there are. Take the mark off and the filter hides it once the list is sorted, filtered or refreshed.
- The search, the level and the module filters still apply to relevant findings: they are what you are looking through right now.
- A scan that is still running keeps its findings in place while you read (new ones are offered). **Show new findings** keeps the row you were looking at where it was, wherever the new ones sort in. The filters and the marks apply to the ones that come in, and to those that are there.
- Leaving a scan and coming back (another scan, Settings, another tab) finds its findings as they were left while THOR UI runs: the level, module, search, chips, sort, the open finding and where the list was scrolled to.
- In the list: the arrow keys move, **Enter** opens the details, **M** marks relevant, **Esc** closes the details (a line under the list says so). Beside the list the keyboard stays in the list; which finding is open is said to a screen reader. **Esc** in a field of the details (Search reasons, the note) leaves the field first.
- **Text from the evidence is shown as it is stored.** Characters that are invisible or that change the reading direction are shown as marks: a file named `invoice` + RLO + `fdp.exe`, which other programs show as "invoiceexe.pdf", is listed as **invoice⟨RLO⟩fdp.exe**, with a ¶ before its name and a note in its details. Control characters are ⟨NUL⟩, ⟨ESC⟩ and so on, zero-width ones ⟨ZWSP⟩, and others ⟨U+XXXX⟩; each mark says what it is in its tooltip. The search, Filter out and the handover use the same marks, so what is shown can be searched for; the raw record shows JSON escapes (`\u202e`). Copy copies the text as it is stored.

**Saved with the scan.** The decisions are in `triage.json` in the scan's folder, next to `run.json`: the texts of the filters, and for every relevant finding its identity, the time it was marked and a line about it (name, path, level, score, module), so the file can be read without the log. A finding's identity is a hash of its record in THOR's log, not its place in the list: it does not change with sorting, filtering or what has been loaded, nor if the log is read in another order. The file is written whole and replaced in one step. If it cannot be used (damaged, too large, or written by a newer version) it is kept as `triage.json.unreadable` and the list of filters says so. If it is there and cannot even be read (no permission, locked for a moment by another program), nothing is written over it: what you decide holds until the app is closed, and the list of filters says that it is not saved. A mark whose finding is not in the log is kept and counted, never moved to another finding. Copy the scan's folder and the decisions come with it.

```json
{
  "version": 1,
  "scan": "31fa5039",
  "updatedAt": "2026-10-16T08:40:12.000Z",
  "filters": [{ "id": "f4d1c9a07b", "text": "WinSCP - Potential Exfiltration Tool IOC", "createdAt": "2026-10-16T08:31:02.000Z" }],
  "relevant": [
    {
      "key": "qk2T0b7e9ZyH1XcV3Lw8mA",
      "at": "2026-10-16T08:39:55.000Z",
      "ref": { "time": "2026-10-14T00:41:07.512+02:00", "severity": "Warning", "score": 77, "module": "Filescan", "message": "Suspicious file found", "name": "WerFault.exe", "path": "C:\\Windows\\WinSxS\\amd64_..." }
    }
  ]
}
```

Everything is done in the main process, over every finding of the scan, not over the rows on screen. A filter looks at each finding once when it is set (a million synthetic findings: 0.4 s) and once more for every finding that arrives; marking or removing something does not sort the scan again.

## Desktop notifications

Enable notifications in **Settings → Notifications**, then save the settings. Choose completion, failure, evidence source problems, low result-disk space, a finding-count threshold by minimum severity, and workflow runs that need a decision, fail or end. Notifications are silent, identify the scan (or the workflow by its name), and open it when clicked. Host names are opt-in; evidence paths, note text and finding content are never included. Restoring old scans does not replay notifications. A source problem alerts once per incident; low disk space alerts once until space recovers. Disk checks run every 30 seconds while scans are active.

**Test notification** asks the operating system to show a test, even before settings are saved. The application must remain open. OS permissions and Do Not Disturb still apply. Windows portable ZIP builds may need a Start menu shortcut registered with the application's AppUserModelID; the application does not install one or claim delivery when the OS does not confirm it.

## Analyst notes and handover

A finding's **Analyst note** tab saves a plain-text note with the scan, separately from THOR's assessment, in `analyst-notes.json`. Notes save after typing stops, on leaving the field, with **Save note**, when the finding is closed and when the window closes. Whenever the text differs from the saved note the editor says **Not saved**, with **Try again**; the text is kept while the app runs, also after the finding is closed, and a banner above the list says when a note could not be saved, with a way to open it. The record identity is checked before saving so a changed log cannot attach a note to a different finding. A notes file that cannot be read is never written over; a damaged one is kept as `analyst-notes.json.unreadable`; an entry that cannot be used is left in the file as it is. A row with a note carries a note mark, and the **With notes** chip lists only those.

When the decisions about a scan cannot be saved (a read-only folder or share, a full disk), a banner above the list says so for as long as it is so, with **Try again**; the marks and filters hold until the app is closed.

**Export handover** exports every finding marked relevant, regardless of the current search or filters, as a standalone HTML report or JSON data. It can also take the findings that have a note but are not marked relevant (the dialog says how many). When marks or notes were not saved, or not read, the export still works: the dialog says so before, and the report says so in a section of its own. It includes the complete THOR records (all reasons and hashes), notes, configuration, versions and scan issues. It is a snapshot of selected findings, not the full report or a complete inventory of unread files. Exports are limited to 5,000 selected findings and 64 MB of source records. The save dialog chooses the destination; evidence directories and operational scan files are protected from accidental overwrite; after the export, *Show in folder* opens the folder with the file selected. HTML treats all evidence and analyst content as text and loads no scripts or external resources.

## Search across scans

**Search** looks across the findings already loaded in THOR UI. Search paths, rule names (including later reasons), messages, and file hashes. Words use AND matching and ignore case; matching inside hashes requires at least eight characters. Limit the search by severity or selected scans, and optionally include archived scans. Findings hidden by triage filters are included by default and labelled; findings marked relevant remain visible when hidden findings are excluded.

Results identify the scan even when several scans have the same host name. A result found in a file hash (and nowhere else in the row) names that hash. Each link opens the original finding and checks its record identity; the scan's list opens scrolled to that finding, with the cursor on it. The scans to choose from say when each was made, and with many of them a filter narrows the list; a scan deleted after it was chosen leaves the choice. Returning to Search preserves the query and results during this app session. Results are a snapshot; search again for new findings or changed triage decisions. The first 5,000 matches are shown with pagination, newest scans first, and a truncation notice when more match. Searches use the existing in-memory finding index, not clean files in audit trails or a separate persistent database.

## Workflows

> **Workflows are in beta.** Their steps and options, and the format of saved and exported workflows, may still change in a later version of THOR UI. The app marks them *Beta*.

The **Workflows** area repeats the same steps for many targets. A workflow is a sequence of steps: **Input list**, **Find files**, **Find folders**, **Command** (your own script in Bash, sh, PowerShell, cmd or Python), **THOR scan** and **Publish reports**. A **For each** repeats steps for every item of a list, and **cleanup steps** undo what was prepared, after every item and at the end. Steps pass values on (`{{ steps.mount.dir }}`, `{{ item.path }}`), which reach commands as environment variables only, so spaces and special characters arrive as they are; a command reports its own values by appending `name=value` lines to the file named in `THOR_UI_OUTPUT`.

Workflow scans are checked and queued like any other scan, so the limit on scans at a time, the CPU budget and the license apply; items processed at the same time share the budget, and the editor shows how many threads each scan gets. They appear on the Scans page with a **Workflow** label and a link to their run, and the Scans page can show the scans of one run. A failed step stops the run, skips the item (its cleanup still runs) or waits for you, and its entry in the run's open actions shows the last line the command wrote; a retry runs the failed step alone when what it needs is still good, so retrying a publication never scans again, and says beforehand what else it sets going. A failed cleanup can be retried alone or marked as handled once you have dealt with it by hand. Pause lets active items finish, Stop ends commands and cancels scans and then runs cleanup, and after a crash a command that was running is marked *outcome unknown* and never run again by itself. Secrets are asked for at every start, never saved and concealed in all output. New from example offers three starting points (scan every subdirectory, process disk images, scan remote file systems over SMB or SSH), and workflows can be exported and imported.

To try it, `node scripts/make-demo-images.mjs` (macOS) builds a folder of small disk images of made-up systems, two of them with files THOR reports and one damaged, with a workflow to import that mounts them read-only, scans them, publishes the reports and detaches them again ([walkthrough](docs/workflows.md#try-it-on-the-demo-images)).

| | |
| --- | --- |
| ![The THOR scan step takes the item's name and the mount step's folder](docs/screenshots/42-workflow-editor-scan.png) | ![Choosing the images before the run goes on](docs/screenshots/44-workflow-choose-items.png) |
| A THOR scan step uses the values of the item and of the mount step | Choosing the images to process |
| ![One image with its steps, attempts and scan](docs/screenshots/47-workflow-run-item.png) | ![The scans of a run on the Scans page](docs/screenshots/48-workflow-scans.png) |
| Every attempt: the command with its inputs, the checks, the output and the scan | The scans of the run on the Scans page, with the Workflow label |

**[The workflows guide](docs/workflows.md)** walks through the demo and a workflow of your own, and describes values, commands and their outputs, cleanup, retries, pause and stop, restarts, secrets and where runs are kept.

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
| `triage.json` | what you decided about the findings: the filters that hide findings and the findings you marked relevant, only once you decided something ([details](#hiding-noise-and-marking-what-matters)) |
| `run.json`, `process-output.txt` | the app's manifest and THOR's console output |

### What a scan does before the counter moves
THOR reports a file as done only once it has checked it, and that starts late. Measured on a mounted image of 282,948 files (THOR 11.0.0-rc.3, lab mode, 15 threads), with the names the scan page and the Scans table use:

| Step | What THOR does | Time |
| --- | --- | --- |
| *Starting THOR* | the app checks which hidden flags this THOR build knows and starts it; THOR has not reported progress yet | seconds (10 s in a test under a CPU limit) |
| *Loading signatures* | reads and compiles its YARA rules, Sigma rules and IOCs (THOR's own module name is *Initializing*) | 12 s |
| *Counting files* | counts the files and folders it is going to scan; there is no total yet, so the bar has no end | 8 s |
| *Gathering file information* (*Gathering file info* in the Scans table) | walks the folders again and reads the name, size and type of every file into batches, which it checks before it scans the contents; the total is known (*282,948 files to scan*), nothing is done yet | 78 s |
| *Scanning* | the counter moves (*0 % · 108 of 282,948 files*) | the rest |

The bar keeps moving until the first file is done: an empty bar would look stuck. A THOR build without the progress stream reports none of this, and its scans say *Scanning* from the start.

## Archiving and deleting scans
The **Size** column of the Scans table shows how much the results folder of each scan takes on disk, everything in it (the log, the report, the audit trail when there is one). It is measured when the app starts, every few seconds while a scan runs, and when it ends.

A scan that has ended has two more buttons in its row of the Scans table (Delete, then Archive, left of the results folder and Open), and on its own page:

- **Archive** takes it out of the list. It is then listed only under the **Archived** filter, where **Unarchive** brings it back. Nothing is moved: the mark is kept in the scan's `run.json`, so the scan stays archived after a restart and its folder stays where it is. A message after archiving has **Undo**.
- **Delete** deletes the scan's results folder for good, after a question that names the scan, the folder, its size and what goes with it (the findings, THOR's log and report, and the decisions saved in `triage.json`), says that it cannot be undone, and offers to archive the scan instead. Nothing goes to the Trash: Archive is the way to keep a scan. The icon turns red under the pointer. A deletion that stops half way (a file in use, no permission) says so and leaves the scan listed with what is left; the scan's `run.json` is deleted last, so trying again finishes the job.

A scan that is queued or running has neither: cancel it first. The app deletes only a folder that holds the scan's own `run.json`, never the results folder itself.

## Where the app keeps its data
**Settings → the line under the title** shows the exact settings file and has a button that opens its folder. The file holds the THOR folder, the results folder, the CPU budget, the concurrency limit, whether to write an audit trail and the custom flags; it holds no secrets (the flags that carry them are refused), and it is read when the app starts.

| | Packaged build (from the `.zip` archives) | `npm start`, `npm run dev` |
| --- | --- | --- |
| Settings, `settings.json` | `ThorLabData/` beside the application | the user-data folder Electron names after the package: `~/Library/Application Support/thor-lab-ui` (macOS), `~/.config/thor-lab-ui` (Linux), `%APPDATA%\thor-lab-ui` (Windows). Every checkout of the repository shares it |
| Results of the scans | `ThorLabData/results/` | `~/Documents/THOR Lab Results` |
| Saved workflows, `workflows/` | `ThorLabData/workflows/` | the user-data folder above |
| Workflow runs, `workflow-runs/` | in the results folder, beside the scans | in the results folder, beside the scans |
| The application's log, `app.log` | `ThorLabData/logs/` | Electron's log folder for the app: `~/Library/Logs/thor-lab-ui` (macOS), `~/.config/thor-lab-ui/logs` (Linux), `%APPDATA%\thor-lab-ui\logs` (Windows) |

On every start the app lists the scans it finds in the results folder (each scan folder has a `run.json`), which is why earlier scans appear again. The window opens first and says *Loading earlier scans (n of N)* while every scan's log is read again (with a long history that takes a while); the scans and workflow runs are listed when that is done. The results folder can be changed in Settings. Saving another one asks first and says what changes: the Scans page then lists the scans in the new folder (they are read at once, with a count while that takes), new scans are saved there, and the scans of the old folder stay on disk and are listed again when that folder is chosen again. It is refused while scans or workflows are queued or running, which belong to the folder they started in.

**Unsaved changes in Settings.** Settings that wait for Save (all but the THOR folder, which is used when it is chosen) are not lost on the way out: going to another page asks *Keep editing*, *Discard changes* or *Save and leave*, and closing the window, quitting or reloading asks too; so does a workflow in the editor. Save is not switched off while something is wrong: the bar says what (for example "Not saved yet: CPU budget: enter a whole number from 1 to 16"), and Save takes the keyboard to that field. A missing THOR folder does not keep the other settings from being saved. Numbers are put in range when their field is left, not while they are typed. *Check folder again* asks THOR in the THOR folder again (as choosing the same folder again does), and choosing another THOR folder while scans are queued asks first, because they start with that folder's THOR. The last notification the system refused is said under Notifications.

**The application's log.** `app.log` records what THOR UI did and what went wrong: its start, the scans it listed (and the folders it could not), each change of a scan's state, and errors no part of it handled. It holds no API key, no license and nothing of the evidence; each scan keeps THOR's own output in its folder. It grows to 2 MB and keeps two older files (`app.1.log`, `app.2.log`). **Settings → About** shows where it is, opens its folder (*Show the log*), and *Copy diagnostics* copies what a question to support needs: the versions, the folders, how many scans were found, and the end of the log. An error in the main process that nothing handled is written there and shown once; when the page of the window crashes, THOR UI asks whether to reload it (scans go on either way).

**One window per settings folder.** Starting the app a second time while it runs (a second double-click, another `npm start` of a checkout that shares the settings folder) shows the window that is already open and starts nothing else: a second copy would treat the first one's running scans as interrupted and both would overwrite each other's settings, decisions and notes. Two copies with *different* settings folders (two portable folders, or `THORLAB_USER_DATA`) can still run side by side; give each its own results folder.

**A damaged or hand-edited `settings.json`.** The file is written in full under another name and then moved into place, so a crash or a full disk leaves the old file or the new one, never half of one; a save that fails says so and changes nothing. When the file cannot be used at the start (cut short, not valid JSON, empty), it is kept as `settings.json.unreadable-<date and time>` beside a new one, the THOR folder and the results folder are recovered from it when they are still readable, and a note at the top of the window says what happened. A value of the wrong kind (text where a number belongs) takes its default and is named in that note; the other settings are kept. A byte order mark, which Notepad and Windows PowerShell put in front of UTF-8, is ignored. A file that exists but cannot be read (permissions, another program holding it) is left alone and not written over. The file carries a `version`; settings written by a newer THOR UI that this one does not know stay in the file when it saves.

Each `run.json` is written in full under another name and then moved into place, so a crash or a full disk leaves the old record or the new one, never half of one; a record that cannot be written becomes a scan issue ("run.json could not be written"). At the start a record is written back only when the state of its scan changed (a scan that was running when the app closed). A scan folder whose `run.json` cannot be used (cut short, the file of another program, written by a newer version of THOR UI, or a copy of a folder that is already listed with the same scan id) is not listed, and the **Scans** page names it with the reason and an *Open folder* button; nothing in it is changed. Records carry `"format": "thor-ui-scan"` and a `formatVersion`; those of 0.7.0 and earlier have neither and are read as version 1.

**A scan whose log is gone is not shown as clean.** The findings of a scan are read from THOR's log (`thor.jsonl`) at every start. When that log is missing, cannot be read, or is shorter than when the scan was last recorded (the record keeps how many bytes of the log had been read), the scan gets an error issue that says so, is marked *Partial results*, and keeps the Alert, Warning and Notice counts of its record: zeros would be a false all clear. A log that ends in the middle of a record is reported too. Lines are split on the newline byte before anything is decoded, so one byte that is not valid UTF-8 does not move the place of every later record; a line of more than 64 MB is reported and skipped; one record that cannot be handled does not stop the reading of the others. A finding at a level this version does not know (a newer THOR) is listed as an Alert, with a scan issue that names the level.

**THOR keeps scanning when THOR UI is killed or crashes.** THOR's process id is saved in `run.json` while it runs. At the next start, a process with that id whose command line names this scan's log is THOR still at work: the scan stays *Running* instead of becoming *Interrupted*, its log and progress are read as THOR writes them, and its end is recorded when THOR is gone (*Completed* when THOR wrote its completion message; *Interrupted* otherwise, since the exit code is unknown). It counts as running for the concurrency limit, cannot be archived or deleted, and **Cancel** stops THOR by its process id (SIGINT, then SIGTERM and SIGKILL as usual; on Windows THOR is terminated, because its command channel ended with the THOR UI that started it). The CPU limit and *Skip* are not available for such a scan. If another THOR UI window started it and records its end first, that record is taken over instead of written over.

The **New scan** page remembers what was entered last and fills it in again the next time, also after a restart. After a scan has started, the host name or label, the evidence directories and the original locations are cleared: a host name is written into THOR's results and cannot be corrected afterwards, so the next scan does not take over the last one's. The Advanced options stay.

Before a scan is created, the page checks what it can: a file size limit has to be a size (200MB, 1GB, a number of bytes; 0 for none) that THOR accepts; an evidence directory that is the same as another one (also through a link or under another spelling), or inside one that is scanned with its subdirectories, is refused, because THOR would scan it twice (a directory scanned without its subdirectories, `:NOWALK`, does not count); a path, pattern or host name with a line break in it is refused; quotes around a pasted path (Windows' *Copy as path*) are taken off. A problem is shown on the row it is about, and the keyboard goes to the first one. When the drive of the results folder has less free space than the low disk threshold (Settings › Notifications, 5 GB by default), the page says so, and so does the window while scans write there, whether desktop notifications are on or not. On Windows, the Configuration tab of a scan shows its command twice: for the Command Prompt, and for PowerShell, where every argument is a literal string. That is not in `settings.json`: it is kept in the browser storage of the app's own profile (`Local Storage` in the user-data folder; a packaged build keeps its profile in `ThorLabData` as well, so nothing is left outside it). **Clear form** on the page deletes it. Removing `settings.json` does not, because it holds only the settings above. Settings are never read from the current working directory: that would depend on how the app was started, and a `settings.json` found in whatever folder it was started from could name the THOR program to run.

## Portable builds
`electron-builder.yml` defines the release packages (`.zip` archives for Windows, Linux and macOS). Packaged builds run in strict portable mode: settings and results live in a `ThorLabData` folder beside the application and nothing is written to the user profile. GitHub Actions builds, launches and drafts releases (`.github/workflows/`). Everything is described in [docs/releasing.md](docs/releasing.md).

```bash
npm run pack        # unpacked app for this OS in dist/
npm run dist:mac    # or dist:win / dist:linux, built on that OS
npm run smoke       # starts the unpacked build and checks it
```

## Layout
- `src/main/` – scanner integration: `args.ts` (RunConfig → THOR arguments, in lab or file scan mode), `pathmap.ts` (`--path-remap`, scope validation), `runner.ts` (queue, lifecycle, cancel, restore, CPU budget, skipping), `command/` (the live channel to THOR: `cert.ts`, `proto.ts`, `channel.ts`), `usage.ts` (CPU and memory sampling), `workers.ts` (what the threads are doing), `progress.ts` (progress stream), `tailer.ts` (incremental JSONL reader), `events.ts` (finding vs. scan issue), `findings.ts` (sort/filter/snapshot index), `detail.ts` (on-demand reads of one finding by log offset, reasons paging), `thor.ts` (version, license files and probe, hidden-flag checks), `paths.ts` (portable mode, free disk space), `localpath.ts`
- `src/shared/` – types and pure helpers shared with the UI (`mode` for lab and file scan mode, `format`, `issues`, `contrast`, `resources` for the budget, `workers` for levels and the hanging rule, `chart` for chart geometry)
- `src/renderer/` – UI. `styles/tokens.css` (design tokens), `ui/` (reusable components, including `SetupDialog`, `CpuBudget` and the charts), `pages/` (Scans, New scan, Settings, scan detail with `run/` tabs), `lib/` (router, store, hooks)
- `docs/integration-note.md` – verified scanner interfaces and open items
- `docs/screenshots/` – screenshots of the running app
- `scripts/demo/` – the recorder behind the demo video at the top of this page; the video itself is hosted on GitHub, not in the repository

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

The version warning: `scripts/capture-version.mjs` (a stand-in THOR that reports 10.7.32; no real THOR needed).

The memory of the New scan form: `scripts/e2e-newscan.mjs` (the entries survive leaving the page and restarting the app, Clear form, damaged storage, and a license without lab mode that has no use for the mappings; THOR's answers are stand-ins, so no real THOR is needed and no scan is started).

The logo at the start: `scripts/e2e-splash.mjs` (it is in the middle of the window, plays the logo video once, under four seconds, fades out; a click or a key skips it; scripts that drive the window do not get it; no real THOR is needed).

Exclusions and evidence paths: `scripts/e2e-excludes.mjs` (a pattern that matches the evidence directory is refused before the start, the command shows the patterns as typed, a folder name with a comma reaches THOR quoted, a file scan that looked at nothing is a scan issue; a stand-in scanner, no real THOR needed). What THOR does with these flags was measured with the real thing and is in [docs/integration-note.md](docs/integration-note.md).

Custom flags: `scripts/capture-customflags.mjs` takes the two screenshots above from the real THOR (`THOR_DIR=<THOR folder with a usable license>`), and `scripts/e2e-customflags.mjs` (Settings → Advanced: what is refused at once and why, how the text is read into arguments, THOR's answer to good and bad flags, saving and discarding, the common flags and their Add buttons, the line on New scan and the banner for flags that cannot be used, the flags at the end of a scan's command and on its Configuration tab, a setting that changed later leaving a finished scan alone, a hand-edited settings file; the first part against a stand-in scanner, the second, when `THOR_DIR` or `~/Downloads/thor11-macos-tp` holds a THOR with a usable license, against the real THOR including a real scan with `--no-html --no-csv`; `SKIP_REAL=1` leaves that out, `SHOTS=<folder>` saves screenshots).

The Activity tab: `scripts/e2e-activity.mjs` (the list of threads is the last section, below the charts; THOR's own work such as reading the directory tree is called an internal task, has no Skip and is not counted as a scan thread; a thread opening an archive skips the archive; a stand-in scanner, no real THOR needed).

What a scan does before the counter moves, archiving and deleting: `scripts/e2e-scan-steps.mjs` (a real THOR scan with a CPU budget of 4 threads, `THOR_DIR=<THOR folder with a usable license>`, `DATA=<folder to scan>`, default `/opt/homebrew/Cellar`: the step names on the scan page and in the Scans table in THOR's order, then archiving with Undo and the Archived filter, still archived after a restart, the order of the row's buttons, Delete turning red under the pointer, the Size column against the folder on disk, no horizontal scrolling at 1280 and 1440 pixels, the delete question and its Archive instead, Keep it, Delete permanently, and on macOS a folder that cannot be emptied, then deleted on the second try; `SHOTS=<folder>` saves screenshots).

Workflows: `scripts/e2e-workflows.mjs` (a workflow built in the editor, Find folders, For each, THOR scan and Publish reports, started from the start dialog; one scan per folder, with the Workflow label and the filter on the Scans page and the links between scan and run; a publication that runs into an existing file fails while the scan stays Completed, and retrying it publishes without another scan; export and import; the application killed while a command sleeps, then Interrupted, *outcome unknown*, not run again, and the decision that follows; a stand-in scanner and bash, no real THOR needed; it runs on CI) and `scripts/e2e-workflows-real.mjs` (`THOR_DIR=<THOR folder with a usable license>`: the subdirectory example with real scans, and on macOS the image example with two disk images attached read-only with `hdiutil`, scanned, their reports published and detached again by the cleanup step). `scripts/capture-workflows.mjs` takes the workflow screenshots above from a real THOR run on the demo images of `scripts/make-demo-images.mjs`, and checks what THOR reports for each image (macOS, `THOR_DIR=<THOR folder with a usable license>`). The engine itself is covered by `tests/workflow-*.test.ts`, with real shells and the simulated scanner.

A damaged settings file: `scripts/e2e-settings-file.mjs` (a file cut short is kept aside and both folders are recovered from it, a THOR folder that is a number and a concurrency limit that is text take their defaults and are named, the page cannot save them, a byte order mark is ignored, and a first load that fails shows a reason and Try again; no THOR needed; it runs on CI).

Scan folders that cannot be listed: `scripts/e2e-results-folder.mjs` (a record cut short, the `run.json` of another program and a copied scan folder: the window opens, the good scan is listed, the Scans page names the three folders with their reasons, and no `run.json` is written; no THOR needed; it runs on CI).

A scan whose log is gone: `scripts/e2e-missing-log.mjs` (the log of a finished scan with findings is deleted: its counts are kept, it is marked partial with an error issue, the scan page names the missing log and does not call it clean, and `run.json` is not rewritten; no THOR needed; it runs on CI).

THOR UI killed during a scan: `scripts/e2e-crash-mid-scan.mjs` (a scan is started, the application's main process is killed, THOR keeps scanning; at the next start the scan is Running and followed, the scan page says so, it cannot be deleted, and Cancel stops THOR and records Cancelled; a stand-in scanner, no real THOR needed; it runs on CI).

The application's log and crashes: `scripts/e2e-app-log.mjs` (the start and the listed scans are in `logs/app.log`, an error nothing handles is written there and shown once, a crashed page of the window is offered a reload and comes back, Copy diagnostics has the versions, the scans and the end of the log; no THOR needed; it runs on CI).

What the page may ask: `scripts/e2e-ipc-boundary.mjs` (a THOR folder or license file the page names is refused and one chosen in the app's dialog is taken, a scan with arguments of the wrong kind is refused and nothing is created, paging out of bounds is clamped; no THOR needed; it runs on CI).

The window before the earlier scans: `scripts/e2e-window-first.mjs` (30 scans of 4,000 findings: the window says it is loading them, then lists all of them; no THOR needed; it runs on CI). The end-to-end scripts wait for that loading to finish (`launch()` in `scripts/e2e-lib.mjs`).

Leaving while scans run: `scripts/e2e-quit.mjs` (closing the window and Quit both ask first; Keep open keeps the window and the scan, Cancel scans and exit stops THOR and then leaves; a stand-in scanner, no real THOR needed).

A second start: `scripts/e2e-single-instance.mjs` (the app started again on the same profile while a scan runs ends at once, the first window is shown, and the scan stays Running on screen and in its `run.json`; a stand-in scanner, no real THOR needed; it runs on CI).

Why a scan cannot start: `scripts/e2e-start-refusals.mjs` (Start while thor-util updates THOR is refused with the reason at the top of the form, and a results folder that cannot be created is named instead of a button that keeps spinning; a stand-in scanner and thor-util, no real THOR needed). `scripts/e2e-setup.mjs` also downloads THOR for a license that THOR then turns down, after which the setup dialog can still be closed. `scripts/e2e-first-start.mjs` (stand-ins, macOS and Linux, on CI): keys pressed on the start logo, *Set up THOR…* from three places, a malformed or hanging API key, no license issued while the update server cannot be reached, a license issued for a download that then fails (kept, said, reused), a THOR folder whose THOR does not start, a license file chosen before the folder, Cancel and a download that breaks off.

Hiding and marking findings: `scripts/e2e-triage.mjs` (a simulated finished scan from `scripts/triage-fixture.mjs`, and the simulated scanner for a scan that is still running: a finding with an issue reported by THOR and what its icon and details say, select text, Copy and Filter out, the message that goes after two seconds and the Hidden button that lights up, the list of filters, Undo, marking with the star, the panel with its tags and buttons, M, relevant findings first under every sort, a relevant finding that a filter would hide, what is saved, and all of it after the app is closed and started again) and `scripts/e2e-triage-real.mjs` (the same against a copy of a real scan, whose results are compared with a count made straight from the log: `REAL_RUN="<results folder of a finished scan>" node scripts/e2e-triage-real.mjs`). `scripts/capture-triage.mjs` takes the four screenshots above from a real scan the same way.

Settings and the THOR folder: `scripts/e2e-settings-folder.mjs` (a chosen THOR folder is saved at once and the license section describes it, not the folder used before, also when an answer about the old folder is still on its way; an imported license goes into the folder in the field; another setting still waits for Save; stand-in THOR folders, no real THOR needed).

Against THOR Lite: `scripts/e2e-lite.mjs` (license check, forms, a long scan with a second one queued behind it, results; pointed at a full THOR folder it does the same in lab mode) and `scripts/capture-lite.mjs` (the Lite screenshots above).

Against real THOR: `scripts/capture-progress.mjs` (progress stream), `scripts/capture-resources.mjs` (two scans sharing a CPU budget, changing it live, the charts, and skipping a real element) and `scripts/e2e-outputs.mjs` (audit trail from Settings, CSV). `scripts/capture-workers.mjs` shows a stuck thread with a **simulated** scanner (`tests/helpers/fake-thor.cjs`), because real THOR does not hang on demand; its screenshots show the interface, not THOR results.

`scripts/demo/record.mjs` records the demo video the same way, with on-screen annotations; it needs the app built, a THOR folder with a license for this workstation and a mounted image. See [scripts/demo/README.md](scripts/demo/README.md).

**Unit tests on every system, and what CI runs.** `npm test` runs the unit and integration tests. The suites of the scan lifecycle (queue, start, live log, progress, cancel, restore, the command channel, the license and flag checks, workflow scans) run a simulated scanner in THOR's place (`tests/helpers/fake-thor.cjs`, `simple-thor.cjs`) on macOS, Linux and Windows: on macOS and Linux behind shell wrappers under THOR's program names, on Windows, which cannot start a script as a program, through a stand-in file that `src/main/standin.ts` starts (`tests/helpers/standin-thor.ts`). The built app does the same when a test harness sets `THORLAB_STANDIN=1`; a packaged build never does. Still on macOS and Linux only: a scanner that ignores SIGINT and SIGTERM, a program file without the execute permission, THOR's program names on those systems, and the workflow engine suite (it runs bash scripts). The tests that attach disk images with root or administrator rights run on CI and elsewhere only with `THOR_UI_PRIVILEGED_TESTS=1`. CI runs every end-to-end script that needs no real THOR on Linux, and `e2e-quit` and `e2e-crash-mid-scan` on Windows. An end-to-end script copies an earlier real scan from `~/Documents/THOR Lab Results` when one can be read (or the one `REAL_RUN` names); without one it uses fixtures.

## Configuration switches
Packaged builds read only `THORLAB_NO_COMMAND` and `THORLAB_SPLASH`. The test hooks (`THORLAB_USER_DATA`, `THORLAB_E2E_HIDDEN`, `THORLAB_STANDIN`, `THORLAB_PORTAL_URL`, `THORLAB_UPDATE_URL`, and `ELECTRON_RENDERER_URL`, which `npm run dev` sets) work in development builds only, so an environment variable can neither load another page with the bridge to the main process, nor move the settings, nor hide the window of a packaged build; `scripts/smoke-test.mjs` checks that on every packaged build CI makes. A packaged build's menu has no Reload and no developer tools, and its developer tools cannot be opened; a development build keeps both under **View**. Spellchecking is off (its dictionary would be downloaded from Google), and every permission a page could ask for (camera, location, notifications from the page) is refused.

Only the application's own page in its own window can call the main process; a call from anything else is refused and logged. Another THOR folder (whose program the app runs) and a license file to import or to download THOR for are taken only when they were chosen in the app's own dialogs, not as a path the page names; *Open folder* for the THOR folder opens a folder, never a file. What the page sends for a scan, a search or a page of findings is checked for type and size before it is used. A handover export is refused inside an evidence directory also when the destination is reached through a link or spelled in another case.

- `THORLAB_PORTAL_URL`, `THORLAB_UPDATE_URL` – point the Customer Portal and update-server requests at stand-ins (`scripts/e2e-setup.mjs`). Ignored by packaged builds, so an API key can never be redirected.
- `THORLAB_NO_COMMAND=1` – starts scans without the live command channel: the CPU limit is then fixed when a scan starts and elements cannot be skipped.
- `THORLAB_USER_DATA=<absolute folder>` – keeps the settings and the browser profile in that folder instead of the default one above (the test harness uses it; development builds only). The default results folder does not move with it: choose another in Settings, or name it in that folder's `settings.json`.
- `THORLAB_E2E_HIDDEN` – used by the test harness only (development builds). It keeps the window hidden, and with it the logo at the start.
- `THORLAB_SPLASH=0` or `1` – the logo that the application shows in the middle of the window (a video, under four seconds) when it starts, before it fades out (a click or a key skips it). `0` starts without it. `1` shows it even where it is off by default: with the hidden window of the test harness (`scripts/e2e-splash.mjs` uses that) and with the smoke test.
