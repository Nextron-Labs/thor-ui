import { useState } from 'react'
import { formatBytes, plural } from '../../shared/format'
import type { RunSummary } from '../../shared/types'
import { useAsync } from '../lib/useAsync'
import { ConfirmDialog } from './Dialog'

/** "a, b and c" */
const listText = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`)

/**
 * Asks before the results folder of a scan is deleted, which is for good: it says what is in it and how large it is, and offers Archive,
 * which keeps everything and only takes the scan out of the list.
 */
export function DeleteScanDialog({ run, onClose, onDeleted, onArchive }: { run: RunSummary; onClose: () => void; onDeleted: () => void; onArchive?: () => void }) {
  const c = run.config
  const bytes = useAsync(() => window.lab.folderBytes(c.id), [c.id])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()

  const remove = async () => {
    setBusy(true)
    setError(undefined)
    try {
      const r = await window.lab.remove(c.id)
      if (r.ok) return onDeleted()
      setError(r.error)
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }

  const findings = [plural(run.counts.Alert, 'alert'), plural(run.counts.Warning, 'warning'), plural(run.counts.Notice, 'notice')].filter((t) => !t.startsWith('0 '))
  const contents = [...findings, run.reportPath ? 'THOR’s log and report' : 'THOR’s log', 'any relevant marks and filters you set']
  const size = bytes.data ?? run.diskBytes
  const sizeText = size !== undefined ? ` (${formatBytes(size)})` : ''

  return (
    <ConfirmDialog
      title={`Delete the scan of ${c.sourceHostname} for good?`}
      confirmLabel={busy ? 'Deleting…' : 'Delete permanently'}
      cancelLabel="Keep it"
      confirmDisabled={busy}
      onClose={onClose}
      onConfirm={() => void remove()}
    >
      <p className="mono" style={{ marginBottom: 8, overflowWrap: 'anywhere' }}>
        {c.roots[0]?.path} · {c.id}
      </p>
      <p style={{ marginBottom: 8 }}>
        This deletes its results folder{sizeText} with everything in it: {listText(contents)}. <strong>It cannot be undone.</strong>
      </p>
      {onArchive && !run.archivedAt && (
        <p style={{ marginBottom: 8 }}>
          To take the scan out of the list and keep its results,{' '}
          <button type="button" className="linkbtn" onClick={onArchive} disabled={busy}>
            archive it instead
          </button>
          .
        </p>
      )}
      <p className="mono meta" style={{ overflowWrap: 'anywhere' }}>
        {c.outputDir}
      </p>
      {error && (
        <p className="status--err" role="alert" style={{ marginTop: 8 }}>
          {error}
        </p>
      )}
    </ConfirmDialog>
  )
}
