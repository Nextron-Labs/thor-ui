import { useEffect, useState, type InputHTMLAttributes } from 'react'
import type { NotificationSettings } from '../../../shared/types'
import { Banner } from '../../ui/Banner'
import { Checkbox, Field } from '../../ui/Field'
import { Button } from '../../ui/Button'

/**
 * A whole number between `min` and `max`, put in range when the field is left (or Enter is pressed), not on every key: clamping while
 * typing turned "2", typed after clearing the field, into "12" (audit L-69).
 */
function WholeNumber({ value, min, max, onChange, ...rest }: { value: number; min: number; max: number; onChange(v: number): void } & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'min' | 'max'>) {
  const [text, setText] = useState(String(value))
  useEffect(() => setText(String(value)), [value])
  const commit = () => {
    const n = Math.max(min, Math.min(max, Math.floor(Number(text)) || min))
    setText(String(n))
    if (n !== value) onChange(n)
  }
  return <input {...rest} type="number" min={min} max={max} value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} />
}

export function NotificationOptions({ value, onChange, supported }: { value: NotificationSettings; onChange(v: NotificationSettings): void; supported: boolean }) {
  const [message, setMessage] = useState('')
  const [testing, setTesting] = useState(false)
  // The last notification the operating system refused, whenever it was (audit L-52): until now only the test said so.
  const [problem, setProblem] = useState<string>()
  useEffect(() => {
    const look = () => void window.lab.notificationStatus().then((s) => setProblem(s.error), () => undefined)
    look()
    const t = window.setInterval(look, 30_000)
    return () => window.clearInterval(t)
  }, [])
  const set = <K extends keyof NotificationSettings>(key: K, v: NotificationSettings[K]) => onChange({ ...value, [key]: v })
  return <div className="notification-options">
    <Checkbox checked={value.enabled} onChange={v => set('enabled', v)} label="Enable desktop notifications" disabled={!supported} />
    {!supported && <p className="status--warn">Desktop notifications are not available on this system.</p>}
    <fieldset disabled={!supported || !value.enabled} className="notification-fields">
      <legend className="sr-only">Notification events</legend>
      <Checkbox checked={value.completed} onChange={v => set('completed', v)} label="Scan completed, including scans with issues" />
      <Checkbox checked={value.failed} onChange={v => set('failed', v)} label="Scan failed" />
      <Checkbox checked={value.sources} onChange={v => set('sources', v)} label="Evidence source unavailable or changed" />
      <Checkbox checked={value.lowDisk} onChange={v => set('lowDisk', v)} label="Results disk space is low" />
      <Checkbox checked={value.workflows} onChange={v => set('workflows', v)} label="Workflow run needs a decision, fails or ends" help="Click one to open the run. The notification names the workflow." />
      <div className="row2">
        <Field label="Low disk threshold (GiB)">{p => <WholeNumber {...p} min={1} max={10000} className="input" value={value.lowDiskGiB} disabled={!value.lowDisk} onChange={v => set('lowDiskGiB', v)} />}</Field>
        <Field label="Finding threshold">{p => <select {...p} className="input" value={value.findingLevel} onChange={e => set('findingLevel', e.target.value as NotificationSettings['findingLevel'])}><option value="off">Off</option><option value="Alert">Alerts</option><option value="Warning">Warnings and alerts</option><option value="Notice">All findings</option></select>}</Field>
        <Field label="Notify when count reaches">{p => <WholeNumber {...p} className="input" min={1} max={1000000} disabled={value.findingLevel === 'off'} value={value.findingCount} onChange={v => set('findingCount', v)} />}</Field>
      </div>
      <Checkbox checked={value.showHostnames} onChange={v => set('showHostnames', v)} label="Include source host names" help="Otherwise notifications show only the scan ID. File paths and finding content are never included." />
    </fieldset>
    {problem && value.enabled && (
      <Banner tone="warning" title="The last notification was not shown">
        {problem}
      </Banner>
    )}
    <p className="meta">Notifications are silent. Click one to open its scan. Your OS may suppress notifications; Windows portable builds may need a registered Start menu shortcut.</p>
    <Button size="sm" disabled={!supported || testing} onClick={async () => {
      setTesting(true)
      try { const r = await window.lab.testNotification(); setProblem(r.ok ? undefined : r.error); setMessage(r.ok ? 'The operating system accepted the test notification.' : r.error ?? 'Test failed.') }
      catch (e) { setMessage((e as Error).message) }
      finally { setTesting(false) }
    }}>{testing ? 'Testing…' : 'Test notification'}</Button>
    {message && <p role="status" className="meta">{message}</p>}
  </div>
}
