# Running scans

How a scan is set up, how scans share the CPU, what the app watches while they run, and what you can do about a stuck thread. To mount an image and start a first scan, see [Scan a disk image](../README.md#scan-a-disk-image).

- [The New scan page](#the-new-scan-page)
- [Threads and the CPU budget](#threads-and-the-cpu-budget)
- [Evidence source checks](#evidence-source-checks)
- [What a scan does before the counter moves](#what-a-scan-does-before-the-counter-moves)
- [Skipping an element a thread is stuck on](#skipping-an-element-a-thread-is-stuck-on)
- [Custom flags for every scan](#custom-flags-for-every-scan)
- [Archiving and deleting scans](#archiving-and-deleting-scans)

## The New scan page

**It remembers what you entered**, also after a restart. After a scan has started, three things are cleared: the host name or label, the evidence directories and the original locations. A host name is written into THOR's results and cannot be corrected afterwards, so the next scan should not take over the last one's. The Advanced options stay. **Clear form** empties the rest, and can be undone.

**It checks what it can before a scan is created:**

- A file size limit has to be a size THOR accepts: `200MB`, `1GB`, a number of bytes, or `0` for none.
- An evidence directory that is the same as another one (also through a link or under another spelling), or inside one that is scanned with its subdirectories, is refused, because THOR would scan it twice. A directory scanned without its subdirectories (`:NOWALK`) does not count.
- A path, pattern or host name with a line break in it is refused.
- Quotes around a pasted path (Windows' *Copy as path*) are taken off.
- A problem is shown on the row it is about, and the keyboard goes to the first one.
- When the drive of the results folder has less free space than the low disk threshold (Settings › Notifications, 5 GB by default), the page says so. So does the window while scans write there, whether desktop notifications are on or not.

**On Windows**, the Configuration tab of a scan shows its command twice: for the Command Prompt, and for PowerShell, where every argument is a literal string.

**Where the form is kept.** Not in `settings.json`, but in the browser storage of the app's own profile (`Local Storage` in the user-data folder). A release build keeps its profile in `ThorLabData` as well, so nothing is left outside it. **Clear form** deletes it; removing `settings.json` does not. Settings are never read from the current working directory: that would depend on how the app was started, and a `settings.json` found there could name the THOR program to run.

## Threads and the CPU budget

THOR can do two things about its CPU use, and neither is "change the number of threads of a running scan":

| What | When | Effect |
| --- | --- | --- |
| `--threads N` | at start only | Number of worker threads. Fixed for the life of the scan. |
| CPU limit (`--cpu-limit` at start, `SetCPULimit` afterwards) | any time, over THOR's command channel | A **system-wide** ceiling, 15 to 100 %: THOR pauses its work while the whole computer is busier than this. |

So the app has one setting, the **CPU budget** in threads, which defaults to all cores. Measured numbers are in [integration-note.md](integration-note.md).

**Each new scan gets its share:**

- It starts with the budget divided by the scans that run with it when THOR starts it (those running, those waiting to start, and the items its workflow runs at once), up to the limit of scans at a time, at least one thread. A number you chose on the New scan page wins.
- Alone, a scan gets the whole budget. Three scans of a workflow that runs three items at once get a third each.
- It starts with the CPU limit the budget stands for: budget ÷ cores. For example, 8 of 15 threads is 53 %.

**The scans share the budget:**

- Every running scan gets the same limit. Two scans each take about half; a third takes a share from both. When one ends, the others get the CPU back. Nothing has to be rebalanced by hand.
- Changing the budget on the Scans page (or in Settings) sets the new limit on all running scans at once. The scan page draws the limit as a line next to the CPU use.

**Limits of THOR:**

- THOR cannot change the threads of a running scan. A scan that started alone keeps the whole budget when others join later. Scans whose threads then add up to more than the cores of the computer are flagged: they share the budget, so each runs slower than it would alone.
- THOR cannot be held below 15 %. On a computer with many cores a small budget gives more than it says: 4 of 64 threads is 6 %, but THOR is held to 15 %, about 9.6 cores. The Scans page and Settings say so next to the budget. A budget that cannot be saved goes back to the one that applies.
- A scan whose limit is *lower* than another's would be starved while the other is busy, so the app never sets different limits.

**The live channel** is THOR's hidden `--command-pipe` option (the ThorCommand interface). Builds without it, or a connection that never opens, leave the scan with the limit it started with, and the scan page says so. `THORLAB_NO_COMMAND=1` turns the channel off.

## Evidence source checks

**When.** THOR UI checks each evidence directory when a scan is created, again before a queued scan is launched, every 15 seconds while it scans, and at the end. The Activity tab shows the last check, including empty directories.

**What happens when a check fails:**

- A failed or changed source prevents the launch.
- During a scan, a source counts as lost when two checks in a row fail. One slow answer of a busy disk is not enough. When the check at the end fails, it is repeated once two seconds later.
- A lost source becomes a persistent scan issue and marks the coverage as uncertain, even if the source comes back.
- THOR goes on until it finishes or you cancel it. There is no automatic pause, retry or resume.

**How the check works:**

- It runs in a separate process with a five-second timeout, so an unresponsive mount does not block the app.
- It reads directory metadata and one directory entry. It reads no file contents and writes nothing to the evidence.
- Up to 32 checks run at once; further ones wait for a free slot. So a scan with more evidence directories than that can still be created.
- The saved identity is the resolved path, the device and the directory's inode or file ID. That detects a mount that disappears or a directory that is replaced.

**What it cannot tell:**

- It is not a cryptographic evidence identity. A file system may reuse identifiers or serve cached data.
- Files below a reachable root can still be unreadable.
- Without a previously saved identity, a mount lost before the first check looks like an intentionally empty directory.

## What a scan does before the counter moves

THOR reports a file as done only once it has checked it, and that starts late. Measured on a mounted image of 282,948 files (THOR 11.0.0-rc.3, lab mode, 15 threads), with the names the scan page and the Scans table use:

| Step | What THOR does | Time |
| --- | --- | --- |
| *Starting THOR* | the app checks which hidden flags this THOR build knows and starts it; THOR has not reported progress yet | seconds (10 s in a test under a CPU limit) |
| *Loading signatures* | reads and compiles its YARA rules, Sigma rules and IOCs (THOR's own module name is *Initializing*) | 12 s |
| *Counting files* | counts the files and folders it is going to scan; there is no total yet, so the bar has no end | 8 s |
| *Gathering file information* (*Gathering file info* in the Scans table) | walks the folders again and reads the name, size and type of every file into batches, which it checks before it scans the contents; the total is known (*282,948 files to scan*), nothing is done yet | 78 s |
| *Scanning* | the counter moves (*0 % · 108 of 282,948 files*) | the rest |

- The bar keeps moving until the first file is done: an empty bar would look stuck.
- It never claims 100 % early, and keeps the coverage it reached after a cancel.
- A THOR build without the progress stream reports none of this. Its scans say *Scanning* from the start.

## Skipping an element a thread is stuck on

**Activity** lists the threads, longest-running first: the element, how long THOR has been on it, its size and, when THOR names one, the step it is on.

- After 5 minutes the time turns amber. After **15 minutes** the element is marked *Hanging?*, and the scan's header and the Scans table point at it too.
- **Skip** asks THOR to stop working on that element and carries on with the rest of the scan. For something inside an archive, the dialog offers the entry or the whole archive.
- THOR's own tasks, such as reading the directory tree, are listed as *Internal task*. They have no Skip.

**THOR does not log a skipped element**, so the app records it itself, at once and before it says the skip worked:

- a *Skipped by you* entry under Scan issues (the scan then ends as *Completed with issues*);
- a line in `skipped-elements.jsonl` in the scan's folder;
- the run manifest.

**Scan issues** groups THOR's errors and warnings by kind ("Cannot read file …"), apart from the findings.

- A group counts every distinct object its messages name, however many.
- *Show all* lists them in a scrolling list. *Copy all paths* puts them on the clipboard, one per line: the answer to "which files were not examined?".
- The tab says while it reads, and says so when it cannot, instead of showing "No scan issues" in the meantime.

## Custom flags for every scan

**Settings → Advanced** takes the THOR flags that every new scan should get, for example `--sigma-threshold low --timeout 24`, or `--no-html --no-csv` for evidence so large that a CSV of every file hash is not wanted.

| | |
| --- | --- |
| ![Custom flags in Settings](screenshots/39-custom-flags-settings.png) | ![A flag THOR does not accept, on New scan](screenshots/40-custom-flags-new-scan.png) |
| Settings → Advanced: the text, the arguments it makes and THOR's answer (real THOR) | New scan: a misspelled flag is found before a scan starts (real THOR) |

### How the text is read

- The flags go to the **end** of THOR's command line, after everything the app sets. A flag given twice takes its later value, which is how the presets of file scan mode (such as `--alert-reason-limit 0` and `--match-limit 0`) can be changed. A list such as `--exclude-component` adds up.
- The text is split into arguments the way a shell splits a line, without escape characters. Spaces and new lines separate arguments. Quotes keep an argument with spaces together: `--stats-csv "C:\Case 12\stats.csv"`.
- A backslash is an ordinary character, because Windows paths are full of them.
- THOR runs in its own folder, so name files with their full path.
- The page shows the arguments it makes of the text, one chip each.

### Common flags

Under the text, eight flags that people ask for have an *Add* button. It puts the flag on a line of its own, and says *Added* when it is there.

| Flag | What it does |
| --- | --- |
| `--log-object "shim cache entry:all"` | logs every Shim Cache entry as an info message. This is what `--printshim` was in THOR 10; THOR 11 has one flag for all object types, and `:all` means no limit |
| `--sigma-threshold low` | loads the Sigma rules of low severity as well. Lab and file scans are deep scans, which load medium and above by themselves, so `medium` would change nothing; THOR's own default is `high` |
| `--timestamp-utc` | times in UTC |
| `--truncate 0` | stops THOR from cutting long values at 2048 characters |
| `--alert-reason-limit 0` | shows every reason of a match in the reports instead of the first two. File scans have it on already; lab scans use THOR's default of 2 |
| `--file-size-limit 256MB` | reads the content of files up to 256 MB, where lab and file scans stop at 200 MB. A limit typed on the New scan page, for one scan, wins over it. Either way the limit is recorded with the scan and shown on its Configuration tab |
| `--cross-platform-paths`, `--memory-dumps` | already on in lab and file scans, which the list says |

`--wsl` is not offered: on Windows it adds the WSL distributions installed on the analysis computer itself, and it never looks into the WSL data of the evidence.

### THOR checks the flags while they are typed

THOR reads all its flags before it acts on any, so the app runs `thor --version <flags>`: a few milliseconds, no scan, no license. THOR prints its version when it understands every flag. Otherwise it stops with the problem in its own words, which the page shows:

- `unknown flag: --bogus`
- `invalid argument "abc" for "--timeout" flag`
- `flag needs an argument: --timeout`
- `Positional arguments specified, but THOR only uses flags: [B]`, for an argument that belongs to no flag (usually a list written with spaces instead of commas)

The same check runs before every scan starts. One wrong flag stops a scan with a message on New scan (a red banner at the top, which a refused *Start* brings into view), and does not fail it after it started. Saving is possible even when THOR refuses the flags: a newer THOR may know them.

### Flags that are refused

**Flags the app sets itself**, each with the place to set it instead:

- the evidence paths, original locations, exclusions, source host name and operating system, threads;
- the CPU limit (the CPU budget sets it and changes it while scans run), the audit trail, `--lab` and `--scan-id`;
- the result files the app reads (`--json`, `--no-json`, `--html`, `--text`, `--csv`, `--output-directory`) and the live view (`--progress-output`, `--command-pipe`);
- `--encryption-key`, because an encrypted log cannot be read;
- the flags that only make THOR print something and stop (`--help`, `--fullhelp`, `--version`, `--list-*`, `--completions`, `--config-preview` and the like).

THOR's aliases of these are refused too, among them its THOR 10 spellings (`--virtual-map`, `--jsonfile`, `--rebase-dir`, `--cpulimit` …), and so is a refused short flag written together with another (`-xp`). `--no-html` and `--no-csv` are accepted: the scan then has no report and no CSV, and the app does not offer them.

**Keys and passwords:** `--vt-key`, `--management-center-token`, `--asgard-token`, `--portal-api-key`, `--remote-password`, and any flag whose name ends in token, password, secret or api-key.

- The text is saved as plain text in `settings.json`, and every scan records its command line. The app keeps secrets out of both.
- THOR reads such values from its own `config/thor.yml`, which it applies to every run (flags on the command line win over it). Or hand it a YAML file of your own with `--config config/mythor.yml`.
- THOR runs in its own folder. It ignores a `--config` file that does not exist, without a word, so the check cannot catch a misspelled name.
- A default that never changes belongs in `thor.yml`.

### Each scan keeps its own copy

- The flags, split into arguments, are in the scan's `run.json` and on its Configuration tab, and the effective command ends with them.
- Changing the setting does not change a scan that exists. A scan waiting in the queue starts with what was set when it was created.
- Settings files and scans from before this existed work as they did.
- **A scan THOR refuses at the start** (the flag checked fine, but THOR stopped anyway) fails with THOR's sentence under Scan issues ("THOR did not accept its command line. It reported …") and, when custom flags were part of it, where to correct them.

What THOR does with duplicated, malformed and stray flags was measured with the real thing and is in [integration-note.md](integration-note.md).

## Archiving and deleting scans

The **Size** column of the Scans table shows how much the results folder of each scan takes on disk: everything in it, the log, the report, the audit trail when there is one. It is measured when the app starts, every few seconds while a scan runs, and when it ends.

A scan that has ended has two more buttons in its row (Delete, then Archive, left of the results folder and Open), and on its own page:

- **Archive** takes it out of the list. It is then listed only under the **Archived** filter, where **Unarchive** brings it back.
  - Nothing is moved: the mark is kept in the scan's `run.json`, so the scan stays archived after a restart and its folder stays where it is.
  - A message after archiving has **Undo**.
- **Delete** deletes the scan's results folder for good. Nothing goes to the Trash: Archive is the way to keep a scan.
  - It asks first, naming the scan, the folder, its size and what goes with it (the findings, THOR's log and report, the decisions in `triage.json`), says that it cannot be undone, and offers to archive the scan instead.
  - The icon turns red under the pointer.
  - A deletion that stops half way (a file in use, no permission) says so and leaves the scan listed with what is left. The scan's `run.json` is deleted last, so trying again finishes the job.

A scan that is queued or running has neither button: cancel it first. The app deletes only a folder that holds the scan's own `run.json`, never the results folder itself.
