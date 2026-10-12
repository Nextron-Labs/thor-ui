import { formatCount } from '../../shared/format'

export interface ChipOption<T extends string> {
  value: T
  label: string
  count?: number
}

/** Compact exclusive filter (a toggle group). The selected option is announced via aria-pressed. */
export function FilterChips<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: ChipOption<T>[]; onChange: (v: T) => void }) {
  return (
    <div className="chips" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" className="chip" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}
          {o.count !== undefined && <span className="n">{formatCount(o.count)}</span>}
        </button>
      ))}
    </div>
  )
}
