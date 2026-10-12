// States that need no real scan: first run, unavailable license, a clean Completed run, an Interrupted run.
// The THOR stand-ins below are shell scripts; the license stand-in emits the log records the real THOR wrote
// when the license did not match this host (observed earlier). Everything else is the real app.
import fs from 'node:fs'
import path from 'node:path'
import { REAL_RUN, assertClean, audit, go, launch, makeSandbox, root, runById, setSize, shot, sleep, summarizeAudit, waitFor } from './e2e-lib.mjs'

const version = `for a in "$@"; do if [ "$a" = "--version" ]; then echo "THOR 11.0.0-dev.standin"; echo "Build standin (2026-01-01 00:00:00) (darwin, arm64)"; exit 0; fi; done
J=""; P=""; while [ $# -gt 0 ]; do case "$1" in --json) J="$2";; --progress-output) P="$2";; esac; shift; done`
// A THOR folder holds a license file; the first-run setup is only offered when there is none (`license: false`).
const standIn = (sb, name, body, { license = true } = {}) => {
  const dir = path.join(sb.base, name)
  fs.mkdirSync(dir, { recursive: true })
  for (const n of ['thor-macosx', 'thor-linux-64']) fs.writeFileSync(path.join(dir, n), `#!/bin/sh\n${version}\n${body}\n`, { mode: 0o755 })
  if (license) fs.writeFileSync(path.join(dir, 'thor-lab-example.lic'), '-----BEGIN stand-in license-----\n')
  return dir
}
/** Answers the next native file or folder dialog with these paths (the real dialog cannot be driven from outside). */
const answerDialog = (app, paths) => app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: p }) }, paths)
const UNLICENSED = `if [ -n "$J" ]; then
printf '%s\\n' '{"type":"THOR message","meta":{"time":"2026-10-12T15:00:00+02:00","level":"Info","module":"Init","scan_id":"","hostname":"license-check"},"message":"License file found","fields":{"file":{"path":"thor-lab-example.lic","owner":"Example","type":"Lab","starts":"2026/08/07","expires":"2027/02/09","scanner":"THOR","valid":false,"reason":"Invalid hostname"}},"log_version":"v3.0.0"}' >> "$J"
printf '%s\\n' '{"type":"THOR message","meta":{"time":"2026-10-12T15:00:00+02:00","level":"Error","module":"Init","scan_id":"","hostname":"license-check"},"message":"No valid license file found","fields":{},"log_version":"v3.0.0"}' >> "$J"
fi
exit 1`
const CLEAN = `if [ -n "$J" ]; then
printf '%s\\n' '{"type":"THOR message","meta":{"time":"2026-10-12T15:00:00+02:00","level":"Info","module":"Init","scan_id":"x","hostname":"h"},"message":"Scan Information","fields":{"object":{"type":"THOR invocation information","versions":{"thor":"11.0.0-dev.standin","build":"standin","signatures":"1.0","sigma_rules":"r1"}}},"log_version":"v3.0.0"}' >> "$J"
sleep 2
printf '%s\\n' '{"type":"THOR message","meta":{"time":"2026-10-12T15:00:02+02:00","level":"Info","module":"Report","scan_id":"x","hostname":"h"},"message":"Thor Scan finished","fields":{},"log_version":"v3.0.0"}' >> "$J"
fi
exit 0`

// A THOR folder that has no license file yet: like the real THOR it reports "No valid license file found" until one is added.
const NEW_INSTALL = `D=$(cd "$(dirname "$0")" && pwd)
if ! ls "$D"/*.lic >/dev/null 2>&1; then
  if [ -n "$J" ]; then
  printf '%s\\n' '{"type":"THOR message","meta":{"time":"2026-10-12T15:00:00+02:00","level":"Error","module":"Init","scan_id":"","hostname":"license-check"},"message":"No valid license file found","fields":{},"log_version":"v3.0.0"}' >> "$J"
  fi
  exit 1
fi
${CLEAN}`

// One progress record, then silence while the process keeps running: progress goes stale, the scan has not stopped.
const QUIET = `if [ -n "$P" ]; then
printf '%s\\n\\n' '{"CurrentModuleIndex":1,"TotalModuleCount":1,"CurrentModuleName":"Filescan","ModuleStart":1791816456,"ModuleProgressTotal":100,"ModuleProgressCurrent":30,"WorkerTasks":[{"Element":"/evidence/huge-archive.zip","Start":1791816456,"StackTrace":[{"Element":"/evidence/huge-archive.zip"},{"Element":"/evidence/huge-archive.zip (parse ZIP archive)"}]}],"RecentCpuWaitPercentage":0.01}' >> "$P"
fi
printf '%s\\n' '{"type":"THOR message","meta":{"time":"2026-10-12T15:00:00+02:00","level":"Info","module":"Init","scan_id":"x","hostname":"h"},"message":"Scan Information","fields":{},"log_version":"v3.0.0"}' >> "$J"
trap 'exit 1' INT TERM
sleep 60 & wait $!
printf '%s\\n' '{"type":"THOR message","meta":{"time":"2026-10-12T15:01:00+02:00","level":"Info","module":"Report","scan_id":"x","hostname":"h"},"message":"Thor Scan finished","fields":{},"log_version":"v3.0.0"}' >> "$J"
exit 0`

const results = {}
const setThor = (page, dir) => page.evaluate(async (d) => window.lab.setSettings({ ...(await window.lab.getSettings()), thorDir: d }), dir)

// ---- A. First run: nothing configured
{
  const sb = makeSandbox({ seedRealRun: false, settings: { thorDir: '' } })
  const { app, page } = await launch(sb)
  try {
    await setSize(app, 1366, 768)
    await go(page, '#/scans')
    await page.getByRole('dialog', { name: 'Set up THOR' }).waitFor()
    await sleep(400)
    // The first thing a new installation shows is the setup dialog, over the empty list of scans.
    await shot(page, '14-first-run-scans'); assertClean(page, 'first-run scans')
    results.firstRunDialog = (await page.getByRole('dialog', { name: 'Set up THOR' }).innerText()).replace(/\n+/g, ' | ')
    results.firstRunFocus = await page.evaluate(() => document.activeElement?.textContent)
    await page.getByRole('button', { name: 'Set up later' }).click()
    await sleep(300)
    results.dialogGoneAfterLater = (await page.getByRole('dialog', { name: 'Set up THOR' }).count()) === 0
    await shot(page, '_first-run-empty'); assertClean(page, 'first-run empty')
    await go(page, '#/new')
    await sleep(500)
    await shot(page, '15-new-scan-no-thor'); assertClean(page, 'new-scan-no-thor')
    results.noThorStartDisabled = await page.getByRole('button', { name: 'Start scan' }).isDisabled()
    await go(page, '#/settings')
    await sleep(500)
    await shot(page, '16-settings-no-thor'); assertClean(page, 'settings-no-thor')
    results.firstRunAudit = summarizeAudit('first-run settings', await audit(page))
  } finally {
    await app.close().catch(() => {})
  }
}

// ---- B. Unavailable license, a clean Completed run, an Interrupted run
{
  const sb = makeSandbox({ seedRealRun: false })
  // An Interrupted run: a manifest that says "Running", exactly what is left behind when the app quits mid-scan.
  const src = REAL_RUN
  const dest = path.join(sb.results, 'WKS-RESTART_20261012_cafe0001')
  fs.mkdirSync(dest)
  for (const f of ['thor.log', 'process-output.txt']) if (fs.existsSync(path.join(src, f))) fs.copyFileSync(path.join(src, f), path.join(dest, f))
  // A run that was cut off by closing the app has neither the SignalHandler messages nor the closing report records.
  fs.writeFileSync(path.join(dest, 'thor.jsonl'), fs.readFileSync(path.join(src, 'thor.jsonl'), 'utf8').split('\n').filter((l) => l && !/"module":"(SignalHandler|Report)"/.test(l)).join('\n') + '\n')
  const m = JSON.parse(fs.readFileSync(path.join(src, 'run.json'), 'utf8'))
  Object.assign(m, { state: 'Running', partial: false, endedAt: undefined, exitCode: undefined })
  m.config = { ...m.config, id: 'cafe0001', sourceHostname: 'WKS-RESTART', outputDir: dest, createdAt: new Date(Date.now() - 3600_000).toISOString() }
  m.jsonPath = path.join(dest, 'thor.jsonl')
  fs.writeFileSync(path.join(dest, 'run.json'), JSON.stringify(m, null, 2))

  const unlicensed = standIn(sb, 'unlicensed-thor', UNLICENSED)
  const clean = standIn(sb, 'clean-thor', CLEAN)
  const emptyDir = path.join(sb.base, 'empty-evidence')
  fs.mkdirSync(emptyDir)
  const { app, page } = await launch(sb)
  try {
    await setSize(app, 1366, 768)
    results.restored = (await page.evaluate(() => window.lab.runs())).map((r) => `${r.config.sourceHostname}: ${r.state}${r.partial ? ' (partial)' : ''}`)
    await go(page, '#/scans/cafe0001')
    await page.waitForSelector('.frow')
    await sleep(700)
    await shot(page, '17-interrupted'); assertClean(page, 'interrupted')

    // unavailable license
    await setThor(page, unlicensed)
    await page.reload()
    await page.waitForSelector('.shell')
    await go(page, '#/settings')
    await page.waitForSelector('text=No usable license for this workstation', { timeout: 30000 })
    await page.getByRole('button', { name: 'Why was it rejected?' }).click()
    await sleep(500)
    await shot(page, '18-settings-no-license'); assertClean(page, 'settings-no-license')
    results.noLicenseAudit = summarizeAudit('settings no license', await audit(page))
    results.noLicenseSettingsText = await page.locator('.page--form').innerText()
    await go(page, '#/new')
    await page.waitForSelector('text=No usable license for this workstation')
    await sleep(500)
    await shot(page, '19-new-scan-no-license'); assertClean(page, 'new-scan-no-license')
    results.noLicenseStartDisabled = await page.getByRole('button', { name: 'Start scan' }).isDisabled()

    // a clean Completed run (stand-in scanner that finishes without issues)
    await setThor(page, clean)
    await page.reload()
    await page.waitForSelector('.shell')
    const r = await page.evaluate((d) => window.lab.start(d), { sourceHostname: 'WKS-CLEAN', roots: [emptyDir], mappings: [], targetOs: 'auto', threads: 2, excludePaths: [], auditTrail: false })
    const id = r.summary.config.id
    await waitFor(async () => (await runById(page, id))?.state === 'Completed', { timeout: 30000, label: 'clean completed' })
    await go(page, `#/scans/${id}`)
    await sleep(800)
    await shot(page, '20-completed-clean'); assertClean(page, 'completed-clean')
    await go(page, '#/scans')
    await sleep(600)
    await shot(page, '_scans-state-matrix'); assertClean(page, 'scans matrix')
    results.cleanState = (await runById(page, id)).state

    // progress that stops updating while the process keeps running
    const quiet = standIn(sb, 'quiet-thor', QUIET)
    await setThor(page, quiet)
    await page.reload()
    await page.waitForSelector('.shell')
    const q = await page.evaluate((d) => window.lab.start(d), { sourceHostname: 'WKS-QUIET', roots: [emptyDir], mappings: [], targetOs: 'auto', threads: 2, excludePaths: [], auditTrail: false })
    const qid = q.summary.config.id
    await waitFor(async () => (await runById(page, qid))?.progress?.reporting, { timeout: 20000, label: 'first progress record' })
    results.progressLive = (await runById(page, qid)).progress
    await go(page, `#/scans/${qid}`)
    await waitFor(async () => (await runById(page, qid))?.progress?.stale === true, { timeout: 40000, label: 'progress to go stale' })
    await sleep(1500)
    await shot(page, '21-progress-stale'); assertClean(page, 'progress stale')
    results.staleStatus = (await page.locator('.runstatus').innerText()).replace(/\n/g, ' | ')
    results.staleStillRunning = (await runById(page, qid)).state
    await page.evaluate((i) => window.lab.cancel(i), qid)
    await waitFor(async () => (await runById(page, qid))?.state === 'Cancelled', { timeout: 30000, label: 'quiet run cancelled' })
  } finally {
    await app.close().catch(() => {})
  }
}
// ---- C. The setup dialog end to end: choose the THOR folder, find that it has no license, import one
{
  const sb = makeSandbox({ seedRealRun: false, settings: { thorDir: '' } })
  const noLicense = standIn(sb, 'new-install-thor', NEW_INSTALL, { license: false })
  const licenseFile = path.join(sb.base, 'thor-lab-for-this-host.lic')
  fs.writeFileSync(licenseFile, '-----BEGIN stand-in license-----\n')
  const { app, page } = await launch(sb)
  try {
    await setSize(app, 1366, 768)
    const dialog = page.getByRole('dialog', { name: 'Set up THOR' })
    await dialog.waitFor()
    await answerDialog(app, [noLicense])
    await dialog.getByRole('button', { name: 'Choose folder…' }).click()
    await dialog.getByText('No license file was found in the THOR folder.').waitFor({ timeout: 30000 })
    await sleep(400)
    await shot(page, '22-setup-license-needed'); assertClean(page, 'setup license needed')
    results.setupStep2 = (await dialog.innerText()).replace(/\n+/g, ' | ')
    results.settingsAfterChoose = (await page.evaluate(() => window.lab.getSettings())).thorDir === noLicense
    const a11y = summarizeAudit('setup dialog', await audit(page))
    results.setupContrastFailures = a11y.failText.length + a11y.failCtl.length

    await answerDialog(app, [licenseFile])
    await dialog.getByRole('button', { name: 'Import license…' }).click()
    await dialog.getByText(/THOR accepted the license/).waitFor({ timeout: 40000 }).catch(async (e) => {
      console.log('dialog after import:', (await dialog.innerText()).replace(/\n+/g, ' | '))
      console.log('license files in the folder:', fs.readdirSync(noLicense))
      throw e
    })
    await sleep(400)
    await shot(page, '23-setup-ready'); assertClean(page, 'setup ready')
    results.licenseCopied = fs.existsSync(path.join(noLicense, 'thor-lab-for-this-host.lic'))
    results.setupDone = (await dialog.getByRole('button', { name: 'Done' }).count()) === 1
    await dialog.getByRole('button', { name: 'Done' }).click()
    await sleep(300)
    results.dialogClosed = (await page.getByRole('dialog', { name: 'Set up THOR' }).count()) === 0
    // with a folder and a license in place it does not come back
    await page.reload()
    await page.waitForSelector('.shell')
    await sleep(800)
    results.notShownAgain = (await page.getByRole('dialog', { name: 'Set up THOR' }).count()) === 0
    // keyboard: Escape puts it off; Settings never shows it (it has the same controls)
  } finally {
    await app.close().catch(() => {})
  }
}
console.log(JSON.stringify(results, null, 2))
