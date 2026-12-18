<p align="center">
  <img src="images/thor-ui-logo.png" alt="THOR UI" width="640">
</p>

# THOR UI

A desktop app for Windows, Linux and macOS that runs and watches THOR 11 scans of mounted evidence. Findings, progress, CPU and memory, and what every thread is doing are live in one window.

- Run several scans side by side, with one CPU budget that you can change while they run.
- See findings as THOR logs them. Filter, sort, hide the noise, mark what matters.
- Skip a file that a thread is stuck on instead of restarting the scan.
- Process many disk images in one run with [workflows](docs/workflows.md) (beta): mount, scan, publish, clean up.
- Use a Forensic Lab license (`--lab`, several scans at once) or [THOR Lite](#thor-lite-and-licenses-without-lab-mode).

> [!IMPORTANT]
> THOR UI needs **THOR 11**. THOR 10 is not supported: scans may not start, or may show no findings. See [THOR versions](#thor-versions).

https://github.com/user-attachments/assets/c2771cc7-400c-45b5-8f4c-e29f140583c3

A five-minute tour (no sound): a Windows 11 disk image is mounted read-only and scanned with real THOR. Nothing is mocked.

## Quick start

1. **Download** the ZIP for your system from the [Releases page](https://github.com/Nextron-Labs/thor-ui/releases):

   | System | File |
   | --- | --- |
   | Windows x64 | `thor-ui-<version>-win-x64.zip` |
   | Linux x64 | `thor-ui-<version>-linux-x64.zip` |
   | macOS (Apple silicon) | `thor-ui-<version>-mac-arm64.zip` |

   Check it against `SHA256SUMS.txt` from the same release: `sha256sum -c SHA256SUMS.txt` (macOS: `shasum -a 256 -c SHA256SUMS.txt`).

2. **Extract it into a writable folder of its own.** Nothing is installed. Settings and results go into a `ThorLabData` folder beside the app.

3. **Start it.** The builds are not signed yet:
   - **Windows:** SmartScreen warns on the first start. Click *More info*, then *Run anyway*.
   - **Linux:** run `./thor-ui` (`chmod +x thor-ui` first if the permission got lost).
   - **macOS:** move the app out of Downloads first (not into `/Applications`). Open it with a right-click, or run `xattr -dr com.apple.quarantine "THOR UI.app"`. Give it Full Disk Access if it has to read protected locations.

4. **Point it at THOR 11.** THOR is not included. The *Set up THOR* dialog asks for the THOR folder and a license for this computer's host name: a Forensic Lab license, or THOR Lite's free license. No THOR yet? Enter your Customer Portal API key and the app downloads the license and THOR ([details](docs/setup.md)).

5. **Mount the evidence read-only and scan it.** See the next section.

## Scan a disk image

THOR scans folders, so mount the disk image first. Mount it **read-only**: nothing should write to the evidence.

Before you mount it, you can compare the image with the hash of the acquisition: `sha256sum` (Linux), `Get-FileHash` (Windows), `shasum -a 256` (macOS).

### 1. Mount the image read-only

**Linux** (raw images; needs root):

```bash
# prints the device, for example /dev/loop0
sudo losetup --find --show --read-only --partscan windows-disk0.raw
# lists its partitions: on a Windows disk, C: is usually the largest NTFS one
lsblk -o NAME,SIZE,FSTYPE,LABEL /dev/loop0
sudo mkdir -p /mnt/WINWKS1-C
sudo mount -o ro,noexec,nodev,nosuid /dev/loop0p3 /mnt/WINWKS1-C
```

- An ext4 file system that was not unmounted cleanly also needs the option `noload`.
- NTFS needs the kernel's `ntfs3` driver (`-t ntfs3`, kernel 5.15 and later) or `ntfs-3g`.
- E01 images: `ewfmount image.E01 /mnt/ewf` (libewf) gives a raw `/mnt/ewf/ewf1` to use as above. VMDK and VHDX: `qemu-nbd --read-only`.

**Windows** (VHD and VHDX; PowerShell as administrator):

```powershell
$disk = Mount-DiskImage -ImagePath 'D:\Cases\WINWKS1.vhdx' -Access ReadOnly -PassThru | Get-Disk
Get-Partition -DiskNumber $disk.Number | Format-Table PartitionNumber, DriveLetter, Size, Type
```

- If the disk is offline: `Set-Disk -Number $disk.Number -IsOffline $false`.
- A partition without a drive letter gets one with `Add-PartitionAccessPath -DiskNumber $disk.Number -PartitionNumber <n> -AssignDriveLetter`.
- Raw images, E01 and VMDK need a tool such as Arsenal Image Mounter. Mount them read-only.

**macOS** (raw images: `.raw`, `.dd`, `.img`), as in the video:

```bash
# optional: compare with the hash of the acquisition
shasum -a 256 windows-disk0.raw
# lists the partitions of the image
diskutil image attach --readOnly --noMount windows-disk0.raw
mkdir -p /Users/Shared/WINWKS1-C
diskutil mount readOnly -mountPoint /Users/Shared/WINWKS1-C /dev/disk5s3
```

Use the partition you need in the `mount` line: on a Windows disk, C: is usually the large *Microsoft Basic Data* partition. On a macOS version without `diskutil image`, `hdiutil attach -readonly -nobrowse -imagekey diskimage-class=CRawDiskImage windows-disk0.raw` mounts every volume of the image read-only under `/Volumes`.

### 2. Start the scan

Open **New scan** and fill in:

| Field | Example | What it does |
| --- | --- | --- |
| Source host name or evidence label | `WINWKS1` | the host name in THOR's results |
| Evidence directory | `/mnt/WINWKS1-C` (Windows: `E:\`, macOS: `/Users/Shared/WINWKS1-C`) | the mount point, the folder THOR scans |
| Original location | `C:\` | click *Add original location*, keep or choose the mount point, and enter `C:\`. Findings then show `C:\Windows\…` instead of the mount path |

Click **Start scan**. Findings, progress and the Activity tab fill in while it runs. To scan only part of the drive, add several evidence directories inside the mount point (`…/Users`, `…/Windows/Temp`). The original location stays on the mount point.

### 3. Release the image

When the scan has finished:

**Linux**

```bash
sudo umount /mnt/WINWKS1-C && sudo losetup -d /dev/loop0
```

**Windows**

```powershell
Dismount-DiskImage -ImagePath 'D:\Cases\WINWKS1.vhdx'
```

**macOS**

```bash
diskutil eject /dev/disk5
```

> [!TIP]
> Many images? A [workflow](docs/workflows.md) mounts, scans, publishes and releases each one for you. *New from example → Process disk images* has these commands ready for each system.

## What THOR UI adds to the command line

| | Command line | THOR UI |
| --- | --- | --- |
| **Several scans** | one terminal each | one Scans list, with a queue and a limit on scans at a time |
| **CPU use** | `--threads` fixed at start; parallel scans fight over the cores | one [CPU budget](#scans-and-the-cpu-budget) for all scans, changeable while they run |
| **Performance** | not visible | memory and CPU graphs of every scan |
| **Threads** | not visible | which file each thread is on, for how long, and how big it is |
| **A stuck file** | wait, or kill the whole scan | [skip](#activity-and-stuck-files) that one file or its archive |
| **Findings** | console, report or `grep` | a live table: filter, search, sort, [hide noise, mark what matters](#findings) |
| **Scan issues** | mixed into the log | kept apart; the files THOR could not read can be listed and copied |
| **Progress** | text lines | a bar that counts files and names the step THOR is on |
| **Evidence paths** | `--path-remap` by hand | pick the mount point and its original location |
| **Many targets** | a shell loop | [workflows](docs/workflows.md) (beta) with retries, pause and a record of every step |
| **Reproducibility** | your shell history | each scan keeps its settings, the exact THOR command and THOR's output |
| **Set-up** | find THOR, place the license | a dialog checks THOR and the license, or downloads both |

## Screenshots

| | |
| --- | --- |
| ![Scans with the CPU budget](docs/screenshots/24-scans-cpu-budget.png) | ![Memory and CPU over time](docs/screenshots/25-activity-charts.png) |
| Two scans sharing a CPU budget of 8 threads | Memory and CPU of one scan; the limit follows the budget |
| ![What the threads are doing](docs/screenshots/26-activity-workers.png) | ![First-run setup](docs/screenshots/22-setup-license-needed.png) |
| What each thread is working on (real THOR) | First start: THOR folder, then a license |
| ![A thread that may be hanging](docs/screenshots/27-activity-hanging-simulated.png) | ![Skip dialog](docs/screenshots/28-skip-dialog-simulated.png) |
| An element in progress for 21 minutes (simulated scanner) | Skip the entry or the whole archive (simulated scanner) |
| ![A workflow in the editor](docs/screenshots/41-workflow-editor-command.png) | ![A workflow run](docs/screenshots/46-workflow-run-done.png) |
| A workflow in the editor: a mount command for each disk image (real THOR) | Its run: six images, one damaged and skipped (real THOR) |

## Features

### Scans and the CPU budget

- THOR fixes its number of threads at the start. THOR UI gives all scans one **CPU budget** in threads instead. It defaults to all cores.
- A new scan starts with its share of the budget. All running scans get the same CPU limit, so they share the budget evenly.
- Change the budget on the Scans page while scans run. The new limit applies to all of them at once.
- THOR cannot be held below 15 % of the computer. The page says so when a small budget gives more than it says.

[More about the CPU budget](docs/scanning.md#threads-and-the-cpu-budget)

### Activity and stuck files

- The **Activity** tab lists every thread with the file it is on, for how long, and its size.
- A file in progress for 15 minutes is marked *Hanging?*. **Skip** makes THOR drop it (or its whole archive) and go on with the rest.
- **Scan issues** groups THOR's errors by kind. *Copy all paths* answers "which files were not examined?".

[More about Activity and Skip](docs/scanning.md#skipping-an-element-a-thread-is-stuck-on)

### Findings

- **Filter out:** select any text in a finding, and Filter out hides every finding that contains it, also new ones. A message says how many were hidden, by level, with **Undo**.
- **Relevant:** the star (or **M**) marks a finding as relevant. Relevant findings are listed first, and no filter hides them.
- **Matching rules:** the rules that matched, most findings first, with their counts by level. Hide the matches of a noisy rule and the findings only it matched leave the list; any rule selects its findings in the list.
- **Filter sets:** export the filters and hidden rule matches of one case to a file and import them into the scans of the next, with a preview of what they would hide.
- **Analyst notes** go with each finding. **Export handover** writes the relevant findings to HTML or JSON.
- **Search** looks across the findings of all your scans.
- Your decisions are saved with the scan. THOR's log and reports stay as THOR wrote them.

[More about findings, notes and search](docs/findings.md)

### Workflows (beta)

- A workflow repeats the same steps for many targets: find disk images, folders or hosts, prepare each one with your own commands, scan it, publish the reports, clean up.
- A failed step stops the run, skips the item or waits for you. A retry repeats only what is needed. Every step is recorded.
- Try it on demo images: `node scripts/make-demo-images.mjs` (macOS) builds small disk images and a workflow to import.

[The workflows guide](docs/workflows.md)

### Custom flags for every scan

- **Settings → Advanced** takes THOR flags that every scan gets, for example `--sigma-threshold low --timeout 24`.
- THOR checks them while you type, and again before every scan, so a typo stops a scan before it starts, not halfway.
- Common flags are one click away, such as `--log-object "shim cache entry:all"` (THOR 10's `--printshim`) and `--truncate 0`.
- Flags the app sets itself, and keys and passwords, are refused with a reason.

[More about custom flags](docs/scanning.md#custom-flags-for-every-scan)

### Keeping THOR current

**Settings → Scanner** shows the age of the signatures and runs `thor-util` for you:

- **Update signatures** runs `thor-util update`.
- **Upgrade THOR and signatures** runs `thor-util upgrade --version ^11.0.0-0`, so a THOR 11 folder never gets THOR 10. While THOR 11 is in the development channel only, tick *Development release*.

[More about updates](docs/setup.md#keeping-thor-and-its-signatures-current)

### Desktop notifications

Turn them on in **Settings → Notifications**: a scan finished or failed, an evidence source went away, the result disk is low, a number of findings at a level was reached, a workflow needs you. They never contain evidence paths or finding content. [Details](docs/findings.md#desktop-notifications)

## THOR Lite and licenses without lab mode

The license decides how THOR UI starts THOR. The app asks THOR what the license allows, once for each THOR folder and license.

| | Forensic Lab license | THOR Lite, or a license without lab mode |
| --- | --- | --- |
| How THOR runs | `--lab` | file scan mode (`-a Filescan --deep …`) |
| Scans at the same time | up to the limit in Settings | one; the rest wait in the queue |
| Host name of the source in the results | yes | no: the results carry this computer's name |
| Original locations (`C:\…`) in findings | yes | no: findings show the local paths |
| Audit trail | yes | no |
| Findings, progress, Activity, reports | yes | yes |

What the license lacks is shown switched off, with what it needs and a link to [compare the scanners and licenses](https://www.nextron-systems.com/compare-our-scanners/). With THOR Lite, the Scans page also says that its free license does not allow commercial use.

How THOR UI, THOR and THOR Lite play together (an 84-second animation, no sound; the data in it is illustrative):

https://github.com/user-attachments/assets/3b411505-d6d8-4e44-9d2b-2e448443963d

[More about THOR Lite](docs/setup.md#thor-lite-and-licenses-without-lab-mode)

## THOR versions

- THOR UI reads THOR 11's JSON log and starts THOR with the flag names of version 11. THOR 10 logs in another format and does not know some of the flags.
- Live progress, the CPU limit and Skip use two hidden THOR flags. The app checks for them before every scan. Without them a scan runs without those features.
- It was tried with THOR 11 development builds and release candidates, full and Lite, on macOS (Apple silicon).
- Settings, the setup dialog and New scan warn when the THOR in the folder is not version 11. Scans can still be started.

[More about THOR versions](docs/setup.md#thor-versions)

## Where the app keeps its data

The release builds are portable: everything stays in `ThorLabData` beside the app.

| What | Release build | `npm start`, `npm run dev` |
| --- | --- | --- |
| Settings (`settings.json`) | `ThorLabData/` | the user-data folder: `~/Library/Application Support/thor-lab-ui` (macOS), `~/.config/thor-lab-ui` (Linux), `%APPDATA%\thor-lab-ui` (Windows) |
| Scan results | `ThorLabData/results/` | `~/Documents/THOR Lab Results` |
| Saved workflows | `ThorLabData/workflows/` | the user-data folder |
| The app's log (`app.log`) | `ThorLabData/logs/` | the `logs` folder of the user-data folder (macOS: `~/Library/Logs/thor-lab-ui`) |

**Settings** names the exact settings file under its title and opens its folder. Each scan has a folder of its own in the results folder, with THOR's log (`thor.jsonl`), the HTML report (`thor.html`), the text log, the hash CSV, and the app's record of the scan (`run.json`).

[All files, and how the app handles damaged ones](docs/files-and-settings.md)

## Building from source

```bash
npm install
npm run dev        # development
npm test           # unit tests, simulated-scanner tests and design-token contrast tests
npm run build && npm start
```

Packaging, the end-to-end scripts, the source layout and the design system are in [docs/development.md](docs/development.md). Release notes for each version are in [docs/releases/](docs/releases/).
