import { useRef, type KeyboardEvent, type ReactNode } from 'react'

export interface TabItem<T extends string> {
  key: T
  label: string
  count?: number
  tone?: 'warn' | 'err'
  href?: string
}

const badge = (c?: number, tone?: string) => (c === undefined ? null : <span className={`n ${tone === 'warn' ? 'n--warn' : tone === 'err' ? 'n--err' : ''}`}>{c.toLocaleString()}</span>)

/** Route tabs: real links, the current one is marked aria-current. */
export function TabNav<T extends string>({ label, items, current }: { label: string; items: TabItem<T>[]; current: T }) {
  return (
    <nav aria-label={label}>
      <div className="tabnav">
        {items.map((t) => (
          <a key={t.key} className="tabnav__item" href={t.href} aria-current={t.key === current ? 'page' : undefined}>
            {t.label}
            {badge(t.count, t.tone)}
          </a>
        ))}
      </div>
    </nav>
  )
}

/** In-page tabs with the ARIA tab pattern (roving tabindex, arrow keys). Pair with role="tabpanel" content. */
export function Tabs<T extends string>({ label, items, value, onChange, idPrefix }: { label: string; items: TabItem<T>[]; value: T; onChange: (v: T) => void; idPrefix: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const onKey = (e: KeyboardEvent) => {
    const i = items.findIndex((t) => t.key === value)
    let n = -1
    if (e.key === 'ArrowRight') n = (i + 1) % items.length
    else if (e.key === 'ArrowLeft') n = (i - 1 + items.length) % items.length
    else if (e.key === 'Home') n = 0
    else if (e.key === 'End') n = items.length - 1
    if (n < 0) return
    e.preventDefault()
    onChange(items[n].key)
    requestAnimationFrame(() => ref.current?.querySelectorAll<HTMLElement>('[role=tab]')[n]?.focus())
  }
  return (
    <div className="tabnav" role="tablist" aria-label={label} ref={ref} onKeyDown={onKey}>
      {items.map((t) => (
        <button
          key={t.key}
          type="button"
          role="tab"
          id={`${idPrefix}-tab-${t.key}`}
          aria-controls={`${idPrefix}-panel-${t.key}`}
          aria-selected={t.key === value}
          tabIndex={t.key === value ? 0 : -1}
          className="tabnav__item"
          onClick={() => onChange(t.key)}
        >
          {t.label}
          {badge(t.count, t.tone)}
        </button>
      ))}
    </div>
  )
}

export function TabPanel({ idPrefix, tab, children }: { idPrefix: string; tab: string; children: ReactNode }) {
  return (
    <div role="tabpanel" id={`${idPrefix}-panel-${tab}`} aria-labelledby={`${idPrefix}-tab-${tab}`} tabIndex={0} style={{ display: 'contents' }}>
      {children}
    </div>
  )
}
