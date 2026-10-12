import { useLayoutEffect, useRef, useState } from 'react'
import { truncateMiddle } from '../../shared/format'

const widths = new Map<string, number>()
/** Advance width of one character of the element's (monospace) font. */
function charWidth(el: HTMLElement): number {
  const font = getComputedStyle(el).font
  let w = widths.get(font)
  if (!w) {
    const ctx = document.createElement('canvas').getContext('2d')
    if (ctx) {
      ctx.font = font
      w = ctx.measureText('0'.repeat(32)).width / 32
    }
    w = w && w > 0 ? w : 7.2
    widths.set(font, w)
  }
  return w
}

/**
 * A path shortened in the middle to fit the space it is given. The whole value is in the title tooltip, and
 * wherever it matters a copyable full value is shown elsewhere. Always monospace so the fit is exact.
 */
export function PathText({ value, className = '', maxChars }: { value: string; className?: string; maxChars?: number }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [chars, setChars] = useState(Infinity)
  useLayoutEffect(() => {
    const el = ref.current
    // With a fixed budget (inline contexts that size to their content) there is nothing to measure.
    if (!el || maxChars) return
    const update = () => {
      if (el.clientWidth === 0) return
      setChars(Math.max(1, Math.floor(el.clientWidth / charWidth(el))))
    }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    // Re-measure once web fonts are ready (metrics change after they load).
    void document.fonts?.ready.then(() => {
      widths.clear()
      update()
    })
    return () => ro.disconnect()
  }, [value, maxChars])
  return (
    <span ref={ref} className={`mt mono ${maxChars ? 'mt--inline' : ''} ${className}`} title={value}>
      {truncateMiddle(value, maxChars ?? chars)}
    </span>
  )
}
