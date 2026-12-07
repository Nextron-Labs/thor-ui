# Setting up THOR

How THOR UI finds THOR and its license, downloads them, keeps them current, and what changes with THOR Lite. For the short version, see the [Quick start](../README.md#quick-start).

- [Installing THOR UI](#installing-thor-ui)
- [First start](#first-start)
- [Keeping THOR and its signatures current](#keeping-thor-and-its-signatures-current)
- [THOR versions](#thor-versions)
- [THOR Lite and licenses without lab mode](#thor-lite-and-licenses-without-lab-mode)

## Installing THOR UI

- Every release has one ZIP archive per system: `thor-ui.exe` (Windows), `thor-ui` (Linux) or `THOR UI.app` (macOS) inside.
- Releases up to 0.3.2 also had a single file, `thor-ui.exe` and `thor-ui.AppImage`. If you used one, move the `ThorLabData` folder that was beside it into the folder you extracted. The settings and earlier scans are found again.
- On macOS, move the `.app` out of Downloads first, but not into `/Applications`.

## First start

Without a THOR folder, or with a THOR folder that holds no `.lic` file, the app opens the **Set up THOR** dialog:

1. **THOR program folder:** choose the folder with the THOR executable. The app runs `thor --version` to check it.
2. **License:** if the folder has no license file, or THOR rejects it, import one. A license is bound to a host name, so the dialog names this workstation. The file is copied into the THOR folder and checked by running THOR on an empty folder. That check also finds out [what the license covers](#thor-lite-and-licenses-without-lab-mode).

About the dialog:

- *Set up later* closes it. **Set up THOR…** opens it again: on the Scans page while there are no scans, in the banner on New scan, and under Settings › Scanner while THOR is not set up.
- It stays until it is closed, so a license THOR does not accept is explained, not dropped.
- It waits for the logo at the start: a key or a click that skips the logo does nothing else.

### No THOR and no license yet

Enter a Customer Portal API key (portal: *My Settings › API Key*) in the setup dialog or under Settings › License. The app then:

1. **Gets a license.** It looks for a Forensic Lab license for this workstation's host name and downloads it. If there is none, you pick a contract with free licenses and one license is issued, only after you click, since it uses contract capacity.
   - Before it issues a license, the app checks that the update server can be reached, so a proxy or firewall that blocks it does not cost a license.
   - Issuing cannot be cancelled once it has started (the portal may have issued the license when the answer is lost). Everything before and after it can.
2. **Downloads THOR 11** for this platform, with signatures, from the update server into a `THOR` folder, and uses that folder:
   - `ThorLabData/THOR` beside the app in the release build, the app's user-data folder otherwise.
   - The setup dialog and Settings show that folder (with *Open folder*) and which edition, version and channel came down. The app keeps that note in the folder as `.thorlab-download.json`.

The key is used for these requests only and is never saved.

**When THOR cannot be downloaded after a license was issued** (the channel has no THOR 11 for it, the connection breaks off, *Cancel*):

- The license is kept in that `THOR` folder, and the message says so and where.
- Trying again finds the license in the portal and downloads it again. No further license is used, and the setup says it is the license issued earlier in the session.

**A new download into the same folder:**

- replaces the old package: the programs, `signatures`, `docs` and `tools`;
- keeps everything else: licenses, `custom-signatures`, `config`, plugins, and reports THOR wrote there. Where both have a file of the same name, the new package's file wins;
- leaves nothing behind when the app is closed during the download. The staging folder is removed at the next start, and a previous THOR folder kept for a rollback is put back.

**Network:**

- Requests to the portal and the update server use the system's proxy settings and certificate store, as a browser does.
- A portal that does not answer within 30 seconds, or a lookup cancelled with *Cancel*, ends with a message.
- An API key with a character keys do not have (a space, a line break, a typographic quotation mark) is refused without being repeated on screen.

**A THOR folder that is already set:**

- If THOR in it starts, only the license is fetched.
- If THOR there does not start (a missing execute permission, a build for another system, a file the system holds back), THOR is downloaded into the app's own `THOR` folder and that folder is used. The other folder is left as it is.

### A license file but no THOR

Choose the license file in step 2 and click *Download THOR for this license*. Settings › License has the same button.

- A license can only be told apart by asking. So the update server is asked for THOR first and, if the license is not valid for it, for THOR Lite.
- The first download the license is accepted for is used, and the app shows which edition, version and channel it got.
- To use a THOR folder you already have instead (it may hold your own configuration and rules), choose that folder. The license file you chose is copied into it as soon as THOR in that folder starts, and the license step says so.

### Which channel

The channel is your choice, and nothing falls back to the other one on its own.

| Choice | Channel | Same as |
| --- | --- | --- |
| default | `channel=techpreview` | thor-util's default |
| *Development release* ticked | `channel=development` | `thor-util --dev` |

- Both ask for `version=^11.0.0-0`, so THOR 10 is never taken.
- While THOR 11 is not in the tech preview itself, only the development release has it.
- Every request is `GET /api/v2/products/download?product=…&channel=…&version=^11.0.0-0&with=signatures-thor[-lite]&lic=<MD5 of the license file>`. If nothing is accepted, the message lists the answer for each.

### The THOR folder in Settings

- A THOR folder you choose in **Settings** is used at once, as in the setup dialog. The scanner, the license and the signatures shown below it always belong to the folder in the field.
- A license you import is copied into that folder and checked there.
- The other settings wait for **Save changes**.

## Keeping THOR and its signatures current

**Settings → Scanner** shows the age of the signature set in days. The start screen shows it too, under the logo. In Settings it turns amber after 14 days.

Two buttons run `thor-util` in the THOR folder. Its last line is shown while it works, its whole output afterwards.

- **Update signatures** runs `thor-util update`: the newest signatures only.
- **Upgrade THOR and signatures…** runs `thor-util upgrade`: the THOR program files and the signatures. Your configuration is kept.
  - It asks first, naming the program it replaces, the THOR folder and the channel.
  - The result says what changed, for example "THOR: 11.0.0-dev.260527143559 → 11.0.0-rc.2. Signatures: 1.260531.53229 → 1.261012.161123."
  - The license is checked again with the new program.

**Why the upgrade passes `--version ^11.0.0-0`:**

- Without it, thor-util takes the newest stable release, which is THOR 10 today and would replace THOR 11.
- With a version constraint, thor-util looks in the stable channel. So while THOR 11 is only in the development release, tick *Development release* (`--dev`, the same choice as for the first download).
- Without that tick, the update server answers "No matching version found", and the app says what to do. Nothing falls back from one channel to the other on its own.

**While thor-util works:**

- Both buttons are off while a scan runs, and no scan starts while thor-util works, because it replaces files a scan uses.
- A scan already waiting in the queue stays there and starts when thor-util has finished. A download from the setup dialog waits as well.
- Quitting asks first, as it does for running scans: stopping thor-util can leave the THOR folder half updated. *Stop* ends thor-util; run it again to finish.

**Also good to know:**

- The buttons are there when THOR in the folder does not start, since an upgrade is then the repair.
- In a THOR Lite folder the program is `thor-lite-util`. The app finds it through the package manifest.
- The owner of the license, which thor-util names in its output, is not shown.

## THOR versions

The app is built for **THOR 11** and works well only with it:

- **The log.** It reads THOR 11's JSON log: structured records (`THOR assessment`, `THOR message`) with the schema of version 11. Earlier versions log in other formats (text by default, and JSON records of another shape), so findings would be missing or wrong.
- **The flags.** It starts THOR with the flag names of version 11, some of them new or renamed there (`--target-os`, `--path-remap`, `--file-size-limit`, `--deep`). A build that does not know a flag stops with a usage error, which fails the scan.
- **Two hidden flags.** Progress and what the threads are doing come from `--progress-output`. The live CPU limit and skipping use `--command-pipe`. They are not part of THOR's documented options and may change between builds. Before each scan the app checks that the THOR it runs knows them. If not, or if THOR cannot set the channel up, the scan runs without those features.
- **Which builds were tried.** 11.0.0-dev.260609 and 11.0.0-dev.261013080655 (the full build and THOR Lite), on macOS with Apple silicon. Everything works with them, the live command channel included. That channel has two versions, which THOR does not announce: the app tells them apart by looking in the THOR executable and speaks the one it finds ([details](integration-note.md)).

The app does not refuse another version, but it warns. Settings, the first-start dialog and the New scan page say when the THOR in the chosen folder is not version 11: an older one "is not supported", a newer one "is newer than this app was tried with". Scans can still be started.

| | |
| --- | --- |
| ![Version warning in Settings](screenshots/32-version-warning-settings.png) | ![Version warning in the first-start dialog](screenshots/34-version-warning-setup.png) |
| Settings, with a stand-in THOR 10.7.32 | The first-start dialog |

## THOR Lite and licenses without lab mode

What the license covers decides how the app starts THOR. THOR checks its license against the flags it is started with and refuses a flag the license does not include ("The current license type doesn't allow lab mode scans. Only the Forensic Lab license supports this feature.").

**How the app finds out.** It asks THOR itself, once per THOR folder and set of license files, with small probe scans of an empty folder:

- A Forensic Lab license accepts `--lab`, `--overwrite-hostname` and `--path-remap` together. That takes one start.
- When THOR refuses, each flag is tried on its own, and a plain file scan shows that scanning works at all. Refusals cost nothing, so checking THOR Lite takes one start (about 8 seconds).
- **Settings → License** lists the result with THOR's own reasons.
- Until THOR has answered (the first seconds, or while another THOR scan holds its lock), THOR Lite is already treated as what it is, without the options below. THOR's answer replaces that assumption as soon as it is there.

| | Forensic Lab license | THOR Lite, or any license without lab mode |
| --- | --- | --- |
| How THOR is started | `--lab` | `-a Filescan --deep --no-resource-check --cross-platform-paths --no-thordb --alert-reason-limit 0 --match-limit 0 --file-size-limit 200MB`: the file scan module with what lab mode switches on by itself (the "Filescan" fallback of the THOR manual) |
| Scans at the same time | up to the limit in Settings | one; further scans wait in the queue, because THOR refuses a second instance ("THOR already running") |
| Host name of the source system in the results | yes (`--overwrite-hostname`) | no. The name given to a scan is only used inside the app; THOR's results carry the name of this computer |
| Original locations of a mounted image | yes (`--path-remap`) | no. Findings show the paths as they are on this computer; *Source operating system* (`--target-os`) still applies the path style and excludes of Windows or Linux |
| Audit trail | yes (Settings) | not part of THOR Lite |
| Findings, progress, activity, CPU and memory, CSV, HTML and text report | yes | yes |

**What the license lacks is not hidden:**

- New scan and Settings show those options switched off, each with a line saying what it needs (for THOR Lite: the full THOR with a Forensic Lab license; for the audit trail: the full THOR). The same text is the tooltip.
- Each ends with a *Compare scanners and licenses* link to [nextron-systems.com/compare-our-scanners](https://www.nextron-systems.com/compare-our-scanners/), Nextron's comparison of LOKI, THOR Lite and THOR, and of the Standard and Forensic Lab licenses. It opens in your browser. It is the only address the app opens: the window refuses to open or visit any other ([`src/shared/links.ts`](../src/shared/links.ts)).
- In **Settings → License**, what is not included is shown in yellow, in the same size as what is included.
- With THOR Lite, the **Scans** overview carries a warning banner: it is only the free license, it does not allow commercial use, and it has limitations in functionality and in detection coverage (with *About this license* and the same link).
- A mapping or an audit trail choice kept from an earlier scan is not sent while it is switched off, and comes back with a license that allows it.

**More details:**

- Without a Forensic Lab license the app scans folders the way the manual describes for that case. A scan shows its mode under *Configuration*.
- THOR Lite is recognized from the `docs/manifest.yml` of its package (`lite: true`, which also names the executable) or, without one, from an executable called `thor-lite-…`.
- Checked with THOR Lite and the full build, 11.0.0-rc.1 and 11.0.0-dev.261013080655, on macOS (Apple silicon). The Lite packages for Windows and Linux have not been tried yet. The measurements are in [integration-note.md](integration-note.md).

| | |
| --- | --- |
| ![New scan with THOR Lite](screenshots/30-new-scan-lite.png) | ![What the license covers](screenshots/31-settings-license-lite.png) |
| New scan with THOR Lite: file scan mode, a name instead of a host name, no original locations | Settings: what THOR Lite's license includes, in THOR's own words |
