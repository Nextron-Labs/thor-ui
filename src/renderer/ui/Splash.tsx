import { useEffect, useState } from 'react'
import logo from '../../../images/thor-ui-logo.png'
import logoVideo from '../../../images/thor-ui-logo.mp4'
import { useLab } from '../lib/store'
import { splashLines } from '../lib/splashInfo'

/** The longest the logo stays (the animation is under four seconds; this only matters when the video cannot play), and how long it then takes to fade out. */
export const SPLASH_HOLD_MS = 5000
/** The video runs 30 % shorter than it was made (5.2 s become 3.7 s). */
export const SPLASH_PLAYBACK_RATE = 1 / 0.7
export const SPLASH_FADE_MS = 450

/** The main process asks for the logo in the address of the page (src/main/splash.ts), so a script that drives the window is not held up by it. */
export const splashRequested = () => new URLSearchParams(window.location.search).get('splash') === '1'

/**
 * The animated logo in the middle of the window when the application starts: it plays once, fades out and the application is there. A click or
 * a key skips the wait. It does not fade before the application has loaded, so it never uncovers an empty window.
 *
 * The application is already there behind it (the page beside it is inert while it shows, see App). The key that skips the logo is taken
 * here and goes no further: it reached the setup dialog behind the logo, where Escape dismissed the first-start setup unseen and Enter
 * pressed its button (audit M-22). Keys with Ctrl, Alt or the Command key go on to the menu.
 */
export function Splash({ onGone }: { onGone?: () => void }) {
  const { loaded, scanner, capabilities } = useLab()
  const info = splashLines(scanner)
  const [shown] = useState(splashRequested)
  const [held, setHeld] = useState(false)
  const [gone, setGone] = useState(!shown)
  const [videoFailed, setVideoFailed] = useState(false)
  const fading = shown && held && loaded

  useEffect(() => {
    if (!shown || held) return
    const timer = window.setTimeout(() => setHeld(true), SPLASH_HOLD_MS)
    return () => window.clearTimeout(timer)
  }, [shown, held])

  // Until the logo is gone (its fade included), a key or a click skips it and does nothing else.
  useEffect(() => {
    if (gone) return
    const skip = (e: Event) => {
      if (e instanceof KeyboardEvent && (e.ctrlKey || e.metaKey || e.altKey)) return
      e.preventDefault()
      e.stopPropagation()
      setHeld(true)
    }
    window.addEventListener('pointerdown', skip, true)
    window.addEventListener('keydown', skip, true)
    window.addEventListener('keyup', skip, true)
    return () => {
      window.removeEventListener('pointerdown', skip, true)
      window.removeEventListener('keydown', skip, true)
      window.removeEventListener('keyup', skip, true)
    }
  }, [gone])

  useEffect(() => {
    if (!fading) return
    const timer = window.setTimeout(() => setGone(true), SPLASH_FADE_MS)
    return () => window.clearTimeout(timer)
  }, [fading])

  useEffect(() => {
    if (gone) onGone?.()
  }, [gone, onGone])

  if (gone) return null
  return (
    <div className={`splash${fading ? ' splash--fade' : ''}`} style={{ ['--splash-fade' as string]: `${SPLASH_FADE_MS}ms` }} aria-hidden="true">
      {videoFailed ? (
        <img className="splash__logo" src={logo} alt="" draggable={false} />
      ) : (
        <video
          ref={(v) => {
            if (v) v.playbackRate = SPLASH_PLAYBACK_RATE
          }}
          className="splash__logo"
          src={logoVideo}
          autoPlay
          muted
          playsInline
          disablePictureInPicture
          onEnded={() => setHeld(true)}
          onError={() => setVideoFailed(true)}
        />
      )}
      <div className="splash__info">
        <div>
          {capabilities.appVersion ? `v${capabilities.appVersion} ` : ''}by Florian Roth
        </div>
        <div>Interface for THOR lab scanning</div>
        {info.length > 0 && (
          <div className="splash__thor">
            {info.map((l) => (
              <div key={l}>{l}</div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
