import { Braces } from 'lucide-react'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type { ScopeValue } from '../../../shared/workflow/scope'
import { Button } from '../../ui/Button'
import { closeWhenFocusLeaves, menuKeyDown } from '../../ui/menuKeys'

/**
 * The values a field can use, as a menu. Choosing one inserts its reference where the cursor is, so nobody has to type {{ steps.mount.dir }}
 * (and get it wrong). Values are grouped by where they come from.
 */
export function InsertValueMenu({ values, onPick, label = 'Insert value', disabledReason }: { values: ScopeValue[]; onPick: (v: ScopeValue) => void; label?: string; disabledReason?: string }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const listId = useId()
  useEffect(() => {
    if (!open) return
    // Near the bottom of the panel the menu would run out of sight: scroll it into view as a whole.
    box.current?.querySelector('.wf-menu')?.scrollIntoView({ block: 'nearest' })
    box.current?.querySelector<HTMLButtonElement>('.wf-menu button')?.focus({ preventScroll: true })
    const close = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])
  const groups = new Map<string, ScopeValue[]>()
  for (const v of values) groups.set(v.from, [...(groups.get(v.from) ?? []), v])
  const reason = disabledReason ?? (values.length === 0 ? 'No values yet: add a parameter, or a step before this one that produces values.' : undefined)
  return (
    <div
      className="wf-insert"
      ref={box}
      onKeyDown={(e) => menuKeyDown(e, open, box, trigger, () => setOpen(false))}
      onBlur={(e) => closeWhenFocusLeaves(e, open, box, () => setOpen(false))}
    >
      <Button ref={trigger} size="sm" icon={Braces} aria-expanded={open} aria-controls={open ? listId : undefined} title={reason ? undefined : 'Insert a workflow value'} reason={reason} disabled={!!reason} onClick={() => setOpen((o) => !o)}>
        {label}
      </Button>
      {open && (
        <div className="wf-menu" id={listId} role="group" aria-label="Workflow values">
          {[...groups].map(([from, list]) => (
            <div key={from} role="group" aria-label={from}>
              <div className="wf-menu__group">{from}</div>
              {list.map((v) => (
                <button
                  key={v.path}
                  type="button"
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
  extra,
  label
}: {
  id?: string
  /** Accessible name when the field has no visible label of its own. */
  label?: string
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
  const common = { id, ref, value, placeholder, 'aria-label': label, 'aria-invalid': invalid || undefined, 'aria-describedby': describedBy, onChange: (e: { target: { value: string } }) => onChange(e.target.value) }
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
