import { Braces } from 'lucide-react'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type { ScopeValue } from '../../../shared/workflow/scope'
import { Button } from '../../ui/Button'

/**
 * The values a field can use, as a menu. Choosing one inserts its reference where the cursor is, so nobody has to type {{ steps.mount.dir }}
 * (and get it wrong). Values are grouped by where they come from.
 */
export function InsertValueMenu({ values, onPick, label = 'Insert value', disabledReason }: { values: ScopeValue[]; onPick: (v: ScopeValue) => void; label?: string; disabledReason?: string }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const menuId = useId()
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])
  const groups = new Map<string, ScopeValue[]>()
  for (const v of values) groups.set(v.from, [...(groups.get(v.from) ?? []), v])
  return (
    <div className="wf-insert" ref={box}>
      <Button size="sm" icon={Braces} aria-haspopup="menu" aria-expanded={open} aria-controls={menuId} title={disabledReason ?? 'Insert a workflow value'} disabled={!!disabledReason || values.length === 0} onClick={() => setOpen((o) => !o)}>
        {label}
      </Button>
      {open && (
        <div
          className="wf-menu"
          id={menuId}
          role="menu"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation()
              setOpen(false)
            }
          }}
        >
          {[...groups].map(([from, list]) => (
            <div key={from} role="group" aria-label={from}>
              <div className="wf-menu__group">{from}</div>
              {list.map((v) => (
                <button
                  key={v.path}
                  type="button"
                  role="menuitem"
                  className="wf-menu__item"
                  onClick={() => {
                    onPick(v)
                    setOpen(false)
                  }}
                >
                  <span>{v.label}</span>
                  <span className="mono faint">{v.path}</span>
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/** A text field that takes workflow values: typed as {{ … }} or inserted from the menu. */
export function ValueField({
  id,
  value,
  onChange,
  values,
  placeholder,
  invalid,
  describedBy,
  multiline,
  extra
}: {
  id?: string
  value: string
  onChange: (v: string) => void
  values: ScopeValue[]
  placeholder?: string
  invalid?: boolean
  describedBy?: string
  multiline?: boolean
  extra?: ReactNode
}) {
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null)
  const insert = (v: ScopeValue) => {
    const el = ref.current
    const text = `{{ ${v.path} }}`
    const start = el?.selectionStart ?? value.length
    const end = el?.selectionEnd ?? value.length
    onChange(value.slice(0, start) + text + value.slice(end))
    requestAnimationFrame(() => {
      el?.focus()
      el?.setSelectionRange(start + text.length, start + text.length)
    })
  }
  const common = { id, ref, value, placeholder, 'aria-invalid': invalid || undefined, 'aria-describedby': describedBy, onChange: (e: { target: { value: string } }) => onChange(e.target.value) }
  return (
    <div className={multiline ? 'wf-value' : 'wf-value wf-value--inline'}>
      {multiline ? <textarea {...common} className="textarea" rows={3} /> : <input {...common} className="input input--mono" spellCheck={false} />}
      <div className="wf-value__tools">
        <InsertValueMenu values={values} onPick={insert} />
        {extra}
      </div>
    </div>
  )
}
