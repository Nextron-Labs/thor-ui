import { useState } from 'react'
import { formatBytes, plural } from '../../shared/format'
import type { RunSummary } from '../../shared/types'
import { useLab } from '../lib/store'
import { useAsync } from '../lib/useAsync'
import { ConfirmDialog } from './Dialog'

/** "a, b and c" */
const listText = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`)

/**
 * Asks before the results folder of a scan goes to the Trash (the Recycle Bin on Windows), and says what is in it. Deleting the folder for
 * good is offered only when the Trash could not take it, as a second question with its own button.
 */
export function DeleteScanDialog({ run, onClose, onDeleted }: { run: RunSummary; onClose: () => void; onDeleted: (permanently: boolean) => void }) {
  const { capabilities } = useLab()
  const c = run.config
  const bytes = useAsync(() => window.lab.folderBytes(c.id), [c.id])
  const [busy, setBusy] = useState(false)
  const [trashFailed, setTrashFailed] = useState<string>()
  const [error, setError] = useState<string>()
  const trash = capabilities.platform === 'win32' ? 'Recycle Bin' : 'Trash'

  const remove = async () => {
    setBusy(true)
    setError(undefined)
    try {
      const r = await window.lab.remove(c.id, !!trashFailed)
      if (r.ok) return onDeleted(!!trashFailed)
      if (r.trashFailed) setTrashFailed(r.error)
      else setError(r.error)
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }

  const findings = [plural(run.counts.Alert, 'alert'), plural(run.counts.Warning, 'warning'), plural(run.counts.Notice, 'notice')].filter((t) => !t.startsWith('0 '))
  const contents = [...findings, run.reportPath ? 'THOR’s log and report' : 'THOR’s log', 'any relevant marks and filters you set']
  const size = bytes.data !== undefined ? ` (${formatBytes(bytes.data)})` : ''

  return (
    <ConfirmDialog
      title={trashFailed ? `Delete the scan of ${c.sourceHostname} for good?` : `Delete the scan of ${c.sourceHostname}?`}
      confirmLabel={trashFailed ? 'Delete for good' : `Move to ${trash}`}
      cancelLabel="Keep it"
      confirmDisabled={busy}
      onClose={onClose}
      onConfirm={() => void remove()}
    >
      <p className="mono" style={{ marginBottom: 8, overflowWrap: 'anywhere' }}>
        {c.roots[0]?.path} · {c.id}
      </p>
      {trashFailed ? (
        <>
          <p className="status--err" role="alert" style={{ marginBottom: 8 }}>
            {trashFailed}
          </p>
          <p style={{ marginBottom: 8 }}>
            Deleting the folder for good removes {listText(contents)}. <strong>This cannot be undone.</strong>
          </p>
        </>
      ) : (
        <p style={{ marginBottom: 8 }}>
          The results folder{size} goes to the {trash} with everything in it: {listText(contents)}. You can put it back from the {trash} until it is emptied; THOR UI then lists the scan
          again the next time it starts.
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
