// New scan says why a scan cannot start, also when the reason has no field of its own on the form, against a SIMULATED scanner
// (tests/helpers/fake-thor.cjs) and a stand-in thor-util: Start while thor-util updates THOR is refused with a message at the top, and
// Start with a results folder that cannot be created ends with that message instead of a button that spins forever. Needs the built
// app (npm run build); no real THOR.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertClean, closeApp, go, launch, makeSandbox, sleep, waitFor } from './e2e-lib.mjs'

const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`)
  console.log(`  ok  ${what}`)
}

const fake = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'helpers', 'fake-thor.cjs')

/** A sandbox with the simulated scanner, a license file and a thor-util that takes a few seconds. */
function sandbox() {
  const sb = makeSandbox({ seedRealRun: false })
  const thorDir = path.join(sb.base, 'simthor')
  fs.mkdirSync(thorDir)
  const wrapper = `#!/bin/sh\ncase "$*" in\n  *thorlab-probe-*) FAKE_MS=50 exec node ${JSON.stringify(fake)} "$@" ;;\nesac\nexec node ${JSON.stringify(fake)} "$@"\n`
  for (const n of ['thor-macosx', 'thor-linux-64']) fs.writeFileSync(path.join(thorDir, n), wrapper, { mode: 0o755 })
  fs.writeFileSync(path.join(thorDir, 'thor-util'), '#!/bin/sh\necho "Updating signatures"\nsleep 6\necho "done"\n', { mode: 0o755 })
  fs.writeFileSync(path.join(thorDir, 'thor-lab-example.lic'), 'stand-in license file') // without one the first-run setup dialog opens
  const evidence = path.join(sb.base, 'evidence')
  fs.mkdirSync(evidence)
  const file = path.join(sb.user, 'settings.json')
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), thorDir }))
  return { sb, evidence }
}

const startButton = (page) => page.getByRole('button', { name: 'Start scan' })
const banner = (page) => page.locator('.banner--error').filter({ hasText: /cannot start yet|could not be started/ })
const footer = (page) => page.locator('.formactions__msg')

async function fill(page, evidence, host) {
  await go(page, '#/new')
  await page.getByLabel('Source host name or evidence label').fill(host)
  await page.locator('input[placeholder="/Volumes/image1"]').first().fill(evidence)
}

async function scenario(name, drive) {
  console.log(name)
  const { sb, evidence } = sandbox()
  const { app, page } = await launch(sb, { env: { FAKE_MS: '1500' } })
  try {
    await waitFor(() => page.evaluate(() => document.querySelector('.dialog--setup') === null), { label: 'no setup dialog', timeout: 20000, interval: 300 })
    await drive(page, evidence, sb)
    assertClean(page, name)
    return true
  } catch (e) {
    console.error(e.message)
    return false
  } finally {
    await closeApp(app, page)
    try {
      execFileSync('pkill', ['-f', sb.base])
    } catch {
      /* none left */
    }
    fs.rmSync(sb.base, { recursive: true, force: true })
  }
}

const results = [
  await scenario(
    'Start while thor-util updates THOR',
    async (page, evidence) => {
      await fill(page, evidence, 'WKS-UTIL')
      // Settings → Update signatures, as far as the main process is concerned: thor-util is at work in the THOR folder.
      await page.evaluate(() => void window.lab.utilRun('update', false))
      await sleep(300)
      await startButton(page).click()
      await banner(page).waitFor({ timeout: 10000 })
      const text = (await banner(page).innerText()).replace(/\s+/g, ' ')
      check(text.includes('This scan cannot start yet') && text.includes('thor-util is updating THOR. Start the scan when it has finished.'), `the refusal is shown: "${text}"`)
      check((await footer(page).innerText()) === '1 problem needs your attention.', 'the line by the Start button counts it')
      check(await startButton(page).isEnabled(), 'Start can be pressed again')
      // When thor-util has finished, the same form starts.
      const draft = { sourceHostname: 'WKS-UTIL', roots: [evidence], mappings: [], targetOs: 'auto', excludePaths: [] }
      await waitFor(async () => (await page.evaluate((d) => window.lab.validate(d), draft)).length === 0, { label: 'thor-util to finish', timeout: 20000, interval: 1000 })
      await startButton(page).click()
      await page.waitForURL(/#\/scans\/[0-9a-f]+/, { timeout: 15000 })
      check(true, 'after thor-util the scan starts')
    }
  ),
  await scenario(
    'Start with a results folder that cannot be created',
    async (page, evidence, sb) => {
      // A file where the results folder should be, as with a drive that is gone: the scan's folder cannot be created below it.
      const blocker = path.join(sb.base, 'not-a-folder')
      fs.writeFileSync(blocker, 'x')
      const s = await page.evaluate(() => window.lab.getSettings())
      await page.evaluate((s) => window.lab.setSettings(s), { ...s, resultsDir: blocker })
      await page.reload()
      await page.waitForSelector('.shell', { timeout: 20000 })
      await fill(page, evidence, 'WKS-FOLDER')
      await startButton(page).click()
      await banner(page).waitFor({ timeout: 10000 })
      const text = (await banner(page).innerText()).replace(/\s+/g, ' ')
      check(text.includes('The scan could not be started') && /could not be created \(E[A-Z]+\)/.test(text) && text.includes('Check the results folder in Settings.'), `the reason is shown: "${text}"`)
      check(!text.includes('Error invoking remote method'), 'without Electron’s prefix')
      check(await startButton(page).isEnabled(), 'Start no longer spins')
      check((await page.evaluate(() => window.lab.runs())).length === 0, 'no scan was registered')
    }
  )
]
const ok = results.every(Boolean)
console.log(ok ? 'PASSED' : 'FAILED')
process.exit(ok ? 0 : 1)
