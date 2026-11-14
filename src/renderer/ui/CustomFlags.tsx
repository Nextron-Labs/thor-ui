import { CircleAlert, CircleCheck, Info, LoaderCircle, Plus } from 'lucide-react'
import { forwardRef, useMemo, useRef } from 'react'
import { addArgs, CUSTOM_FLAGS_MAX_CHARS, checkFlagsText, hasArgs, parseCustomFlags, showFlags, SUGGESTED_FLAGS, type SuggestedFlag } from '../../shared/customFlags'
import { hrefFor } from '../lib/router'
import { refusedByThor } from '../lib/useCustomFlags'
import { useFlagCheck, type FlagCheckView } from '../lib/useFlagCheck'
import { Banner } from './Banner'
import { Button, LinkButton } from './Button'
import { Field } from './Field'
import { Ic } from './Ic'

/** The arguments the text comes to, one by one, as THOR receives them (an argument with spaces stays one). */
export function FlagTokens({ args, label = 'Arguments added to every scan' }: { args: string[]; label?: string }) {
  return (
    <ul className="flagtokens" aria-label={label}>
      {args.map((a, i) => (
        <li key={i}>
          <code className="flagtoken">{a === '' ? '""' : a}</code>
        </li>
      ))}
    </ul>
  )
}

/** What THOR said to the flags: accepted, refused in its own words, or that it is being asked. */
function CheckLine({ view }: { view: FlagCheckView }) {
  if (view.busy) {
    return (
      <p className="status status--busy flagcheck" aria-live="polite">
        <Ic as={LoaderCircle} className="spinner" />
        <span>Asking THOR…</span>
      </p>
    )
  }
  const c = view.check
  if (!c) return null
  if (c.status === 'ok') {
    return (
      <p className="status status--ok flagcheck" role="status">
        <Ic as={CircleCheck} />
        <span>THOR accepts these flags.</span>
      </p>
    )
  }
  if (c.status === 'rejected') {
    return (
      <p className="status status--err flagcheck" role="alert">
        <Ic as={CircleAlert} />
        <span>{refusedByThor(c)}</span>
      </p>
    )
  }
  return <p className="meta">THOR could not be asked about these flags. {c.message}</p>
}

/**
 * Settings → Advanced: the text of the custom flags, how it is read, and what THOR says to it. What THOR UI itself refuses is shown at
 * once, from the same function the main process uses; THOR is asked about the rest (it needs the saved THOR folder, so `canAsk`).
 */
export function CustomFlagsField({ value, onChange, canAsk, again }: { value: string; onChange: (v: string) => void; canAsk: boolean; again?: unknown }) {
  const { args, problems } = useMemo(() => checkFlagsText(value), [value])
  const readable = args.length > 0 && problems.length === 0
  const view = useFlagCheck(value, canAsk && readable, again)
  const textRef = useRef<HTMLTextAreaElement>(null)
  // A text with a quote that is never closed would swallow what is added after it.
  const unreadable = useMemo(() => !!parseCustomFlags(value).error, [value])
  const add = (s: SuggestedFlag) => {
    onChange(addArgs(value, s.args))
    // The text is where the flag went; the button is about to say "Added", and a button that is switched off cannot keep the focus.
    // (A timer, not an animation frame: those stop in a window that is not shown.)
    window.setTimeout(() => {
      const t = textRef.current
      if (!t) return
      t.focus()
      t.setSelectionRange(t.value.length, t.value.length)
    }, 0)
  }
  return (
    <>
      <Field
        label="Custom THOR flags"
        optional
        help={
          <>
            <span style={{ display: 'block' }}>
              Added to the command line of every scan, after the flags THOR UI sets itself. Separate arguments with spaces or new lines; put an argument that contains spaces in quotes, and give files with their full path, because THOR runs in its own
              folder. Given twice, a flag takes its later value.
            </span>
            <span style={{ display: 'block', marginTop: 'var(--s-1)' }}>
              Not accepted: flags THOR UI sets from its own controls, such as the evidence paths, threads and result files; flags that only print something; and keys or passwords, which would be saved here as plain text and recorded with every scan.
              Defaults that never change belong in THOR’s own <span className="mono">config/thor.yml</span>.
            </span>
          </>
        }
        error={problems[0]}
      >
        {(p) => (
          <textarea
            {...p}
            ref={textRef}
            className="textarea"
            rows={3}
            maxLength={CUSTOM_FLAGS_MAX_CHARS}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder="--cross-platform-paths --timeout 24"
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="off"
          />
        )}
      </Field>
      {problems.slice(1).map((m) => (
        <div className="field__error" key={m} role="alert">
          <Ic as={CircleAlert} size={14} />
          <span>{m}</span>
        </div>
      ))}
      {readable && (
        <div>
          <div className="meta" style={{ marginBottom: 'var(--s-1)' }}>
            Every scan gets {args.length === 1 ? 'this argument' : `these ${args.length} arguments`}:
          </div>
          <FlagTokens args={args} />
        </div>
      )}
      {readable && canAsk && <CheckLine view={view} />}
      {readable && !canAsk && <p className="meta">THOR reads these flags once a working THOR folder is saved, and says here whether it accepts them.</p>}
      <div>
        <div className="meta" id="flag-suggestions" style={{ marginBottom: 'var(--s-2)' }}>
          Common flags, added to the text with one click:
        </div>
        <ul className="flagsuggest" aria-labelledby="flag-suggestions">
          {SUGGESTED_FLAGS.map((s) => {
            const present = hasArgs(args, s.args)
            const text = showFlags(s.args)
            return (
              <li key={text}>
                {present ? (
                  <span className="status status--ok flagsuggest__state">
                    <Ic as={CircleCheck} />
                    Added
                  </span>
                ) : (
                  <Button size="sm" icon={Plus} disabled={unreadable} reason={unreadable ? 'Correct the text above first.' : undefined} aria-label={`Add ${text}`} onClick={() => add(s)}>
                    Add
                  </Button>
                )}
                <code className="flagtoken">{text}</code>
                <span className="meta">{s.what}</span>
              </li>
            )
          })}
        </ul>
      </div>
    </>
  )
}

/**
 * New scan, with the banners at the top of the page: the custom flags cannot be used, and why (what THOR UI refuses, what THOR reported, what
 * the last attempt to start a scan was refused for), before the person has pressed Start.
 */
export const CustomFlagsBanner = forwardRef<HTMLDivElement, { problems: string[] }>(function CustomFlagsBanner({ problems }, ref) {
  return (
    <div ref={ref} style={{ marginBottom: 'var(--s-4)' }}>
      <Banner tone="error" title="The custom flags in Settings cannot be used" actions={<LinkButton size="sm" href={hrefFor({ name: 'settings' })}>Open Settings</LinkButton>}>
        {problems.map((m) => (
          <div key={m}>{m}</div>
        ))}
      </Banner>
    </div>
  )
})

/** New scan, above the buttons: the custom flags this scan will get, so that they are not a surprise. */
export function CustomFlagsNotice({ args }: { args: string[] }) {
  return (
    <div className="notice-line flagnotice">
      <Ic as={Info} size={16} />
      <span>
        Custom flags from <a href={hrefFor({ name: 'settings' })}>Settings</a> are added to this scan:
      </span>
      <FlagTokens args={args} label="Custom flags added to this scan" />
    </div>
  )
}
