// Workflows in the real app, against a SIMULATED scanner (tests/helpers/fake-thor.cjs): a workflow is built in the editor (Find folders, For
// each, THOR scan, Publish reports), started from the start dialog, and makes one scan per folder. Those scans carry the Workflow label on
// the Scans page and link back to their run. A publication that runs into an existing file fails while its scan stays Completed; once the
// file is gone, retrying it publishes without another scan. Then the application is killed while a command sleeps: after the restart the run
// is Interrupted and the command's outcome is unknown, and it is not run again by itself. Export and import of a workflow go through the
// native file dialogs, which are given their answers. Needs the built app (npm run build) and bash; no real THOR.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeApp, go, launch, makeSandbox, sleep, waitFor } from './e2e-lib.mjs'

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
  // A shell that is not there can be looked for again, without a restart (audit L-65).
  const shellField = page.locator('.field', { has: page.getByLabel('Shell', { exact: true }) })
  check(/Runs with \//.test(await shellField.innerText()), 'the shell found is named with its path')
  await page.getByLabel('Shell', { exact: true }).selectOption('cmd')
  const checkAgain = shellField.getByRole('button', { name: 'Check again' })
  check(/Not available on this computer/.test(await shellField.innerText()) && (await checkAgain.count()) === 1, 'a shell that is not available says so and offers Check again')
  await checkAgain.click()
  await waitFor(async () => !(await checkAgain.isDisabled()), { timeout: 30000, label: 'the shells checked again' })
  check(/Not available on this computer/.test(await shellField.innerText()), 'and says the same after looking again')
  await page.getByLabel('Shell', { exact: true }).selectOption('bash')
  if (await page.getByText('Unsaved changes').isVisible()) {
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s')
    await page.getByText(/^Saved/).waitFor({ timeout: 5000 })
  }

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

  // ---- Runs that wait for you, fail or end (audit 5.4: M-42, M-46, M-50, M-51, L-56, L-60, L-75) ----
  const cmd = (id, key, title, script, inputs, onFailure) => ({ id, key, kind: 'command', title, config: { shell: 'bash', script, inputs, outputs: [], timeoutMin: 5, checks: { exitCodes: [0] } }, retry: { count: 0, delaySec: 0 }, onFailure })
  const listOf = (id, values) => ({ id, key: 'items', kind: 'input-list', title: 'The list', config: { columns: ['value'], rows: values.map((v) => [v]) }, retry: { count: 0, delaySec: 0 }, onFailure: 'stop' })
  const forEach = (id, collection, steps, extra = {}) => ({ kind: 'for-each', id, key: 'each', title: 'For each item', collection, maxActive: 1, maxItems: 1000, confirmItems: false, steps, cleanup: [], ...extra })
  const attention = {
    ...def,
    id: 'e2eattn',
    name: 'E2E attention',
    cleanup: [],
    parameters: [
      { name: 'hosts', label: 'Hosts', type: 'table', columns: ['host', 'share'], required: true },
      { name: 'pw', label: 'Password', type: 'secret', required: true }
    ],
    steps: [
      { id: 'a1', key: 'hosts', kind: 'input-list', title: 'The hosts', config: { columns: ['host', 'share'], rows: [], parameter: 'hosts' }, retry: { count: 0, delaySec: 0 }, onFailure: 'stop' },
      forEach('a2', '{{ steps.hosts.items }}', [cmd('a3', 'task', 'Work on the host', 'echo "working on $HOST"; sleep 3; [ "$HOST" != bad ] && [ "$PW" = "e2e-secret" ]', [{ name: 'HOST', value: '{{ item.host }}' }, { name: 'PW', value: '{{ params.pw }}' }], 'pause')])
    ]
  }
  await page.evaluate((d) => window.lab.saveWorkflow(d), attention)
  // The Workflows page reads the list when it opens.
  await go(page, '#/scans')
  await go(page, '#/workflows')
  await page.getByRole('button', { name: 'Start workflow E2E attention' }).click()
  const startDlg = page.getByRole('dialog', { name: 'Start “E2E attention”' })
  await startDlg.waitFor({ timeout: 5000 })
  // Rows copied from a spreadsheet, pasted into the first cell.
  await startDlg.getByLabel('host, row 1').evaluate((el) => {
    const data = new DataTransfer()
    data.setData('text/plain', 'srv1\tC$\nbad\tD$\nsrv2\tE$\n')
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  })
  check((await startDlg.getByLabel('host, row 2').inputValue()) === 'bad' && (await startDlg.getByLabel('share, row 3').inputValue()) === 'E$', 'rows pasted from a spreadsheet fill the host table')
  await startDlg.getByLabel('Password').fill('e2e-secret')
  await startDlg.getByLabel('Password').press('Escape')
  const discard = page.getByRole('alertdialog', { name: 'Discard what you typed?' })
  await discard.waitFor({ timeout: 3000 })
  check(true, 'Escape after typing asks before the values are dropped')
  await discard.getByRole('button', { name: 'Keep editing' }).click()
  check((await startDlg.getByLabel('share, row 3').inputValue()) === 'E$', 'and Keep editing keeps them')
  // Two activations of Start before the first answer (audit L-56: two runs).
  await startDlg.getByRole('button', { name: 'Start', exact: true }).evaluate((b) => {
    b.click()
    b.click()
  })
  await waitFor(() => page.url().includes('#/workflow-runs/'), { timeout: 15000, label: 'the attention run page' })
  const attnId = decodeURIComponent(page.url().split('#/workflow-runs/')[1].split('?')[0])
  await sleep(500)
  check((await page.evaluate(() => window.lab.workflowRuns())).filter((r) => r.workflowId === 'e2eattn').length === 1, 'Start activated twice starts one run')
  // What a command writes is shown while it runs (audit L-60).
  await page.locator('#wf-item-0 .wf-item__head').click()
  await page.locator('#wf-item-0').getByText('working on srv1').waitFor({ timeout: 6000 })
  check(/Output so far/.test(await page.locator('#wf-item-0').innerText()), 'the output of a running command is shown while it runs')
  await waitFor(async () => (await runView(attnId))?.run.status === 'needs-attention', { timeout: 20000, label: 'the run to wait for a decision' })
  // Seen from every page (audit M-46).
  await go(page, '#/scans')
  await page.locator('.appnav .appnav__count').waitFor({ timeout: 5000 })
  check((await page.locator('.appnav .appnav__count').innerText()).startsWith('1') && (await page.title()).startsWith('A workflow needs you'), 'the navigation and the window title say that a run waits for you')
  await go(page, `#/workflow-runs/${attnId}`)
  await page.locator('.wf-outstanding').getByRole('link', { name: 'Work on the host (bad)' }).click()
  await page.locator('#wf-item-1[data-open]').waitFor({ timeout: 3000 })
  check(page.url().includes('?item=1'), 'an open action leads to its item')
  await go(page, `#/workflow-runs/${attnId}?item=2`)
  await page.locator('#wf-item-2[data-open]').waitFor({ timeout: 3000 })
  check(await page.locator('#wf-item-2').evaluate((el) => el.getBoundingClientRect().top >= 0 && el.getBoundingClientRect().top < window.innerHeight), 'a link to an item opens it and brings it into view')
  // THOR UI ends while the run waits (Exit leaves it waiting), and starts again without the secret.
  await closeApp(app, page)
  ;({ app, page } = await launch(sb, { env }))
  await go(page, `#/workflow-runs/${attnId}`)
  await page.locator('.wf-outstanding').waitFor({ timeout: 10000 })
  check((await runView(attnId)).run.status === 'needs-attention' && /asks for them again/.test(await page.locator('.wf-outstanding').innerText()), 'after a restart the run still waits, and says that the secrets are asked for again')
  const skipAndAsk = async () => {
    await page.locator('.wf-outstanding').getByRole('button', { name: 'Skip the item' }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Skip the item' }).click()
    await page.getByRole('dialog', { name: 'Enter the secrets again' }).waitFor({ timeout: 5000 })
  }
  await skipAndAsk()
  check((await runView(attnId)).run.status === 'needs-attention', 'Skip the item asks for the secret before anything moves (audit M-42)')
  const secretsDlg = page.getByRole('dialog', { name: 'Enter the secrets again' })
  await secretsDlg.getByLabel('Password').fill('typo')
  await secretsDlg.getByRole('button', { name: 'Cancel' }).click()
  await skipAndAsk()
  check((await secretsDlg.getByLabel('Password').inputValue()) === '', 'Cancel drops what was typed for the secrets')
  await secretsDlg.getByLabel('Password').fill('e2e-secret')
  await secretsDlg.getByLabel('Password').press('Enter')
  await waitFor(async () => ended((await runView(attnId))?.run.status), { timeout: 30000, label: 'the attention run to end' })
  view = await runView(attnId)
  check(view.run.nodes[1].items.map((i) => `${i.label}:${i.status}`).join(',') === 'srv1:completed,bad:skipped,srv2:completed', 'Enter submits the secrets: the item is skipped and the next one runs with the secret')
  await page.locator('.appnav .appnav__count').waitFor({ state: 'detached', timeout: 5000 })
  check(!(await page.title()).includes('needs you'), 'and nothing waits any more')
  // Start again with the values of this run (audit L-56).
  await page.getByRole('button', { name: 'Start again' }).click()
  const againDlg = page.getByRole('dialog', { name: 'Start “E2E attention”' })
  await againDlg.waitFor({ timeout: 5000 })
  check(/Filled in with the values of the run of/.test(await againDlg.innerText()) && (await againDlg.getByLabel('host, row 3').inputValue()) === 'srv2', 'Start again fills in the values of the run (the secret excepted)')
  await againDlg.getByRole('button', { name: 'Cancel' }).click()
  await go(page, '#/workflows')
  await page.getByRole('button', { name: 'Start workflow E2E attention' }).click()
  // (A locator of the page before the restart.)
  const startDlg2 = page.getByRole('dialog', { name: 'Start “E2E attention”' })
  await startDlg2.getByRole('button', { name: /Fill in the values of the run of/ }).click()
  check((await startDlg2.getByLabel('share, row 2').inputValue()) === 'D$', 'the start dialog offers the values of the last run')
  await startDlg2.getByRole('button', { name: 'Cancel' }).click()

  // A failed item that stopped the run is skipped and the others go on (audit M-50); failed items are retried together (M-51).
  const stopper = { ...def, id: 'e2estop', name: 'E2E stop', parameters: [], cleanup: [], steps: [listOf('s1', ['a', 'b', 'c']), forEach('s2', '{{ steps.items.items }}', [cmd('s3', 'job', 'The job', '[ "$ITEM" != b ]', [{ name: 'ITEM', value: '{{ item }}' }], 'stop')])] }
  await page.evaluate((d) => window.lab.saveWorkflow(d), stopper)
  const stopRun = await page.evaluate(() => window.lab.startWorkflow('e2estop', {}, {}))
  await waitFor(async () => (await runView(stopRun.runId))?.run.status === 'failed', { timeout: 20000, label: 'the stop run to fail' })
  await go(page, `#/workflow-runs/${stopRun.runId}`)
  await page.locator('.wf-outstanding').getByRole('button', { name: 'Skip this item and continue' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Skip and continue' }).click()
  await waitFor(async () => (await runView(stopRun.runId))?.run.status === 'completed-with-failures', { timeout: 20000, label: 'the stop run to go on' })
  check((await runView(stopRun.runId)).run.nodes[1].items.map((i) => i.status).join(',') === 'completed,skipped,completed', 'Skip this item and continue: the items the stop left out run')
  const marker = path.join(sb.base, 'fixed')
  const flaky = { ...def, id: 'e2eflaky', name: 'E2E flaky', parameters: [], cleanup: [], steps: [listOf('f1', ['x', 'y', 'z']), forEach('f2', '{{ steps.items.items }}', [cmd('f3', 'job', 'The job', `[ -f ${JSON.stringify(marker)} ]`, [], 'skip-item')], { maxActive: 3 })] }
  await page.evaluate((d) => window.lab.saveWorkflow(d), flaky)
  const flakyRun = await page.evaluate(() => window.lab.startWorkflow('e2eflaky', {}, {}))
  await waitFor(async () => ended((await runView(flakyRun.runId))?.run.status), { timeout: 20000, label: 'the flaky run to end' })
  fs.writeFileSync(marker, '')
  await go(page, `#/workflow-runs/${flakyRun.runId}`)
  await page.locator('.wf-outstanding').getByRole('button', { name: 'Retry all failed items (3)' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Retry all' }).click()
  await waitFor(async () => (await runView(flakyRun.runId))?.run.status === 'completed', { timeout: 20000, label: 'the retried items to complete' })
  check(true, 'Retry all failed items retries every failed item at once')

  // The run history narrowed to a workflow that is then deleted shows every run again (audit L-75).
  await go(page, '#/workflows')
  await page.locator('.wf-only select').selectOption({ label: 'E2E flaky' })
  await page.getByRole('button', { name: 'Delete workflow E2E flaky' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete workflow' }).click()
  await sleep(500)
  const allRuns = (await page.evaluate(() => window.lab.workflowRuns())).length
  check((await page.locator('.wf-only select').inputValue()) === '' && (await page.locator('section[aria-labelledby="wf-history"] tbody tr').count()) === allRuns, 'after the filtered workflow is deleted the history shows every run, as its select says')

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
