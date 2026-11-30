// The logo at the start of the application: in the middle of the window as a video (under four seconds), then it fades out and the application is there; a
// click or a key skips it; scripts that drive the window do not get it unless they ask. Needs the built app (npm run build); no THOR, no scan.
import { assertClean, launch, makeSandbox, sleep, waitFor } from './e2e-lib.mjs'

const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`)
  console.log(`  ok  ${what}`)
}

/** Records, in the page's own clock, when the logo starts to fade and when it is gone. */
const watch = (page) =>
  page.evaluate(() => {
    const t = (window.__splash = { seenAt: performance.now(), fadeAt: null, goneAt: null })
    const look = () => {
      if (!t.fadeAt && document.querySelector('.splash--fade')) t.fadeAt = performance.now()
      if (!t.goneAt && !document.querySelector('.splash')) t.goneAt = performance.now()
    }
    new MutationObserver(look).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] })
    look()
  })
const times = (page) => page.evaluate(() => window.__splash)
const gone = async (page) => {
  await waitFor(async () => (await times(page)).goneAt, { timeout: 15000, interval: 100, label: 'the logo to go' })
  return times(page)
}

// With THORLAB_SPLASH=1 the logo is shown although the window is hidden for the harness.
const start = async (extraEnv) => {
  const sb = makeSandbox({ seedRealRun: false })
  const { app, page } = await launch(sb, { env: extraEnv })
  return { app, page }
}

console.log('the logo at the start')
let { app, page } = await start({ THORLAB_SPLASH: '1' })
try {
  await watch(page)
  // The first frame of the video arrives some tens of milliseconds after the application has loaded (up to about 100 ms were seen): look only when it is there.
  // A video that never gets one is reported by the check "it has loaded" below.
  await waitFor(() => page.evaluate(() => (document.querySelector('.splash video')?.readyState ?? 0) >= 2), { timeout: 3000, interval: 50, label: 'the first frame of the logo video' }).catch(() => {})
  const first = await page.evaluate(() => {
    const splash = document.querySelector('.splash')
    const img = splash?.querySelector('video')
    if (!splash || !img) return { present: false }
    const r = img.getBoundingClientRect()
    const cx = r.left + r.width / 2
    const cy = r.top + r.height / 2
    const top = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2)
    return {
      present: true,
      loaded: img.readyState >= 2,
      naturalWidth: img.videoWidth,
      offX: Math.abs(cx - window.innerWidth / 2),
      offY: Math.abs(cy - window.innerHeight / 2),
      width: Math.round(r.width),
      opacity: getComputedStyle(splash).opacity,
      background: getComputedStyle(splash).backgroundColor,
      page: getComputedStyle(document.body).backgroundColor,
      covers: top === img || top === splash,
      hidden: splash.getAttribute('aria-hidden'),
      fade: getComputedStyle(splash).transitionProperty + ' ' + getComputedStyle(splash).transitionDuration,
      app: !!document.querySelector('.shell'),
      search: window.location.search
    }
  })
  check(first.present, 'the logo is there when the application has loaded')
  check(first.loaded && first.naturalWidth === 928, `it is the logo video (${first.naturalWidth} px wide) and it has loaded`)
  check(first.offX < 2 && first.offY < 2, `it is in the middle of the window (off by ${first.offX.toFixed(1)} and ${first.offY.toFixed(1)} px, ${first.width} px wide)`)
  check(first.opacity === '1' && first.covers, 'it is fully visible and covers the application')
  check(first.background === first.page && first.background !== 'rgba(0, 0, 0, 0)', `on the background of the application (${first.background}), so the picture has no frame around it`)
  check(first.app, 'the application is already loaded behind it')
  check(first.hidden === 'true', 'it is hidden from assistive technology (it only decorates)')
  check(first.fade === 'opacity 0.45s', `it fades out with the opacity (${first.fade})`)
  check(first.search === '?splash=1', 'the main process asked for it in the address of the page')

  const t = await gone(page)
  // The two seconds count from the first screen of the application, which the page clock starts before; allow for a throttled hidden window.
  check(t.fadeAt >= 2800 && t.fadeAt < 6000, `it plays and then starts to fade (${Math.round(t.fadeAt)} ms after the page started)`)
  check(t.goneAt - t.fadeAt >= 400 && t.goneAt - t.fadeAt < 1500, `and is gone after the fade (${Math.round(t.goneAt - t.fadeAt)} ms)`)
  const after = await page.evaluate(() => ({ splash: document.querySelectorAll('.splash').length, shell: !!document.querySelector('.shell') }))
  check(after.splash === 0 && after.shell, 'then only the application is left')
  assertClean(page, 'after the logo')
} finally {
  await app.close().catch(() => {})
}

console.log('a click skips it')
;({ app, page } = await start({ THORLAB_SPLASH: '1' }))
try {
  await watch(page)
  await sleep(200)
  await page.mouse.click(40, 40)
  const t = await gone(page)
  check(t.fadeAt !== null && t.fadeAt < 1900, `the fade starts at once, long before two seconds are over (${Math.round(t.fadeAt)} ms)`)
  assertClean(page, 'after a click')
} finally {
  await app.close().catch(() => {})
}

console.log('a key skips it')
;({ app, page } = await start({ THORLAB_SPLASH: '1' }))
try {
  await watch(page)
  await sleep(200)
  await page.keyboard.press('Shift')
  const t = await gone(page)
  check(t.fadeAt !== null && t.fadeAt < 1900, `the fade starts at once (${Math.round(t.fadeAt)} ms)`)
  assertClean(page, 'after a key')
} finally {
  await app.close().catch(() => {})
}

console.log('scripts that drive the window do not get it')
;({ app, page } = await start({}))
try {
  await sleep(3000)
  check((await page.locator('.splash').count()) === 0, 'a hidden window (the harness) shows no logo unless THORLAB_SPLASH=1')
  check(!(await page.evaluate(() => window.location.search)).includes('splash'), 'and the address of the page does not ask for it')
} finally {
  await app.close().catch(() => {})
}
;({ app, page } = await start({ THORLAB_SPLASH: '0' }))
try {
  await sleep(500)
  check((await page.locator('.splash').count()) === 0, 'THORLAB_SPLASH=0 shows none')
} finally {
  await app.close().catch(() => {})
}
console.log('ok')
