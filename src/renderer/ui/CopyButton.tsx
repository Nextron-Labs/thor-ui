import { Check, Copy } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Button } from './Button'

/** Copies a value (or a lazily fetched one) via the main process and confirms for assistive technology. */
export function CopyButton({ text, label = 'Copy', className, size = 'sm' }: { text: string | (() => Promise<string>); label?: string; className?: string; size?: 'sm' | 'md' }) {
  const [state, setState] = useState<'idle' | 'busy' | 'done' | 'error'>('idle')
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const copy = async () => {
    setState('busy')
    try {
      await window.lab.copy(typeof text === 'function' ? await text() : text)
      setState('done')
    } catch {
      setState('error')
    }
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setState('idle'), 1600)
  }
  return (
    <>
      <Button variant="ghost" size={size} iconOnly icon={state === 'done' ? Check : Copy} className={className} aria-label={state === 'done' ? 'Copied' : label} title={state === 'done' ? 'Copied' : label} onClick={copy} loading={state === 'busy'} />
      <span className="sr-only" role="status">
        {state === 'done' ? 'Copied to clipboard' : state === 'error' ? 'Copy failed' : ''}
      </span>
    </>
  )
}

/** A selectable value with a copy action beside it. */
export function CopyValue({ value, label, mono }: { value: string; label: string; mono?: boolean }) {
  return (
    <div className="valuebox">
      <span className={`valuebox__text ${mono ? 'mono' : ''}`}>{value}</span>
      <CopyButton text={value} label={`Copy ${label}`} />
    </div>
  )
}
