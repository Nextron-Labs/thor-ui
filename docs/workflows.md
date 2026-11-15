# Workflows

> **Workflows are in beta.** Their steps and options, and the format of saved and exported workflows, may still change in a later version of THOR UI. The app marks them *Beta*.

A workflow repeats the same steps for many targets: find them, prepare each one with your own commands, scan it with THOR, copy the reports somewhere and undo the preparation. The **Workflows** area of THOR UI holds the saved workflows and the history of their runs.

A **definition** is what you edit and save: its name, parameters, steps and settings. A **run** is one execution of it. Every run keeps its own copy of the definition and the parameter values it was started with, so editing a saved workflow never changes a run, finished or not.

**Contents:** [Try it on the demo images](#try-it-on-the-demo-images) · [Your own workflow](#your-own-workflow) · [Steps](#steps) · [Values and references](#values-and-references) · [Commands](#commands) · [THOR scan steps](#thor-scan-steps) · [Publish reports](#publish-reports) · [When a step fails](#when-a-step-fails) · [Cleanup](#cleanup) · [Retrying a failed step](#retrying-a-failed-step) · [Pause, resume and stop](#pause-resume-and-stop) · [When THOR UI ends during a run](#when-thor-ui-ends-during-a-run) · [Following a run](#following-a-run) · [Secrets](#secrets) · [Where workflows are kept](#where-workflows-are-kept) · [Examples](#examples) · [Platforms and what was verified](#platforms-and-what-was-verified)

## Try it on the demo images

The quickest way to see a workflow at work is a folder of small disk images made for it. On macOS, in a checkout of this repository:

```bash
node scripts/make-demo-images.mjs
```

It writes `demo/disk-image-folders/` (git ignores it) with:

| Image | What is in it | What THOR reports |
| --- | --- | --- |
| `WKS-ACCT-01.dd` | Accounting workstation | nothing |
| `WKS-HR-02.dd` | HR workstation | nothing |
| `SRV-WEB-01.dd` | Web server with two webshells in its upload folder, and a line in its log that calls one | three Warnings (two files, one log line) |
| `WKS-DEV-03.dd` | Developer workstation with a hack tool name and a download cradle | an Alert and a Warning |
| `LAPTOP-SALES-04.dd` | Sales laptop | nothing |
| `WKS-OLD-05.dd` | Damaged: no file system is recognised | it cannot be mounted, so it is not scanned |
| `case-notes.txt` | Not an image | left out by a Find files step for `*.dd` |

The images are raw copies (`dd`) of small FAT volumes with the folders of made-up Windows systems. Nothing in them is malware: what THOR reports is a few lines of text that look like attack tools. The folder also holds `process-demo-images.thor-workflow.json`, a workflow that mounts each image read-only with `hdiutil`, scans it, publishes the HTML report and detaches the image again.

1. Open **Workflows**, choose **Import** and pick `process-demo-images.thor-workflow.json`. THOR UI shows what the workflow runs (its commands and where it publishes) and marks it *Imported, not reviewed* until you choose **Mark as reviewed**; it does not start before that. **Edit** shows its steps. The mount step is a Command: THOR UI runs the script you see and knows nothing else about mounting.

   ![The mount step of the demo workflow in the editor](screenshots/41-workflow-editor-command.png)

   The THOR scan step takes its host name and its evidence directory from the item and from the mount step. **Insert value** beside each field lists what it can use.

   ![The THOR scan step, with values of the item and of the mount step](screenshots/42-workflow-editor-scan.png)

2. **Start** asks for the parameters. They are filled in with the demo folder and a `published-reports` folder beside the images. Once the workflow has run, the start dialog offers to fill in the values of its last run, and **Start again** on a run page starts the saved workflow with that run's values (secrets are not kept with a run: enter them again). A table parameter, such as a host list, takes rows pasted into a cell: copied from a spreadsheet, or one row per line with commas or semicolons between the columns. A workflow with a THOR scan step does not start without a THOR folder or a license: that is said once, at the start, not for every item.

   ![The start dialog](screenshots/43-workflow-start.png)

3. The For each of the demo workflow lets you choose the images before any is processed: the run shows **Choose the items** and waits. Untick what you do not want; the choice is recorded with the run.

   ![Choosing the images to process](screenshots/44-workflow-choose-items.png)

4. The run page shows what happens: one image at a time is mounted, scanned and published, its cleanup detaches it, and the next one starts. The current step of each active item is shown beside it.

   ![A run with one image being scanned](screenshots/45-workflow-run-active.png)

5. `WKS-OLD-05.dd` cannot be mounted. Its mount step fails, the item is skipped (the setting of that step), and the run goes on with the next image; at the end the run is *Completed with failures* and the failed step is listed under **Open actions**, where it could be retried. Its cleanup had nothing to detach.

   ![The finished run: the open action for the damaged image, and the steps of one image](screenshots/46-workflow-run-done.png)

   Every attempt of every step can be opened: the command as it ran with its inputs, the checks, the output, and the scan with its findings.

   ![An image with its mount command, its scan and its report](screenshots/47-workflow-run-item.png)

6. The scans are on the Scans page with all their findings, each with a **Workflow** label that links to its run; **Workflow run** in the page head shows the scans of one run. The reports are in `demo/disk-image-folders/published-reports/`.

   ![The scans of the run on the Scans page](screenshots/48-workflow-scans.png)

Things to try next with the same folder:

- Set **Items at the same time** of the For each to 2: two images are prepared and scanned at once, and each scan gets half of the CPU budget's threads (the For each panel shows the numbers for your computer). With more items at once than Settings allows scans at a time, the extra items are prepared and their scans wait for a free slot.
- Change the mount step's **If it fails** to **Wait for me**: the damaged image then holds the run with **Needs attention**, its entry under **Waiting for you** says why, and you retry, skip the image or stop.
- Change the file name of the publish step to `{{ scan.hostname }}.html` and start the workflow twice. The second run finds the reports of the first under the same names: the publication fails and leaves the existing files alone (with **Add a number** it writes `-2` copies instead). Move a file away and **Retry** the publication: it publishes without another scan. With the default name, which holds the scan ID, runs never collide.
- Press **Pause** while an image is scanned: it finishes, including its cleanup, and the next one waits. **Stop** cancels the scan and detaches the image.
- Quit THOR UI from the Dock while an image is being mounted and start it again: the run is *Interrupted* and the mount is marked *outcome unknown* until you decide.

Mounting uses `hdiutil attach -readonly -nobrowse`. Recent macOS prints that the command is deprecated; it still works, and output on stderr does not fail a step. If an image stays mounted after an experiment, `hdiutil info` lists it and `hdiutil detach <mount point>` releases it.

## Your own workflow

**New workflow** starts empty; **New from example** starts from one of the [examples](#examples). Then:

1. Under **Workflow**, give it a name and add the **parameters** that change from run to run (the folder with the images, the report folder, a host list, a password as a *secret*).
2. **Add step** adds the steps that run once, for example a **Find files** step for the images. **Add step** → **For each item** adds the loop; it goes through the list of the step before it.
3. **Add step for each item** adds what happens to every item: a **Command** that makes it readable and reports where (`dir`), a **THOR scan** of `{{ steps.<key>.dir }}`, a **Publish reports** step.
4. **Add cleanup step** under the For each adds what undoes the preparation, with **Undoes** set to the step it undoes.
5. Set what happens when a step fails (**When it fails**), and the success checks of commands.
6. **Save** (or Cmd+S / Ctrl+S). The problems listed at the bottom keep the workflow from starting until they are solved; each links to its step. Leaving the editor with unsaved changes offers **Save and leave**, **Discard changes** and **Keep editing**.

The arrows beside a step move it up and down. A step that runs once can be moved into the For each, and a step of the For each out of it, with the button beside the arrows: a step before the For each becomes its first step, one after it its last; the first step of the For each moves out before it, any other after it. In the script box, Tab indents; press Esc, then Tab, to move on with the keyboard.

The editor's own help texts describe every field; the rest of this page explains how each part behaves.

![The list of workflows with the run history](screenshots/49-workflows.png)

## Steps

| Step | What it does |
| --- | --- |
| **Input list** | A list of values or records that you type in, or that a list or table parameter supplies at the start, for example host names with their shares. |
| **Find files** | Files in a directory that match name patterns (`*.E01`, `*.{dd,E01}` for either), with exclusions; subdirectories only when asked. A link to a file is taken like the file; a link to a folder is not followed and a link that leads nowhere is not taken, and each is said in a warning of the step. |
| **Find folders** | Subdirectories of a directory; by default only the immediate ones. With *Split the directory*, every file below the directory is in exactly one result (see below). |
| **Command** | Your own command or script, run with the shell you choose. |
| **THOR scan** | A scan configured like a new scan. It is checked and queued like any other scan and ends when THOR has finished writing its results. |
| **Publish reports** | Copies reports of a scan to a folder, never overwriting a file. |

A **For each** container repeats the steps inside it for every item of a list: a list parameter, or the list a step before it produced (the files found, the folders, the rows). Steps can come before it, inside it and after it, and neither iteration nor file discovery is required. A workflow has one For each; nested loops are not part of this version.

**Cleanup steps** undo what the regular steps prepared. Each For each has cleanup steps that run after every item, and the workflow has cleanup steps that run once at the end. Command and Publish reports steps can be cleanup steps.

In the editor each step shows its kind in capitals (COMMAND) beside the title you gave it (Mount image read-only). THOR UI knows what its own steps do; for a Command step it knows nothing but the script.

### Find folders and the depth

Each folder found has the fields `path`, `name`, `label` (its path below the directory, `Dept/WKS1`) and `evidence` (what to give a THOR scan). Without *Split the directory*, Find folders returns every folder down to the depth whose name matches, so with a depth of 2 it returns `Dept` and also `Dept/WKS1`: a scan of each would scan the files of `Dept/WKS1` twice.

*Split the directory: every file in exactly one result* divides the directory at the depth instead. With a depth of 2 it returns:

- every folder at depth 2 (`Dept/WKS1`), scanned with everything below it;
- every folder above depth 2 that has no subdirectories, also as a whole;
- the directory and every folder above depth 2 that has files of its own, with only those files: its `evidence` ends in `:NOWALK`, THOR's way of scanning a path without its subdirectories, and its label says *files directly in it*. A folder above the depth with no files of its own needs no result.

A scan of each `evidence` then scans every file once. Folders left out (*Leave out*, or names that start with a dot when those are not included) are not scanned, and neither are their files; the name patterns to include do not apply, since every folder has to take part. Links are not followed. In the New scan form, an evidence directory typed with `:NOWALK` at the end is scanned the same way, and the Configuration tab of such a scan says *Only the files directly in it, not its subdirectories*.

## Values and references

Steps use values with references in their fields:

| Reference | Value |
| --- | --- |
| `{{ params.share }}` | a parameter |
| `{{ item }}`, `{{ item.host }}` | the current item of the For each, or one of its fields |
| `{{ steps.mount.dir }}` | an output of an earlier step, by the step's key |
| `{{ steps.each.completed }}` | after the For each: items in total, completed, failed (by the For each's key) |
| `{{ run.id }}`, `{{ run.started }}` | the run's ID and start (`YYYYMMDD-HHMMSS`) |

**Insert value** beside a field lists what the step can use, so nothing has to be typed by hand. A step sees the parameters, the steps before it at the top level and, inside the For each, the item and the steps before it in the item. Item cleanup sees every step of the item, workflow cleanup every step that runs once. The editor refuses a reference to an output that does not exist, to a later step, or to an item outside the For each.

A value that is missing when the step is about to run keeps the step from starting (it is *not started*, with the reason), and that counts as a failure of the step. It never turns into an empty text. Where a missing value is fine, give a default: `{{ steps.mount.dir ?? "" }}`.

Every key is unique in its workflow. Changing a key in the editor updates every reference to it.

## Commands

### How a command runs

The script is saved to a file in the run folder and the chosen interpreter runs that file, so a one-line command and a long script go the same way and nothing has to be quoted for a command line:

| Shell | Started as |
| --- | --- |
| Bash | `bash --noprofile --norc attempt-1.sh` |
| POSIX sh | `sh attempt-1.sh` |
| PowerShell 7 | `pwsh -NoProfile -NonInteractive -ExecutionPolicy Bypass -File attempt-1.ps1` (UTF-8 with byte order mark) |
| Windows PowerShell | the same with `powershell.exe` (Windows only) |
| Command Prompt | `cmd.exe /d /v:off /s /c ""%THOR_UI_SCRIPT%""` (Windows only; the file starts with `@echo off`, `setlocal EnableDelayedExpansion` and `chcp 65001`) |
| Python 3 | `python3 -X utf8 attempt-1.py` |

The interpreter is looked up on `PATH` when THOR UI starts, and each one found is tried on a small script the way a step runs one. The editor offers the first that works and shows which; one that cannot run a script, such as the `python3.exe` of the Microsoft Store (which only opens the Store), a `.bat` shim or the bash of WSL, is passed over, and when none works the editor says what the first one answered. **Check again** in the editor looks again, for a shell installed after THOR UI started. On Windows, Bash means the bash of Git for Windows when it is installed; otherwise the first `bash.exe` on `PATH`. The bash of WSL sees `C:\` as `/mnt/c` and cannot open the script by its Windows path, so it is offered only if it can.

cmd gets the path of the script from the variable `THOR_UI_SCRIPT` rather than on its command line, and delayed expansion (`!NAME!`) is switched on inside the script: on the command line it would also change a `!` or a `%NAME%` in the path of the results folder. Nothing is translated between platforms: a PowerShell script needs PowerShell. `-ExecutionPolicy Bypass` applies to that one process and lets PowerShell run the unsigned script file THOR UI wrote.

### Inputs

Workflow values reach a script as environment variables only, never as part of its text: the editor refuses a reference such as `{{ params.target }}` in the script. Braces a script uses for itself, such as `{{x}}` in a Python f-string or `docker inspect -f '{{.State.Running}}'`, are left alone. A value is therefore always data, and spaces, quotes, `$`, `%`, `!`, `&`, `|` and non-ASCII characters arrive exactly as they are. Choose **Insert value** in the script box and THOR UI adds an input and writes the variable in the syntax of the shell:

| Shell | Use an input named `IMAGE` as |
| --- | --- |
| Bash, sh | `"$IMAGE"` |
| PowerShell | `$env:IMAGE` |
| cmd | `"!IMAGE!"` (delayed expansion is on in the script; `%IMAGE%` would let `&` or `|` in the value be read as commands, and the editor warns about it) |
| Python | `os.environ["IMAGE"]` |

A list input arrives as the path of a file with one entry per line (a record as one line of JSON), because Windows limits the size of environment variables. Input names use letters, digits and `_`. Reserved are the names THOR UI sets (`THOR_UI_…`), those the shells need (`PATH`, `COMSPEC`, `SYSTEMROOT`, `TEMP`, `TMPDIR`, `HOME`, `SHELL`), and those an interpreter reads when it starts, which would change what runs instead of handing over a value (`IFS`, `BASH_ENV`, `ENV`, `LD_…`, `DYLD_…`, `PYTHON…`, `PERL5LIB`, `NODE_OPTIONS`, `PSModulePath` and a few more). An input the script does not mention is pointed out: it is most likely one that was renamed in the list and not in the script.

THOR UI sets these as well:

| Variable | Value |
| --- | --- |
| `THOR_UI_OUTPUT` | the file for the command's outputs (below) |
| `THOR_UI_WORK_DIR` | a work folder of the item (or of the run) for mount points and copies |
| `THOR_UI_RUN_ID`, `THOR_UI_RUN_FOLDER` | the run and its folder |
| `THOR_UI_ITEM_INDEX` | the number of the item, from 1 |

### Outputs

A command reports named outputs by appending lines to the file named in `THOR_UI_OUTPUT`. The file is read when the command has ended.

```
name=value                one value (the last one counts); spaces around it are dropped
name=value                the same name again: one entry each for a list output
name<<END                 a value over several lines, kept exactly as written,
...                       up to a line that holds only END
END
```

Each line is read in its own encoding, UTF-8 or UTF-16, so a script may mix shells and PowerShell versions. A command that removes the file reports nothing: a required output then fails the step with that reason.

**A value with a line break in it.** `name=value` ends at the end of the line, so a value that holds a line break (a file name taken from evidence can) would report a second output with the text after it: `"dir=$NAME"` with a `NAME` of `x⏎exclude=/` also reports `exclude`. A value that comes from the evidence or from another program, rather than from THOR UI or the person, goes in the long form, with an end line nobody can guess:

| Shell | Report a value that may hold a line break |
| --- | --- |
| Bash, sh | `D="END_$(od -An -N8 -tx1 /dev/urandom \| tr -d ' \n')"; printf 'name<<%s\n%s\n%s\n' "$D" "$VALUE" "$D" >> "$THOR_UI_OUTPUT"` |
| PowerShell | `$d = "END_$([guid]::NewGuid().ToString('N'))"; "name<<$d", $value, $d \| Out-File -Append -Encoding utf8 $env:THOR_UI_OUTPUT` |
| Python | `d = "END_" + secrets.token_hex(8); open(os.environ["THOR_UI_OUTPUT"], "a", encoding="utf-8").write(f"name<<{d}\n{value}\n{d}\n")` |

The examples report only paths THOR UI chose (the work folder) and what the mount tools print on one line, so they use the short form.

| Shell | Report the output `dir` |
| --- | --- |
| Bash, sh | `echo "dir=$THOR_UI_WORK_DIR/mnt" >> "$THOR_UI_OUTPUT"` |
| PowerShell 7 | `"dir=$folder" \| Out-File -Append -Encoding utf8 $env:THOR_UI_OUTPUT` |
| Windows PowerShell | the same; plain `>>` writes UTF-16, which is read as well |
| cmd | `echo dir=!FOLDER!>> "!THOR_UI_OUTPUT!"` |
| Python | `open(os.environ["THOR_UI_OUTPUT"], "a", encoding="utf-8").write("dir=" + folder + "\n")` |

Outputs are declared on the step as path, text or list, required or not. A required output that is not reported, or reported empty, fails the step, so a step that needs it never runs. A name that is not declared is reported as a warning and ignored.

### Success checks, time limit, retries

A command succeeds when its exit code is one of the codes that mean success (`0` unless you change it). Text on stderr alone is not a failure. A step can also require:

- a text in the output (stdout and stderr);
- a path that exists afterwards;
- a verification command, which runs in the same shell with the same inputs and each text output as `OUT_<NAME>`, and has to exit with 0.

The time limit (60 minutes unless you change it, 0 for none) ends the command and everything it started: on macOS and Linux the command runs in a process group of its own, which gets `SIGTERM` and, ten seconds later, `SIGKILL`; on Windows the processes below it are listed first (`Win32_Process`), then `taskkill /T` ends the tree, with `/F` when needed. When processes of it are still there afterwards, the step's outcome is *unknown* and its cleanup waits (below).

What a command printed is kept in `attempt-N.log` beside its script (up to 50 MB; the end is always shown in the run view), with every secret concealed.

A process a command leaves running (started with `&`, such as a tunnel or a mount helper) keeps its output: the step ends once the command has ended and its own output has stopped coming, and what the process writes later goes on into the same log until it ends. To keep it out of the log, send its output to a file of its own.

## THOR scan steps

A THOR scan step is checked like a scan from the New scan page (the sources are there, the results do not land in the evidence, exclusions leave something to scan, THOR accepts the custom flags, the license covers what is asked) and waits in the same queue, so the limit on scans at a time, the CPU budget and the license apply to workflow scans too. Original locations are sent as configured: when the license does not cover them, the scan is refused with that reason. While thor-util updates THOR, or another scan keeps the license check busy, the step waits and tries again.

A scan step without its own thread count (the usual case) starts with its share of the CPU budget, like any scan: the budget divided by the scans that run with it when THOR starts. Scans of a For each that runs several items at once take that many shares between them even though they start a moment apart, so three items at once on a budget of 15 threads start with 5 threads each.

The step ends when THOR has finished and the results are written (the scan is *Completed*, *Completed with issues*, *Failed*, *Cancelled* or *Interrupted*; *Finalizing* is not the end), so the steps after it read complete results. Three things are kept apart:

- **Execution failure**: the scan failed or was cancelled. The step fails.
- **Incomplete coverage**: an evidence source was lost or could not be read completely. By default the step succeeds with a warning; it can be set to fail instead. A warning is not folded away: the step is open with a **Warning** badge, its item says *Incomplete coverage*, and the run summary and the list of runs count the items with warnings. Each item also shows what its scans found.
- **Findings**: alerts, warnings and notices. They never fail a step.

Workflow scans appear on the Scans page like any other, with findings, triage, notes, search, activity, diagnostics and reports. They carry a **Workflow** label with a link to their run and item, the scan's page links to its run, and the Scans page can show the scans of one run (the *Workflow run* list in its header, or *Scans of this run* on the run page). A later failure of the workflow never changes a scan: a scan that completed stays completed when publishing its report fails.

## Publish reports

Publish reports copies the chosen reports of a THOR scan step (HTML report, JSON log, text log, CSV, audit trail) to a destination folder, which is created when it does not exist. The file name is a template; besides workflow values it can use `{{ file.name }}` (`thor.html`), `{{ file.stem }}`, `{{ file.ext }}`, `{{ scan.hostname }}`, `{{ scan.id }}` and `{{ scan.date }}`. The default is `{{ scan.hostname }}_{{ scan.date }}_{{ scan.id }}_{{ file.name }}`. Characters a file system does not take are replaced with `_`.

The destination has to be a full path (`/Volumes/reports`, `D:\Reports`, `\\server\reports`); a relative one would be taken from wherever THOR UI was started. A value can fill in part of it, such as a folder per host, but not its start, and a destination that goes up with `..` is refused, so a value cannot lead out of the folder. A file name longer than 200 bytes is shortened before its extension, which it keeps.

An existing file is never overwritten. When the name is taken the step fails (the default), or the copy gets a number (`-2`, `-3`, …). A file of that name with exactly the same content (SHA-256) is this report already, for example copied by an attempt that ended with THOR UI before it could record it: it counts as published. Temporary copies such an attempt left behind (`<name>.<8 hex digits>.part`) are removed. Each copy is written under a temporary name, compared with the report (SHA-256), and only then hard-linked to its own name, which fails when that name was taken in the meantime; a copy that differs is removed and the step fails, so the next attempt is not refused by it. On file systems without hard links (FAT, exFAT, some network shares) the checked copy is copied once more under its name, which also fails when the name is taken; there the report is written under its final name directly, and checked again afterwards. The SHA-256 recorded is that of the copy. A retry counts a file that an earlier attempt of the same step published, with the same content, as published, so it does not collide with its own copies, and it never starts another scan.

## When a step fails

A step does not retry by itself unless you set it up: up to 10 retries with a delay between attempts. When the retries are used up:

- **Skip the item** (inside the For each, and what a new step there is set to): the item's remaining steps are skipped, its cleanup runs, the failure is kept with the item, and the next item starts. The run ends *Completed with failures*. One image that cannot be read does not hold back the others.
- **Wait for me**: the item waits with what it prepared (no cleanup yet), no new item starts, and the run *Needs attention*. You retry the step, skip the item or stop the run.
- **Stop the workflow** (what a step outside the For each is set to): no new item starts, running commands are ended, running scans cancelled, and cleanup runs (as for Stop below). The run is *Failed*. When an item's failure stopped it, **Skip this item and continue** in Open actions lets the run go on with the items the stop left out; the item counts as skipped, its failure stays recorded. That is refused when the workflow cleanup at the end of the run undid something the items use (a share it disconnected): start the workflow again then.

A step moved out of the For each is set to stop the workflow if it was set to skip the item, which only works inside it.

A step that failed is never passed over: the steps that need its values do not run. While the run is stopping, a step that ends ends because of the stop: no failure setting applies, nothing waits for you, and the cleanup follows.

## Cleanup

A cleanup step runs when all of these hold:

1. It is set to run after how its item (or the run) ended: after success, after a failure (a skipped item counts as failed), after Stop.
2. When it **undoes** steps (the mount it unmounts), at least one of them was started. A step that failed after it started may have done half its work, so started is enough.
3. No command of the item (an earlier cleanup step included; for the workflow cleanup, no command of the whole run) failed to be confirmed as ended. Otherwise the cleanup waits, because the command may still hold what it was doing, and **Run cleanup anyway** lets you go on once you have checked.
4. Every value it uses is there. Otherwise it waits with the reason. Use `??` for values that may be missing. A cleanup step also gets what a step that failed, timed out or was stopped reported before it ended: the device a mount step reported before its mount failed reaches the cleanup that lets the device go.

A cleanup step that does not apply is *not needed*, with the reason. Cleanup steps run in order, each even when one before it failed. A cleanup that fails after its retries stays in **Open actions** with its error, the last line its command wrote and the values it was given (secrets concealed). **Retry cleanup** runs that one step again without repeating anything else; the cleanup steps after it that waited for it are then looked at again. **Mark as handled** is for when you have checked or done its work by hand: THOR UI does not run it, records your decision with the run, and the entry leaves Open actions. A cleanup step whose outcome is not known can be **Treated as done**: it is not run again either. A cleanup step that waits for a value or for a command to be confirmed as ended shows *On hold*. Workflow cleanup runs after all items and their cleanup.

A cleanup command that uses a value of a command (the folder a mount reports) is taken to let go of what that command prepared, whether or not it says so under **Undoes**, and so is one that was marked as handled: a retry prepares it again first. The editor suggests ticking that command under Undoes, so that the cleanup runs only when it ran.

The editor warns when a cleanup step uses a value of a regular step without a default (`{{ steps.mount.dir }}` instead of `{{ steps.mount.dir ?? "" }}`): when that step fails, the value is missing and the cleanup would wait instead of running.

THOR UI promises no rollback: cleanup does what its commands do. The work folder of an item is removed after its cleanup only when it is empty. It is never deleted with its contents, because it may hold a mount point; a folder that is not empty is left in place and listed in Open actions.

## Retrying a failed step

**Retry** in **Open actions** (or **Waiting for you**, while the run waits for a decision) works during the run and after it has ended. A failed item is listed with its Retry as soon as it has ended, while the run goes on with the others or retries another item. **Retry all failed items** starts every failed item again at once, each from its failed step, as many at a time as the For each allows; an item that cannot be retried is named with the reason. The title of each entry leads to its item. A failed command's entry shows the last line it wrote, which usually says why. Before anything runs, THOR UI shows what will:

- The step runs again alone (and what follows it in the item, then the item's cleanup) when every step it uses values of is still good: it succeeded, no cleanup undid it, and its scan is still there. Retrying a publication after the image was unmounted is therefore a direct retry: the scan's results do not need the mount.
- Otherwise those steps run again first, each with the reason (*Mount image: reversed by the cleanup step “Release the image” at 14:02, so it has to run again*), and so do the steps that use their values. Retrying a scan after the cleanup unmounted the image mounts it again, scans, and releases it again.

A THOR scan step that runs again starts a new scan; the scans before keep their state. A retried item starts a new round, and the earlier rounds stay in its history. THOR UI knows that a step needs another only when it uses one of its values: a dependency that is only in your head (a VPN connection a later command expects) is not checked.

- When the failure setting of a step stopped the run, retrying that step goes on with what the stop left out: the items that the stop cancelled while they were in progress (they start again from their first step: their cleanup has run), the items that had not started, and the steps after the For each. Until then the run counts the cancelled items as *stopped*.
- When you stopped the run yourself (or closed THOR UI with **Stop and exit**), its steps are not retried and are not listed as open actions: start the workflow again. Its cleanup steps can still be retried.
- While the run is stopping, nothing is retried until it has stopped.
- When a retry reopens a run that had ended, its workflow cleanup is looked at again at the new end. A cleanup step that undoes a step runs again only when that step ran again (a retry that mounted again is released again); one that undoes nothing runs again by its conditions.

## Pause, resume and stop

- **Pause**: no new item starts. Active items finish their steps and their cleanup; outside the For each, the run pauses before the next step. Until then the run says *Pausing* and what it waits for, and **Keep running** takes the pause back.
- **Resume**: the paused run goes on with what is left. An item that waits for your decision still holds it: no new item starts until you have dealt with it.
- **Stop**: no new work starts, running commands are ended (process tree), running and queued scans are cancelled through the scan queue, and file searches and publications end before their next folder or report. Then the cleanup steps that apply run, once the processes of their item are confirmed gone. The run says *Stopping* until everything has settled; what could not be confirmed is listed in Open actions.
- **End this command**: Stop does not end cleanup, because cleanup is what Stop starts. A cleanup command that hangs (an unmount of a share that is gone) is ended in its step with **End this command**. The step then counts as failed and stays in Open actions, with **Retry cleanup** and **Mark as handled**.

Pause and Stop are not offered once a run has ended, nor while only its workflow cleanup is left: they do nothing to cleanup. A run that ended with cleanup that failed, could not run or was ended by hand says so beside its status, for example *Completed, cleanup outstanding*.

Resuming a workflow does not resume a THOR scan from where it stopped: a scan step that was interrupted runs a new scan.

A run you stopped yourself is not continued by retrying its steps, so its failed steps are not listed as open actions: start the workflow again. Its cleanup steps can still be retried or marked as handled.

A run whose list was empty (a Find step that found nothing) ends *Completed*, but the run page says *No items … Nothing was processed or scanned*, and the run history says *No items found, nothing scanned*.

## When THOR UI ends during a run

Runs are written to disk before every command and every scan starts, so after a crash it is known what may have started. When THOR UI starts again, a run that had work in progress is *Interrupted*:

- a command that was running is marked *Outcome unknown* (with its process ID): it may have finished, failed or still be running. It is never run again by itself. After **Continue** you choose: **Run it again**, **Treat as failed** (the dialog says what its failure setting then does) or **Treat as done** (only for a command without required outputs; for one with them the button is switched off and says why);
- a scan step takes over what became of its scan: a scan THOR finished while THOR UI was closed counts, a scan that never left the queue runs again on Continue, an interrupted scan waits for your decision;
- Find, Input list and Publish steps run again on Continue (publishing counts its own earlier copies).

A run that waited for a decision or for the choice of items when THOR UI ended is not interrupted: it still waits. Every decision that lets it go on (**Skip the item**, choosing the items, **Run it again**, **Treat as failed** or **done**, **Run cleanup anyway**, **Mark as handled**) first asks for the secrets it was started with, as Continue and Retry do: without them, every remaining item that needs one would fail.

**Continue** first shows the commands the run goes on with: a run is continued from its own copy of the workflow, which may not be one you started on this computer (a run in a results folder you received). Until you choose it, nothing of the run moves: the decisions, **Retry**, **Skip the item** and the cleanup actions are switched off, because a decision would otherwise start the item's next steps at once. Secrets are not kept when THOR UI ends, so Continue asks again for the ones the run was started with, held to the same rules as at the start. A run you had paused stays paused (and was pausing: it goes on pausing), and an item that waits for you keeps new items from starting.

Closing THOR UI while workflows run asks first, like closing it during a scan. **Stop and exit** stops the workflows (their cleanup runs) and cancels the scans before the application closes; no scan or workflow starts while it closes. A run that waits for your decision is named in the question: what it set up stays in place while it waits, so **Stop and exit** stops it too and runs its cleanup, and when nothing else runs, **Exit** leaves it as it is, to be continued after the next start. A run that THOR UI's last end interrupted and that you have not continued stays as it is.

If something has not ended after 15 seconds (a cleanup command that hangs), THOR UI offers **Exit now**, and so does every further attempt to close it meanwhile. Exit now ends every command that still runs; cleanup that has not finished is not done, and the run lists it when THOR UI starts again.

## Following a run

The run page shows what a command writes while it runs (the last 16 KB, updated about once a second, secrets concealed); **Open full output** opens the whole log once it has ended. Items found on disk are named by their file or folder name, and by their path below the folder searched when two have the same name (26 images all called `disk.E01` in different case folders); rows of a list that share their first value show all their values. A long name is shortened in the middle, where names that share a beginning still differ.

When a run waits for you (a decision, the choice of items, Continue after THOR UI ended), the **Workflows** link shows how many runs wait and the window title says so, on every page. With desktop notifications on (**Settings › Notifications**), a run that starts to wait, fails or ends raises one; clicking it opens the run. It says the workflow's name and what happened, nothing about the items (no host names, no paths).

## Secrets

A parameter of the kind *secret* (a password, a token) is asked for at every start and never saved: not in the definition, not in the run, not in an export. It can be given to a command only as an input; the editor refuses it in a working directory, a scan step or a publish step, which would write it into files. It is concealed as `«secret»` in the command preview, in the output THOR UI keeps and shows (also when a command prints it in two pieces), and in error messages. Besides the secret as typed, THOR UI conceals the forms commands and tools usually print it in: base64 (as in an HTTP Basic authorization header, wherever the secret starts in what was encoded), URL-encoded (as `mount_smbfs` needs it), JSON-escaped, quoted by `set -x`, and UTF-16 output. It cannot conceal a secret a command changes otherwise (hashed, encrypted, printed in parts or in another encoding): a command should not print its secrets. A secret shorter than four characters is refused, because it could not be told apart from ordinary output. The editor warns about an input named like a credential (`PASSWORD`, `TOKEN`, `API_KEY`) that holds a typed value instead of a secret parameter.

What a command writes to its outputs file is its own. THOR UI keeps those outputs, and the items a For each takes from them, with secrets concealed, and gives the steps that use them the real values: a secret that happens to appear in a path (a password `2026` in `/cases/2026/`) does not change the path a later step gets. After a restart the real values come back once the secret is entered again. A list input that holds a secret is written to a file for the command and removed when the command has ended. A value that reaches a THOR scan, such as an evidence path, is the real one in that scan's own record.

## Where workflows are kept

| | Where |
| --- | --- |
| Saved workflows | `workflows/<id>.json` in the application's data folder (beside `settings.json`; `ThorLabData/` in packaged builds) |
| Runs | `workflow-runs/<start>_<name>_<id>/` in the results folder, beside the scans |
| In a run folder | `workflow-run.json` (the run: definition used, parameters without secrets, every attempt), `steps/<key>/` and `items/<n>/<key>/` with each attempt's script, output and outputs file, `items/<n>/work/` (the item's work folder while it runs; that is why no step can have the key `work`) |

A file that cannot be read, or that does not hold a complete workflow (a step without a title, a step of a kind this version does not know), is set aside (`….damaged-<time>`) and reported, never dropped; the same holds for a damaged run file. Import and Save check the whole workflow before anything is written. **Export** writes a workflow to a `.thor-workflow.json` file and **Import** reads one as a new workflow; a definition never holds a secret value. An imported workflow starts only once it has been reviewed: **Review and start** shows its commands, their shells and scripts, and where it publishes, and **Mark as reviewed** lets it start. Editing and saving it does not count as a review.

Step keys name folders of the run, so two keys that differ only in letter case (`Prepare`, `prepare`) are refused: Windows and macOS would put both in one folder.

## Examples

**New from example** offers the three scenarios the feature was made for:

- **Scan every subdirectory**: Find folders, then a scan of each folder named after it. It works as it is. Find folders splits the directory (see *Find folders and the depth*), so the files directly in the directory get a scan of their own, and raising the depth to 2 or 3 scans every file once. A case directory can hold thousands of system folders, so it starts on all of them without a list to tick, and takes up to 10,000 (*Most matches* of Find folders, *Most items* of the For each). To pick the folders first, tick *Let me choose the items before they are processed* in the For each.
- **Process disk images**: Find files, then for each image *Make the image readable*, a scan of what that command reports, *Publish the report*, and *Release the image* in cleanup.
- **Scan remote file systems**: a host table (each host with a Windows share, or with a folder for SSH) and credentials (a secret), then for each host *Connect*, a scan of the share or folder, and *Disconnect* in cleanup.

The commands of the last two depend on the system and the tools of each lab, so they are placeholders: they explain what to replace and show, as comments, ways to do it on Linux, Windows and macOS, the one for this computer first. Each way is a complete script for the shell named with it (Bash on Linux and macOS, PowerShell on Windows), with the matching script in the cleanup step:

| | Linux | Windows | macOS |
| --- | --- | --- | --- |
| *Make the image readable* | `losetup` and `mount`: raw images, each file system read-only in a folder of its own; needs root | `Mount-DiskImage`: VHD and VHDX, the largest partition. Arsenal Image Mounter (`aim_cli`): raw images, E01 and VMDK. Both need an administrator | `hdiutil`: raw images, each volume in a folder of its own |
| *Connect to the host* | `mount -t cifs`: a Windows share; needs root. `sshfs`: a folder of a Linux or Unix host over SSH; no root | `New-SmbMapping`: a share without a drive letter, scanned by its UNC path | `mount_smbfs`: a Windows share. `sshfs` (macFUSE): a folder over SSH |

The scripts report the folder THOR scans as `dir`, and what the cleanup step needs to let an image go as `device`. A command of a workflow cannot type a password, so where a way needs root, THOR UI has to run as root or `sudo` must allow those commands without one. The placeholders fail when run, and the editor refuses to start the workflow until they have been replaced.

**sshfs.** The second column of the host table is the folder on the host, `/` for all of it. The password goes to sshfs on standard input; with an SSH key of the account THOR UI runs as it is not used. A host seen for the first time is trusted and added to `~/.ssh/known_hosts` (`StrictHostKeyChecking=accept-new`), one whose key has changed is refused, and a host that stops answering is given up after about a minute (`ServerAliveInterval=15`, `ServerAliveCountMax=3`) instead of leaving the scan waiting. Things to know:

- **The host's `/proc` and `/sys` are left out.** THOR skips the `/proc` and `/sys` of its own computer by their type of file system; over SSH they are ordinary files. Scanning `/` as root, THOR tried to read the host's `/proc/kcore`, which is as large as the kernel's address space (279 TB on the test host). So when the folder is `/`, the connect script reports the pattern `/work/mnt/(proc|sys)(/|$)` as the output `exclude`, and the scan step takes it as its Exclusions (`{{ steps.connect.exclude ?? "" }}`, empty for the other ways). `/dev` stays in: its devices are not files THOR reads, and `/dev/shm` is a place malware likes.
- **THOR reads only what the account may read**, and passes over the rest without an error or a warning: with a normal account the files only root may read are counted as scanned and not looked at. Connect as root to scan a whole system.
- **A failed connection says why.** On Linux sshfs runs with `-v`, so the reason ssh gives (`Permission denied`, `Could not resolve hostname`, `No such file or directory`) is the last line of the step's output and appears in the run's open actions; sshfs's own `read: Connection reset by peer` after it is left out. The SSHFS of macFUSE may not know `-v`, so on macOS only that line may come, and `ssh` to the host in Terminal shows the reason.
- **Disconnect always tries to unmount.** When the connection broke, the mount point cannot be read ("Transport endpoint is not connected"), so checking whether something is mounted would find nothing; `fusermount -u` (`umount` on macOS) is tried in any case, and `rmdir` says whether the folder is free again. A mount still in use fails the step, and its retry tries again.

## Platforms and what was verified

Workflows work on every platform THOR UI runs on; a step can need a particular shell or tool, and the editor says when this computer lacks one. Verified for this version:

- macOS (arm64): the engine with real Bash, sh, PowerShell 7 and Python commands, including values with spaces, quotes, `$`, `%`, `!`, `&`, `|` and Unicode, time limits and Stop ending process trees, secrets split across output; the three scenarios with stand-in commands and the simulated scanner; the end-to-end script `scripts/e2e-workflows.mjs` against the built app; and `scripts/e2e-workflows-real.mjs` with real THOR 11.0.0-rc.3 (Forensic Lab license): the subdirectory example as it ships, the same example at depth 2 on a share with files at every level (THOR's audit trails show every file scanned exactly once, with `:NOWALK` for the files above the depth), and the image example with real commands, two disk images attached read-only with `hdiutil` into the items' work folders, scanned, their HTML reports published, detached by the cleanup step and the empty work folders removed.
- Linux: the unit tests and `scripts/e2e-workflows.mjs` on the CI runner.
- Windows: the unit tests on the CI runner, including cmd and Windows PowerShell with the same values, and UTF-16 outputs files.
- The image commands of the examples: `tests/workflow-example-commands.test.ts` makes a small disk image, runs the commands for the system it runs on, finds a file in the image and checks that nothing stays mounted. `hdiutil` on macOS (an image of one volume, and an image without a file system that has to fail; an image with two volumes was tried by hand), `losetup` and `mount` on the Linux runner (an image of one file system and a disk image with a partition table), `Mount-DiskImage` on the Windows runner (a VHDX). The scripts of Arsenal Image Mounter and of the Windows shares are only checked to be valid Bash or PowerShell. The sshfs scripts run there with stand-ins for `sshfs`, `fusermount` and `umount`: what they pass on (the password on standard input, read-only), what they report (`exclude` only for `/`), the reason as the last line when sshfs fails, and an empty work folder afterwards.
- The sshfs way on Linux against a real SSH server (Debian 12, sshfs 3.7.3, OpenSSH 9.2, two Docker containers), the connect and disconnect scripts run by the engine's command runner and THOR 11.0.0-alpha (the x86-64 Linux build) started with the arguments THOR UI builds: a whole host (`/`) as root in lab mode and in file scan mode (4,789 elements and four Warnings, three of them on the planted files, `/proc` and `/sys` left out), one folder with a normal account, a wrong password, an unknown host and a missing folder (each failing within a few seconds with ssh's reason); the work folder was empty afterwards every time. With the same commands run by hand: disconnecting after sshfs was killed, while the mount was in use (fails, a second try succeeds) and after the host stopped answering. Without the exclusion THOR died on the host's `/proc/kcore`; it ran under Rosetta, which could not reserve 279 TB of address space, so how a native build fares there was not seen.

Not verified: Arsenal Image Mounter, E01 and VMDK images, NTFS images on Linux, connections to Windows shares (those commands of the example are only parsed), the sshfs way on macOS (macFUSE with its SSHFS was not available; THOR on macOS also skips a file system named `sshfs` unless `--alldrives` is set, which lab mode does and file scan mode does not, so a file scan of such a mount may scan nothing), network shares as publication destinations (the fallback without hard links is covered only by reading the code), cmd output in code pages other than UTF-8, and the process-tree end on Windows beyond what CI covers.
