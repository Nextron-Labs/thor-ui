import { CircleAlert } from 'lucide-react'
import { useId, type ReactNode } from 'react'
import { Ic } from './Ic'

interface ControlProps {
  id: string
  'aria-describedby'?: string
  'aria-invalid'?: boolean
}

/** Persistent label, optional help text and an inline error tied to the control for assistive technology. */
export function Field({ label, optional, help, error, invalid, children }: { label: ReactNode; optional?: boolean; help?: ReactNode; error?: string; /** Marks the control invalid when the message is shown elsewhere (for example once for a group of fields). */ invalid?: boolean; children: (p: ControlProps) => ReactNode }) {
  const uid = useId()
  const helpId = help ? `${uid}-help` : undefined
  const errId = error ? `${uid}-err` : undefined
  const describedBy = [helpId, errId].filter(Boolean).join(' ') || undefined
  return (
    <div className="field">
      <label className="field__label" htmlFor={uid}>
        {label}
        {optional && <span className="opt">(optional)</span>}
      </label>
      {children({ id: uid, 'aria-describedby': describedBy, 'aria-invalid': error || invalid ? true : undefined })}
      {help && (
        <div className="field__help" id={helpId}>
          {help}
        </div>
      )}
      {error && (
        <div className="field__error" id={errId} role="alert">
          <Ic as={CircleAlert} size={14} />
          <span>{error}</span>
        </div>
      )}
    </div>
  )
}

export function Checkbox({ checked, onChange, label, help }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; help?: ReactNode }) {
  const uid = useId()
  return (
    <div>
      <label className="check" htmlFor={uid}>
        <input id={uid} type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} aria-describedby={help ? `${uid}-h` : undefined} />
        <span>{label}</span>
      </label>
      {help && (
        <div className="field__help" id={`${uid}-h`} style={{ marginLeft: 26 }}>
          {help}
        </div>
      )}
    </div>
  )
}
