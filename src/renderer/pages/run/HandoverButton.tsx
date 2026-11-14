import { Download, FolderOpen } from 'lucide-react'
import { useEffect, useState } from 'react'
import { plural } from '../../../shared/format'
import type { TriageState } from '../../../shared/types'
import { Banner } from '../../ui/Banner'
import { Button } from '../../ui/Button'
import { ConfirmDialog } from '../../ui/Dialog'
import { Checkbox } from '../../ui/Field'

/** What the handover will hold, in words, and what is to be known about the decisions in it (they are stated in the report too). */
function caveatsOf(s: TriageState | undefined): string[] {
  if (!s) return []
  const out: string[] = []
  if (s.saveError) out.push('Your relevant marks are not saved with the scan. The handover holds them as you see them now, and says that they were not saved.')
  if (s.problem) out.push(`Decisions saved earlier could not be used: ${s.problem} The handover holds the marks made since.`)
  if (s.notesProblem) out.push(s.notesLocked ? 'Analyst notes could not be read. The handover has no notes from that file.' : s.notesProblem)
  return out
}

export function HandoverButton({ runId }: { runId: string }) {
  const [open, setOpen] = useState(false)
  const [format, setFormat] = useState<'html' | 'json'>('html')
  const [includeNoted, setIncludeNoted] = useState(false)
  const [savedPath, setSavedPath] = useState<string>()
  const [state, setState] = useState<TriageState | undefined>()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    if (!open) return
    let gone = false
    window.lab.triage(runId).then((s) => !gone && setState(s), () => undefined)
    return () => {
      gone = true
    }
  }, [open, runId])
  const relevant = state?.relevant ?? 0
  const notedOnly = state?.notedOnly ?? 0
  const count = relevant + (includeNoted ? notedOnly : 0)
  const caveats = caveatsOf(state)
  const exportFile = async () => {
    setBusy(true)
    setError('')
    setMessage('')
    setSavedPath(undefined)
    try {
      const result = await window.lab.exportHandover(runId, format, { includeNoted })
      if (result.ok) {
        setMessage(`Saved: ${result.path}`)
        setSavedPath(result.path)
      }
      else if (result.error) setError(result.error)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Button size="sm" icon={Download} onClick={() => setOpen(true)}>
        Export handover
      </Button>
      {open && (
        <ConfirmDialog
          title="Export analyst handover"
          confirmLabel={busy ? 'Exporting…' : 'Choose file and export'}
          cancelLabel="Close"
          tone="primary"
          confirmDisabled={busy || !state || count === 0}
          onConfirm={() => void exportFile()}
          onClose={() => {
            if (!busy) setOpen(false)
          }}
        >
          <div className="handover-form">
            <p>
              {!state
                ? 'Exports the findings marked relevant in this scan.'
                : count === 0
                  ? 'No finding is marked relevant yet. Mark the findings you want to hand over (the star, or M in the list), then export them.'
                  : `Exports ${plural(count, 'finding')}: ${includeNoted && notedOnly > 0 ? `the ${plural(relevant, 'finding')} marked relevant and the ${plural(notedOnly, 'finding')} with a note` : 'every finding marked relevant'}, including those outside the current search or list filters.`}{' '}
              Includes analyst notes, complete reasons and hashes, configuration, versions and scan issues.
            </p>
            {notedOnly > 0 && (
              <Checkbox
                checked={includeNoted}
                onChange={setIncludeNoted}
                disabled={busy}
                label={`Also export the ${plural(notedOnly, 'finding')} that ${notedOnly === 1 ? 'has' : 'have'} an analyst note but ${notedOnly === 1 ? 'is' : 'are'} not marked relevant`}
              />
            )}
            <div className="handover-format">
              <label className="field__label" htmlFor="handover-format">
                Format
              </label>
              <select id="handover-format" className="input" value={format} disabled={busy} onChange={(e) => setFormat(e.target.value as 'html' | 'json')}>
                <option value="html">HTML report</option>
                <option value="json">JSON data</option>
              </select>
            </div>
            {caveats.length > 0 && (
              <Banner tone="warning" title="The handover says this about the decisions in it">
                <ul style={{ margin: 0, paddingLeft: 18 }}>
                  {caveats.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                </ul>
              </Banner>
            )}
            <p className="meta">A snapshot of selected findings. Up to 5,000 findings / 64 MB of source records.</p>
            {error && (
              <p role="alert" className="status--err">
                {error}
              </p>
            )}
            {message && (
              <p role="status" className="handover-path">
                {message}
              </p>
            )}
            {/* And then to the file (audit L-71). */}
            {savedPath && (
              <Button size="sm" variant="ghost" icon={FolderOpen} onClick={() => void window.lab.revealHandover(savedPath)}>
                Show in folder
              </Button>
            )}
          </div>
        </ConfirmDialog>
      )}
    </>
  )
}
