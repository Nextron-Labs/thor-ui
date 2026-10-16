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
const requested = () => new URLSearchParams(window.location.search).get('splash') === '1'

/**
 * The animated logo in the middle of the window when the application starts: it plays once, fades out and the application is there. A click or
 * a key skips the wait. It does not fade before the application has loaded, so it never uncovers an empty window.
 */
export function Splash() {
  const { loaded, scanner, capabilities } = useLab()
  const info = splashLines(scanner)
  const [shown] = useState(requested)
  const [held, setHeld] = useState(false)
  const [gone, setGone] = useState(!shown)
  const [videoFailed, setVideoFailed] = useState(false)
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
