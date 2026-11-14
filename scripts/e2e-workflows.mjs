// Workflows in the real app, against a SIMULATED scanner (tests/helpers/fake-thor.cjs): a workflow is built in the editor (Find folders, For
// each, THOR scan, Publish reports), started from the start dialog, and makes one scan per folder. Those scans carry the Workflow label on
// the Scans page and link back to their run. A publication that runs into an existing file fails while its scan stays Completed; once the
// file is gone, retrying it publishes without another scan. Then the application is killed while a command sleeps: after the restart the run
// is Interrupted and the command's outcome is unknown, and it is not run again by itself. Export and import of a workflow go through the
// native file dialogs, which are given their answers. Needs the built app (npm run build) and bash; no real THOR.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { launch, makeSandbox, sleep, waitFor, go } from './e2e-lib.mjs'

const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`)
  console.log(`  ok  ${what}`)
}

const fake = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'helpers', 'fake-thor.cjs')
const sb = makeSandbox({ seedRealRun: false, settings: { thorDir: '', threadBudget: 2, maxConcurrent: 1 } })
const fakeDir = path.join(sb.base, 'simthor')
fs.mkdirSync(fakeDir)
const wrapper = `#!/bin/sh\ncase "$*" in\n  *thorlab-probe-*) FAKE_MS=50 exec node ${JSON.stringify(fake)} "$@" ;;\nesac\nexec node ${JSON.stringify(fake)} "$@"\n`
for (const n of ['thor-macosx', 'thor-linux-64']) fs.writeFileSync(path.join(fakeDir, n), wrapper, { mode: 0o755 })
fs.writeFileSync(path.join(fakeDir, 'thor-lab-example.lic'), 'stand-in license file')
fs.writeFileSync(path.join(sb.user, 'settings.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(sb.user, 'settings.json'), 'utf8')), thorDir: fakeDir }))
const ev = path.join(sb.base, 'evidence')
for (const n of ['SRV01', 'WKS001', 'WKS002']) {
  fs.mkdirSync(path.join(ev, n), { recursive: true })
  fs.writeFileSync(path.join(ev, n, 'file.txt'), n)
}
// A link to a folder elsewhere among the evidence folders: Find folders does not follow it, and says so (audit M-39, M-40).
fs.mkdirSync(path.join(sb.base, 'elsewhere'))
fs.symlinkSync(path.join(sb.base, 'elsewhere'), path.join(ev, 'LINKED'))
const dest = path.join(sb.base, 'published')
fs.mkdirSync(dest)
// Somebody else's report has the name WKS001's would get.
fs.writeFileSync(path.join(dest, 'WKS001.html'), 'not ours')

const env = { FAKE_MS: '800', FAKE_HTML: '1' }
let { app, page } = await launch(sb, { env })
const runView = (id) => page.evaluate((id) => window.lab.workflowRun(id), id)
const ended = (s) => ['completed', 'completed-with-failures', 'failed', 'stopped'].includes(s)
let sleeper
let ok = false
try {
  // ---- Build the workflow in the editor ----
  await go(page, '#/workflows/new')
  // A new workflow nobody has changed yet has nothing to lose (audit L-61).
  await page.getByLabel('Name', { exact: true }).waitFor()
  check((await page.getByText('Unsaved changes').count()) === 0, 'a new, untouched workflow is not marked as unsaved')
  await page.locator('.appnav').getByRole('link', { name: 'Scans' }).click()
  await sleep(400)
  check(page.url().includes('#/scans') && (await page.getByRole('alertdialog').count()) === 0, 'leaving it asks nothing')
  await go(page, '#/workflows/new')
  await page.getByLabel('Name', { exact: true }).fill('E2E folders')
  const addStep = (section, kind) => page.getByRole('button', { name: section, exact: true }).first().click().then(() => page.locator('.wf-menu').getByRole('button', { name: new RegExp(`^${kind}`) }).click())
  await addStep('Add step', 'Find folders')
  await page.getByLabel('Directory', { exact: true }).fill(ev)
  await addStep('Add step', 'For each item')
  check((await page.locator('.wf-loop__head').innerText()).includes('{{ steps.find-folders.folders }}'), 'a new For each goes through the folders the step before finds')
  await addStep('Add step for each item', 'THOR scan')
  await page.getByLabel('Source host name').fill('{{ item.name }}')
  await page.getByLabel('Evidence directory', { exact: true }).fill('{{ item.path }}')
  await addStep('Add step for each item', 'Publish reports')
  await page.getByLabel('Destination folder').fill(dest)
  await page.getByLabel('File name', { exact: true }).fill('{{ scan.hostname }}.html')
  await page.getByLabel('If it fails').selectOption('skip-item')
  const rows = await page.locator('.wf-loop .wf-step').allInnerTexts()
  check(rows.length === 2 && rows[0].includes('THOR SCAN') && rows[1].includes('PUBLISH REPORTS') && rows.every((r) => r.includes('Each item')), 'the steps inside the For each are marked as running for each item, with their kind in words')
  check(await page.getByText('Ready to start').isVisible(), 'the editor finds nothing missing')
  // Unsaved work holds navigation.
  await page.locator('.appnav').getByRole('link', { name: 'Scans' }).click()
  await page.getByRole('heading', { name: 'Leave with unsaved changes?' }).waitFor({ timeout: 3000 })
  check(page.url().includes('#/workflows/new'), 'leaving the editor with unsaved changes asks first and stays')
  check((await page.getByRole('alertdialog').getByRole('button', { name: 'Save and leave' }).count()) === 1, 'and offers to save and leave')
  await page.getByRole('button', { name: 'Keep editing' }).click()
  await page.getByRole('button', { name: 'Save and start' }).click()
  await page.locator('.dialog').getByRole('button', { name: 'Start' }).click()
  await waitFor(() => page.url().includes('#/workflow-runs/'), { timeout: 15000, label: 'run page' })
  const runId = decodeURIComponent(page.url().split('#/workflow-runs/')[1].split('?')[0])
  await waitFor(async () => ended((await runView(runId))?.run.status), { timeout: 90000, label: 'run end' })
  let view = await runView(runId)
  check(view.run.status === 'completed-with-failures', `the run ends “completed with failures” (${view.run.status})`)
  const items = view.run.nodes.find((n) => n.items).items
  check(items.map((i) => `${i.label}:${i.status}`).join(',') === 'SRV01:completed,WKS001:skipped,WKS002:completed', 'the item whose report could not be published is skipped, the others completed')
  let scans = await page.evaluate(() => window.lab.runs())
  check(scans.length === 3 && scans.every((s) => s.state === 'Completed' && s.config.origin?.workflowRunId === runId), 'one Completed scan per folder, each knowing its run')
  check(fs.readFileSync(path.join(dest, 'WKS001.html'), 'utf8') === 'not ours', 'the existing file was not overwritten')
  await page.reload()
  await page.waitForSelector('.wf-outstanding')
  check((await page.locator('.wf-outstanding').innerText()).includes('exists already'), 'the run page lists the failed publication as an open action, with the reason')
  const findStep = page.locator('.wf-exec', { has: page.locator('.wf-step__title', { hasText: /^Find folders$/ }) }).first()
  check((await findStep.locator('.badge--warning').count()) === 1 && /is a link to the folder/.test(await findStep.innerText()), 'the folder search says that it did not follow a link, in its header and open')
  check(/1 step that runs once with warnings/.test(await page.locator('.runmeta').innerText()), 'and the run summary says that a step has warnings')

  // ---- Scans: label, filter, links ----
  await go(page, '#/scans')
  check((await page.locator('.scans__origin').count()) === 3, 'every workflow scan shows the Workflow label and its run on the Scans page')
  await go(page, `#/scans?workflowRun=${runId}`)
  check((await page.locator('tbody tr').count()) === 3 && (await page.getByText(/Showing the 3 scans of the workflow run/).isVisible()), 'the Scans page shows the scans of one workflow run')
  const wks1 = scans.find((s) => s.config.sourceHostname === 'WKS001')
  await go(page, `#/scans/${wks1.config.id}`)
  const link = page.locator('.runmeta__link', { hasText: 'Workflow run' })
  check((await link.innerText()).includes('item WKS001'), 'the scan page links to its workflow run and item')
  await link.click()
  await sleep(600)
  check(page.url().includes(`#/workflow-runs/${encodeURIComponent(runId)}?item=1`), 'the link opens the run at the item')

  // ---- Retry the publication: no new scan ----
  fs.rmSync(path.join(dest, 'WKS001.html'))
  await page.locator('.wf-outstanding').getByRole('button', { name: 'Retry' }).click()
  check((await page.locator('.dialog').innerText()).includes('Only this step runs again'), 'the retry runs the publication alone: the scan it needs is still there')
  await page.locator('.dialog').getByRole('button', { name: 'Retry' }).click()
  await waitFor(async () => (await runView(runId))?.run.status === 'completed', { timeout: 30000, label: 'run completed after retry' })
  scans = await page.evaluate(() => window.lab.runs())
  check(scans.length === 3, 'retrying the publication started no other scan')
  check(fs.readFileSync(path.join(dest, 'WKS001.html'), 'utf8').includes('SIMULATED THOR report'), 'the report is published now')

  // ---- Export and import ----
  const exportFile = path.join(sb.base, 'exported.thor-workflow.json')
  await app.evaluate(({ dialog }, f) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: f })
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] })
  }, exportFile)
  const list = await page.evaluate(() => window.lab.workflows())
  const def = list.entries[0].definition
  await page.evaluate((id) => window.lab.exportWorkflow(id), def.id)
  check(JSON.parse(fs.readFileSync(exportFile, 'utf8')).name === 'E2E folders', 'a workflow is exported to a file')
  await go(page, '#/workflows')
  check((await page.locator('.appnav').getByRole('link', { name: 'Workflows Beta' }).count()) === 1, 'the navigation marks Workflows as beta')
  check(await page.getByText('Workflows are in beta:').isVisible(), 'the Workflows page says what beta means')
  await page.getByRole('button', { name: 'Import' }).click()
  // What it runs is shown at once, and it does not start before it has been reviewed (audit M-47).
  const review = page.getByRole('dialog', { name: 'Review “E2E folders 2”' })
  await review.waitFor({ timeout: 5000 })
  check((await review.innerText()).includes('Publishes reports to') && (await review.innerText()).includes(dest), 'the import shows what the workflow runs and where it publishes')
  await review.getByRole('button', { name: 'Close' }).click()
  check((await page.locator('.workflows tbody tr .cell-name').allInnerTexts()).includes('E2E folders 2'), 'an exported workflow is imported as a new one')
  const importedRow = page.locator('.workflows tbody tr', { has: page.locator('.cell-name', { hasText: /^E2E folders 2$/ }) })
  check((await importedRow.innerText()).includes('Imported, not reviewed'), 'until it has been reviewed, the list says so')
  await importedRow.getByRole('button', { name: 'Start workflow E2E folders 2' }).click()
  await review.getByRole('button', { name: 'Mark as reviewed and start' }).click()
  await page.getByRole('dialog', { name: 'Start “E2E folders 2”' }).waitFor({ timeout: 5000 })
  check(/What it runs: no commands of its own, publishes to 1 place/.test(await page.locator('.wf-start').innerText()), 'Start leads through the review to the start dialog, which says what it runs')
  await page.getByRole('dialog', { name: 'Start “E2E folders 2”' }).getByRole('button', { name: 'Cancel' }).click()
  await sleep(300)
  check(!(await importedRow.innerText()).includes('Imported, not reviewed'), 'and the workflow is marked as reviewed')

  // ---- Editor fields (audit L-61, L-62) ----
  await go(page, '#/workflows/new')
  await page.getByLabel('Name', { exact: true }).fill('E2E fields')
  await addStep('Add step', 'Command')
  const scriptBox = page.getByLabel('Command or script')
  await scriptBox.fill('for x in a b; do')
  await scriptBox.press('End')
  await scriptBox.press('Enter')
  await scriptBox.press('Tab')
  await scriptBox.type('echo "$x"')
  check((await scriptBox.inputValue()).includes('\n  echo "$x"') && (await scriptBox.evaluate((el) => el === document.activeElement)), 'Tab in the script indents and stays in it')
  await scriptBox.press('Escape')
  await scriptBox.press('Tab')
  check(!(await scriptBox.evaluate((el) => el === document.activeElement)), 'Esc, then Tab, leaves it')
  const exitCodes = page.getByLabel('Exit codes that mean success')
  await exitCodes.fill('0; 1')
  await exitCodes.press('Tab')
  check((await exitCodes.inputValue()) === '0, 1', `exit codes typed with ; are kept and shown as kept (${await exitCodes.inputValue()})`)
  await exitCodes.fill('0, x')
  check(await page.getByText('Not a whole number: x').isVisible(), 'a code that is not a number is said at once')
  await exitCodes.press('Tab')
  check((await exitCodes.inputValue()) === '0, 1', 'and the field goes back to what is kept')
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s')
  await page.getByText(/^Saved/).waitFor({ timeout: 5000 })
  check(!(await page.getByText('Unsaved changes').isVisible()), 'Cmd/Ctrl+S saves')

  // ---- A cleanup command that hangs (audit M-44, L-57) ----
  const hangs = {
    ...def,
    id: 'e2ehang',
    name: 'E2E hang',
    parameters: [],
    steps: [{ id: 'h1', key: 'connect', kind: 'command', title: 'Connect', config: { shell: 'bash', script: 'true', inputs: [], outputs: [], timeoutMin: 5, checks: { exitCodes: [0] } }, retry: { count: 0, delaySec: 0 }, onFailure: 'stop' }],
    cleanup: [{ id: 'h2', key: 'disconnect', kind: 'command', title: 'Disconnect', config: { shell: 'bash', script: 'sleep 60', inputs: [], outputs: [], timeoutMin: 5, checks: { exitCodes: [0] } }, retry: { count: 0, delaySec: 0 }, onFailure: 'stop', when: ['success', 'failure', 'cancelled'], undoes: [] }]
  }
  await page.evaluate((d) => window.lab.saveWorkflow(d), hangs)
  const hung = await page.evaluate(() => window.lab.startWorkflow('e2ehang', {}, {}))
  await go(page, `#/workflow-runs/${hung.runId}`)
  const endButton = page.getByRole('button', { name: 'End this command' })
  await endButton.waitFor({ timeout: 15000 })
  check(await page.getByText('Stop does not end cleanup. End it if it hangs').isVisible(), 'a running cleanup command can be ended on its own, and the page says why')
  await endButton.click()
  check((await page.locator('.dialog').innerText()).includes('The cleanup step then counts as failed'), 'ending it is confirmed first, with what it means')
  await page.locator('.dialog').getByRole('button', { name: 'End the command' }).click()
  await waitFor(async () => ended((await runView(hung.runId))?.run.status), { timeout: 20000, label: 'the run to end after End this command' })
  await page.locator('.runhead__title .badge', { hasText: 'Completed, cleanup outstanding' }).waitFor({ timeout: 5000 })
  check(true, 'the run that completed with its cleanup ended by hand says “Completed, cleanup outstanding”, not a green Completed')
  check((await page.getByRole('button', { name: 'Stop', exact: true }).count()) === 0 && (await page.getByRole('button', { name: 'Pause' }).count()) === 0, 'an ended run offers neither Pause nor Stop')
  check(/Ended by you after/.test(await page.locator('.wf-outstanding').innerText()), 'the ended cleanup step is an open action, with the reason')
  // The Workflows page follows a run as it ends, without being opened again.
  const second = await page.evaluate(() => window.lab.startWorkflow('e2ehang', {}, {}))
  await waitFor(async () => (await runView(second.runId))?.run.cleanup[0].status === 'running', { timeout: 15000, label: 'the second cleanup to run' })
  await go(page, '#/workflows')
  // The "Last run" cell of the workflow (the run history below lists the runs with their own badges).
  const lastRun = page.locator('.workflows tbody tr', { has: page.locator('.cell-name', { hasText: /^E2E hang$/ }) }).locator('.wf-lastrun .badge')
  await lastRun.filter({ hasText: 'Running' }).waitFor({ timeout: 5000 })
  await page.evaluate((id) => window.lab.endWorkflowCommand(id, { stepId: 'h2' }), second.runId)
  await lastRun.filter({ hasText: 'Completed, cleanup outstanding' }).waitFor({ timeout: 15000 })
  check(true, 'the last run on the Workflows page changes when the run ends')

  // ---- Restart while a command runs ----
  const sleepy = { ...def, id: 'e2esleep', name: 'E2E sleeper', parameters: [], cleanup: [], steps: [{ id: 'c1', key: 'nap', kind: 'command', title: 'Copy the evidence', config: { shell: 'bash', script: 'sleep 60', inputs: [], outputs: [], timeoutMin: 5, checks: { exitCodes: [0] } }, retry: { count: 0, delaySec: 0 }, onFailure: 'stop' }] }
  await page.evaluate((d) => window.lab.saveWorkflow(d), sleepy)
  const started = await page.evaluate(() => window.lab.startWorkflow('e2esleep', {}, {}))
  await waitFor(async () => (await runView(started.runId))?.run.nodes[0].attempts[0]?.phase === 'running', { timeout: 15000, label: 'command running' })
  sleeper = (await runView(started.runId)).run.nodes[0].attempts[0].pid
  // THOR UI ends without a chance to stop anything.
  app.process().kill('SIGKILL')
  await sleep(1000)
  ;({ app, page } = await launch(sb, { env }))
  view = await runView(started.runId)
  check(view.run.status === 'interrupted', 'after the restart the run is Interrupted')
  check(view.run.nodes[0].status === 'uncertain' && /may have finished, failed or still be running/.test(view.run.nodes[0].reason), 'the command that was running is marked: its outcome is unknown')
  const first = await runView(runId)
  check(first.run.status === 'completed' && first.run.nodes.length === 2, 'the history of the earlier run is still there')
  await go(page, `#/workflow-runs/${started.runId}`)
  check(await page.getByRole('button', { name: 'Continue' }).isVisible(), 'the run page offers to continue the interrupted run')
  check(await page.locator('.wf-outstanding').getByRole('button', { name: 'Run it again' }).isDisabled(), 'before Continue the decisions are switched off: they would start work at once')
  await page.getByRole('button', { name: 'Continue' }).click()
  // The commands the run goes on with are shown first (audit M-47: a run in a received results folder could be continued unseen).
  const cont = page.getByRole('dialog', { name: 'Continue the run of “E2E sleeper”?' })
  await cont.waitFor({ timeout: 5000 })
  check((await cont.innerText()).includes('sleep 60'), 'Continue shows the commands the run goes on with')
  await cont.getByRole('button', { name: 'Continue' }).click()
  await sleep(800)
  view = await runView(started.runId)
  check(view.run.status === 'needs-attention' && view.run.nodes[0].attempts.length === 1, 'continuing does not run the uncertain command again by itself')
  check((await page.locator('.wf-outstanding').innerText()).includes('Run it again'), 'the person decides: run it again, treat it as failed or as done')
  await page.locator('.wf-outstanding').getByRole('button', { name: 'Treat as failed' }).click()
  check((await page.locator('.dialog').innerText()).includes('“Copy the evidence” is set to stop the workflow'), 'the decision is confirmed first, with what this step’s failure setting does')
  await page.locator('.dialog').getByRole('button', { name: 'Treat as failed' }).click()
  await waitFor(async () => (await runView(started.runId))?.run.status === 'failed', { timeout: 10000, label: 'run failed after the decision' })
  check(true, 'treating it as failed applies the step’s failure policy (stop)')

  check(page.errors.length === 0, 'no renderer errors')
  ok = true
} catch (e) {
  console.log(e?.message ?? e)
} finally {
  if (sleeper) {
    try {
      process.kill(-sleeper, 'SIGKILL')
    } catch {
      /* already gone */
    }
  }
  const active = await page.evaluate(() => window.lab.runs()).catch(() => [])
  for (const r of active) await page.evaluate((id) => window.lab.cancel(id), r.config.id).catch(() => {})
  await app.close().catch(() => {})
  try {
    fs.rmSync(sb.base, { recursive: true, force: true })
  } catch {
    /* best effort */
  }
  console.log(ok ? 'PASSED' : 'FAILED')
  process.exit(ok ? 0 : 1)
}
