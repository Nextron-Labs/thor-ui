// The concurrency limit in Settings, end to end in the built app against a SIMULATED scanner (tests/helpers/fake-thor.cjs; nothing here is a
// THOR result): with the limit at 2 a third scan waits in the queue, and raising the limit to 3 in Settings starts it at once, while the
// other two are still running. It used to start only when one of the running scans ended. Lowering the limit stops nothing.
// Needs the built app (npm run build).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertClean, closeApp, go, launch, makeSandbox, sleep, waitFor } from './e2e-lib.mjs'

const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`)
  console.log(`  ok  ${what}`)
}

const fake = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'helpers', 'fake-thor.cjs')
const fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'thorlab-simthor-'))
// The license check starts THOR in a folder of its own (thorlab-probe-*) and waits for it to finish: that run ends at once, the scans do not.
const wrapper = `#!/bin/sh\ncase "$*" in\n  *thorlab-probe-*) FAKE_MS=50 exec node ${JSON.stringify(fake)} "$@" ;;\nesac\nexec node ${JSON.stringify(fake)} "$@"\n`
for (const n of ['thor-macosx', 'thor-linux-64']) fs.writeFileSync(path.join(fakeDir, n), wrapper, { mode: 0o755 })
fs.writeFileSync(path.join(fakeDir, 'thor-lab-example.lic'), 'stand-in license file') // without one the first-start dialog opens
const evidence = fs.mkdtempSync(path.join(os.tmpdir(), 'thorlab-evidence-'))

const sb = makeSandbox({ seedRealRun: false, settings: { thorDir: fakeDir, threadBudget: 4, maxConcurrent: 2 } })
const { app, page } = await launch(sb, { env: { FAKE_MS: '600000', FAKE_COMMAND_DELAY: '300' } })
const states = async () => Object.fromEntries((await page.evaluate(() => window.lab.runs())).map((r) => [r.config.sourceHostname, r.state]))
const count = async (...wanted) => Object.values(await states()).filter((s) => wanted.includes(s)).length
const saveLimit = async (n) => {
  await go(page, '#/settings')
  await page.getByLabel('Maximum concurrent scans').fill(String(n))
  await page.getByRole('button', { name: 'Save changes' }).click()
  await page.getByRole('button', { name: 'Save changes' }).waitFor({ state: 'detached', timeout: 10000 })
}
try {
  await page.evaluate(() => window.lab.thorInfo(true)) // the license check, once, so that the starts are quick
  for (const host of ['WKS-ONE', 'WKS-TWO', 'WKS-THREE'])
    await page.evaluate(([h, e]) => window.lab.start({ sourceHostname: h, roots: [e], mappings: [], targetOs: 'auto', threads: 2, excludePaths: [] }), [host, evidence])

  console.log('the limit is 2')
  await waitFor(async () => (await count('Starting', 'Running')) === 2, { label: 'two scans running', timeout: 30000 })
  check((await states())['WKS-THREE'] === 'Queued', 'the third scan waits in the queue')
  await go(page, '#/scans')
  check(/Queued\s*1/.test(await page.locator('body').innerText()), 'and the Scans page counts one queued')

  console.log('raised to 3 while the two are running')
  await saveLimit(3)
  await waitFor(async () => (await count('Starting', 'Running')) === 3, { label: 'the queued scan to start', timeout: 15000 })
  check((await count('Queued')) === 0, 'nothing is queued any more')
  check((await count('Completed', 'Completed with issues', 'Failed', 'Cancelled')) === 0, 'and no scan had to end for that')
  await go(page, '#/scans')
  await waitFor(async () => /Running\s*3/.test(await page.locator('body').innerText()), { label: 'the Scans page to count three running', timeout: 10000 })
  check(/Queued\s*0/.test(await page.locator('body').innerText()), 'the Scans page counts three running and none queued')

  console.log('lowered to 1 with three running')
  await saveLimit(1)
  await sleep(1500)
  check((await count('Starting', 'Running')) === 3, 'the running scans keep running')

  console.log('a scan added now has to wait')
  await page.evaluate((e) => window.lab.start({ sourceHostname: 'WKS-FOUR', roots: [e], mappings: [], targetOs: 'auto', threads: 2, excludePaths: [] }), evidence)
  check((await states())['WKS-FOUR'] === 'Queued', 'it queues, as three are running against a limit of 1')

  assertClean(page, 'queue limit')
} finally {
  await closeApp(app, page)
}
console.log('queue limit e2e passed')
