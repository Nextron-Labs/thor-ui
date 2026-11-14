import { notificationSettings } from '../../shared/notifications'
import { NotificationOptions } from './settings/NotificationOptions'
import { CircleAlert, CircleArrowUp, CircleCheck, ChevronDown, ChevronRight, ClipboardCopy, ExternalLink, FolderOpen, LoaderCircle, RefreshCw, RotateCcw, Upload, Wrench } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { LicenseCapabilities, Settings, UtilAction } from '../../shared/types'
import { cleanError } from '../lib/hooks'
import { useLab, useLicenseView } from '../lib/store'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { Checkbox, Field } from '../ui/Field'
import { BreakablePath } from '../ui/BreakablePath'
import { CustomFlagsField } from '../ui/CustomFlags'
import { Ic } from '../ui/Ic'
import { LicenseFirst } from '../ui/LicenseFirst'
import { DevelopmentOption, DownloadedLine, DownloadOptions, LicenseOriginNote, PortalSetup } from '../ui/PortalSetup'
import { checkFlagsText } from '../../shared/customFlags'
import { cpuCeiling } from '../../shared/resources'
import { versionWarning } from '../../shared/version'
import { formatBytes } from '../../shared/format'
import { useAsync } from '../lib/useAsync'
import { ageText, signatureInfo } from '../lib/signatures'
import { isActive } from '../lib/runs'
import { unavailableReason } from '../../shared/mode'
import { Unavailable } from '../ui/Unavailable'

/** Worst case the THOR manual gives for one scanned system. */
const AUDIT_MAX_BYTES = 8 * 1024 ** 3

const isPositiveInt = (v: string) => /^\d+$/.test(v) && Number(v) >= 1

/** The age of the signature set, and the two ways to refresh it: thor-util update (signatures) and thor-util upgrade (program and signatures). */
function SignatureUpdate() {
  const { scanner, runs, util, runUtil } = useLab()
  const sig = signatureInfo(scanner)
  const [output, setOutput] = useState(false)
  const scanning = runs.some((r) => isActive(r.state))
  const missing = scanner?.utilAvailable === false
  const off = !!util.busy || scanning || missing
  const stale = sig?.days !== undefined && sig.days > 14
  const go = (action: UtilAction) => {
    setOutput(false)
    void runUtil(action)
  }
  return (
    <div className="utilbox">
      {sig && (
        <dl className="kv">
          <dt>Signature set</dt>
          <dd className="factline">
            <span className="mono">{sig.version}</span>
            {sig.days !== undefined && (
              <>
                <span>–</span>
                {stale ? (
                  <span className="status status--warn">
                    <Ic as={CircleAlert} />
                    {ageText(sig.days)}
                  </span>
                ) : (
                  <span>{ageText(sig.days)}</span>
                )}
              </>
            )}
          </dd>
        </dl>
      )}
      <div className="input-row" style={{ justifyContent: 'flex-start' }}>
        <Button variant={stale ? 'primary' : 'secondary'} icon={RefreshCw} disabled={off} onClick={() => go('update')}>
          Update signatures
        </Button>
        <Button icon={CircleArrowUp} disabled={off} onClick={() => go('upgrade')}>
          Upgrade THOR and signatures
        </Button>
        {util.busy && (
          <Button variant="ghost" onClick={() => void window.lab.utilCancel()}>
            Stop
          </Button>
        )}
      </div>
      <p className="meta">
        {missing ? (
          'thor-util was not found in the THOR folder, so the signatures cannot be updated from here.'
        ) : (
          <>
            <span className="mono">thor-util update</span> fetches the newest signatures. <span className="mono">thor-util upgrade</span> also replaces the THOR program with the newest THOR 11; your configuration is kept.
            {scanning ? ' Neither can run while a scan is running.' : ''}
          </>
        )}
      </p>
      {!missing && <DevelopmentOption />}
      {util.busy && (
        <p className="status status--busy" aria-live="polite" style={{ whiteSpace: 'pre-wrap' }}>
          <Ic as={LoaderCircle} className="spinner" />
          {util.busy === 'upgrade' ? 'Upgrading' : 'Updating'}… {util.lines.length ? util.lines[util.lines.length - 1] : ''}
        </p>
      )}
      {util.result && (
        <>
          <Banner tone={util.result.tone}>
            <span style={{ whiteSpace: 'pre-wrap' }}>{util.result.text}</span>
          </Banner>
          {util.result.output && (
            <div>
              <button className="disclosure" aria-expanded={output} onClick={() => setOutput(!output)}>
                <Ic as={output ? ChevronDown : ChevronRight} />
                Output of thor-util
              </button>
              {output && (
                <pre className="mono meta" style={{ margin: 'var(--s-1) 0 0 var(--s-5)', whiteSpace: 'pre-wrap' }}>
                  {util.result.output}
                </pre>
              )}
            </div>
          )}
        </>
      )}
    </div>
  )
}

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="section" aria-labelledby={`s-${title}`}>
      <div className="section__head">
        <h2 className="h2" id={`s-${title}`}>
          {title}
        </h2>
        {hint && <p className="meta">{hint}</p>}
      </div>
      {children}
    </section>
  )
}

/** What THOR said the license covers, with its own words for what is missing. */
function LicenseCovers({ caps }: { caps: LicenseCapabilities }) {
  const row = (label: string, ok: boolean, reason?: string, note?: string) => (
    <>
      <dt>{label}</dt>
      <dd>
        {ok ? (
          <span className="status status--ok">
            <Ic as={CircleCheck} />
            Included{note ? ` – ${note}` : ''}
          </span>
        ) : (
          <span className="status status--warn">
            <Ic as={CircleAlert} />
            Not included{reason ? ` – ${reason}` : ''}
          </span>
        )}
      </dd>
    </>
  )
  return (
    <div>
      <p className="meta" style={{ margin: '0 0 var(--s-1)' }}>
        {caps.lab ? 'Scans run in Forensic Lab mode.' : 'Scans run in file scan mode, one at a time: the file scan module with the settings of lab mode.'}
      </p>
      <dl className="kv">
        {row('Forensic Lab mode', caps.lab, caps.reasons.lab, 'several scans at the same time')}
        {row('Source host name in the results', caps.hostname, caps.reasons.hostname)}
        {row('Original locations of mounted evidence', caps.pathRemap, caps.reasons.pathRemap)}
        {row('Audit trail', caps.auditTrail)}
      </dl>
    </div>
  )
}

/** Copies what support needs (see app:diagnostics in main/index.ts) and says that it did. */
function DiagnosticsButton() {
  const [state, setState] = useState<'idle' | 'busy' | 'done' | 'error'>('idle')
  const copy = async () => {
    setState('busy')
    try {
      await window.lab.copy(await window.lab.appDiagnostics())
      setState('done')
    } catch {
      setState('error')
    }
  }
  return (
    <>
      <Button size="sm" icon={state === 'done' ? CircleCheck : ClipboardCopy} loading={state === 'busy'} onClick={() => void copy()}>
        {state === 'done' ? 'Copied' : 'Copy diagnostics'}
      </Button>
      <span className="sr-only" role="status">
        {state === 'done' ? 'Diagnostics copied to the clipboard' : state === 'error' ? 'The diagnostics could not be copied' : ''}
      </span>
      {state === 'error' && <span className="status status--err">The diagnostics could not be copied.</span>}
    </>
  )
}

export function SettingsPage() {
  const lab = useLab()
  const { settings, scanner, license, capabilities, util } = lab
  const view = useLicenseView()
  const auditOff = unavailableReason('auditTrail', scanner)
  const concurrencyOff = unavailableReason('concurrency', scanner)
  const [resultsDir, setResultsDir] = useState(settings.resultsDir)
  const [maxConcurrent, setMaxConcurrent] = useState(String(settings.maxConcurrent))
  const [threadBudget, setThreadBudget] = useState(String(settings.threadBudget))
  const [auditTrail, setAuditTrail] = useState(settings.auditTrail)
  const [customFlags, setCustomFlags] = useState(settings.customFlags ?? '')
  const [notifications, setNotifications] = useState(() => notificationSettings(settings.notifications))
  const [saved, setSaved] = useState(false)
  const [saveError, setSaveError] = useState<string>()
  const [details, setDetails] = useState(false)
  const [licDetails, setLicDetails] = useState(false)
  const [licMsg, setLicMsg] = useState<{ tone: 'success' | 'error' | 'warning'; text: string }>()

  // The license is checked when the scanner starts to work and again when another THOR program takes its place: switching from one
  // working folder to another does not change `ok`, only the program.
  useEffect(() => {
    if (scanner?.ok) void lab.ensureLicense()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanner?.ok, scanner?.binary])

  const cores = capabilities.cpuCores
  const draftErrors = {
    maxConcurrent: isPositiveInt(maxConcurrent) ? undefined : 'Enter a whole number of 1 or more',
    threadBudget: isPositiveInt(threadBudget) && Number(threadBudget) <= cores ? undefined : `Enter a whole number from 1 to ${cores}`
  }
  // The THOR folder is not part of this: it takes effect when it is chosen (see chooseThorDir), so the license, the signatures and the
  // buttons below always belong to the folder in the field.
  const dirty =
    resultsDir !== settings.resultsDir ||
    maxConcurrent !== String(settings.maxConcurrent) ||
    threadBudget !== String(settings.threadBudget) ||
    auditTrail !== settings.auditTrail ||
    customFlags.trim() !== (settings.customFlags ?? '') ||
    JSON.stringify(notifications) !== JSON.stringify(notificationSettings(settings.notifications))
  const free = useAsync(() => window.lab.freeSpace(resultsDir), [resultsDir])
  // Without lab mode scans run one at a time, whatever the setting says.
  const together = view.oneAtATime ? 1 : Math.max(1, Number(maxConcurrent) || 1)
  const lowSpace = free.data !== undefined && free.data < AUDIT_MAX_BYTES * together
  // What THOR UI itself refuses in the custom flags blocks saving; THOR's own opinion does not (it can only be had for a saved THOR folder).
  const invalid = !!draftErrors.maxConcurrent || !!draftErrors.threadBudget || !settings.thorDir || !resultsDir || checkFlagsText(customFlags).problems.length > 0

  const pick = async (title: string, set: (v: string) => void) => {
    const p = await window.lab.pickFolder(title)
    if (p) set(p)
  }
  /**
   * Another THOR folder is used from the moment it is chosen, as in the set-up dialog. Settings that wait for Save stay as they are, and
   * a license is imported into, and checked in, the folder that the field shows.
   */
  const chooseThorDir = async () => {
    const p = await window.lab.pickFolder('Choose the THOR folder')
    if (!p || p === settings.thorDir) return
    setLicMsg(undefined)
    setSaveError(undefined)
    try {
      await lab.saveSettings({ ...settings, thorDir: p })
    } catch (e) {
      setSaveError(cleanError(e))
    }
  }
  const save = async () => {
    setSaveError(undefined)
    try {
      const s: Settings = { thorDir: settings.thorDir, resultsDir, maxConcurrent: Number(maxConcurrent), threadBudget: Number(threadBudget), auditTrail, notifications, customFlags: customFlags.trim() }
      await lab.saveSettings(s)
      setSaved(true)
      window.setTimeout(() => setSaved(false), 4000)
    } catch (e) {
      setSaveError(cleanError(e))
    }
  }
  const discard = () => {
    setResultsDir(settings.resultsDir)
    setMaxConcurrent(String(settings.maxConcurrent))
    setThreadBudget(String(settings.threadBudget))
    setAuditTrail(settings.auditTrail)
    setCustomFlags(settings.customFlags ?? '')
    setNotifications(notificationSettings(settings.notifications))
  }
  const doImport = async () => {
    setLicMsg(undefined)
    const r = await lab.importLicense()
    if (r.error) setLicMsg({ tone: 'error', text: r.error })
    else if (r.ok) setLicMsg({ tone: 'success', text: 'License imported.' })
  }
  const scannerReady = !!scanner?.ok
  const vwarn = scannerReady ? versionWarning(scanner?.version, scanner?.lite ? 'THOR Lite' : 'THOR') : undefined
  return (
    <div className="page page--form">
      <h1 className="h1" style={{ marginBottom: capabilities.settingsFile ? 'var(--s-2)' : 'var(--s-6)' }}>
        Settings
      </h1>
      {capabilities.settingsFile && (
        <p className="meta" style={{ marginBottom: 'var(--s-6)', display: 'flex', alignItems: 'center', gap: 'var(--s-3)' }}>
          <span style={{ flex: '1 1 auto', minWidth: 0 }}>
            Saved in <BreakablePath className="mono" value={capabilities.settingsFile} />
          </span>
          <Button variant="ghost" size="sm" icon={FolderOpen} style={{ flex: 'none' }} onClick={() => void window.lab.reveal('settings')}>
            Show in folder
          </Button>
        </p>
      )}

      <Section title="Scanner">
        <Field label="THOR folder" help="The folder that contains the THOR program, its signatures and your license. A folder you choose is used at once.">
          {(p) => (
            <div className="input-row">
              <input {...p} className="input input--mono" readOnly value={settings.thorDir} placeholder="No folder selected" />
              <Button icon={FolderOpen} disabled={!!util.busy} title={util.busy ? 'thor-util is working in this folder' : undefined} onClick={chooseThorDir}>
                Choose…
              </Button>
              {settings.thorDir && (
                <Button variant="ghost" icon={ExternalLink} onClick={() => window.lab.openThorFolder()}>
                  Open
                </Button>
              )}
            </div>
          )}
        </Field>
        {scannerReady ? (
          <div>
            {vwarn ? (
              <span className="status status--warn">
                <Ic as={CircleAlert} />
                {scanner?.lite ? 'THOR Lite' : 'THOR'} {scanner?.version} was found
              </span>
            ) : (
              <span className="status status--ok">
                <Ic as={CircleCheck} />
                {scanner?.lite ? 'THOR Lite' : 'THOR'} {scanner?.version} is ready
              </span>
            )}
            {vwarn && (
              <div style={{ margin: 'var(--s-2) 0' }}>
                <Banner tone="warning" title={vwarn.title}>
                  {vwarn.text}
                </Banner>
              </div>
            )}
            <SignatureUpdate />
            <div>
              <button className="disclosure" aria-expanded={details} onClick={() => setDetails(!details)}>
                <Ic as={details ? ChevronDown : ChevronRight} />
                Details
              </button>
              {details && (
                <dl className="kv" style={{ margin: 'var(--s-2) 0 0 var(--s-5)' }}>
                  <dt>Edition</dt>
                  <dd>{scanner?.lite ? 'THOR Lite' : 'THOR'}{scanner?.packageName ? ` (package ${scanner.packageName})` : ''}</dd>
                  <dt>Platform</dt>
                  <dd>{scanner?.platform ?? '–'}</dd>
                  <dt>Executable</dt>
                  <dd className="mono">{scanner?.binary}</dd>
                  <dt>Build information</dt>
                  <dd className="mono" style={{ whiteSpace: 'pre-wrap' }}>
                    {scanner?.versionLines?.join('\n')}
                  </dd>
                </dl>
              )}
            </div>
          </div>
        ) : settings.thorDir ? (
          <div className="utilbox">
            <span className="status status--err">
              <Ic as={CircleAlert} />
              {scanner?.error ?? 'THOR is not ready.'}
            </span>
            {scanner?.utilAvailable && <SignatureUpdate />}
          </div>
        ) : null}
        {scanner?.download && <DownloadedLine download={scanner.download} />}
        {!scannerReady && (
          <div className="input-row" style={{ justifyContent: 'flex-start' }}>
            <Button variant="primary" icon={Wrench} onClick={lab.openSetup}>
              Set up THOR…
            </Button>
            <span className="meta">Without a working THOR: download THOR and a license with a Customer Portal API key, download THOR for a license file, or choose a THOR folder you have.</span>
          </div>
        )}
      </Section>

      <Section title="Results">
        <Field
          label="Results folder"
          help={
            capabilities.portableDataDir
              ? `Each scan is saved in its own subfolder here, with THOR’s original log files. Portable mode: settings and results are kept in ${capabilities.portableDataDir}, beside the application.`
              : 'Each scan is saved in its own subfolder here, together with THOR’s original log files.'
          }
        >
          {(p) => (
            <div className="input-row">
              <input {...p} className="input input--mono" readOnly value={resultsDir} />
              <Button icon={FolderOpen} onClick={() => pick('Choose the results folder', setResultsDir)}>
                Choose…
              </Button>
            </div>
          )}
        </Field>
      </Section>

      <Section title="Audit trail" hint="A very detailed record of everything THOR assessed. Off unless you turn it on.">
        <Checkbox
          checked={view.auditTrail && auditTrail}
          onChange={setAuditTrail}
          disabled={!view.auditTrail}
          title={auditOff}
          label={<strong>Write an audit trail for every scan</strong>}
          help={
            auditOff ? (
              <Unavailable>{auditOff} Scans still produce the JSON log, the HTML report and the CSV of file hashes.</Unavailable>
            ) : (
              'Records every assessment THOR makes, including files and objects without any finding, and how they relate to each other, for example which archive a file was unpacked from. A scan can still be started with or without it from the New scan page.'
            )
          }
        />
        {view.auditTrail && (
          <Banner tone={auditTrail ? 'warning' : 'info'} title="It needs a lot of disk space">
            Expect roughly 400 MB to 8 GB for each scanned system, in addition to the other results. It is saved as audit.jsonl.gz in the scan’s results folder.
            {free.data !== undefined && (
              <>
                {' '}
                The results folder has <strong>{formatBytes(free.data)}</strong> free
                {auditTrail && lowSpace ? `, less than ${formatBytes(AUDIT_MAX_BYTES * together)}, which is what ${together > 1 ? 'the largest scans running together' : 'the largest scan'} can need.` : '.'}
              </>
            )}
          </Banner>
        )}
      </Section>

      <Section title="Notifications" hint="Desktop notifications while THOR UI remains open. Disabled by default.">
        <NotificationOptions value={notifications} onChange={setNotifications} supported={capabilities.notifications !== false} />
      </Section>

      <Section title="Performance" hint="The CPU budget also applies to scans that are already running. It can be changed from the Scans page while scans run.">
        <div className="row2">
          <Field
            label="CPU budget (threads)"
            help={`Threads all scans may use together. A new scan starts with its share of them (all of them when it runs alone), and running scans share the budget: while scans run, THOR is held to ${isPositiveInt(threadBudget) && Number(threadBudget) <= cores ? cpuCeiling(Number(threadBudget), cores) : 100}% of this computer's CPU. This computer has ${cores} ${cores === 1 ? 'core' : 'cores'}.`}
            error={draftErrors.threadBudget}
          >
            {(p) => <input {...p} className="input input--num" inputMode="numeric" value={threadBudget} onChange={(e) => setThreadBudget(e.target.value)} />}
          </Field>
          {view.oneAtATime ? (
            <Field label="Maximum concurrent scans" title={concurrencyOff} help={<Unavailable>{concurrencyOff} Further scans wait in the queue.</Unavailable>}>
              {(p) => <input {...p} className="input input--num" inputMode="numeric" value="1" disabled readOnly />}
            </Field>
          ) : (
            <Field label="Maximum concurrent scans" help="More scans than this wait in the queue." error={draftErrors.maxConcurrent}>
              {(p) => <input {...p} className="input input--num" inputMode="numeric" value={maxConcurrent} onChange={(e) => setMaxConcurrent(e.target.value)} />}
            </Field>
          )}
        </div>
      </Section>

      <Section title="License" hint="THOR needs a license issued for this workstation. THOR Lite’s free license is enough to scan folders; a Forensic Lab license adds lab mode.">
        <dl className="kv">
          <dt>This workstation</dt>
          <dd className="mono">{scanner?.workstationHostname ?? '–'}</dd>
        </dl>
        <div aria-live="polite">
          {license.status === 'checking' && (
            <span className="status status--busy">
              <Ic as={LoaderCircle} className="spinner" />
              Checking license…
            </span>
          )}
          {license.status === 'ok' && (
            <span className="status status--ok">
              <Ic as={CircleCheck} />
              License accepted for this workstation
            </span>
          )}
          {license.status === 'unknown' && scannerReady && view.mode === undefined && <span className="muted">THOR could not be asked right now (another scan is running). Check again when it has finished.</span>}
          {license.status === 'invalid' && (
            <span className="status status--err">
              <Ic as={CircleAlert} />
              {license.problems.length > 0 ? 'THOR could not complete its license check' : 'No usable license for this workstation'}
            </span>
          )}
          {license.status === 'unavailable' && <span className="muted">Choose a working THOR folder to check the license.</span>}
          {license.status === 'unknown' && !scannerReady && <span className="muted">Choose a THOR folder first.</span>}
        </div>
        {license.status === 'invalid' && license.problems.length > 0 && (
          <div>
            <p className="meta">THOR reported the following, none of it about the license. Look at the THOR folder (its signatures, version, permissions), then check again.</p>
            <ul className="meta" style={{ margin: 'var(--s-1) 0 0 var(--s-5)', paddingLeft: 'var(--s-4)' }}>
              {license.problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </div>
        )}
        {license.status === 'invalid' && license.rejected.length > 0 && (
          <div>
            <button className="disclosure" aria-expanded={licDetails} onClick={() => setLicDetails(!licDetails)}>
              <Ic as={licDetails ? ChevronDown : ChevronRight} />
              Why was it rejected?
            </button>
            {licDetails && (
              <ul className="meta" style={{ margin: 'var(--s-1) 0 0 var(--s-5)', paddingLeft: 'var(--s-4)' }}>
                {license.rejected.map((l) => (
                  <li key={l.path}>
                    <span className="mono">{l.path}</span> – {l.reason ?? 'rejected'}
                    {l.expires ? ` (expires ${l.expires})` : ''}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {license.status === 'ok' && view.caps && <LicenseCovers caps={view.caps} />}
        {license.status === 'ok' && <LicenseOriginNote />}
        <div className="input-row" style={{ justifyContent: 'flex-start' }}>
          <Button variant={license.status === 'invalid' && license.problems.length === 0 ? 'primary' : 'secondary'} icon={Upload} disabled={!scannerReady} onClick={doImport}>
            Import license…
          </Button>
          <Button variant="ghost" icon={RotateCcw} disabled={!scannerReady || license.status === 'checking'} onClick={() => lab.ensureLicense(true)}>
            Check again
          </Button>
        </div>
        {licMsg && <Banner tone={licMsg.tone}>{licMsg.text}</Banner>}

        <DownloadOptions needsProgram={!scannerReady} />
        {!scannerReady && (
          <div className="section" style={{ padding: 'var(--s-4) 0 0' }}>
            <h3 className="h3">
              License file without a THOR folder
            </h3>
            <LicenseFirst />
          </div>
        )}
        <div className="section" style={{ padding: 'var(--s-4) 0 0' }}>
          <h3 className="h3">
            Customer Portal
          </h3>
          <PortalSetup needsProgram={!scannerReady} />
        </div>
      </Section>

      <Section title="Advanced" hint="For people who know THOR’s command line.">
        <CustomFlagsField value={customFlags} onChange={setCustomFlags} canAsk={scannerReady} again={`${scanner?.binary}|${scanner?.version}`} />
      </Section>

      <Section title="About">
        <dl className="kv">
          <dt>THOR UI</dt>
          <dd className="num">{capabilities.appVersion || '–'}</dd>
          <dt>Runs on</dt>
          <dd>
            Electron {capabilities.electron} · {capabilities.platform}
          </dd>
          {capabilities.logFile && (
            <>
              <dt>Log</dt>
              <dd>
                <BreakablePath className="mono" value={capabilities.logFile} />
              </dd>
            </>
          )}
        </dl>
        <p className="muted">What THOR UI did and the errors it ran into are in its log; each scan keeps THOR’s own output in its folder. For a question to support, copy the diagnostics: versions, folders, what was found, and the end of the log. No license, key or evidence content is in it.</p>
        <div className="input-row">
          <DiagnosticsButton />
          {capabilities.logFile && (
            <Button variant="ghost" size="sm" icon={FolderOpen} onClick={() => void window.lab.reveal('log')}>
              Show the log
            </Button>
          )}
        </div>
      </Section>

      {(dirty || saved || saveError) && (
        <div className="savebar" role="region" aria-label="Save settings">
          {saveError ? (
            <span className="status status--err formactions__msg">
              <Ic as={CircleAlert} />
              {saveError}
            </span>
          ) : dirty ? (
            <span className="formactions__msg">You have unsaved changes.</span>
          ) : (
            <span className="status status--ok formactions__msg" role="status">
              <Ic as={CircleCheck} />
              Settings saved
            </span>
          )}
          {dirty && (
            <>
              <Button onClick={discard}>Discard</Button>
              <Button variant="primary" disabled={invalid} onClick={save}>
                Save changes
              </Button>
            </>
          )}
        </div>
      )}
    </div>
  )
}
