# THOR Lab UI – Integration Note (2026-10-12, THOR Lite section added 2026-10-13)

Status: started as read-only discovery from `--fullhelp`; the sections below record what was then verified by running THOR 11.0.0-dev.260609154301 on macOS arm64. Windows and Linux builds of THOR were not available for testing.

## Builds found
| Build | Path | Result |
| --- | --- | --- |
| THOR 11.0.0-dev.260609154301 (darwin/arm64) | ~/Downloads/thor-osx-11.0.0 | Runs. Bundled Forensic Lab license `...20250729-20260723.lic` is **expired**. |
| thor11-macos-tp | ~/Downloads/thor11-macos-tp | Until 2026-10-12 `thor-macosx --version` **segfaulted** (SIGSEGV, cgo) on this host. Replaced on 2026-10-13: 11.0.0-rc.1 first, then 11.0.0-dev.261013080655. Both run. Contains a valid `thor-lab-...-20260807-20270209.lic`. |
| THOR Lite (darwin/arm64) | ~/Downloads/thor-lite-macos | 11.0.0-rc.1, then 11.0.0-dev.261013080655: `thor-lite-macosx`, a Lite license, `docs/manifest.yml` with `lite: true`. See the THOR Lite section. |

## Verified flags (from --fullhelp, 11.0.0-dev.260609)
- `--lab` (Lab license): file system only, deep mode, no resource checks, no ThorDB, all CPU cores, no scan lock.
- `-p <path>` scan root; `-j/--overwrite-hostname` (Lab license).
- `--path-remap/--virtual-map orig:current` (Lab license). **The original path must not contain a colon; the current path may** (e.g. `D:\root:C`). Style is auto-detected from the original path and must match `--target-os`. Split on the *last* colon after the original side is known — do not naive-split.
- `--target-os Windows|Linux`: use with `--lab`, `--path`, `--path-remap`.
- `--threads N` (0 = all cores, negative = subtract). Default 1, but `--lab` forces all cores unless set.
- `--no-scan-lock` (alias `--nodoublecheck`) allows concurrent runs; already implied by `--lab`.
- Outputs: `--json <file>` (newline-delimited JSON), `--html`, `--text/-l`, `--csv`, `-e/--output-directory`, `-i/--scan-id`, `--no-scan-id`, `--silent`, `--console-json`.
- `--exclude-path <regex,...>` (regexes, not globs).
- `--file-size-limit` (default 64MB; Lab uses intense limit).
- Licensing: `--portal-api-key`, `--portal-contracts <ids>`, `--portal-existing-license` (download only, never issue), `--asgard-host/--asgard-token`.

## Discrepancy vs public manual (10.7)
`--lab` effects differ in 11 (no `--nosoft`/`--minimum-sigma-level` lines; adds deep mode, ThorDB off). Treat the binary as authority.

## Portal API (from screenshot, not reachable)
`POST /contract/issue/{contractID}` – "Issue licenses on a contract", formData: `check_only` (bool), `description`, `hostname`, `hostname_type` (host|hash|fhost|fhash|auto), `hostnames` (compat), `multi_count` (int), `skip_existing` (bool), `starts_on`.
- `check_only=true` is a safe, non-consuming dry run.
- `skip_existing=true` avoids consuming capacity for hosts that already have a license.
- Base URL, auth header name and response schema are still unknown.

## Verified by running (macOS arm64, 11.0.0-dev.260609154301)
- JSON log is JSON Lines, `log_version` v3.0.0. Findings are `"type":"THOR assessment"` with `meta.level` Alert/Warning/Notice, `score`, `subject.path`, `reasons[]`, `reason_count`. Status lines are `"type":"THOR message"` with level Info/Warning/Error. (The public jsonlog docs call findings "THOR finding"; the binary emits "THOR assessment".)
- License problems appear as `THOR message` records ("License file found" with `fields.file.valid` / `reason`, then Error "No valid license file found") — usable for validation without scanning evidence.
- **Licenses are hostname-bound.** Both Lab licenses in the folder report `valid:false, reason:"Invalid hostname"` on this Mac (`Temps-MacBook-Pro.local`); they were issued for another host (e.g. `ion.local`). Real scans on this machine are blocked until a license for this host is obtained (the portal flow's purpose).
- `meta.hostname` carries the `-j` override even in startup messages.
- `--config <yaml>` accepts flag names as keys, so the portal API key is passed through a 0600 temp file, not the command line.
- `thor11-macos-tp/thor-macosx` crashes (SIGSEGV) on `--version` on this host; `thor-osx-11.0.0` works.

## Not yet verified
- Real-scanner results for path-remap / target-os combinations, exit codes, SIGINT graceful finalisation (Windows has no equivalent; app terminates), Windows file sharing, whether `--config` key naming `portal-api-key` is honoured.

## Open items
- Progress on Windows: the stream is a plain file (see below), so no pipe handshake is needed; still to confirm that `progress.jsonl` can be read while THOR writes it on Windows (same question as for the log).
- Whether the Lab entitlement works via `--portal-api-key` or only the issue endpoint.
- Working THOR binary + valid Lab license combination for real test scans.
- JSON log format/version of 11.0.0 build (`NextronSystems/jsonlog`).

## Real-scanner verification (macOS arm64, host `ion.local`, 2026-10-12)
- With hostname `ion.local` the Lab license is accepted. THOR logs nothing for an accepted license; rejection logs "License file found ... valid:false" plus Error "No valid license file found". App treats "no license Error" as usable.
- `--lab -p <dir> --target-os Windows --path-remap <dir>:C -j WKS001 --threads 2 --scan-id lab-test1` -> exit 0; findings reported as `C:\readme.txt`, `C:\Windows\Temp\mk test.exe`; `meta.hostname` = WKS001 and `meta.scan_id` = lab-test1 on every record; HTML report written.
- Completion signal: final `THOR message` "Thor Scan finished" (module Report).
- Always-present startup Warnings on macOS: missing Full Disk Access, signatures older than 60 days. They surface as Scan issues (so such runs are "Completed with issues").
- **Cancel (SIGINT, real scan, macOS):** sent during the scan phase -> THOR logs Error `SignalHandler` "Non-interactive mode, exiting.", still writes the closing `Report` records, exits with code 1 within ~0.3 s, and writes **no HTML report**; no "Thor Scan finished" message. Sent during startup (signature loading) -> killed by the signal (exit -2), no log finalisation. The app treats the SignalHandler Error as expected when the user cancelled, and requires "Thor Scan finished" to call a zero-exit run complete.
- Not yet exercised with real scans: Linux root mapping, non-cancel failure exit codes. Concurrent scans, the CSV, the command channel and the audit trail are covered below.

## Log facts learned from a real 440-finding scan (macOS, 2026-10-12)
- `THOR assessment` records carry `meta.level` Alert / Warning / Notice **and also Info** (score below Notice, e.g. score 30 "Interesting file found"). Info assessments are neither findings nor scan issues; the app counts them (Diagnostics) and does not list them. An earlier build counted them as scan issues (54 of the 58 issues shown for that run).
- Findings of module `LogScan` have `subject.type` "log line" (`line_index`, `line`) and no path; the containing file is in `context[0].object.path`.
- Objects inside archives have `subject.unpack_source` (e.g. `["GZIP","TAR"]`); the archive file is a prefix of `subject.path`.
- A finding can carry its own `issues` (`{affected, category, description}`, e.g. "truncated"): the only explicit finding-to-issue relation in the data.
- `context[]` holds related objects with `relations`.
- One finding had 1,226 reasons (2.1 MB record). The UI therefore keeps list rows small, reads a finding from the log by byte offset on demand, and pages/searches its reasons.
- `Init` message "Scan Information" carries `fields.object.versions` (thor, build, signatures, sigma_rules) and the full argument list.
- On SIGINT THOR logs two messages from module `SignalHandler` at Error level ("Received interrupt signal.", "Non-interactive mode, exiting."); the app treats them as expected when the user cancelled.
- THOR scanned 164 MB in about 19 s on this machine (2 threads), so tests that need a scan to stay running use multi-GB folders.

## Progress stream: `--progress-output <file>` (hidden flag; verified on macOS arm64, 11.0.0-dev.260609)
Not in `--fullhelp`, but accepted by the macOS and Windows binaries and present as the config key `progress-output`
(`OutputSection.ProgressOutputFile`). Per the THOR team it takes a file or a FIFO (named pipe on Windows).

**Format.** One JSON object per update, each followed by a blank line, about once a second:

```json
{"CurrentModuleIndex":1,"TotalModuleCount":1,"CurrentModuleName":"Filescan","ModuleStart":1791816456,
 "ModuleProgressTotal":115,"ModuleProgressCurrent":47,
 "WorkerTasks":[{"Element":"/ev/a.json.gz","Start":1791816456,"StackTrace":[{"Element":"/ev/a.json.gz","Start":1791816456},{"Element":"/ev/a.json.gz (parse GZIP archive)","Start":1791816457}]}],
 "RecentCpuWaitPercentage":0.0055}
```

**Measured.**
- No record for the first ~7-12 s (signature loading), then `Initializing` with all totals 0, then `Filescan` (Lab mode has one module: index 1 of 1).
- `ModuleProgressTotal` is the number of **files** under all scan roots combined (115 for a folder with 115 files; two roots gave one summed total), fixed once Filescan starts, minus a few hundred files THOR skips. `ModuleProgressCurrent` is monotonic. It counts files, not bytes: it stalls while a large archive is processed (it sat at 80/115 for the last seconds).
- `WorkerTasks` lists the file each thread is on, with the archive chain in `StackTrace`; the parenthesised suffix is usually an action ("parse GZIP archive", "apply Sigma rules"), sometimes an object id (`(id 6235…)`), which the app ignores.
- The stream ends **without** a final 100% record (last record 7453 of 7853 before a clean exit): completion comes from the process and the log.
- SIGINT adds nothing to the stream; cancel is unchanged.
- **FIFO:** if the FIFO exists but nothing has it open for reading, THOR **blocks at start-up** (log frozen after 36 lines for 75 s on a scan that takes 8 s). With a reader attached before THOR starts it works, and the reader sees EOF when THOR exits. A reader that never drains did not stop the scan within 100 s, but the buffer (~19 KB) filled.
- **Unknown flag:** a build that does not know the flag exits with a usage error, which would fail the scan; `thor --progress-output <path> --version` prints the version only when the flag is known, which the app uses as a check before passing it (cached per executable).

**Decision.** The app passes a per-run **file** (`<results>/<run>/progress.jsonl`) and tails it with the same incremental reader as the log. A file behaves the same on every OS, cannot hang THOR, works on FAT/exFAT lab drives (no mkfifo), and the file path is the per-run association. FIFO/named-pipe transport is not used: Windows pipe direction (who creates the pipe) is unverified from here. The file stays with the run (about 1-2 KB per second of scanning).


## Command channel: `--command-pipe` (the "ThorCommand" interface; hidden flag; two versions)
The protocol comes from the `thorcommand` Go library (client and server) and its `proto/command.proto`. The application implements the **client** side in Node, without any gRPC or protobuf package (`src/main/command/`).

**It has two versions, and a THOR build speaks one of them.** The library was reworked on 2026-06-08 ("use client side TLS" instead of the reverse connection), after 11.0.0-dev.260609 had been built:

| | first version (11.0.0-dev.260609) | second version (11.0.0-rc.1, 11.0.0-dev.261013 and later) |
| --- | --- | --- |
| Who listens | the application; THOR dials in about 10 s after it starts | **THOR** creates the socket itself once it has initialized (7.5 s for Lite, 15 s for the full build in lab mode); the application dials in, repeatedly until it is there |
| Before TLS | both sides exchange `HANDSHAKE\n` | nothing |
| Certificates | the application makes a key and a certificate and hands THOR both (`ENVPASS_KEY`, `ENVPASS_CERT`); the connection is pinned to that certificate | the application makes a client certificate and hands THOR **only the certificate** (`ENVPASS_CLIENT_CERT`, base64 DER); THOR makes its own server certificate, requires a client certificate and trusts only the one it was given; the application cannot check THOR's |
| What a client of the other version sees | | `Error / CommandListener / Failed to initialize command pipe` (the error is empty: Go's `errors.New` does not serialize) at the start of the scan, because THOR finds no `ENVPASS_CLIENT_CERT`; it has already created the socket file by then, and leaves it behind |

THOR does not say which one it speaks. A build holds the name of the environment variable its version reads, so the application searches the executable for `ENVPASS_CLIENT_CERT` (second version) or `ENVPASS_KEY` (first) once per file (`src/main/command/protocol.ts`; checked on all four builds on this Mac) and starts the channel accordingly; a build with neither marker gets the second version. A THOR that logs the error anyway is handled as "no live control" (a note on the controls, not a scan issue).

Checked on macOS arm64 with the application's client against 11.0.0-dev.260609 (first version) and 11.0.0-dev.261013080655 (second version, full and Lite): connected after 10.0 s, 15.1 s and 7.5 s; `Status` (worker stacks with task ids), `SetCPULimit` (THOR logs "CPU limit change requested via command pipe"), `CancelTask`, `Ping` and `Stop` ("Stop requested via command pipe", exit code 1) all worked; and through the application itself on Lite and the full build: control connected, workers from THOR's status, a budget change reaching the running scan (40 % to 20 %), and a real skip. The Windows named-pipe form of the second version is unverified (the library listens with a Windows named pipe there).

**Details of the first version** (the numbered list below is that version):

**Connecting (reverse connection: the application listens, THOR dials in).**
1. The app creates a socket in a private folder with a short path (macOS and Linux; the limit is about 100 bytes) or the named pipe `\\.\pipe\thorlab-<id>` (Windows), listens on it and starts THOR with `--command-pipe <path>`.
2. It generates a self-signed RSA-2048 certificate for the name `thor-command` and hands key and certificate to THOR in its environment, as the library does: `ENVPASS_KEY` (base64 PKCS#8 DER) and `ENVPASS_CERT` (base64 DER).
3. THOR connects **about ten seconds after it starts** (10.4 s on the test Mac: after its initialisation), writes `HANDSHAKE\n` and expects the same back.
4. The app is then the TLS client (ALPN `h2`, server name `thor-command`) and **pins the certificate it generated**; any other peer is dropped. On top of TLS it speaks gRPC over HTTP/2 (`node:http2`, 5-byte message frames, a hand-written protobuf codec) and checks the connection with `Ping`.
5. THOR serves one connection at a time and dials again when it ends. The key never appears on a command line, in the run manifest or in the logs.

The flag is checked like `--progress-output`: `thor --command-pipe <path> --version` prints the version only when the flag is known. A THOR without it, a channel that cannot be set up or one that never connects leave the scan running with the CPU limit it started with (`--cpu-limit`), and the scan page says why.

**The five calls (`/thor.CommandService/…`).**
- `Ping` – used as the connection check.
- `Status` – module, progress (0 to 1) and, per worker, a stack of tasks, each with `ID` (UUID), `Start` (seconds since the epoch), `Canceled` and `Element` (the JSON log object of the element: `type`, `path`, `exists`, `extension`, `magic_header`, `size`, and `hashes`, `first_bytes`, `file_times`, `permissions` for top-level files; `unpack_source` for entries inside archives). The stack of a `.json.gz` that holds a `.json` has **four** tasks: the archive, a step on it, the entry inside, a step on that. Consecutive tasks about the same element are therefore one *level*; the name of the step ("parse GZIP archive") is only in the progress file. **The `Canceled` flag is also set, for less than a poll, on about 2 % of tasks nobody cancelled** (measured over 934 tasks): it is set as tasks finish, so the app does not use it, and shows "Skipping…" only for skips it requested itself.
- `CancelTask(ID)` – cancels the task and everything that depends on it, so cancelling a level skips that element and what is inside it. Cancelling the innermost element left the rest of its archive running; cancelling the outermost took the entry with it. The tasks were gone from `Status` within 0.7 s. An id THOR does not know gives gRPC status 5 "Task not found" (what the app shows as "THOR has already finished with this element": real THOR gets through small files in milliseconds). **THOR writes nothing to its log about a cancelled task**, which is why the app records every skip itself (a scan issue, `skipped-elements.jsonl`, the manifest).
- `Stop` – THOR logs "Stop requested via command pipe" (module `CommandListener`) and "Stored current position for resume. Use --resume in addition to the current command line options to resume later.", exits with code 1 within about 0.3 s, usually before it has answered, and writes no closing `Report` records (SIGINT does). The app uses it to cancel on Windows, where a child process has no SIGINT; on macOS and Linux it keeps SIGINT. (`--resume` after a `Stop` re-reads some files: in a test, 3 of 10 findings of the resumed run were duplicates and a restart costs about 10 s.)
- `SetCPULimit(percent)` – see below. **No call changes the number of threads.**

**Tasks without an element (measured 2026-10-14 with 11.0.0-dev.261013, lab mode, macOS, 171,000 files, 6 threads; source: thorx `lib/features/progresstracker` and `lib/modules/filescan`, same code in `develop`).** THOR tracks every unit of work as a task, and most tasks belong to an object (a file). Some have only an action, and `Task.String()` is that action when there is no object:
- `Walking files under <root>`: one task for the walk and one for every directory it is in, so one thread whose stack is as deep as the tree is at that moment. It is the extra busy thread (7 of 6, 16 of 15).
- `Enumerating files under <root>`: the same, for the count of the files that comes first and gives the progress total (`SetModuleProgressNeeded`).
- `gathering information on <file>`: a worker collecting the meta information of one file, under a second. The result goes into a per-thread bulk, which THOR checks with YARA in one call (`Checking bulk`, inside the element that filled it) before it scans a single file. That is why the counter stays at 0 for about 8 s (0 of 61,510 on the test tree) while all threads look busy.
- `Opening archive`, `EVTX chunk i / n`.

In lab mode the Filescan module is module 1 of 1 (`TotalModuleCount` 1): there is no ProcessCheck or any other module. The stream starts after the signatures are loaded, with about 5 s of `Initializing` and no busy thread.

For such a task the command channel's `Element` is the JSON `null` (the object is nil) and the message has no action, so `Status` does not name it. The progress file lists the same tasks in the same order as text, so the app names a task from the line at its place that started in the same second (`internalNames` in `src/main/workers.ts`). Threads that started the same kind of work in the same second cannot be told apart and get what their lines share ("Gathering information on …"); a task that started after the last write of the progress file (once a second) stays "Internal task". Asking THOR to put the action into `Task` would name them all.

**Cancelling one of them ends the work, it does not skip an element.** Measured: `CancelTask` on the walk (the top row of the Activity tab, then "Unknown element") ended it at the directory it was in. THOR registered 108,476 of 201,941 elements, the scan ended as "Completed with issues" with the progress counter at 79 %, and nothing in THOR's log says the rest of the tree was never looked at. From the source (not measured): cancelling a `Checking bulk` leaves its elements marked as having no YARA match (`NoObjectScan`), and cancelling the element it runs in drops the whole bulk. So the app gives a task without an element no id to skip (`WorkerLevel.internal`, no `taskId`), shows no Skip button for it, and `skipElement` refuses it.

**What the CPU limit does (measured, 15 logical CPUs).** `thor --help` says it *pauses any THOR actions when the system-wide CPU usage exceeds the threshold*, clipped to 15 to 100 %, default 95.
- One scan with 15 threads: limit 100 gave THOR 11 to 13 cores and a computer at 83 to 97 %; limit 50 held the computer at 46 to 52 %; limit 15 left THOR 1.5 to 2.6 cores. The share of the last minute THOR spent waiting (`RecentCpuWaitPercentage`, also in the progress stream) rose towards 0.8.
- Two scans with the same limit share the CPU about evenly (default limit: 6.1 to 7.8 cores each). With limit 50 the computer's total ranged from 44 to 73 %: the control is loose with two scans.
- Two scans with **different** limits: the lower one is starved while the other is busy (50 and 25: the second got 0.0 to 1.1 cores, the first took the rest; the reverse likewise). A system-wide ceiling per scan is a priority, not a share, so the app sets the **same limit on every scan** and calls the number the CPU budget.
- Because the ceiling is system-wide, anything else running on the computer (another person's scans, a browser) counts against it. In one test the scans got 2 cores of an allowed 8 for this reason.
- The pause happens between actions: scans that were held at 15 % or starved for 20 seconds logged no timeout, error or cancellation.

**Not verified:** Windows (whether THOR wants `\\.\pipe\<name>` in full, as the library's `npipe` does, and whether the pipe direction works), Linux, and a task that is truly hung (a cancel may then take longer, or never finish).

## THOR Lite and licenses without lab mode (macOS arm64, 11.0.0-rc.1 Lite and full, 2026-10-13)
**The license decides which flags THOR accepts.** THOR validates the license against the flags it is started with. For a flag the license does not cover it logs `License file found` with `valid: false` and a reason, then `No valid license file found` (Error), and exits with code 1 within a fraction of a second, before it loads any signatures. Measured on THOR Lite (the full build with a Forensic Lab license accepted all of these):
- `--lab`: "The current license type doesn't allow lab mode scans. Only the Forensic Lab license supports this feature. Visit the online manual for more information and alternative commands that…"
- `--overwrite-hostname` (`-j`): "…doesn't allow setting the hostname. Only the Forensic Lab license supports this feature…"
- `--path-remap` (`--virtual-map`): "…doesn't allow virtual mapping. Only the Forensic Lab license supports this feature…"
- Accepted on Lite: `-a Filescan`, `--deep`, `--no-resource-check`, `--cross-platform-paths`, `--no-thordb`, `--alert-reason-limit 0`, `--match-limit 0`, `--target-os Windows`, `--scan-id`, `--threads`, `--cpu-limit`, `--file-size-limit`, `--exclude-path`, `--json`, `--html`, `--text`, `--csv`, `--progress-output`. `--audit-trail` is accepted and does nothing: the feature is switched off for Lite.
- The application asks THOR instead of guessing from a name or a license type (`src/main/thor.ts`, `probeLicenses`): a probe scan of an empty folder with all three restricted flags; if THOR refuses, one probe per flag and a plain file scan. A Forensic Lab license takes one start (18.5 s on the full build, which loads far more), Lite about 8 s (the refusals are instant, the plain scan loads the Lite rules). The answer is kept per executable and set of license files (0.02 s afterwards). Until there is an answer the forms assume what THOR Lite lacks (`offeredFeatures` in `src/shared/mode.ts`: no path remap, no host name, no audit trail, one scan at a time, going by the package manifest or the executable name); the answer replaces that stopgap, and the main process never relies on it (starting a scan waits for the probe). What is lacking is shown switched off with the reason (`unavailableReason`, the one place that words it), not hidden, and with a link to the Nextron get started page. The window refuses every window open and every navigation except that address, which goes to the system browser (`isOpenableLink` in `src/shared/links.ts`, `setWindowOpenHandler` in `src/main/index.ts`).

**File scan mode** is the "Filescan" fallback of the THOR manual with the presets of `--lab` spelled out (`--help` of `--lab`: file system only, no resource checks, deep, no ThorDB, platform-independent IOCs, all cores, no scan lock, no signature match limit). `--lab`'s lock-free behaviour is not reproduced: `--no-scan-lock` was deliberately not tried on Lite, because the one-instance rule is part of the license. Effective arguments (the `Scan Information` record) show what THOR really ran with.

**One instance at a time.** A second THOR Lite started while another ran logged `Error / Init / THOR already running` and ended after about 6 s without scanning. The application queues such scans (the queue already existed) and, when a scan started elsewhere is in the way, says so.

**What Lite does.** JSON log (`.jsonl`) with the same record shapes as the full build (a 582 MB folder: 118 records, 6 s scan, 13 s in all), the progress stream works (the 10.7.32 Lite disabled `ProgressTracker` and `WorkerProgressTracker`; 11.0.0-rc.1 does not), CPU and memory sampling works, findings carry every reason with `--alert-reason-limit 0` (611 reasons on one finding). `Disabled components` (reason "Component is not available in THOR Lite") lists the modules and features that are off, among them `AuditTrail`; the application reads that to know that there is no audit trail.

**Quirks of the Lite package** (11.0.0-rc.1 and still 11.0.0-dev.261013080655; its `config/thor.yml` has the v10 keys, the full package's has none): `max_file_size: 31457280` makes the effective `--file-size-limit` 30 MB even with `--deep` (lab mode would have 200 MB), so the application asks for `200MB`; `minmem: 50` is read as `--memory-limit 50B` and every scan logs the Warning "--memory-limit is set to 50B, which is unreasonably small"; the build date 0001-01-01 makes `THOR binary is older than 365 days` appear. The first two are THOR's own warnings and are listed as scan issues like any other; the third went away with a build that carries its build date.

**Command channel.** The "Failed to initialize command pipe" error that the first rc.1 builds logged was the application's: they speak the second version of the channel (see the section above) and the application then spoke only the first. Nothing is wrong on the THOR side. The application now speaks both.

**Package manifest.** `docs/manifest.yml` of both packages: `version`, `os`, `executables.thor[0].path` (the executable of THOR itself), `thor_util`, `required_license_specials`, `lite` and `package_name`. The application uses `lite` and the executable path; without a manifest it falls back to the known executable names.

**Not verified:** the Lite packages for Windows and Linux (executable names follow the manifest; the fallback names are guesses), `--no-scan-lock` on Lite (see above), license types other than Forensic Lab and Lite.

## Exclusions and list flags (macOS arm64, 11.0.0-dev.261013080655, lab mode, 2026-10-14)
Found when a scan of `/Users/analyst/Downloads/mounted-image` with `--exclude-path \\Windows\\ --exclude-path "\\Program Files" --exclude-path \\Users` ended after 9 seconds with "Filescan: Finished module ... SCANNED_ELEMENTS: 0", no findings and a clean report. Every number below is `scanned_elements` of a lab-mode scan of a tree of five files in directories `Windows`, `Program Files`, `Users`, `other` (13 elements without exclusions), one flag at a time.

**What an exclusion is matched against.** The path of every file and directory as it is **on this computer**, ignoring case, in two forms: as it is and with every `/` written as `\`. So `\\Windows\\` excludes `…/Windows/…` (11), and `/Windows/` does too (11); `^/` and `^\\` each exclude everything (0). The original location of `--path-remap` plays no part: with `--path-remap <dir>:C --target-os Windows`, `^C:\\Windows\\` excludes nothing (13) and `\\Users` still excludes everything (0). The manual's example `^C:\\Windows\\System32\\config\\.*$` therefore only works when THOR runs on that Windows system. The path is the one THOR resolved (`/var/folders/…` is scanned as `/private/var/folders/…`).

**The evidence directory is matched like everything else, without a separator at the end.** `evidence$` excludes everything (0), `evidence\\$` nothing (13), `\\evidence\\` everything inside but not the directory (1 element). A pattern for a name inside the image, such as `\\Users` for `C:\Users`, also matches a mount point like `/Users/analyst/...` and THOR skips the whole scan without a word: "Scanning <dir> RECURSIVE" is followed at once by "Finished module" with 0. The app refuses such patterns before the start (`src/shared/excludes.ts`) and lists a file scan that looked at no more than the evidence directories as a scan issue ("Nothing in the evidence was scanned": 0 for an excluded directory, 1 for an empty one).

**List flags split at commas.** `--path`, `--path-remap` and `--exclude-path` are `<a,b,...>` lists (the manual's synopsis) read as CSV. `--path "/tmp/Case 12, laptop"` scanned 0 elements ("Could not scan path" twice), `--path '"/tmp/Case 12, laptop"'` 5 (all of its files). `--exclude-path Windo{1,3}ws` excluded nothing (13), `--exclude-path '"Windo{1,3}ws"'` the `Windows` directory (10). The app quotes a value with a comma or a quote that way (`listValue` in `src/main/args.ts`). `--json`, `--overwrite-hostname`, `--output-directory` and the like are single values and need none.

**The command shown in the app** is quoted for the shell of this system (single quotes on macOS and Linux, so that `\\Windows\\` is shown as it was typed; before it was bare, which a POSIX shell reads as `\Windows\`, or JSON-escaped with doubled backslashes).

## Custom flags (macOS arm64; THOR 11.0.0-rc.2, 11.0.0-dev.260609 and THOR Lite 11.0.0-rc.2; lab mode; 2026-10-16)
Measured for Settings → Advanced, which adds flags typed by the person to the end of every scan's command line. Everything below is the same in all three builds unless said.

**`thor --version <flags>` reads every flag before it acts on any.** With flags it understands THOR prints its version (`THOR 11.0.0-rc.2`, then the build and library lines, 7 lines) and exits 0; with a problem it prints its flag list and then the problem and exits 1, in 10 to 20 ms, without a license and without scanning. The problem is a line `Problem: <text>` below a `> Usage Error` heading: `unknown flag: --bogus`; `invalid argument "abc" for "--timeout" flag: strconv.ParseFloat: parsing "abc": invalid syntax`; `flag needs an argument: --timeout` (also with the detailed help of that flag). An argument that belongs to no flag has no heading: the last line of the output is `Positional arguments specified, but THOR only uses flags: [B]`, again exit 1 (checked with a real start as well: THOR stops before it logs anything, so the sentence is only in its output, never in the JSON log). `--version` has to go **first**: `thor --version --timeout` says "flag needs an argument: --timeout", while `thor --timeout --version` takes `--version` as the value ("invalid argument "--version" for "--timeout" flag"). The boolean flags take the next word as their value: `--low-priority 5` is `invalid argument "5" for "--low-priority" flag: strconv.ParseBool: parsing "5": invalid syntax`. `--help long` and `--help detailed` print every flag with its value placeholder and are the list to check against.

**Repeated flags.** A single-valued flag takes its later value: `--threads 2 --threads 5` and `--alert-reason-limit 0 --alert-reason-limit 5` both end as 5 in the effective configuration. A list adds up: `--exclude-path a --exclude-path b` is both. `--flag=value` and `--flag value` are the same. That is why the app puts the custom flags last: they replace what the app presets (the file scan mode presets such as `--alert-reason-limit 0` and `--match-limit 0`), and refuses the flags it needs for itself.

**`--config-preview`** prints the effective configuration as YAML (`path:`, `lab: true`, `threads: 5`, one key per flag, a comment with each flag's description above it) and exits 0, without a scan and without a license, which shows what THOR makes of a set of flags. Together with `--version` the version wins and nothing else is printed.

**`--no-html` and `--no-csv` win over an explicit `--html <file>` and `--csv <file>`**: the parser takes both (`html: …` and `no-html: true` in the preview), and a real lab scan of a one-file folder started with `--html`, `--csv`, `--text`, `--json` and then `--no-html --no-csv --low-priority --timeout 24 -x 60` wrote `thor.jsonl` and `thor.log` and no `thor.html` and no `thor.csv`, and finished (exit 0, "Thor Scan finished"). The app treats a report that is not there as no report (the Open report button depends on the file), so the two flags are allowed. `--no-json` is not: the findings are read from the JSON log.

**`config/thor.yml` is applied to every run** and the values given as flags win over it (manual, `core/flags.rst` and `deployment/smb.rst`). The file that ships is all comments. A default that should never change belongs there, and so does a key or password, which the app keeps out of its settings file and out of the record of a scan (`--vt-key`, `--management-center-token`, `--portal-api-key`, `--remote-password` are refused).

**`--log-object` is THOR 10's `--printshim` and `--printamcache`** (THOR 10.7.30 `--fullhelp`: "Include all SHIM cache entries / AmCache entries in the output as 'info' level messages"). THOR 11 has one flag for every object type (`--describe-object-type all` lists 88, among them `shim cache entry` and `AmCache entry`). The limit after the colon: `all` is a deliberate alias for no limit (thorx `lib/config/flags/logobjecttype.go`: `parts[1] == "all"` is `math.MaxUint`, and so is no limit at all), a number is the limit, `unlimited` is refused (`invalid log object type limit "unlimited": strconv.ParseUint`), `0` logs nothing; the type name is not case sensitive; `*` stands for every type; repeating the flag adds up (`--log-object file --log-object "shim cache entry:all"` is both). Measured with a real run over the SYSTEM hive of a mounted Windows image (`Windows/System32/config/SYSTEM`, 15 MB), file scan mode (`-a Filescan --deep …`, which parses the hive): no flag, 0 shim cache entries; `"shim cache entry:all"`, `"shim cache entry"` and `"Shim Cache Entry"`, 158 each; `:5`, 5; `:0`, 0; `*:3`, 3 of each type found. Each is a `THOR assessment` of level Info from module SHIMCache with message "shim cache entry found", score 0 and a subject `{type, timestamp, exec_flag, path}`. In **lab mode** the same scan logged 0 with 11.0.0-rc.2 (1 element scanned) and 158 with 11.0.0-dev.260609: the effect of thorx commit fb4a31267 (2026-09-10), which switches off the features named like the modules that lab mode does not start, among them the registry hive checks (`RegistryChecks`, which holds the SHIM cache), together with the event log parsing. **Fixed in 11.0.0-rc.3** (build b962c3a, 2026-10-16): the same lab scan logs all 158 again, and the build stamp that the macOS rc.2 binary lacked (which made it log "THOR binary is older than 365 days" on every scan) is there. The Amcache hive could not be tried (the image has none); `AmCache entry` has a default limit of 100, so `"AmCache entry:all"` is the replacement of `--printamcache`.

**Sigma threshold, `--cross-platform-paths`, `--memory-dumps`, `--wsl` in lab and file scan mode** (11.0.0-rc.2, and the same numbers and logs with 11.0.0-rc.3; real scans of a one-file folder; thorx `lib/config/flags/scanmodes.go`). A deep scan (`--lab`, or `--deep` as the file scan mode passes it) sets the Sigma threshold to `medium` when it is the default (so an explicit `high` becomes `medium` too), switches memory dump scanning on (`ScanMemoryDumps`), and `--lab` sets `CrossPlatformPaths`; the file scan mode passes `--cross-platform-paths` itself. "Successfully compiled N Sigma rules" in lab mode: `informational` 4328, `low` 4304, `medium` 4016, `high` 4016, `critical` 200, no flag 4016; file scan mode with no flag 4016; a normal scan with no flag 2393 (the help says "Default: high"). A lab scan with `--cross-platform-paths --memory-dumps --wsl --sigma-threshold medium` wrote the same log as one without them, apart from the times and one Notice from `--wsl` ("No installed WSL distributions found, WSL filesystems will be ignored"); `DumpScan` and `Sigma` are in its active features. `--wsl` lives in the Filescan module, so lab mode keeps it, but it only adds the WSL distributions **installed on the computer THOR runs on** (`wsl.exe --list --quiet`, Windows only; `GetWSLPaths` returns nothing on macOS and Linux) as further scan roots, and lets the scan enter paths of the `VMDrive` mount class (`\\wsl.localhost\…`). It does not look into the WSL data of an evidence image (a VHDX inside it would have to be mounted and named as an evidence directory), and on a Windows workstation it would scan that workstation's own distributions. So Settings offers `--sigma-threshold low` (4304 rules), says that the other two are on already, and leaves `--wsl` out.

**`--alert-reason-limit 0` and `--file-size-limit 256MB`** (11.0.0-rc.3, a real lab scan with all eight common flags, `scripts/e2e-customflags.mjs`: THOR accepted them and the scan completed). File scan mode presets `--alert-reason-limit 0` (the args.ts presets); a deep scan sets only the file size limit (thorx `scanmodes.go` `cf.FileSizeLimit = deepFileSizeLimit(setFlags)`), so in lab mode the reasons per match stay at THOR's default of 2 (alias `--max-reasons`) and the flag is a change there. The file size limit is not refused any more: a limit in the custom flags is taken out of them when the scan is prepared (`takeFileSizeLimit`, also for the aliases `--max_file_size` and `--max-file-size`) and becomes the scan's own `fileSizeLimit`, so it is passed once, where the app puts it, and the Configuration tab, the hand-over and the check of the limit show what THOR was given. The limit typed on the New scan page wins over the one in Settings (the placeholder of that field names the Settings limit). 256 MB is above the 200 MB of a deep scan, so it never counts as reduced coverage.

**`--timestamp-utc`** (alias `--utc`; THOR 10 `--utc`; the same in rc.2 and rc.3) printed the time of the text log in UTC (17:30 with 19:30 local time) and left the JSON log's `meta.time` as local time with its offset (`2026-10-16T19:30:06.583898+02:00`), which is what THOR UI reads; the help says "all timestamps in logs and reports". **`--truncate <size>`** (THOR 10 `--truncate`): 0 is no truncation, the default is 2048 (`--help detailed`).

**`--config <file>`** (`-t`) loads a YAML file of flags; it is not read by `thor --version …`, and a file that does not exist is ignored without a word: a real lab scan started with `--config nofile.yml` ran and finished (exit 0, no warning in the log but the Full Disk Access one). So the check of the app cannot find a misspelled file name. `--config-preview` shows only the flags given on the command line, not the ones the file adds.

**Not verified:** the Windows and Linux builds (the flag parser is THOR's own and the messages are expected to be the same), THOR 10 (which has another parser and no `--config-preview`; the app only warns about it), and what each of the many flags does with the evidence: the app checks that THOR understands them, not that they make sense for a scan.

## Memory and CPU of a scan
THOR reports neither, so they are sampled from outside, every 3 s (5 s on Windows, which starts PowerShell for each sample), for THOR and the processes it started: macOS `ps -A -o pid=,ppid=,rss=,time=`, Linux `/proc/<pid>/stat` and `status`, Windows `Get-Process`. Memory is the resident set. macOS compresses the memory of a process that has been paused for a while and then reports it as almost nothing (seen on a starved scan), so there it is a lower bound. Samples are kept in `usage.jsonl`; the graph thins long scans and keeps the highest memory of every stretch.

## Output files
- `-e/--output-directory` on its own makes THOR name the files `<hostname>_thor_<time>.*`, with the host name given by the person and a time stamp. The app passes explicit `--json`, `--html`, `--text` and `--csv` paths inside each scan's own folder, so every file is where the app expects it and nothing depends on the name THOR would have chosen.
- `--csv <file>` – "MD5, file paths, and scores for all files with at least the minimum score" (default `<hostname>_files_md5s.csv`). Verified on a real scan: 349 KB for a 29 GB folder. It is written for every scan.
- `--audit-trail <file>` (default `<hostname>_audit_<time>.jsonl.gz`) – "all assessments THOR made, including those of undetected files and objects, and the relationships between them". According to the THOR team it takes 400 MB to 8 GB per scanned system. Off by default; switched on in Settings (or per scan under Advanced). Verified: `--audit-trail <path>.jsonl.gz` writes a gzip of JSON Lines, one record per assessed object (directories included), `{"id":"File:<path>","object":{…type, path, hashes, first_bytes, file_times, permissions…},"timestamps":{…},"reasons":…,"references":…}`, about 2 KB per object compressed in a 4-object test; the gzip stream is only complete when THOR ends, so the file is small while the scan runs. The CSV is `<md5>,<path>,<score>` per line. The app's own check that the saved Settings value reaches a scan started without any statement about it (`scripts/e2e-outputs.mjs`) passed against real THOR as far as THOR's command line (`--audit-trail …/audit.jsonl.gz`, `--csv …/thor.csv`); that run was too slow to finish on a loaded machine, so the size figures above come from the small direct run.
