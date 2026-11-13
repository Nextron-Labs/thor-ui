// The window comes before the earlier scans are read, in the real app (no THOR needed): with a results folder of many large scans, the
// window shows "Loading earlier scans (n of N)" while every log is read again, and then every scan is listed. Needs the built app.
import { _electron as electron } from 'playwright-core'
import fs from 'node:fs'
import path from 'node:path'
import { closeApp, makeSandbox, root, standInThorFolder } from './e2e-lib.mjs'
import { fixtureFindings, writeFixtureRun } from './triage-fixture.mjs'

const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`)
  console.log(`  ok  ${what}`)
}

const sb = makeSandbox({ seedRealRun: false })
const settingsFile = path.join(sb.user, 'settings.json')
fs.writeFileSync(settingsFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')), thorDir: standInThorFolder(path.join(sb.base, 'thor')) }))
// 30 scans of 4,000 findings each: long enough to read that the window has to be there first.
const base = fixtureFindings()
const many = Array.from({ length: 4000 }, (_, i) => ({ ...base[i % base.length], subject: { ...base[i % base.length].subject, path: `/mnt/image/Users/u/file${i}.exe` } }))
const SCANS = 30
for (let i = 0; i < SCANS; i++) writeFixtureRun(sb.results, { name: `WKS-${i}`, id: `aa${String(i).padStart(6, '0')}`, findings: many })

let ok = false
let app, page
try {
  const started = Date.now()
  app = await electron.launch({ args: [root, ...(process.platform === 'linux' && process.env.CI ? ['--no-sandbox'] : [])], cwd: root, env: { ...process.env, THORLAB_USER_DATA: sb.user, THORLAB_E2E_HIDDEN: '1', THORLAB_STANDIN: '1' } })
  page = await app.firstWindow()
  await page.waitForSelector('.shell', { timeout: 30000 })
  const shown = Date.now() - started
  const busy = await page.evaluate(() => document.querySelector('.shell')?.getAttribute('aria-busy'))
  const text = await page.evaluate(() => document.querySelector('main')?.textContent ?? '')
  check(busy === 'true' && /Loading earlier scans/.test(text), `the window is there after ${shown} ms and says it is loading the earlier scans: ${text.slice(0, 60)}`)
  await page.waitForSelector('.shell:not([aria-busy])', { timeout: 120000 })
  const restored = Date.now() - started
  const runs = await page.evaluate(() => window.lab.runs())
  check(runs.length === SCANS && runs.every((r) => r.counts.Alert + r.counts.Warning + r.counts.Notice > 0), `then all ${SCANS} scans are listed with their findings (after ${restored} ms)`)
  check(restored > shown, 'the scans were read after the window was shown')
  await page.waitForSelector('.scans', { timeout: 10000 })
  check(true, 'the Scans page is shown')
  ok = true
} catch (e) {
  console.error(e.message)
} finally {
  if (app) await closeApp(app, page).catch(() => undefined)
  fs.rmSync(sb.base, { recursive: true, force: true })
}
console.log(ok ? 'PASSED' : 'FAILED')
process.exit(ok ? 0 : 1)
