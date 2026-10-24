import { Download } from 'lucide-react'
import { useState } from 'react'
import { Button } from '../../ui/Button'
import { ConfirmDialog } from '../../ui/Dialog'

export function HandoverButton({ runId }: { runId: string }) {
  const [open, setOpen] = useState(false)
  const [format, setFormat] = useState<'html' | 'json'>('html')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const exportFile = async () => {
    setBusy(true); setError(''); setMessage('')
    try {
      const result = await window.lab.exportHandover(runId, format)
      if (result.ok) setMessage(`Saved: ${result.path}`)
      else if (result.error) setError(result.error)
    } catch (e) { setError((e as Error).message) }
    finally { setBusy(false) }
  }
  return <>
    <Button size="sm" icon={Download} onClick={() => setOpen(true)}>Export handover</Button>
    {open && <ConfirmDialog title="Export analyst handover" confirmLabel={busy ? 'Exporting…' : 'Choose file and export'} cancelLabel="Close" tone="primary" confirmDisabled={busy} onConfirm={() => void exportFile()} onClose={() => { if (!busy) setOpen(false) }}>
      <div className="handover-form">
        <p>Exports all findings marked relevant in this scan, including those outside the current search or list filters. Includes analyst notes, complete reasons and hashes, configuration, versions and scan issues.</p>
        <div className="handover-format">
          <label className="field__label" htmlFor="handover-format">Format</label>
          <select id="handover-format" className="input" value={format} disabled={busy} onChange={e => setFormat(e.target.value as 'html' | 'json')}><option value="html">HTML report</option><option value="json">JSON data</option></select>
        </div>
        <p className="meta">A snapshot of selected findings. Up to 5,000 findings / 64 MB of source records.</p>
        {error && <p role="alert" className="status--err">{error}</p>}
        {message && <p role="status" className="handover-path">{message}</p>}
      </div>
    </ConfirmDialog>}
  </>
}
