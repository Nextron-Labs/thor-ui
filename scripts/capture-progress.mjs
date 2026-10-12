// Real THOR, real app: the progress stream from start-up to cancel, and what stays afterwards.
import path from 'node:path'
import { HOME, assertClean, go, launch, makeSandbox, runById, setSize, shot, sleep, waitFor } from './e2e-lib.mjs'

const sb = makeSandbox({ seedRealRun: false })
let { app, page } = await launch(sb)
const out = {}
try {
  await setSize(app, 1366, 768)
  const evidence = path.join(HOME, 'Downloads', 'demo-set')
  const r = await page.evaluate((e) => window.lab.start({ sourceHostname: 'WKS-PROGRESS', roots: [e], mappings: [], targetOs: 'auto', threads: 4, excludePaths: [], auditTrail: false }), evidence)
  const id = r.summary.config.id
  await go(page, `#/scans/${id}`)

  // sample once a second: summary progress and what the page shows
  const samples = []
  const t0 = Date.now()
  let shotDone = false
  while (Date.now() - t0 < 70000) {
    const s = await runById(page, id)
    const dom = await page.evaluate(() => {
      const bar = document.querySelector('.runstatus [role=progressbar]')
      return { now: bar?.getAttribute('aria-valuenow') ?? null, text: bar?.getAttribute('aria-valuetext') ?? null, status: document.querySelector('.runstatus')?.innerText.replace(/\n/g, ' | ') ?? null }
    })
    samples.push({ t: Math.round((Date.now() - t0) / 1000), state: s.state, phase: s.progress.phase, completed: s.progress.completed ?? null, total: s.progress.total ?? null, domNow: dom.now, domText: dom.text, stale: s.progress.stale })
    if (!shotDone && (s.progress.percent ?? 0) > 25) {
      await sleep(800)
      await shot(page, '02-scan-running'); assertClean(page, '02-scan-running')
      out.runStatusText = dom.status
      await go(page, '#/scans'); await sleep(900)
      await shot(page, '_scans-progress'); out.scansRow = await page.locator('table tbody tr').first().innerText()
      await go(page, `#/scans/${id}/activity`); await sleep(1800)
      await shot(page, '_activity-progress'); assertClean(page, 'activity progress')
      out.workersRows = await page.locator('table.workers tbody tr').count()
      await go(page, `#/scans/${id}/diagnostics`); await sleep(1500)
      await shot(page, '_diagnostics-progress'); assertClean(page, 'diagnostics progress')
      out.diagProgressText = await page.locator('section', { hasText: 'What this counts' }).first().innerText()
      shotDone = true
      await go(page, `#/scans/${id}`)
    }
    if (shotDone && (s.progress.percent ?? 0) > 40) break
    await sleep(1000)
  }
  const first = samples.find((x) => x.total)
  out.firstSamples = samples.slice(0, 3).map((x) => `${x.t}s ${x.phase ?? '-'} dom=${x.domNow ?? 'indeterminate'}`)
  out.initiallyIndeterminate = samples[0].domNow === null
  out.becameDeterminateAt = first ? `${first.t}s: ${first.completed}/${first.total}` : 'never'
  const seq = samples.filter((x) => x.completed !== null).map((x) => x.completed)
  out.monotonic = seq.every((v, i) => i === 0 || v >= seq[i - 1])
  out.domMatchesSummary = samples.filter((x) => x.total).every((x) => x.domNow !== null && Math.abs(Number(x.domNow) - Math.floor((x.completed / x.total) * 100)) <= 1)
  out.sampleCount = samples.length
  out.lastSample = samples.at(-1)

  // cancel from the UI and look at what is kept
  await page.getByRole('button', { name: 'Cancel scan' }).click()
  await page.getByRole('button', { name: 'Cancel scan' }).last().click()
  await waitFor(async () => (await runById(page, id)).state === 'Cancelled', { label: 'cancelled' })
  await sleep(800)
  const stopped = await runById(page, id)
  out.stoppedProgress = { completed: stopped.progress.completed, total: stopped.progress.total, stale: stopped.progress.stale }
  out.cancelNote = await page.locator('.notice-line').innerText()
  await shot(page, '_cancelled-progress'); assertClean(page, 'cancelled')
  await go(page, `#/scans/${id}/config`); await sleep(500)
  out.commandHasFlag = /--progress-output/.test(await page.locator('.codeblock').last().innerText())
  await go(page, '#/scans'); await sleep(500)
  out.scansRowAfter = (await page.locator('table tbody tr').first().innerText()).replace(/\n/g, ' | ')

  // the coverage survives a restart (the manifest keeps the last report; the log is replayed)
  await app.close()
  ;({ app, page } = await launch(sb, { hidden: true }))
  await setSize(app, 1366, 768)
  await go(page, `#/scans/${id}`); await sleep(1200)
  out.afterRestartNote = await page.locator('.notice-line').innerText()
  console.log(JSON.stringify(out, null, 2))
} finally {
  try { for (const r of await page.evaluate(() => window.lab.runs())) if (['Starting', 'Running', 'Queued'].includes(r.state)) await page.evaluate((i) => window.lab.cancel(i), r.config.id) } catch {}
  await sleep(2000)
  await app.close().catch(() => {})
}
