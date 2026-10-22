import { useEffect, useState } from 'react'

/** Ticks once a second while enabled, so elapsed times update without re-rendering idle screens. */
export function useNow(enabled = true, intervalMs = 1000) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!enabled) return
    setNow(Date.now())
    const t = window.setInterval(() => setNow(Date.now()), intervalMs)
    return () => window.clearInterval(t)
  }, [enabled, intervalMs])
  return now
}

/**
 * Tells the parent whether this part of the page is busy, and that it is not once the part is gone: a part can be taken off the page
 * while its work is still finishing (a download whose THOR folder already works), and its last "done" would never arrive.
 */
export function useReportBusy(busy: boolean, onBusy?: (busy: boolean) => void) {
  useEffect(() => {
    onBusy?.(busy)
  }, [busy, onBusy])
  useEffect(() => () => onBusy?.(false), [onBusy])
}

/** Electron prefixes IPC errors; show only the actual message. */
export const cleanError = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '')
