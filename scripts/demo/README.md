# Demo video recorder

Records a narrated demo of THOR UI: the **real app** scanning **real evidence** with **real THOR**, with on-screen
annotations (chapter cards, an overview card, captions, callouts that ring the thing being explained, a visible cursor, key caps and
time-lapse badges). Nothing is mocked and nothing appears on your screen while it runs.

```bash
npm run build                      # the recorder drives the built app (out/)
node scripts/demo/record.mjs \
  --evidence /Volumes/WIN10-IMAGE \
  --original 'C:\' \
  --host WKS-ALPHA
# -> demo/out/thor-ui-demo.mp4 (+ thor-ui-demo.chapters.txt); about 8 minutes of real time for a 5-minute video
```

## What you need
- A THOR folder with a Forensic Lab license that THOR accepts **on this computer** (licenses are bound to the host name).
  Default `~/Downloads/thor-osx-11.0.0`, or `--thor <dir>` / `THOR_DIR`. The recorder stops with a clear message if THOR rejects the license.
- The evidence: a disk image **mounted read-only**, or an extracted directory. Give the mount point to `--evidence`. `--original` is where
  that directory was on the source system (`C:\` for a Windows system disk, `/` for Linux, `--original ''` for no mapping).
- `ffmpeg` with libx264. The recorder tries `$FFMPEG`, then `ffmpeg` on the PATH, then Homebrew's versioned ones (a stale Homebrew link
  breaks the default `ffmpeg`; `ffmpeg@4` works).

## Options
Every option can also come from the environment as `DEMO_<NAME>` (`DEMO_EVIDENCE=...`).

| Option | Default | |
| --- | --- | --- |
| `--evidence`, `--original`, `--host` | `~/Downloads/demo-set`, `C:\`, `WKS-ALPHA` | the first scan: mounted image, its original location, the host label shown everywhere. `--evidence` may list several folders, comma-separated: the first is typed, the others are added with *Add another directory* |
| `--map-root` | none | the image's mount point, when `--evidence` lists folders inside it (an original location can only be a drive letter or `/`, so the mapping names the mount point, not the folders) |
| `--threads`, `--threads2` | budget | threads for the first scan (typed into *Advanced*) and for the second |
| `--exclude` | none | comma-separated regular expressions typed into *Advanced > Exclude paths* (for example `\.cab$` to skip one huge archive) |
| `--evidence2`, `--host2`, `--original2`, `--map-root2` | `/System/Library`, `WKS-BRAVO`, none | a second scan started while the first runs, to show the CPU budget. Folders comma-separated. If it still runs at the end it is cancelled, like a person would. `--evidence2 ''` records with one scan |
| `--budget` | `8` | CPU budget in threads (at most the cores) |
| `--pace` | `1` | scales how long captions and callouts stay up: `0.8` is brisk, `1.3` slow. The delivered draft used `0.9` |
| `--image-note` | none | one line about the evidence for the overview card |
| `--mount-log`, `--mount-title` | none | a text file with the commands that mounted the evidence, shown as a terminal card before the app (`$ cmd` lines are typed, `# note` lines are green, the rest is output) |
| `--min-findings` | `8` | findings to wait for before the findings are shown (the scene goes on without them after 4 minutes) |
| `--max-wait` | `8` | minutes to wait for the first scan to finish before the video cancels it as partial |
| `--results` | `<workspace>/results` | results folder as the video shows it; must be empty |
| `--workspace` | `demo/workspace` | where the app's settings, the results and the frames go. The Settings page shows the path of the settings file, so a tidy one (`/Users/Shared/demo/workspace`) reads better in the video. The folders `user`, `results` and `frames` in it are emptied at the start |
| `--lite` | none | a THOR Lite folder: adds a last chapter that switches the app to it and shows what a license without Forensic Lab mode changes (file scan mode, one scan at a time). Never records THOR's own logs, which hold the license owner's e-mail address |
| `--out` | `demo/out/thor-ui-demo.mp4` | |
| `--preview` | off | quick, lower-quality encode for checking the flow |
| `--from N` / `--only 3,5` | all | record some scenes only; the scans the earlier ones leave behind are started silently |
| `--keep-frames` | off | keep the raw frames (`demo/workspace/frames`, about 2 GB per 5 minutes) to re-assemble |
| `--visible` | off | show the window while recording (the capture does not need it) |

## The scenes
1 Set up THOR (the Customer Portal option, which is shown and never used, then folder and license) · 2 Describe the evidence (name,
mounted image, original location, advanced) · 3 Watch it run ·
4 See what THOR is doing (threads, skip dialog, CPU and memory charts) · 5 Run more than one scan (CPU budget) · 6 Triage the
findings (filter, sort, search, reasons, raw JSON, keyboard) · 7 Know what was examined (scan issues, configuration, command,
diagnostics) · 8 Results you keep (cancel, finish, files) · 9 Settings (where the settings live, what the license covers) ·
10 Works with THOR Lite too (only with `--lite`). An intro card, a "how it works" card and, with `--mount-log`,
a terminal card come first, a wrap-up card last. The thread table exists only while a scan runs, so scene 4 comes right after scene 3.
Callout texts quote what the app itself says; the finding they open is the highest-scoring alert of the scan.

## How it works
- **Frames** come from Chromium's screencast over CDP, 1920×1080, straight from the page, so the window can stay hidden. The page is
  rendered at 1440×810 CSS px with a device scale factor of 4/3: the app is shown at a comfortable 133 % and no frame is resampled.
- **Annotations** are an overlay injected into the page (`overlay.js`), so they are part of the frames and stay in step with the UI.
  They never receive pointer events and live under `#tdm-root` in `<body>`, outside the app's own DOM.
- **The cursor** is drawn by the overlay; the real mouse is moved to the same place, so hover states and clicks are genuine.
- **Time** is real, except where a scene calls `d.timelapse(n, …)` (a badge says so, and long waits speed up) or `d.skip(…)` (footage is
  dropped). `assemble.mjs` applies those marks, so waiting for a scan costs seconds, not minutes.
- **Isolation**: the app runs with its own settings and results in `demo/workspace` (git-ignored). Your settings and results are not
  touched, and a scan still running when the script ends is cancelled. The native folder picker cannot be recorded, so it is answered
  with the THOR folder. *Open report* and *Open results folder* are never clicked: they would open windows on your screen.

## Files
- `record.mjs` – the storyboard: one function per scene. Edit wording and order here.
- `director.mjs` – the hands: `point`, `say`, `click`, `type`, `press`, `reveal`, `timelapse`, `chapter`, `flow`, …
- `overlay.js` – browser side of the annotations; all of their styling is in this file.
- `recorder.mjs` – frame capture and timeline. `assemble.mjs` – frames to MP4 (speed ramps, cuts, chapters).
- `lib.mjs` – launch, wait, workspace.

## A real image
`demo/inputs/record-win11.sh` (git-ignored) is the recording of a Windows 11 image: raw disk, mounted read-only with
`diskutil image attach --readOnly --noMount` and `diskutil mount readOnly -mountPoint /Users/Shared/WINWKS1-C /dev/disk5s3`, then a
triage scope of eight folders (Users\\Public, Downloads and Temp of the user, TestFiles, Windows\\Temp, Prefetch, Tasks, drivers) instead of
the whole drive. THOR walks files at about 100 per second through macOS's read-only NTFS driver before it starts scanning, so the 283,000
files of this drive would take over an hour; the eight folders (2,654 files) take about two minutes. Start from that script for your own image.

A second recording scanned a copy of the same drive on the local disk (`--evidence` lists the folders), so THOR counts and scans at SSD
speed: the 227,000 files of the first scan's folders are counted in about a minute. The folders are listed in the order an analyst would
look, with the test fixtures first (`thor-test`, `ts-test`, `TestFiles`), then `Users`, `ProgramData`, `Windows`, `Python314` and `temp`;
`Program Files` goes to the second scan, and THOR's own folders in the image are left out. Scanning everything takes far longer than a
video should, so `--max-wait 3` cancels the first scan as partial, like a person would. `--workspace`, `--thor` and `--lite` point at tidy
folders (the THOR folder holds only the valid license, named `license.lic`), so no license file names or personal folders show. Run it
with `--keep-frames --preview` first, look at the preview, and encode the kept frames at full quality instead of recording again:

```bash
node -e "import('./scripts/demo/assemble.mjs').then((m) => m.assemble('/Users/Shared/demo/workspace/frames', 'demo/out/thor-ui-demo.mp4', { fps: 30, size: '1920x1080', preview: false }))"
```

## Publishing the video
The README shows the video with GitHub's own player, which appears only for a file uploaded to GitHub: a bare
`https://github.com/user-attachments/assets/<id>` link alone on a line. The video is not in the repository. To replace it after a new recording:

1. Make the upload copy. The recording fades in from black and the player's thumbnail is the first frame, so the copy starts 0.6 s in.
   It is also scaled to 720p to stay under the 10 MB limit of a free plan:
   ```bash
   ffmpeg -ss 0.6 -i demo/out/<video>.mp4 -map 0:v:0 -map_chapters -1 -an \
     -vf scale=1280:720:flags=lanczos -c:v libx264 -preset slow -crf 27 -tune animation \
     -pix_fmt yuv420p -movflags +faststart demo/out/thor-ui-demo-github.mp4
   ```
2. Upload it. Drag the file into the README editor or into any comment box on github.com (the link appears in the text box; you need not post
   anything), or use GitHub CLI 2.99 or newer, which uploads with your token and writes the link into a comment:
   `gh pr comment <number> --attach demo/out/thor-ui-demo-github.mp4` (needs push access to the repository).
3. Put the new link on a line of its own in the README, in place of the old one.

## Tips
- `--preview --from 5` is the quick way to rework one scene.
- A scan that stalls on one huge archive makes a dull video: exclude it (`--exclude`) or choose other evidence. The thread table in the
  Activity scene shows what the scan is stuck on.
- Paths on screen are real: the THOR folder, the evidence and the results folder. Use `--results` and a tidy mount point for a clean video.
