// The warning for a THOR that is not version 11: Settings, the New scan page and the first-start dialog. Uses a stand-in "THOR 10.7.32"
// (a shell script that reports that version and accepts every start), so it needs no real THOR. The app must be built.
//   node scripts/capture-version.mjs
import fs from 'node:fs'
import path from 'node:path'
import { assertClean, go, launch, makeSandbox, setSize, shot, sleep } from './e2e-lib.mjs'

const VERSION = process.env.STAND_IN_VERSION ?? '10.7.32'
const script = `#!/bin/sh
for a in "$@"; do if [ "$a" = "--version" ]; then echo "THOR ${VERSION}"; echo "Build standin (2026-01-01 00:00:00) (darwin, arm64)"; exit 0; fi; done
while [ $# -gt 0 ]; do case "$1" in --json) J="$2";; esac; shift; done
[ -n "$J" ] && echo '{"type":"THOR message","meta":{"time":"2026-10-13T10:00:00+02:00","level":"Info","module":"Report","scan_id":"x","hostname":"h"},"message":"Thor Scan finished","fields":{},"log_version":"v3.0.0"}' >> "$J"
exit 0
`
const standIn = (sb, name, { license }) => {
  const dir = path.join(sb.base, name)
  fs.mkdirSync(dir, { recursive: true })
  for (const n of ['thor-macosx', 'thor-linux-64']) fs.writeFileSync(path.join(dir, n), script, { mode: 0o755 })
  if (license) fs.writeFileSync(path.join(dir, 'thor-lab-example.lic'), 'stand-in license\n')
  return dir
}

// 1. A THOR folder with a license: Settings and New scan carry the warning.
{
  const sb = makeSandbox({ seedRealRun: false })
  const dir = standIn(sb, 'thor-old', { license: true })
  fs.writeFileSync(path.join(sb.user, 'settings.json'), JSON.stringify({ thorDir: dir, resultsDir: sb.results, maxConcurrent: 2, threadBudget: 8 }))
  const { app, page } = await launch(sb)
  try {
    await setSize(app, 1366, 900)
    await go(page, '#/settings')
    await page.getByText(`THOR ${VERSION} was found`).waitFor({ timeout: 60000 })
    await page.evaluate(() => document.querySelector('#main').scrollTo(0, 0))
    await sleep(600)
    console.log('settings:', (await page.locator('section[aria-labelledby="s-Scanner"]').innerText()).replace(/\n+/g, ' | '))
    await shot(page, '32-version-warning-settings')
    assertClean(page, 'settings')
    await go(page, '#/new')
    await page.getByText(`THOR ${VERSION} is not supported`).first().waitFor({ timeout: 20000 })
    console.log('new scan banner:', (await page.locator('.banner').first().innerText()).replace(/\n+/g, ' | '))
    await sleep(400)
    await shot(page, '33-version-warning-new-scan')
    assertClean(page, 'new scan')
  } finally {
    await app.close().catch(() => {})
  }
}

// 2. The first start: a THOR folder without a license opens the setup dialog, which carries the warning too.
{
  const sb = makeSandbox({ seedRealRun: false })
  const dir = standIn(sb, 'thor-old-nolicense', { license: false })
  fs.writeFileSync(path.join(sb.user, 'settings.json'), JSON.stringify({ thorDir: dir, resultsDir: sb.results, maxConcurrent: 2, threadBudget: 8 }))
  const { app, page } = await launch(sb)
  try {
    await setSize(app, 1366, 900)
    await page.getByRole('dialog').waitFor({ timeout: 30000 })
    await page.getByText(`THOR ${VERSION} was found`).waitFor({ timeout: 20000 })
    console.log('setup dialog:', (await page.getByRole('dialog').innerText()).replace(/\n+/g, ' | '))
    await sleep(500)
    await shot(page, '34-version-warning-setup')
    assertClean(page, 'setup dialog')
  } finally {
    await app.close().catch(() => {})
  }
}
console.log('ok')
