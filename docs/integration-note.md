# THOR Lab UI – Integration Note (draft, 2026-10-12)

Status: read-only discovery from `--fullhelp`. No scans run yet.

## Builds found
| Build | Path | Result |
| --- | --- | --- |
| THOR 11.0.0-dev.260609154301 (darwin/arm64) | ~/Downloads/thor-osx-11.0.0 | Runs. Bundled Forensic Lab license `...20250729-20260723.lic` is **expired**. |
| thor11-macos-tp | ~/Downloads/thor11-macos-tp | `thor-macosx --version` **segfaults** (SIGSEGV, cgo) on this host. Contains a valid `thor-lab-...-20260807-20270209.lic`. |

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
- Progress transport (ASGARD-agent contract) – unconfirmed.
- Whether the Lab entitlement works via `--portal-api-key` or only the issue endpoint.
- Working THOR binary + valid Lab license combination for real test scans.
- JSON log format/version of 11.0.0 build (`NextronSystems/jsonlog`).

## Real-scanner verification (macOS arm64, host `ion.local`, 2026-10-12)
- With hostname `ion.local` the Lab license is accepted. THOR logs nothing for an accepted license; rejection logs "License file found ... valid:false" plus Error "No valid license file found". App treats "no license Error" as usable.
- `--lab -p <dir> --target-os Windows --path-remap <dir>:C -j WKS001 --threads 2 --scan-id lab-test1` -> exit 0; findings reported as `C:\readme.txt`, `C:\Windows\Temp\mk test.exe`; `meta.hostname` = WKS001 and `meta.scan_id` = lab-test1 on every record; HTML report written.
- Completion signal: final `THOR message` "Thor Scan finished" (module Report).
- Always-present startup Warnings on macOS: missing Full Disk Access, signatures older than 60 days. They surface as Scan issues (so such runs are "Completed with issues").
- **Cancel (SIGINT, real scan, macOS):** sent during the scan phase -> THOR logs Error `SignalHandler` "Non-interactive mode, exiting.", still writes the closing `Report` records, exits with code 1 within ~0.3 s, and writes **no HTML report**; no "Thor Scan finished" message. Sent during startup (signature loading) -> killed by the signal (exit -2), no log finalisation. The app treats the SignalHandler Error as expected when the user cancelled, and requires "Thor Scan finished" to call a zero-exit run complete.
- Not yet exercised with real scans: Linux root mapping, concurrent runs, audit trail, non-cancel failure exit codes.
