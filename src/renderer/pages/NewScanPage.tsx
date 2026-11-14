import { ArrowLeft, ArrowRight, ChevronDown, ChevronRight, CircleAlert, Eraser, FolderOpen, Plus, Wrench, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { takeFileSizeLimit } from '../../shared/customFlags'
import { draftRows, hasAdvancedValues, isEmptyForm, parseRoot, scanFormToDraft, unquotePath, type ScanForm } from '../../shared/scanForm'
import { notificationSettings } from '../../shared/notifications'
import { formatBytes } from '../../shared/format'
import { useAsync } from '../lib/useAsync'
import { DEEP_FILE_SIZE_LIMIT, SIZE_LIMIT_HELP } from '../../shared/sizelimit'
import type { PathMapping, ScanDraft, TargetOs, ValidationIssue } from '../../shared/types'
import { unavailableReason } from '../../shared/mode'
import { autoThreads, scansTogether } from '../../shared/resources'
import { versionWarning } from '../../shared/version'
import { cleanError } from '../lib/hooks'
import { hrefFor, navigate } from '../lib/router'
import { readScanForm, writeScanForm } from '../lib/scanForm'
import { bannerIssues } from '../lib/scanIssues'
import { useCustomFlags } from '../lib/useCustomFlags'
import { useLab, useLicenseView } from '../lib/store'
import { Banner } from '../ui/Banner'
import { Button, LinkButton } from '../ui/Button'
import { CustomFlagsBanner, CustomFlagsNotice } from '../ui/CustomFlags'
import { Checkbox, Field } from '../ui/Field'
import { Ic } from '../ui/Ic'
import { Unavailable } from '../ui/Unavailable'

const trimSep = (p: string) => p.replace(/[\\/]+$/, '').toLowerCase()
/** Display hint only; the real checks run in the main process. */
const isScanned = (current: string, roots: string[]) => {
  const c = trimSep(current)
  return !!c && roots.some((r) => {
    const t = trimSep(r)
    return !!t && (c === t || c.startsWith(t + '/') || c.startsWith(t + '\\'))
  })
}

/** Explains why this form lacks the lab features, and what the scan does instead. */
function FileScanNotice() {
  const { scanner } = useLab()
  return (
    <div style={{ marginBottom: 'var(--s-4)' }}>
      <Banner tone="info" title="File scan mode" actions={<LinkButton size="sm" href={hrefFor({ name: 'settings' })}>About this license</LinkButton>}>
        {scanner?.lite ? 'THOR Lite does' : 'The license in the THOR folder does'} not include Forensic Lab mode. THOR scans the evidence directories as ordinary folders, with the settings lab mode uses, and the scans
        run one at a time. What that leaves out is shown switched off below, with what it needs.
      </Banner>
    </div>
  )
}

export function NewScanPage() {
  const lab = useLab()
  const { settings, scanner, license, capabilities, runs } = lab
  const view = useLicenseView()
  const hostnameOff = unavailableReason('hostname', scanner)
  const mappingOff = unavailableReason('pathRemap', scanner)
  const auditOff = unavailableReason('auditTrail', scanner)
  const vwarn = scanner?.ok ? versionWarning(scanner.version, scanner.lite ? 'THOR Lite' : 'THOR') : undefined
  const cores = capabilities.cpuCores
  // Without lab mode scans run one at a time: this one waits for those that are running or already waiting.
  const ahead = view.oneAtATime ? runs.filter((r) => ['Queued', 'Starting', 'Running', 'Finalizing', 'Cancelling'].includes(r.state)).length : 0
  // What an automatic thread count would be if THOR started this scan now: its share of the budget among the scans running and waiting.
  const others = runs.filter((r) => ['Queued', 'Starting', 'Running', 'Finalizing', 'Cancelling'].includes(r.state)).length
  const together = scansTogether({ running: others + 1, waiting: 0, maxConcurrent: settings.maxConcurrent, alone: view.oneAtATime })
  const share = autoThreads(settings.threadBudget, cores, together)
  // The form starts as it was left: what was entered last time (see lib/scanForm.ts), or empty.
  const [kept] = useState(readScanForm)
  const [restored, setRestored] = useState(!!kept)
  const [host, setHost] = useState(kept?.host ?? '')
  const [roots, setRoots] = useState<string[]>(kept?.roots ?? [''])
  const [mappings, setMappings] = useState<PathMapping[]>(kept?.mappings ?? [])
  const [targetOs, setTargetOs] = useState<TargetOs>(kept?.targetOs ?? 'auto')
  // Kept values must not hide in a closed section: exclusions, for one, reduce what the scan covers.
  const [advanced, setAdvanced] = useState(!!kept && hasAdvancedValues(kept))
  // Empty means automatic: the scan starts with the CPU budget.
  const [threads, setThreads] = useState(kept?.threads ?? '')
  const [sizeLimit, setSizeLimit] = useState(kept?.sizeLimit ?? '')
  const [excludes, setExcludes] = useState(kept?.excludes ?? '')
  const [audit, setAudit] = useState(kept?.audit ?? settings.auditTrail)
  const [issues, setIssues] = useState<ValidationIssue[]>([])
  const [attempted, setAttempted] = useState(false)
  const [busy, setBusy] = useState(false)
  /** Why the last Start failed before the main process could say what is wrong with the scan (a results folder that cannot be created). */
  const [startError, setStartError] = useState<string>()
  const hostRef = useRef<HTMLInputElement>(null)
  const flagsRef = useRef<HTMLDivElement>(null)
  const refusedRef = useRef<HTMLDivElement>(null)
  // The custom flags of Settings → Advanced come with every scan; when they cannot be used the banner says so (and why) before Start is pressed.
  const flags = useCustomFlags(settings.customFlags ?? '', issues)
  // A file size limit among them is the limit of every scan; the field below, for this scan alone, wins over it.
  const settingsSizeLimit = useMemo(() => (flags.problems.length === 0 ? takeFileSizeLimit(flags.args).limit : undefined), [flags.args, flags.problems])

  useEffect(() => {
    if (scanner?.ok) void lab.ensureLicense()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanner?.ok])

  const threadsOk = threads === '' || (/^\d+$/.test(threads) && Number(threads) >= 1 && Number(threads) <= 256)
  const form = useMemo<ScanForm>(
    () => ({ host, roots, mappings, targetOs, threads, sizeLimit, excludes, audit: audit === settings.auditTrail ? null : audit }),
    [host, roots, mappings, targetOs, threads, sizeLimit, excludes, audit, settings.auditTrail]
  )
  // Without lab mode the mappings are not on the form, so kept ones are not sent (they would be refused where nobody can see them).
  const draft = useMemo<ScanDraft>(() => scanFormToDraft(form, { pathRemap: view.pathRemap, auditDefault: settings.auditTrail }), [form, view.pathRemap, settings.auditTrail])
  // Kept as it changes, so leaving the page, starting a scan or closing the application loses nothing.
  useEffect(() => writeScanForm(form), [form])
  // What Clear form took away, for Undo, until the form is changed again (audit L-68).
  const [cleared, setCleared] = useState<ScanForm>()
  const restoreForm = (f: ScanForm) => {
    setHost(f.host)
    setRoots(f.roots.length ? f.roots : [''])
    setMappings(f.mappings)
    setTargetOs(f.targetOs)
    setThreads(f.threads)
    setSizeLimit(f.sizeLimit)
    setExcludes(f.excludes)
    setAudit(f.audit ?? settings.auditTrail)
    setAdvanced(hasAdvancedValues(f))
    setCleared(undefined)
  }
  // Free space where the results go: a scan that fills the drive stops with damaged records (audit L-31). The same limit as the low disk
  // notification.
  const free = useAsync(() => (settings.resultsDir ? window.lab.freeSpace(settings.resultsDir) : Promise.resolve(undefined)), [settings.resultsDir])
  const lowLimit = notificationSettings(settings.notifications).lowDiskGiB * 1024 ** 3
  const lowSpace = free.data !== undefined && free.data < lowLimit
  // Which row of the form each entry the main process talks about came from (empty rows are not sent).
  const rows = useMemo(() => draftRows(form, { pathRemap: view.pathRemap }), [form, view.pathRemap])

  const clearForm = () => {
    setCleared(form)
    setHost('')
    setRoots([''])
    setMappings([])
    setTargetOs('auto')
    setAdvanced(false)
    setThreads('')
    setSizeLimit('')
    setExcludes('')
    setAudit(settings.auditTrail)
    setIssues([])
    setStartError(undefined)
    setAttempted(false)
    setRestored(false)
    // The button goes away with the content it clears; keep the keyboard where the form starts.
    hostRef.current?.focus()
  }

  useEffect(() => {
    if (cleared && !isEmptyForm(form)) setCleared(undefined)
  }, [cleared, form])

  // After the first attempt, keep messages current while the user fixes things.
  useEffect(() => {
    if (!attempted) return
    let current = true
    const t = window.setTimeout(
      () =>
        window.lab
          .validate(draft)
          .then((found) => current && setIssues(found))
          .catch(() => undefined), // only a hint while typing: Start asks again and says what failed
      250
    )
    return () => {
      current = false
      window.clearTimeout(t)
    }
  }, [attempted, draft])

  const blocked = !scanner?.ok ? 'scanner' : license.status === 'invalid' ? 'license' : null
  /**
   * Message for one row (matched by its entry in what was sent: empty rows are left out of that, audit L-51) or for a single field;
   * group-level messages are shown once, below the group.
   */
  const err = (field: ValidationIssue['field'], index?: number) => {
    const sent = index === undefined ? undefined : field === 'roots' ? rows.roots.indexOf(index) : field === 'mappings' ? rows.mappings.indexOf(index) : index
    if (index !== undefined && sent === -1) return undefined
    return issues.find((i) => i.field === field && i.index === sent)?.message
  }
  const groupErr = (field: ValidationIssue['field']) => issues.filter((i) => i.field === field && i.index === undefined && field !== 'sourceHostname' && field !== 'outputDir')

  const pick = async (title: string) => window.lab.pickFolder(title)

  // The banners are at the top of a long form, and Start is at the bottom.
  const showAtTop = (ref: React.RefObject<HTMLDivElement | null>) => window.requestAnimationFrame(() => ref.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }))

  const start = async () => {
    setAttempted(true)
    setStartError(undefined)
    if (!threadsOk) {
      setAdvanced(true)
      return
    }
    setBusy(true)
    let r: Awaited<ReturnType<typeof window.lab.start>>
    try {
      r = await window.lab.start(draft)
    } catch (e) {
      setStartError(cleanError(e))
      showAtTop(refusedRef)
      return
    } finally {
      setBusy(false)
    }
    if (r.summary) {
      // The next scan is of another system: its host name and evidence are not taken over, everything else is (audit M-13, decision D5).
      // A host name written into the results cannot be corrected afterwards.
      writeScanForm({ ...form, host: '', roots: [''], mappings: [] })
      navigate({ name: 'run', id: r.summary.config.id, tab: 'findings' })
    } else {
      setIssues(r.issues)
      // The exclusions and the file size limit are in the Advanced section, which would otherwise hide what is wrong.
      if (r.issues.some((i) => i.field === 'excludes' || i.field === 'fileSizeLimit')) setAdvanced(true)
      // The keyboard goes to the first field that is marked, wherever it is (audit L-51; it used to be the host name only).
      window.requestAnimationFrame(() => document.querySelector<HTMLElement>('.page--form [aria-invalid="true"]')?.focus())
      if (bannerIssues(r.issues, { mappings: view.pathRemap }).length > 0) showAtTop(refusedRef)
      else if (r.issues.some((i) => i.field === 'customFlags')) showAtTop(flagsRef)
    }
  }

  // Every pattern that would make THOR skip the evidence directory has its own issue; the field shows the first and counts the others.
  const excludeIssues = issues.filter((i) => i.field === 'excludes')
  const excludeError = excludeIssues.length === 0 ? undefined : excludeIssues.length === 1 ? excludeIssues[0].message : `${excludeIssues[0].message} ${excludeIssues.length - 1} more of the patterns have the same problem.`

  // What the main process refused that has no place of its own on the form (the license, thor-util at work), and why Start failed.
  const refused = [...(startError ? [startError] : []), ...bannerIssues(issues, { mappings: view.pathRemap }).map((i) => i.message)]
  const problemCount = issues.length + (threadsOk ? 0 : 1) + (startError ? 1 : 0)
  // The directories themselves, without THOR's :NOWALK suffix, which is not part of a location.
  const rootsForMap = roots.map((r) => parseRoot(r).path).filter(Boolean)

  return (
    <div className="page page--form">
      <a className="backlink" href={hrefFor({ name: 'scans' })}>
        <Ic as={ArrowLeft} size={14} />
        Scans
      </a>
      <div className="page-head">
        <h1 className="h1">New scan</h1>
        {restored && <span className="meta">Filled in with your last entries; the host name and the evidence are cleared after each start</span>}
        {!isEmptyForm(form) && (
          <Button size="sm" variant="ghost" icon={Eraser} onClick={clearForm}>
            Clear form
          </Button>
        )}
        {cleared && (
          <span className="meta" role="status">
            Form cleared.{' '}
            <button type="button" className="linkbtn" onClick={() => restoreForm(cleared)}>
              Undo
            </button>
          </span>
        )}
      </div>

      {lowSpace && (
        <div style={{ marginBottom: 'var(--s-4)' }}>
          <Banner tone="warning" title="Little free space for the results">
            The results folder has {formatBytes(free.data!)} free, less than {formatBytes(lowLimit)}. A scan that fills the drive stops, and its records can be left damaged. Free some space, or choose
            another results folder in Settings.
          </Banner>
        </div>
      )}
      {blocked === 'scanner' && (
        <div style={{ marginBottom: 'var(--s-4)' }}>
          <Banner
            tone="error"
            title="THOR isn’t set up"
            actions={
              <Button size="sm" icon={Wrench} onClick={lab.openSetup}>
                Set up THOR…
              </Button>
            }
          >
            A scan needs the THOR program and a license for this workstation. Set up THOR can download both, or use a THOR folder you already have.
          </Banner>
        </div>
      )}
      {blocked === 'license' && license.problems.length > 0 && (
        <div style={{ marginBottom: 'var(--s-4)' }}>
          <Banner tone="error" title="THOR could not complete its license check" actions={<LinkButton size="sm" href={hrefFor({ name: 'settings' })}>Open Settings</LinkButton>}>
            THOR reported “{license.problems[0]}”{license.problems.length > 1 ? ` and ${license.problems.length - 1} more` : ''}. None of it is about the license; the THOR folder needs a look.
          </Banner>
        </div>
      )}
      {blocked === 'license' && license.problems.length === 0 && (
        <div style={{ marginBottom: 'var(--s-4)' }}>
          <Banner tone="error" title="No usable license for this workstation" actions={<LinkButton size="sm" href={hrefFor({ name: 'settings' })}>Open Settings</LinkButton>}>
            THOR can’t start a scan on {scanner?.workstationHostname} without a valid license. Import one in Settings.
          </Banner>
        </div>
      )}
      {refused.length > 0 && (
        <div ref={refusedRef} style={{ marginBottom: 'var(--s-4)' }}>
          <Banner tone="error" title={startError ? 'The scan could not be started' : 'This scan cannot start yet'} actions={<LinkButton size="sm" href={hrefFor({ name: 'settings' })}>Open Settings</LinkButton>}>
            {refused.map((m, i) => (
              <div key={i}>{m}</div>
            ))}
          </Banner>
        </div>
      )}
      {flags.problems.length > 0 && <CustomFlagsBanner ref={flagsRef} problems={flags.problems} />}
      {vwarn && (
        <div style={{ marginBottom: 'var(--s-4)' }}>
          <Banner tone="warning" title={vwarn.title} actions={<LinkButton size="sm" href={hrefFor({ name: 'settings' })}>Open Settings</LinkButton>}>
            {vwarn.text}
          </Banner>
        </div>
      )}
      {(view.mode === 'filescan' || (view.mode === undefined && view.lite)) && !blocked && <FileScanNotice />}

      <section className="section" aria-labelledby="sec-source">
        <div className="section__head">
          <h2 className="h2" id="sec-source">
            {view.hostname ? 'Source system' : 'Scan name'}
          </h2>
        </div>
        <Field
          label={view.hostname ? 'Source host name or evidence label' : 'Name for this scan'}
          help={
            hostnameOff ? (
              <>
                <span>Shown in this application only, for example WKS001. The results carry the name of this computer ({scanner?.workstationHostname ?? 'this workstation'}).</span>
                <Unavailable>{hostnameOff}</Unavailable>
              </>
            ) : (
              'Written into this scan’s results, for example WKS001. Your workstation’s own name is never used.'
            )
          }
          error={issues.find((i) => i.field === 'sourceHostname')?.message}
        >
          {(p) => <input {...p} ref={hostRef} className="input" value={host} onChange={(e) => setHost(e.target.value)} placeholder="WKS001" autoComplete="off" />}
        </Field>
      </section>

      <section className="section" aria-labelledby="sec-evidence">
        <div className="section__head">
          <h2 className="h2" id="sec-evidence">
            Evidence directories
          </h2>
          <p className="meta">Everything inside these directories is scanned. Mount disk images read-only before selecting them.</p>
        </div>
        {roots.map((r, i) => (
          <Field key={i} label={roots.length > 1 ? `Evidence directory ${i + 1}` : 'Evidence directory'} error={err('roots', i)} invalid={i === 0 && groupErr('roots').length > 0}>
            {(p) => (
              <div className="input-row">
                <input
                  {...p}
                  className="input input--mono"
                  value={r}
                  onChange={(e) => setRoots(roots.map((x, j) => (j === i ? e.target.value : x)))}
                  // Quotes from "Copy as path" are not part of the path.
                  onBlur={() => unquotePath(r) !== r.trim() && setRoots(roots.map((x, j) => (j === i ? unquotePath(x) : x)))}
                  placeholder="/Volumes/image1"
                  spellCheck={false}
                />
                <Button icon={FolderOpen} onClick={async () => {
                  const d = await pick('Evidence directory')
                  if (d) setRoots(roots.map((x, j) => (j === i ? d : x)))
                }}>
                  Choose…
                </Button>
                {roots.length > 1 && <Button variant="ghost" iconOnly icon={X} aria-label={`Remove evidence directory ${i + 1}`} onClick={() => setRoots(roots.filter((_, j) => j !== i))} />}
              </div>
            )}
          </Field>
        ))}
        {groupErr('roots').map((i, k) => (
          <div className="field__error" key={k} role="alert">
            <Ic as={CircleAlert} size={14} />
            {i.message}
          </div>
        ))}
        <div>
          <Button size="sm" icon={Plus} onClick={() => setRoots([...roots, ''])}>
            Add another directory
          </Button>
        </div>
      </section>

      <section className="section" aria-labelledby="sec-map">
        <div className="section__head">
          <h2 className="h2" id="sec-map">
            Original locations <span className="muted" style={{ fontWeight: 400 }}>(optional)</span>
          </h2>
          <p className="meta">Tells THOR where a directory was on the source system, so findings show paths like C:\Windows instead of the mount path. A mapping never adds a directory to the scan.</p>
        </div>
        {mappingOff && (
          <p className="muted">
            <Unavailable>{mappingOff}</Unavailable>
          </p>
        )}
        {view.pathRemap && mappings.length === 0 && <p className="muted">No mapping. Findings show paths as they appear on this workstation.</p>}
        {/* Mappings kept from an earlier scan are not shown, and not sent, while the license cannot use them. */}
        {(view.pathRemap ? mappings : []).map((m, i) => {
          const scanned = isScanned(m.current, rootsForMap)
          const e = err('mappings', i)
          return (
            <div key={i}>
              <div className="pair">
                <Field label="Local evidence directory">
                  {(p) => (
                    <div className="input-row">
                      <input {...p} className="input input--mono" list="map-roots" value={m.current} onChange={(ev) => setMappings(mappings.map((x, j) => (j === i ? { ...x, current: ev.target.value } : x)))} onBlur={() => unquotePath(m.current) !== m.current.trim() && setMappings(mappings.map((x, j) => (j === i ? { ...x, current: unquotePath(x.current) } : x)))} spellCheck={false} />
                      <Button iconOnly icon={FolderOpen} aria-label="Choose local evidence directory" onClick={async () => {
                        const d = await pick('Local evidence directory')
                        if (d) setMappings(mappings.map((x, j) => (j === i ? { ...x, current: d } : x)))
                      }} />
                    </div>
                  )}
                </Field>
                <div className="pair__arrow" aria-hidden="true">
                  <Ic as={ArrowRight} />
                </div>
                <Field label="Original location" error={e}>
                  {(p) => <input {...p} className="input input--mono" value={m.original} placeholder="C:\ or /" onChange={(ev) => setMappings(mappings.map((x, j) => (j === i ? { ...x, original: ev.target.value } : x)))} spellCheck={false} />}
                </Field>
                <Button variant="ghost" iconOnly icon={X} aria-label={`Remove mapping ${i + 1}`} onClick={() => setMappings(mappings.filter((_, j) => j !== i))} />
              </div>
              {m.current.trim() && (
                <div style={{ marginTop: 'var(--s-1)' }}>
                  {scanned ? <span className="badge badge--success">Scanned directory</span> : <span className="badge badge--warning">Reference only – not scanned</span>}
                </div>
              )}
            </div>
          )
        })}
        <datalist id="map-roots">
          {rootsForMap.map((r) => (
            <option key={r} value={r} />
          ))}
        </datalist>
        {view.pathRemap && groupErr('mappings').map((i, k) => (
          <div className="field__error" key={k} role="alert">
            <Ic as={CircleAlert} size={14} />
            {i.message}
          </div>
        ))}
        <div>
          {/* Switched off with its reason, reachable by the keyboard too (audit M-58). */}
          <Button size="sm" icon={Plus} disabled={!view.pathRemap} reason={mappingOff} onClick={() => setMappings([...mappings, { current: rootsForMap.length === 1 ? rootsForMap[0] : '', original: '' }])}>
            Add original location
          </Button>
        </div>
      </section>

      <section className="section" aria-labelledby="sec-results">
        <div className="section__head">
          <h2 className="h2" id="sec-results">
            Results
          </h2>
        </div>
        <Field label="Results folder" help={<>Each scan gets its own subfolder. Change the location in <a href={hrefFor({ name: 'settings' })}>Settings</a>.</>} error={issues.find((i) => i.field === 'outputDir')?.message}>
          {(p) => <input {...p} className="input input--mono" readOnly value={settings.resultsDir} />}
        </Field>
        {audit && view.auditTrail && (
          <p className="notice-line">
            <Ic as={CircleAlert} size={16} className="status--warn" />
            <span>
              The audit trail is on for this scan and needs roughly 400 MB to 8 GB of disk space. {settings.auditTrail ? 'It is on by default; change that in ' : 'Turn it off under Advanced, or change the default in '}
              <a href={hrefFor({ name: 'settings' })}>Settings</a>.
            </span>
          </p>
        )}
      </section>

      <section className="section" aria-labelledby="sec-adv">
        <button className="disclosure" id="sec-adv" aria-expanded={advanced} aria-controls="adv-body" onClick={() => setAdvanced(!advanced)}>
          <Ic as={advanced ? ChevronDown : ChevronRight} />
          Advanced
        </button>
        {advanced && (
          <div id="adv-body" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--s-4)' }}>
            <Field
              label="Source operating system"
              help={
                view.pathRemap
                  ? 'Normally detected from the original locations.'
                  : 'Choose Windows or Linux when the evidence comes from such a system: THOR then applies that system’s path style and excludes. Automatic uses the system of this computer.'
              }
            >
              {(p) => (
                <select {...p} className="select" style={{ maxWidth: 280 }} value={targetOs} onChange={(e) => setTargetOs(e.target.value as TargetOs)}>
                  <option value="auto">Detect automatically</option>
                  <option value="Windows">Windows</option>
                  <option value="Linux">Linux</option>
                </select>
              )}
            </Field>
            <Field
              label="Threads for this scan"
              optional
              help={
                <>
                  Leave empty and the scan gets its share of the CPU budget ({settings.threadBudget} {settings.threadBudget === 1 ? 'thread' : 'threads'}) when THOR starts it: the budget divided by the scans running then{together > 1 ? `, ${share} ${share === 1 ? 'thread' : 'threads'} if it started now` : ', all of it when it runs alone'}. A lower number keeps this scan from using more than that many cores. THOR cannot change it once the scan has started; the budget on the Scans page sets the CPU limit of all running scans.
                  {threadsOk && threads !== '' && Number(threads) > cores && ` This is more than the ${cores} cores of this computer, which only helps on slow storage.`}
                </>
              }
              error={threadsOk ? undefined : 'Enter a whole number from 1 to 256, or leave it empty'}
            >
              {(p) => <input {...p} className="input input--num input--num-wide" inputMode="numeric" value={threads} onChange={(e) => setThreads(e.target.value)} placeholder={`Automatic (${share})`} />}
            </Field>
            <Field label="File size limit" optional help={SIZE_LIMIT_HELP} error={err('fileSizeLimit')}>
              {(p) => <input {...p} className="input input--num" value={sizeLimit} onChange={(e) => setSizeLimit(e.target.value)} placeholder={settingsSizeLimit ? `${settingsSizeLimit} (Settings)` : `${DEEP_FILE_SIZE_LIMIT} (default)`} />}
            </Field>
            <Field
              label="Exclude paths"
              optional
              help="Regular expressions, one per line, matched without regard to case against the whole path of every file and directory as it is on this computer (not the original location), with / or \ as the separator: \\Windows\\ finds /Windows/ too. A pattern that also matches the evidence directory itself excludes everything. Exclusions reduce coverage and are recorded with the scan."
              error={excludeError}
            >
              {(p) => <textarea {...p} className="textarea" rows={3} value={excludes} onChange={(e) => setExcludes(e.target.value)} spellCheck={false} />}
            </Field>
            <Checkbox
              checked={view.auditTrail && audit}
              onChange={setAudit}
              disabled={!view.auditTrail}
              title={auditOff}
              label="Write an audit trail"
              help={auditOff ? <Unavailable>{auditOff}</Unavailable> : 'Records every assessment, including clean files. Needs roughly 400 MB to 8 GB of disk space per scanned system. The default comes from Settings.'}
            />
          </div>
        )}
      </section>

      {flags.args.length > 0 && flags.problems.length === 0 && <CustomFlagsNotice args={flags.args} />}

      {ahead > 0 && (
        <p className="notice-line">
          <Ic as={CircleAlert} size={16} className="status--warn" />
          <span>
            With this license scans run one at a time. {ahead === 1 ? 'A scan is already running or waiting, so this one' : `${ahead} scans are already running or waiting, so this one`} starts when {ahead === 1 ? 'it has' : 'they have'} finished.
          </span>
        </p>
      )}
      <div className="formactions">
        <span className="formactions__msg" role="status">
          {attempted && problemCount > 0 ? `${problemCount} ${problemCount === 1 ? 'problem needs' : 'problems need'} your attention.` : ''}
        </span>
        <LinkButton href={hrefFor({ name: 'scans' })}>Cancel</LinkButton>
        <Button variant="primary" loading={busy} disabled={!!blocked} onClick={start}>
          Start scan
        </Button>
      </div>
    </div>
  )
}
