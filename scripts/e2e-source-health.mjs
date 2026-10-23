// Source-check UI and preflight, using fixture logs; no real scanner or evidence.
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { launch, makeSandbox, go, closeApp, assertClean } from './e2e-lib.mjs'
import { writeFixtureRun } from './triage-fixture.mjs'
const sb = makeSandbox({ seedRealRun: false, settings: { thorDir: '' } })
const run = writeFixtureRun(sb.results)
const file = path.join(run.dir, 'run.json')
const manifest = JSON.parse(fs.readFileSync(file, 'utf8'))
manifest.sourceHealth = [{ path: '/mounted/evidence', status: 'unavailable', checkedAt: new Date().toISOString(), detail: 'The directory does not exist or is no longer mounted (ENOENT).' }]
manifest.sourceCoverageUncertain = true
manifest.partial = true
manifest.extraIssues = [{ origin: 'launcher', level: 'Warning', message: 'Evidence source unavailable: /mounted/evidence', time: new Date().toISOString() }]
manifest.state = 'Completed with issues'
fs.writeFileSync(file, JSON.stringify(manifest))
const { app, page } = await launch(sb)
try {
  await page.getByRole('button', { name: 'Set up later' }).click().catch(() => {})
  await go(page, `#/scans/${run.id}/activity`)
  await page.getByRole('heading', { name: 'Evidence sources', exact: true }).waitFor()
  assert.match(await page.locator('.source-health').innerText(), /Unavailable/)
  assert.match(await page.locator('.runhead').innerText(), /may have limited coverage/)
  const issues = await page.evaluate(async (root) => window.lab.validate({ sourceHostname: 'test', roots: [root], mappings: [], targetOs: 'auto', excludePaths: [] }), path.join(sb.base, 'missing'))
  assert(issues.some(i => i.field === 'roots' && /Source unavailable/.test(i.message)))
  fs.mkdirSync(path.join(sb.base, 'empty'))
  const empty = await page.evaluate(async (root) => window.lab.validate({ sourceHostname: 'test', roots: [root], mappings: [], targetOs: 'auto', excludePaths: [] }), path.join(sb.base, 'empty'))
  assert(!empty.some(i => i.field === 'roots'))
  await page.screenshot({ path: '/tmp/thor-source-health.png' })
  assertClean(page)
  console.log('Source health: missing/empty preflight, persisted warning and Activity UI passed')
} finally { await closeApp(app, page); fs.rmSync(sb.base, { recursive: true, force: true }) }
