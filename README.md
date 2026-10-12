# THOR Forensic Lab UI

Local Electron + React + TypeScript app to configure, run and monitor THOR `--lab` scans of mounted evidence directories on Windows and Linux (developed on macOS).

## Run
```bash
npm install
npm run dev        # development
npm test           # unit + simulated-scanner tests
npm run build && npm start
```
First start: Settings → choose the THOR package folder → *Check licenses*.

## Layout
- `src/main/args.ts` – the single RunConfig → THOR argument-array serializer
- `src/main/pathmap.ts` – `--path-remap` serialization and scope validation (no naive colon split, boundary-safe)
- `src/main/runner.ts` – queue, thread budget, process lifecycle, cancel, restore
- `src/main/tailer.ts` – incremental JSONL reader (offsets, partial lines, truncation)
- `src/main/events.ts` – classifies `THOR assessment` (finding) vs `THOR message` (issue)
- `src/main/thor.ts` – version, license probe, portal retrieval via THOR
- `src/main/progress.ts` – progress adapter placeholder (transport unconfirmed)
- `docs/integration-note.md` – verified scanner interfaces and open items

## Test status
See `docs/integration-note.md`. Runner tests use a **simulated** scanner; no real-scanner scan has been completed yet.
