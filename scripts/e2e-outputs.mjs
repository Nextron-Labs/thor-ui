// Real THOR, real app: the audit trail switched on in Settings (so a scan started without saying anything about it writes one),
// and the CSV that every scan writes. Reports what files exist and how big they are.
import fs from 'node:fs'
import path from 'node:path'
import { HOME, closeApp, assertClean, go, launch, makeSandbox, runById, setSize, shot, sleep, waitFor } from './e2e-lib.mjs'

const sb = makeSandbox({ seedRealRun: false, settings: { threadBudget: 6 } })
const { app, page } = await launch(sb)
const out = {}
try {
  await setSize(app, 1366, 900)
  await go(page, '#/settings')
  // switch the audit trail on in Settings and save
  await page.getByRole('checkbox', { name: /Write an audit trail for every scan/ }).check()
  out.bannerWhenOn = (await page.locator('.banner').first().innerText()).replace(/\n+/g, ' | ')
  await shot(page, '_audit-settings-on')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await sleep(600)
  out.savedSetting = (await page.evaluate(() => window.lab.getSettings())).auditTrail
  // a scan started without any statement about the audit trail follows the setting
  const evidence = path.join(HOME, 'Downloads', 'demo-set')
  const r = await page.evaluate((e) => window.lab.start({ sourceHostname: 'WKS-AUDIT', roots: [e], mappings: [], targetOs: 'auto', excludePaths: [] }), evidence)
  const id = r.summary.config.id
  out.configAudit = r.summary.config.auditTrail
  out.command = (await page.evaluate((i) => window.lab.command(i), id)).replace(/"[^"]*results[^"]*\//g, '"<results>/')
  await waitFor(async () => ['Completed', 'Completed with issues', 'Failed'].includes((await runById(page, id)).state), { label: 'scan finished', timeout: 240000 })
  const run = await runById(page, id)
  out.state = run.state
  const dir = run.config.outputDir
  out.files = Object.fromEntries(fs.readdirSync(dir).map((f) => [f, fs.statSync(path.join(dir, f)).size]))
  await go(page, `#/scans/${id}/diagnostics`)
  await sleep(1200)
  out.diagnosticsFiles = (await page.locator('table.filetable').last().locator('tbody tr').allInnerTexts()).map((t) => t.replace(/\n+/g, ' | ').replace(/\/[^ |]*\//g, '…/'))
  await shot(page, '_audit-diagnostics')
  assertClean(page, 'diagnostics')
  console.log(JSON.stringify(out, null, 2))
} catch (e) {
  console.log(JSON.stringify(out, null, 2))
  console.error('FAILED:', e.message)
  process.exitCode = 1
} finally {
  await closeApp(app, page)
}
