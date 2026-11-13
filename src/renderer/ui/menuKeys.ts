import type { FocusEvent, KeyboardEvent, RefObject } from 'react'

/**
 * The keys of a small menu of buttons that a button opens (Add step, Insert value): the arrows, Home and End move between its items,
 * Escape closes it and gives the focus back to the button that opened it. Tab moves on as everywhere, and the menu closes when the focus
 * leaves it (see closeWhenFocusLeaves). Items are the menu's buttons that are not switched off.
 */
export function menuKeyDown(e: KeyboardEvent, open: boolean, box: RefObject<HTMLElement | null>, trigger: RefObject<HTMLElement | null>, close: () => void) {
  if (!open) return
  if (e.key === 'Escape') {
    e.stopPropagation()
    close()
    trigger.current?.focus()
    return
  }
  const items = [...(box.current?.querySelectorAll<HTMLElement>('.wf-menu button:not(:disabled)') ?? [])]
  if (items.length === 0) return
  const at = items.indexOf(document.activeElement as HTMLElement)
  const go = (i: number) => {
    e.preventDefault()
    items[(i + items.length) % items.length].focus()
  }
  if (e.key === 'ArrowDown') go(at + 1)
  else if (e.key === 'ArrowUp') go(at < 0 ? items.length - 1 : at - 1)
  else if (e.key === 'Home') go(0)
  else if (e.key === 'End') go(items.length - 1)
}

/** Closes the menu when the focus goes to something outside it (Tab out of it, a click elsewhere). */
export function closeWhenFocusLeaves(e: FocusEvent, open: boolean, box: RefObject<HTMLElement | null>, close: () => void) {
  if (open && e.relatedTarget && !box.current?.contains(e.relatedTarget as Node)) close()
}
