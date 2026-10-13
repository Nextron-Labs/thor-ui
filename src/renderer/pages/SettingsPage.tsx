import { CircleAlert, CircleCheck, ChevronDown, ChevronRight, FolderOpen, KeyRound, LoaderCircle, RotateCcw, Upload } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { LicenseCapabilities, Settings } from '../../shared/types'
import { cleanError } from '../lib/hooks'
import { useLab, useLicenseView } from '../lib/store'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { Checkbox, Field } from '../ui/Field'
import { Ic } from '../ui/Ic'
import { cpuCeiling } from '../../shared/resources'
import { versionWarning } from '../../shared/version'
import { formatBytes } from '../../shared/format'
import { useAsync } from '../lib/useAsync'

/** Worst case the THOR manual gives for one scanned system. */
const AUDIT_MAX_BYTES = 8 * 1024 ** 3

const isPositiveInt = (v: string) => /^\d+$/.test(v) && Number(v) >= 1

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
          <>
            Not included
            {reason ? <span className="meta"> – {reason}</span> : null}
          </>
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

export function SettingsPage() {
  const lab = useLab()
  const { settings, scanner, license, capabilities } = lab
  const view = useLicenseView()
  const [thorDir, setThorDir] = useState(settings.thorDir)
  const [resultsDir, setResultsDir] = useState(settings.resultsDir)
  const [maxConcurrent, setMaxConcurrent] = useState(String(settings.maxConcurrent))
  const [threadBudget, setThreadBudget] = useState(String(settings.threadBudget))
  const [auditTrail, setAuditTrail] = useState(settings.auditTrail)
  const [saved, setSaved] = useState(false)
  const [saveError, setSaveError] = useState<string>()
  const [details, setDetails] = useState(false)
  const [licDetails, setLicDetails] = useState(false)
  const [licMsg, setLicMsg] = useState<{ tone: 'success' | 'error' | 'warning'; text: string }>()

  // Portal retrieval (only when the capability is enabled)
  const [apiKey, setApiKey] = useState('')
  const [issueNew, setIssueNew] = useState(false)
  const [contracts, setContracts] = useState('')
  const [portalMsgs, setPortalMsgs] = useState<string[]>()
  const [portalAdv, setPortalAdv] = useState(false)

  useEffect(() => {
    if (scanner?.ok) void lab.ensureLicense()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanner?.ok])

  const cores = capabilities.cpuCores
  const draftErrors = {
    maxConcurrent: isPositiveInt(maxConcurrent) ? undefined : 'Enter a whole number of 1 or more',
    threadBudget: isPositiveInt(threadBudget) && Number(threadBudget) <= cores ? undefined : `Enter a whole number from 1 to ${cores}`
  }
  const dirty =
    thorDir !== settings.thorDir ||
    resultsDir !== settings.resultsDir ||
    maxConcurrent !== String(settings.maxConcurrent) ||
    threadBudget !== String(settings.threadBudget) ||
    auditTrail !== settings.auditTrail
  const free = useAsync(() => window.lab.freeSpace(resultsDir), [resultsDir])
  // Without lab mode scans run one at a time, whatever the setting says.
  const together = view.oneAtATime ? 1 : Math.max(1, Number(maxConcurrent) || 1)
  const lowSpace = free.data !== undefined && free.data < AUDIT_MAX_BYTES * together
  const invalid = !!draftErrors.maxConcurrent || !!draftErrors.threadBudget || !thorDir || !resultsDir

  const pick = async (title: string, set: (v: string) => void) => {
    const p = await window.lab.pickFolder(title)
    if (p) set(p)
  }
  const save = async () => {
    setSaveError(undefined)
    try {
      const s: Settings = { thorDir, resultsDir, maxConcurrent: Number(maxConcurrent), threadBudget: Number(threadBudget), auditTrail }
      await lab.saveSettings(s)
      setSaved(true)
      window.setTimeout(() => setSaved(false), 4000)
    } catch (e) {
      setSaveError(cleanError(e))
    }
  }
  const discard = () => {
    setThorDir(settings.thorDir)
    setResultsDir(settings.resultsDir)
    setMaxConcurrent(String(settings.maxConcurrent))
    setThreadBudget(String(settings.threadBudget))
    setAuditTrail(settings.auditTrail)
  }
  const doImport = async () => {
    setLicMsg(undefined)
    const r = await lab.importLicense()
    if (r.error) setLicMsg({ tone: 'error', text: r.error })
    else if (r.ok) setLicMsg({ tone: 'success', text: 'License imported.' })
  }
  const doPortal = async () => {
    setPortalMsgs(undefined)
    const r = await lab.portalLicense(apiKey, !issueNew, contracts.trim() || undefined)
    setApiKey('')
    setPortalMsgs(r.ok ? ['License retrieved.'] : r.messages.length ? r.messages : ['No license was returned for this workstation.'])
  }

  const scannerReady = !!scanner?.ok
  const vwarn = scannerReady ? versionWarning(scanner?.version, scanner?.lite ? 'THOR Lite' : 'THOR') : undefined
  return (
    <div className="page page--form">
      <h1 className="h1" style={{ marginBottom: 'var(--s-6)' }}>
        Settings
      </h1>

      <Section title="Scanner">
        <Field label="THOR folder" help="The folder that contains the THOR program, its signatures and your license.">
          {(p) => (
            <div className="input-row">
              <input {...p} className="input input--mono" readOnly value={thorDir} placeholder="No folder selected" />
              <Button icon={FolderOpen} onClick={() => pick('Choose the THOR folder', setThorDir)}>
                Choose…
              </Button>
            </div>
          )}
        </Field>
        {thorDir !== settings.thorDir ? (
          <div className="meta">Save your changes to check this folder.</div>
        ) : scannerReady ? (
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
          <span className="status status--err">
            <Ic as={CircleAlert} />
            {scanner?.error ?? 'THOR is not ready.'}
          </span>
        ) : null}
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
        {!view.auditTrail ? (
          <Banner tone="info" title="Not part of this license">
            {scanner?.lite ? 'THOR Lite' : 'The license in the THOR folder'} does not write an audit trail, so there is nothing to switch on. Scans still produce the JSON log, the HTML report and the CSV of file hashes.
          </Banner>
        ) : (
        <>
        <Checkbox
          checked={auditTrail}
          onChange={setAuditTrail}
          label={<strong>Write an audit trail for every scan</strong>}
          help="Records every assessment THOR makes, including files and objects without any finding, and how they relate to each other, for example which archive a file was unpacked from. A scan can still be started with or without it from the New scan page."
        />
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
        </>
        )}
      </Section>

      <Section title="Performance" hint="The CPU budget also applies to scans that are already running. It can be changed from the Scans page while scans run.">
        <div className="row2">
          <Field
            label="CPU budget (threads)"
            help={`Threads all scans may use together. A new scan starts with this many threads, and running scans share the budget: while scans run, THOR is held to ${isPositiveInt(threadBudget) && Number(threadBudget) <= cores ? cpuCeiling(Number(threadBudget), cores) : 100}% of this computer's CPU. This computer has ${cores} ${cores === 1 ? 'core' : 'cores'}.`}
            error={draftErrors.threadBudget}
          >
            {(p) => <input {...p} className="input input--num" inputMode="numeric" value={threadBudget} onChange={(e) => setThreadBudget(e.target.value)} />}
          </Field>
          {view.oneAtATime ? (
            <Field label="Maximum concurrent scans" help="Without a Forensic Lab license THOR runs one scan at a time. Further scans wait in the queue.">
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
              No usable license for this workstation
            </span>
          )}
          {license.status === 'unavailable' && <span className="muted">Choose a working THOR folder to check the license.</span>}
          {license.status === 'unknown' && !scannerReady && <span className="muted">Choose a THOR folder first.</span>}
        </div>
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
        <div className="input-row" style={{ justifyContent: 'flex-start' }}>
          <Button variant={license.status === 'invalid' ? 'primary' : 'secondary'} icon={Upload} disabled={!scannerReady} onClick={doImport}>
            Import license…
          </Button>
          <Button variant="ghost" icon={RotateCcw} disabled={!scannerReady || license.status === 'checking'} onClick={() => lab.ensureLicense(true)}>
            Check again
          </Button>
        </div>
        {licMsg && <Banner tone={licMsg.tone}>{licMsg.text}</Banner>}

        {capabilities.portalRetrieval ? (
          <div className="section" style={{ padding: 'var(--s-4) 0 0' }}>
            <h3 className="h2" style={{ fontSize: 14 }}>
              Customer Portal
            </h3>
            <Field label="API key" help={apiKey ? 'Used for this request only; it is not saved. Downloading an existing license does not use contract capacity.' : undefined}>
              {(p) => <input {...p} className="input" type="password" autoComplete="off" spellCheck={false} value={apiKey} onChange={(e) => setApiKey(e.target.value)} />}
            </Field>
            <Checkbox checked={issueNew} onChange={setIssueNew} label="Issue a new license if none exists" help="Issuing uses one license from your contract." />
            <div>
              <button className="disclosure" aria-expanded={portalAdv} onClick={() => setPortalAdv(!portalAdv)}>
                <Ic as={portalAdv ? ChevronDown : ChevronRight} />
                Advanced
              </button>
              {portalAdv && (
                <div style={{ marginTop: 'var(--s-2)' }}>
                  <Field label="Contract IDs" optional help="Comma-separated. Leave empty to let the portal choose.">
                    {(p) => <input {...p} className="input" value={contracts} onChange={(e) => setContracts(e.target.value)} />}
                  </Field>
                </div>
              )}
            </div>
            <div>
              <Button icon={KeyRound} disabled={!apiKey || !scannerReady || license.status === 'checking'} loading={license.status === 'checking'} onClick={doPortal}>
                {issueNew ? 'Get license' : 'Download license'}
              </Button>
            </div>
            {portalMsgs && <Banner tone={license.status === 'ok' ? 'success' : 'error'}>{portalMsgs.join(' ')}</Banner>}
          </div>
        ) : (
          <p className="meta">Retrieving a license from the Customer Portal isn’t available in this version. Import a license file for this workstation instead.</p>
        )}
      </Section>

      <Section title="About">
        <dl className="kv">
          <dt>THOR Forensic Lab</dt>
          <dd className="num">{capabilities.appVersion || '–'}</dd>
          <dt>Runs on</dt>
          <dd>
            Electron {capabilities.electron} · {capabilities.platform}
          </dd>
        </dl>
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
