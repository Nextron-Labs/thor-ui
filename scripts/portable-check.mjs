// End-to-end check of strict portable mode against a PACKAGED app. Needs a build whose debugger fuse is on (Playwright
// attaches through it), e.g.:  npx electron-builder --dir -c.electronFuses.enableNodeCliInspectArguments=true -c.directories.output=<dir>
//   node scripts/portable-check.mjs <path-to-packaged-executable>      (macOS / Linux; uses a shell-script stand-in for THOR)
import { _electron as electron } from 'playwright-core'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const exe = path.resolve(process.argv[2] ?? '')
if (!fs.existsSync(exe)) throw new Error(`Executable not found: ${exe}`)
const isMac = process.platform === 'darwin'
const appRoot = isMac ? /^(.*?\.app)\//.exec(exe)[1] : path.dirname(exe)
const checks = []
const check = (name, ok, detail = '') => {
  checks.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  – ' + detail : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'portable-check-'))) // canonical: the app reports real paths
const copyApp = (dest) => {
  fs.mkdirSync(dest, { recursive: true })
  const target = path.join(dest, path.basename(appRoot))
  execFileSync('cp', ['-R', appRoot, target]) // keeps the symlinks of a macOS bundle
  return path.join(target, path.relative(appRoot, exe))
}

// Places an OS-level profile could be written to. Strict portable mode must leave these as they were.
const profileDirs = isMac
  ? ['Application Support', 'Caches', 'Logs', 'Saved Application State', 'Preferences'].map((d) => path.join(os.homedir(), 'Library', d))
  : [path.join(os.homedir(), '.config'), path.join(os.homedir(), '.cache')]
const traces = () => profileDirs.flatMap((d) => (fs.existsSync(d) ? fs.readdirSync(d).filter((n) => /thor.?forensic|thor.?(lab.?)?ui|nextron-systems\.thor/i.test(n)).map((n) => path.join(d, n)) : []))
const tracesBefore = new Set(traces())

const standIn = (dir) => {
  fs.mkdirSync(dir, { recursive: true })
  const script = `#!/bin/sh
if [ "$1" = "--version" ]; then echo "THOR 11.0.0-dev.standin"; echo "Build standin (2026-01-01 00:00:00) (${process.platform}, ${process.arch})"; exit 0; fi
J=""; while [ $# -gt 0 ]; do case "$1" in --json) J="$2";; esac; shift; done
printf '%s\\n' '{"type":"THOR message","meta":{"time":"2026-10-12T15:00:02+02:00","level":"Info","module":"Report","scan_id":"x","hostname":"h"},"message":"Thor Scan finished","fields":{},"log_version":"v3.0.0"}' >> "$J"
exit 0`
  for (const n of ['thor-macosx', 'thor-linux-64']) fs.writeFileSync(path.join(dir, n), script, { mode: 0o755 })
}

const launch = (executable) => electron.launch({ executablePath: executable, env: { ...process.env, THORLAB_E2E_HIDDEN: '1' } })
const lab = (page, fn, arg) => page.evaluate(fn, arg)

// ---- 1. first start from "Lab Drive 1/Tools": data folder beside the app, settings saved relative to it
const tools1 = path.join(base, 'Lab Drive 1', 'Tools')
const exe1 = copyApp(tools1)
standIn(path.join(tools1, 'thor-standin'))
fs.mkdirSync(path.join(tools1, 'evidence'))
let app = await launch(exe1)
let page = await app.firstWindow()
await page.waitForSelector('.shell', { timeout: 20000 })
const dataDir = path.join(tools1, 'ThorLabData')
check('data folder is created beside the application', fs.existsSync(dataDir), dataDir)
const s1 = await lab(page, () => window.lab.getSettings())
check('default results folder is inside the data folder', s1.resultsDir === path.join(dataDir, 'results'), s1.resultsDir)
await lab(page, (d) => window.lab.getSettings().then((s) => window.lab.setSettings({ ...s, thorDir: d })), path.join(tools1, 'thor-standin'))
const started = await lab(page, (r) => window.lab.start({ sourceHostname: 'PORTABLE-TEST', roots: [r], mappings: [], targetOs: 'auto', threads: 1, excludePaths: [], auditTrail: false }), path.join(tools1, 'evidence'))
check('a scan can be started', !!started.summary, JSON.stringify(started.issues))
const runId = started.summary?.config.id
for (let i = 0; i < 40; i++) {
  if ((await lab(page, () => window.lab.runs())).find((r) => r.config.id === runId)?.state?.startsWith('Completed')) break
  await sleep(500)
}
const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8'))
check('settings.json stores paths under the app folder relative to it', saved.thorDir === '{app}/thor-standin' && saved.resultsDir === '{app}/ThorLabData/results', `${saved.thorDir} | ${saved.resultsDir}`)
check('the run folder is inside the data folder', fs.existsSync(path.join(dataDir, 'results')) && fs.readdirSync(path.join(dataDir, 'results')).length === 1)
// The New scan form keeps its entries in the browser profile; that must be in the data folder too.
await lab(page, () => (window.location.hash = '#/new'))
await page.getByLabel('Source host name or evidence label').fill('KEPT-LABEL')
await page.getByLabel('Evidence directory', { exact: true }).fill(path.join(tools1, 'evidence'))
await sleep(500)
await app.close()
check('the browser storage, where the New scan form is kept, is inside the data folder', fs.existsSync(path.join(dataDir, 'session', 'Local Storage')), path.join(dataDir, 'session', 'Local Storage'))

// ---- 2. the whole folder moves (new drive letter / mount point): everything still resolves
const moved = path.join(base, 'Lab Drive 2')
fs.renameSync(path.join(base, 'Lab Drive 1'), moved)
const exe2 = path.join(moved, 'Tools', path.basename(appRoot), path.relative(appRoot, exe))
app = await launch(exe2)
page = await app.firstWindow()
await page.waitForSelector('.shell', { timeout: 20000 })
const s2 = await lab(page, () => window.lab.getSettings())
check('after moving, the THOR folder resolves in the new location', s2.thorDir === path.join(moved, 'Tools', 'thor-standin'), s2.thorDir)
check('after moving, the results folder resolves in the new location', s2.resultsDir === path.join(moved, 'Tools', 'ThorLabData', 'results'), s2.resultsDir)
const runs2 = await lab(page, () => window.lab.runs())
check('the earlier run is restored', runs2.length === 1 && runs2[0].state.startsWith('Completed'), runs2.map((r) => r.state).join(','))
check('its paths point into the new location', runs2[0]?.config.outputDir.startsWith(moved) && runs2[0]?.jsonPath.startsWith(moved), runs2[0]?.config.outputDir)
const diag = await lab(page, (id) => window.lab.diagnostics(id), runId)
check('its log files are found and readable', diag?.files.find((f) => f.label.startsWith('THOR log'))?.exists === true)
await lab(page, () => (window.location.hash = '#/new'))
await page.getByLabel('Source host name or evidence label').waitFor()
check(
  'the New scan form is filled in again, in the new location too',
  (await page.getByLabel('Source host name or evidence label').inputValue()) === 'KEPT-LABEL' && (await page.getByLabel('Evidence directory', { exact: true }).inputValue()) === path.join(tools1, 'evidence')
)
await app.close()

// ---- 3. a read-only location: a clear message, no fallback to the user profile
const tools3 = path.join(base, 'Lab Drive 3', 'Tools')
const exe3 = copyApp(tools3)
fs.chmodSync(tools3, 0o555)
const report = path.join(base, 'unwritable.json')
const r3 = spawnSync(exe3, [`--smoke-test=${report}`], { encoding: 'utf8' })
fs.chmodSync(tools3, 0o755)
const j3 = fs.existsSync(report) ? JSON.parse(fs.readFileSync(report, 'utf8')) : {}
const asRoot = process.getuid?.() === 0
check('a read-only location fails clearly instead of falling back to the profile', asRoot || (r3.status === 1 && /cannot write to/.test(j3.portableError ?? '')), asRoot ? 'skipped: running as root' : (j3.portableError ?? '').split('\n')[0])

// ---- 4. nothing was left in the user profile
await sleep(500)
const tracesAfter = traces().filter((t) => !tracesBefore.has(t))
check('no application data was written to the user profile', tracesAfter.length === 0, tracesAfter.join(', '))

fs.rmSync(base, { recursive: true, force: true })
const failed = checks.filter((c) => !c.ok)
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`)
process.exit(failed.length ? 1 : 0)
