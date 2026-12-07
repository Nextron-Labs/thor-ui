# Files, settings and recovery

What THOR UI writes, where, and what it does when a file is damaged, missing or the app itself crashes.

- [Results of a scan](#results-of-a-scan)
- [Where the app keeps its data](#where-the-app-keeps-its-data)
- [Settings](#settings)
- [The application's log](#the-applications-log)
- [Scan records and earlier scans](#scan-records-and-earlier-scans)
- [THOR keeps scanning when THOR UI is killed](#thor-keeps-scanning-when-thor-ui-is-killed)

## Results of a scan

Each scan has its own folder under the results folder. The file names are fixed, so the app never has to guess them from THOR's host-name-and-time-stamp defaults.

| File | Content |
| --- | --- |
| `thor.jsonl` | THOR's JSON log; the app reads findings from it |
| `thor.html`, `thor.log` | HTML report and text log |
| `thor.csv` | file hashes and scores (THOR's `--csv`) |
| `audit.jsonl.gz` | audit trail, only when switched on (Settings, or per scan under Advanced) |
| `progress.jsonl` | THOR's progress stream |
| `usage.jsonl` | CPU and memory samples of the scan, taken every few seconds from outside THOR |
| `skipped-elements.jsonl` | elements skipped by the user, only when there are any |
| `triage.json` | the filters that hide findings and the findings you marked relevant, once you decided something ([details](findings.md#saved-with-the-scan)) |
| `analyst-notes.json` | your notes on findings, once there is one ([details](findings.md#analyst-notes)) |
| `run.json`, `process-output.txt` | the app's record of the scan and THOR's console output |

## Where the app keeps its data

**Settings → the line under the title** shows the exact settings file, with a button that opens its folder. The file holds the THOR folder, the results folder, the CPU budget, the limit of scans at a time, whether to write an audit trail, and the custom flags. It holds no secrets (the flags that carry them are refused), and it is read when the app starts.

| | Release build (from the `.zip` archives) | `npm start`, `npm run dev` |
| --- | --- | --- |
| Settings, `settings.json` | `ThorLabData/` beside the application | the user-data folder Electron names after the package: `~/Library/Application Support/thor-lab-ui` (macOS), `~/.config/thor-lab-ui` (Linux), `%APPDATA%\thor-lab-ui` (Windows). Every checkout of the repository shares it |
| Results of the scans | `ThorLabData/results/` | `~/Documents/THOR Lab Results` |
| Saved workflows, `workflows/` | `ThorLabData/workflows/` | the user-data folder above |
| Workflow runs, `workflow-runs/` | in the results folder, beside the scans | in the results folder, beside the scans |
| The application's log, `app.log` | `ThorLabData/logs/` | Electron's log folder for the app: `~/Library/Logs/thor-lab-ui` (macOS), `~/.config/thor-lab-ui/logs` (Linux), `%APPDATA%\thor-lab-ui\logs` (Windows) |

Release builds run in strict portable mode: nothing is written to the user profile.

**Changing the results folder** (in Settings):

- Saving another folder asks first and says what changes. The Scans page then lists the scans in the new folder (they are read at once, with a count while that takes), and new scans are saved there.
- The scans of the old folder stay on disk and are listed again when that folder is chosen again.
- It is refused while scans or workflows are queued or running: they belong to the folder they started in.

## Settings

**Unsaved changes are not lost on the way out.** All settings except the THOR folder (which is used as soon as it is chosen) wait for **Save**.

- Going to another page asks *Keep editing*, *Discard changes* or *Save and leave*. Closing the window, quitting or reloading asks too. So does a workflow in the editor.
- Save is not switched off while something is wrong. The bar says what (for example "Not saved yet: CPU budget: enter a whole number from 1 to 16"), and Save takes the keyboard to that field.
- A missing THOR folder does not keep the other settings from being saved.
- Numbers are put in range when their field is left, not while they are typed.
- *Check folder again* asks THOR in the THOR folder again, as choosing the same folder again does.
- Choosing another THOR folder while scans are queued asks first, because they start with that folder's THOR.

**One window per settings folder:**

- Starting the app a second time while it runs (a second double-click, another `npm start` of a checkout that shares the settings folder) shows the window that is already open and starts nothing else.
- A second copy would treat the first one's running scans as interrupted, and both would overwrite each other's settings, decisions and notes.
- Two copies with *different* settings folders (two portable folders, or `THORLAB_USER_DATA`) can still run side by side. Give each its own results folder.

**A damaged or hand-edited `settings.json`:**

- The file is written in full under another name and then moved into place. A crash or a full disk leaves the old file or the new one, never half of one. A save that fails says so and changes nothing.
- When the file cannot be used at the start (cut short, not valid JSON, empty), it is kept as `settings.json.unreadable-<date and time>` beside a new one. The THOR folder and the results folder are recovered from it when they are still readable, and a note at the top of the window says what happened.
- A value of the wrong kind (text where a number belongs) takes its default and is named in that note. The other settings are kept.
- A byte order mark, which Notepad and Windows PowerShell put in front of UTF-8, is ignored.
- A file that exists but cannot be read (permissions, another program holding it) is left alone and not written over.
- The file carries a `version`. Settings written by a newer THOR UI that this one does not know stay in the file when it saves.

## The application's log

`app.log` records what THOR UI did and what went wrong: its start, the scans it listed (and the folders it could not), each change of a scan's state, and errors nothing else handled.

- It holds no API key, no license and nothing of the evidence. Each scan keeps THOR's own output in its folder.
- It grows to 2 MB and keeps two older files (`app.1.log`, `app.2.log`).
- **Settings → About** shows where it is and opens its folder (*Show the log*). *Copy diagnostics* copies what a question to support needs: the versions, the folders, how many scans were found, and the end of the log.
- An error in the main process that nothing handled is written there and shown once. When the page of the window crashes, THOR UI asks whether to reload it. Scans go on either way.

## Scan records and earlier scans

**Earlier scans at the start.** On every start the app lists the scans it finds in the results folder (each scan folder has a `run.json`), which is why earlier scans appear again. The window opens first and says *Loading earlier scans (n of N)* while every scan's log is read again; with a long history that takes a while. The scans and workflow runs are listed when that is done.

**`run.json`:**

- It is written in full under another name and then moved into place, so a crash or a full disk leaves the old record or the new one, never half of one. A record that cannot be written becomes a scan issue ("run.json could not be written").
- At the start, a record is written back only when the state of its scan changed (a scan that was running when the app closed).
- Records carry `"format": "thor-ui-scan"` and a `formatVersion`. Those of 0.7.0 and earlier have neither and are read as version 1.

**A scan folder that cannot be listed** is not listed, and the **Scans** page names it with the reason and an *Open folder* button. Nothing in it is changed. That is a `run.json` cut short, the file of another program, one written by a newer version of THOR UI, or a copy of a folder that is already listed with the same scan id.

**A scan whose log is gone is not shown as clean.** The findings of a scan are read from THOR's log (`thor.jsonl`) at every start.

- When that log is missing, cannot be read, or is shorter than when the scan was last recorded (the record keeps how many bytes had been read), the scan gets an error issue that says so and is marked *Partial results*. It keeps the Alert, Warning and Notice counts of its record: zeros would be a false all clear.
- A log that ends in the middle of a record is reported too.
- Lines are split on the newline byte before anything is decoded, so one byte that is not valid UTF-8 does not shift every later record.
- A line of more than 64 MB is reported and skipped. One record that cannot be handled does not stop the reading of the others.
- A finding at a level this version does not know (a newer THOR) is listed as an Alert, with a scan issue that names the level.

## THOR keeps scanning when THOR UI is killed

THOR's process id is saved in `run.json` while it runs. At the next start, a process with that id whose command line names this scan's log is THOR still at work:

- The scan stays *Running* instead of becoming *Interrupted*. Its log and progress are read as THOR writes them.
- Its end is recorded when THOR is gone: *Completed* when THOR wrote its completion message, *Interrupted* otherwise, since the exit code is unknown.
- It counts as running for the limit of scans at a time, and cannot be archived or deleted.
- **Cancel** stops THOR by its process id: SIGINT, then SIGTERM and SIGKILL as usual. On Windows THOR is terminated, because its command channel ended with the THOR UI that started it.
- The CPU limit and *Skip* are not available for such a scan.
- If another THOR UI window started it and records its end first, that record is taken over instead of written over.
