import { FolderOpen } from 'lucide-react'
import { useState } from 'react'
import { checkSetDescription, checkSetName, MAX_SET_DESCRIPTION, MAX_SET_NAME } from '../../../shared/filterSet'
import { formatCount, formatShortDateTime, plural } from '../../../shared/format'
import type { FilterImportPreview, Severity } from '../../../shared/types'
import { Banner } from '../../ui/Banner'
import { Button } from '../../ui/Button'
import { ConfirmDialog } from '../../ui/Dialog'
import { Field } from '../../ui/Field'
import { bySeverityText } from './ExclusionFilters'

/** What a check of a name or a description says, or nothing. */
const problemOf = (check: (v: unknown) => unknown, v: string): string | undefined => {
  try {
    check(v)
    return undefined
  } catch (e) {
    return (e as Error).message
  }
}

/**
 * Export: the text filters and deactivated rules of this scan to a file of their own, to import into the scans of other cases. A name and a description are
 * optional; the save dialog chooses where the file goes (never into the evidence or over a file of a scan: the main process checks).
 */
export function ExportFiltersDialog({ runId, count, rules, onClose }: { runId: string; count: number; rules: number; onClose(): void }) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState<string>()
  const nameProblem = problemOf(checkSetName, name)
  const descriptionProblem = problemOf(checkSetDescription, description)
  const run = async () => {
    setBusy(true)
    setError('')
    setSaved(undefined)
    try {
      const r = await window.lab.exportFilters(runId, { name, description })
      if (r.ok && r.path) setSaved(r.path)
      else if (r.error) setError(r.error)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <ConfirmDialog
      title="Export filters"
      tone="primary"
      confirmLabel={busy ? 'Exporting…' : 'Choose file and export'}
      cancelLabel="Close"
      confirmDisabled={busy || count + rules === 0 || !!nameProblem || !!descriptionProblem}
      onConfirm={() => void run()}
      onClose={() => !busy && onClose()}
      className="dialog--filterset"
    >
      <div className="fset-form">
        <p>
          Writes the {[count > 0 ? plural(count, 'text filter') : '', rules > 0 ? plural(rules, 'rule with hidden matches', 'rules with hidden matches') : ''].filter(Boolean).join(' and ')} of this scan to a file, to import into the scans of other
          cases. Relevant marks and analyst notes stay with this scan.
        </p>
        <Field label="Name" optional error={nameProblem} help="Says what the filters are for, for example the image or the client they fit.">
          {(p) => <input {...p} className="input" value={name} maxLength={MAX_SET_NAME + 20} disabled={busy} onChange={(e) => setName(e.target.value)} placeholder="Windows client image noise" />}
        </Field>
        <Field label="Description" optional error={descriptionProblem}>
          {(p) => <textarea {...p} className="textarea" rows={2} value={description} maxLength={MAX_SET_DESCRIPTION + 50} disabled={busy} onChange={(e) => setDescription(e.target.value)} />}
        </Field>
        <p className="meta">A JSON file that people can read, small enough to send by e-mail or keep in a Git repository.</p>
        {error && (
          <p role="alert" className="status--err">
            {error}
          </p>
        )}
        {saved && (
          <>
            <p role="status" className="handover-path">
              Saved: {saved}
            </p>
            <Button size="sm" variant="ghost" icon={FolderOpen} onClick={() => void window.lab.revealHandover(saved)}>
              Show in folder
            </Button>
          </>
        )}
      </div>
    </ConfirmDialog>
  )
}

/** The parts of a filter on one line, as the chips show them: "A + B". */
function FilterText({ text }: { text: string }) {
  return (
    <span className="fset-text">
      {text.split('\n').map((p, i) => (
        <span key={i}>
          {i > 0 && <span className="xchip__and"> + </span>}
          <code>{p}</code>
        </span>
      ))}
    </span>
  )
}

const serious = (s: Record<Severity, number>) => s.Alert + s.Warning > 0

/**
 * What a filter set would do in this scan, before anything is applied: which filters are new and which are set already, and how many
 * findings the new ones would hide, by level. Alerts and Warnings are said first and in a warning: a broad text can hide real malware.
 * Everything from the file is shown as text.
 */
export function ImportPreviewDialog({
  preview,
  running,
  busy,
  error,
  onImport,
  onClose
}: {
  preview: FilterImportPreview
  /** The scan still runs: the counts are of the findings so far. */
  running: boolean
  busy: boolean
  error?: string
  onImport(): void
  onClose(): void
}) {
  const p = preview
  const nf = p.fresh.length
  const nr = p.freshRules.length
  const n = nf + nr
  const tooMany = nf > p.room
  const tooManyRules = nr > p.ruleRoom
  const levels = bySeverityText(p.wouldHideBySeverity)
  const hidesSerious = serious(p.wouldHideBySeverity)
  const none = p.fresh.filter((f) => f.hides === 0).length + p.freshRules.filter((r) => r.hides === 0).length
  const what = [nf > 0 ? plural(nf, 'filter') : '', nr > 0 ? plural(nr, 'rule') : ''].filter(Boolean).join(' and ')
  const inFile = [p.total > 0 ? plural(p.total, 'filter') : '', p.totalRules > 0 ? plural(p.totalRules, 'rule with hidden matches', 'rules with hidden matches') : ''].filter(Boolean).join(' and ')
  const existing = p.existing.length + p.existingRules.length
  return (
    <ConfirmDialog
      title={n === 0 ? 'Nothing to import' : 'Import filters'}
      tone="primary"
      confirmLabel={n === 0 ? undefined : busy ? 'Importing…' : `Import ${what}`}
      cancelLabel={n === 0 ? 'Close' : 'Cancel'}
      confirmDisabled={busy || tooMany || tooManyRules}
      onConfirm={onImport}
      onClose={() => !busy && onClose()}
      className="dialog--filterset"
    >
      <div className="fset-form">
        <div className="fset-source">
          <div className="fset-file">{p.name ?? p.file}</div>
          {p.description && <p className="fset-desc">{p.description}</p>}
          <p className="meta">
            {p.name ? `${p.file} · ` : ''}
            {p.exportedAt ? `exported ${formatShortDateTime(p.exportedAt)}` : 'no export time'}
            {p.appVersion ? ` by THOR UI ${p.appVersion}` : ''}
          </p>
        </div>
        <p className="fset-summary" role="status">
          {n === 0
            ? `All ${inFile} of this file ${p.total + p.totalRules === 1 ? 'is' : 'are'} set in this scan already. Nothing is added.`
            : `${inFile} in the file: ${n} new${existing > 0 ? `, ${existing} set in this scan already (skipped)` : ''}.`}
          {p.repeated > 0 ? ` ${formatCount(p.repeated)} ${p.repeated === 1 ? 'entry is' : 'entries are'} in the file more than once and ${p.repeated === 1 ? 'is' : 'are'} read once.` : ''}
        </p>
        {n > 0 && (
          <p className="fset-effect">
            {p.wouldHide > 0 ? (
              <>
                The new {nf > 0 && nr > 0 ? 'filters and rules' : nf > 0 ? (nf === 1 ? 'filter' : 'filters') : nr === 1 ? 'rule' : 'rules'} would hide <strong>{plural(p.wouldHide, 'finding')}</strong>
                {running ? ' so far' : ''}: {levels}.{running ? (nr > 0 ? ' Findings that arrive are hidden by them too.' : ' Findings that arrive and contain their text are hidden too.') : ''}
              </>
            ) : running ? (
              `The new ${nr > 0 ? 'filters and rules' : 'filters'} hide no finding of this scan so far. Findings that arrive are hidden by them.`
            ) : (
              `The new ${nr > 0 ? 'filters and rules' : 'filters'} hide no finding of this scan.`
            )}
            {p.kept > 0
              ? nr > 0
                ? ` ${plural(p.kept, 'relevant finding')} ${p.kept === 1 ? 'stays' : 'stay'} in the list.`
                : ` ${plural(p.kept, 'relevant finding')} contain${p.kept === 1 ? 's' : ''} their text and stay${p.kept === 1 ? 's' : ''} in the list.`
              : ''}
          </p>
        )}
        {n > 0 && hidesSerious && (
          <Banner tone="warning" title={`${bySeverityText({ ...p.wouldHideBySeverity, Notice: 0 })} would be hidden`}>
            A broad text can hide real malware. Look at the filters marked below, and after the import use the eye of a filter to see what it hides.
          </Banner>
        )}
        {nf > 0 && (
          <div className="fset-list">
            <div className="fset-list__head">New filters</div>
            <ul aria-label="New filters">
              {p.fresh.map((f, i) => (
                <li key={i} data-serious={serious(f.bySeverity) || undefined}>
                  <FilterText text={f.text} />
                  <span className="xchip__n">{f.hides > 0 ? bySeverityText(f.bySeverity) : 'no findings'}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {nr > 0 && (
          <div className="fset-list">
            <div className="fset-list__head">Rules whose matches it hides</div>
            <ul aria-label="Rules whose matches it hides">
              {p.freshRules.map((r, i) => (
                <li key={i} data-serious={serious(r.bySeverity) || undefined}>
                  <span className="fset-text" title={r.kind}>
                    <code>{r.name}</code>
                    <span className="xchip__kind">{r.kind}</span>
                  </span>
                  <span className="xchip__n">{r.hides > 0 ? bySeverityText(r.bySeverity) : r.findings > 0 ? `none of ${formatCount(r.findings)}: other rules matched them too` : 'no findings'}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {n > 0 && none > 0 && (
          <p className="meta">
            {plural(none, 'new filter or rule', 'new filters and rules')} hide{none === 1 ? 's' : ''} nothing in this scan{running ? ' so far' : ''}. {none === 1 ? 'It is' : 'They are'} added all the same, so that the set stays whole when
            you export it again.
          </p>
        )}
        {nr > 0 && <p className="meta">Hiding the matches of a rule hides a finding only when the matches of every rule that matched it are hidden: a finding that another rule matched too stays in the list.</p>}
        {existing > 0 && (
          <details className="fset-existing">
            <summary>{formatCount(existing)} set already</summary>
            <ul>
              {p.existing.map((t, i) => (
                <li key={`f${i}`}>
                  <FilterText text={t} />
                </li>
              ))}
              {p.existingRules.map((r, i) => (
                <li key={`r${i}`}>
                  <span className="fset-text" title={r.kind}>
                    <code>{r.name}</code>
                    <span className="xchip__kind">{r.kind}</span>
                  </span>
                </li>
              ))}
            </ul>
          </details>
        )}
        {n > 0 && <p className="meta">They are added to the filters and hidden rule matches this scan has, and saved with it. One Undo takes the whole import back.</p>}
        {tooMany && (
          <p role="alert" className="status--err">
            This scan can take {plural(p.room, 'more filter')}, and the file has {nf} new ones. Remove some filters first.
          </p>
        )}
        {tooManyRules && (
          <p role="alert" className="status--err">
            This scan can hide the matches of {plural(p.ruleRoom, 'more rule')}, and the file has {nr} new ones. Show the matches of some rules first.
          </p>
        )}
        {error && (
          <p role="alert" className="status--err">
            {error}
          </p>
        )}
      </div>
    </ConfirmDialog>
  )
}

/** A file that was not imported: what it is called, and why. Nothing was changed. */
export function ImportRefusedDialog({ file, error, onClose }: { file?: string; error: string; onClose(): void }) {
  return (
    <ConfirmDialog title="The filters were not imported" cancelLabel="Close" onConfirm={onClose} onClose={onClose} className="dialog--filterset">
      <div className="fset-form">
        {file && <div className="fset-file">{file}</div>}
        <p role="alert">{error}</p>
        <p className="meta">Nothing was changed. A filter set is a .thor-filters.json file that THOR UI exported (Hidden, then Export).</p>
      </div>
    </ConfirmDialog>
  )
}
