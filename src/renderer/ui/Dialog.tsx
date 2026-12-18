import { useEffect, useRef, type ReactNode } from 'react'

/** Modal confirmation. Focus starts on the safe action; Escape closes; focus returns to the opener. Without a confirm label it only informs. */
export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  cancelLabel,
  onConfirm,
  onClose,
  tone = 'danger',
  confirmDisabled,
  alt,
  className
}: {
  title: string
  children: ReactNode
  confirmLabel?: string
  cancelLabel: string
  onConfirm: () => void
  onClose: () => void
  tone?: 'danger' | 'primary'
  confirmDisabled?: boolean
  /** A third answer between the two (Save / Discard / Keep editing): shown as a destructive one. */
  alt?: { label: string; onClick: () => void }
  /** Another look for the dialog (a wider one for a list). */
  className?: string
}) {
  const safe = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    safe.current?.focus()
    return () => opener?.focus?.()
  }, [])
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      onClose()
    }
    if (e.key === 'Tab') {
      // Keep focus inside the dialog.
      const f = e.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])')
      const first = f[0]
      const last = f[f.length - 1]
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }
  }
  return (
    <>
      <div className="scrim scrim--dialog" onClick={onClose} />
      <div className={className ? `dialog ${className}` : 'dialog'} role="alertdialog" aria-modal="true" aria-labelledby="dlg-title" aria-describedby="dlg-body" onKeyDown={onKey}>
        <h2 className="dialog__title" id="dlg-title">
          {title}
        </h2>
        <div className="muted" id="dlg-body">
          {children}
        </div>
        <div className="dialog__actions">
          <button ref={safe} type="button" className="btn" onClick={onClose}>
            {cancelLabel}
          </button>
          {alt && (
            <button type="button" className="btn btn--danger-outline" onClick={alt.onClick}>
              {alt.label}
            </button>
          )}
          {confirmLabel && (
            <button type="button" className={`btn ${tone === 'danger' ? 'btn--danger-outline' : 'btn--primary'}`} disabled={confirmDisabled} onClick={onConfirm}>
              {confirmLabel}
            </button>
          )}
        </div>
      </div>
    </>
  )
}
