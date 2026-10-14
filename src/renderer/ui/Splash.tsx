import { useEffect, useState } from 'react'
import logo from '../../../images/thor-ui-logo.png'
import { useLab } from '../lib/store'

/** How long the logo stays, and how long it then takes to fade out. */
export const SPLASH_HOLD_MS = 2000
export const SPLASH_FADE_MS = 450

/** The main process asks for the logo in the address of the page (src/main/splash.ts), so a script that drives the window is not held up by it. */
const requested = () => new URLSearchParams(window.location.search).get('splash') === '1'

/**
 * The logo in the middle of the window when the application starts: it stays for two seconds, fades out and the application is there. A click or
 * a key skips the wait. It does not fade before the application has loaded, so it never uncovers an empty window.
 */
export function Splash() {
  const { loaded } = useLab()
  const [shown] = useState(requested)
  const [held, setHeld] = useState(false)
  const [gone, setGone] = useState(!shown)
  const fading = shown && held && loaded

  useEffect(() => {
    if (!shown || held) return
    const timer = window.setTimeout(() => setHeld(true), SPLASH_HOLD_MS)
    const skip = () => setHeld(true)
    window.addEventListener('pointerdown', skip)
    window.addEventListener('keydown', skip)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('pointerdown', skip)
      window.removeEventListener('keydown', skip)
    }
  }, [shown, held])

  useEffect(() => {
    if (!fading) return
    const timer = window.setTimeout(() => setGone(true), SPLASH_FADE_MS)
    return () => window.clearTimeout(timer)
  }, [fading])

  if (gone) return null
  return (
    <div className={`splash${fading ? ' splash--fade' : ''}`} style={{ ['--splash-fade' as string]: `${SPLASH_FADE_MS}ms` }} aria-hidden="true">
      <img className="splash__logo" src={logo} alt="" draggable={false} />
    </div>
  )
}
