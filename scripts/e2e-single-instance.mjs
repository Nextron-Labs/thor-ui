// A second start of the application on the same profile while a scan runs, against a SIMULATED scanner (tests/helpers/fake-thor.cjs):
// the second start ends at once without touching anything, the first instance is shown, and its running scan stays Running on screen
// and in its run.json. Needs the built app (npm run build); no real THOR.
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeApp, launch, makeSandbox, root, sleep, waitFor } from './e2e-lib.mjs'

const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`)
  console.log(`  ok  ${what}`)
}

const fake = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'helpers', 'fake-thor.cjs')
const sb = makeSandbox({ seedRealRun: false, settings: { thorDir: '', threadBudget: 2, maxConcurrent: 1 } })
const fakeDir = path.join(sb.base, 'simthor')
fs.mkdirSync(fakeDir)
// The license check runs in a folder of its own (thorlab-probe-*) and ends at once; the scan runs for a minute.
const wrapper = `#!/bin/sh\ncase "$*" in\n  *thorlab-probe-*) FAKE_MS=50 exec node ${JSON.stringify(fake)} "$@" ;;\nesac\nexec node ${JSON.stringify(fake)} "$@"\n`
for (const n of ['thor-macosx', 'thor-linux-64']) fs.writeFileSync(path.join(fakeDir, n), wrapper, { mode: 0o755 })
fs.writeFileSync(path.join(fakeDir, 'thor-lab-example.lic'), 'stand-in license file') // without one the first-run setup dialog opens
fs.writeFileSync(path.join(sb.user, 'settings.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(sb.user, 'settings.json'), 'utf8')), thorDir: fakeDir }))
const evidence = path.join(sb.base, 'evidence')
fs.mkdirSync(evidence)

const { app, page } = await launch(sb, { env: { FAKE_MS: '60000' } })
const state = async (id) => (await page.evaluate(() => window.lab.runs())).find((r) => r.config.id === id)?.state
const electronBin = createRequire(import.meta.url)('electron')

let ok = false
let second
try {
  const r = await page.evaluate((e) => window.lab.start({ sourceHostname: 'WKS-TWICE', roots: [e], mappings: [], targetOs: 'auto', excludePaths: [] }), evidence)
  check(!!r.summary, `the scan was started (${r.issues.map((i) => i.message).join('; ')})`)
  const id = r.summary.config.id
  const manifest = path.join(r.summary.config.outputDir, 'run.json')
  await waitFor(async () => (await state(id)) === 'Running', { label: 'running', timeout: 30000, interval: 300 })
  await app.evaluate(({ app }) => app.on('second-instance', () => (globalThis.__second = (globalThis.__second ?? 0) + 1)))

  console.log('a second start on the same profile')
  second = spawn(electronBin, [root, ...(process.platform === 'linux' && process.env.CI ? ['--no-sandbox'] : [])], {
    cwd: root,
    env: { ...process.env, THORLAB_USER_DATA: sb.user, THORLAB_E2E_HIDDEN: '1', FAKE_MS: '60000' },
    stdio: 'ignore'
  })
  const code = await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('FAILED: the second start is still running after 20 s')), 20000)
    second.once('exit', (c) => (clearTimeout(t), resolve(c)))
  })
  check(code === 0, `the second start ended by itself (exit code ${code})`)
  await sleep(500)
  check((await app.evaluate(() => globalThis.__second ?? 0)) === 1, 'the first instance was told, so it shows its window')
  check((await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)) === 1, 'the first instance still has its window')
  check((await state(id)) === 'Running', 'the scan still runs')
  const onDisk = JSON.parse(fs.readFileSync(manifest, 'utf8')).state
  check(onDisk === 'Running', `its run.json was not rewritten as interrupted (${onDisk})`)
  ok = true
} catch (e) {
  console.error(e.message)
} finally {
  if (second && second.exitCode === null) second.kill('SIGKILL')
  await closeApp(app, page).catch(() => undefined)
  // A stand-in left behind by a failed run belongs to this sandbox only.
  try {
    execFileSync('pkill', ['-f', sb.base])
  } catch {
    /* none left */
  }
  fs.rmSync(sb.base, { recursive: true, force: true })
}
console.log(ok ? 'PASSED' : 'FAILED')
process.exit(ok ? 0 : 1)
