// The "hands" of the demo: moves a visible cursor, types, clicks, shows captions and callouts, and marks time-lapse sections,
// all while the Recorder captures the window. A storyboard (record.mjs) is written against this small API.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Recorder } from './recorder.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const overlaySource = fs.readFileSync(path.join(here, 'overlay.js'), 'utf8')
export const logoFile = path.resolve(here, '..', '..', 'images', 'thor-ui-logo.png')
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export class Director {
  /**
   * @param viewport  CSS pixels of the app window. 1440x810 shown at 1920x1080 is the app at a comfortable 133 % zoom.
   * @param frame     pixels of the recorded frames (= the video size)
   */
  constructor(app, page, { dir, viewport = { w: 1440, h: 810 }, frame = { w: 1920, h: 1080 }, quality = 94, every = 2, fps = 30 } = {}) {
    this.app = app
    this.page = page
    this.dir = dir
    this.viewport = viewport
    this.frame = frame
    this.rec = new Recorder(page, dir, { width: frame.w, height: frame.h, quality, every, fps })
    this.tagSeq = 0
  }

  // ---- set-up and tear-down

  async setup() {
    const { w, h } = this.viewport
    await this.app.evaluate(({ BrowserWindow }, [w, h]) => {
      // A shown window starts maximized: it takes a size of its own only when it is restored first.
      const win = BrowserWindow.getAllWindows()[0]
      if (win.isMaximized()) win.unmaximize()
      win.setContentSize(w, h)
    }, [w, h])
    // One CSS pixel = frame.w / w device pixels, so the frames are drawn at their final size and never resampled.
    const cdp = await this.page.context().newCDPSession(this.page)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: this.frame.w / w, mobile: false })
    await this.page.addInitScript(overlaySource)
    await this.page.evaluate(overlaySource)
    await this.ev('init')
    const logo = `data:image/png;base64,${fs.readFileSync(logoFile).toString('base64')}`
    await this.ev('setLogo', logo)
    const size = await this.ev('size')
    if (Math.abs(size.w - w) > 1 || Math.abs(size.h - h) > 1) throw new Error(`the window is ${size.w}x${size.h}, expected ${w}x${h}`)
    await this.rec.start()
    return size
  }

  async finish() {
    await this.ev('clearAll').catch(() => {})
    await sleep(500)
    return this.rec.stop()
  }

  /** Calls window.__demo.<method>(...args) in the page, re-injecting the overlay if the page was reloaded. */
  async ev(method, ...args) {
    const call = () => this.page.evaluate(([m, a]) => (window.__demo ? window.__demo[m](...a) : '__missing__'), [method, args])
    let r = await call()
    if (r === '__missing__') {
      await this.page.evaluate(overlaySource)
      r = await call()
    }
    return r
  }

  mark(kind, data) {
    this.rec.mark(kind, data)
  }
  wait(ms) {
    return sleep(ms)
  }

  // ---- targets

  /** Locator, CSS selector or literal rect -> the spec the overlay tracks. Elements are tagged so the overlay can find them again. */
  async spec(target, extra = {}) {
    if (target && target.rect) return { rect: target.rect, ...extra }
    // several targets (locators or selectors) are ringed together, as one box
    if (Array.isArray(target)) return { selector: (await Promise.all(target.map((t) => this.spec(t)))).flatMap((s) => s.selector), ...extra }
    if (typeof target === 'string') return { selector: target, ...extra }
    const id = `t${++this.tagSeq}`
    const loc = target
    await loc.first().waitFor({ state: 'visible', timeout: 15000 })
    await loc.evaluateAll((els, id) => els.forEach((e) => e.setAttribute('data-tdm', id)), id)
    return { selector: `[data-tdm="${id}"]`, ...extra }
  }

  /** Where the middle of a target is, scrolled into view. Lists that redraw (the thread table) can drop an element between two steps, so this retries. */
  async center(target) {
    const first = (typeof target === 'string' ? this.page.locator(target) : target).first()
    for (let attempt = 0; ; attempt++) {
      try {
        await first.waitFor({ state: 'visible', timeout: 15000 })
        await first.scrollIntoViewIfNeeded({ timeout: 5000 })
        const b = await first.boundingBox()
        if (!b) throw new Error('target has no box')
        return { loc: first, box: b, x: b.x + b.width / 2, y: b.y + b.height / 2 }
      } catch (e) {
        if (attempt >= 5 || !/not attached|detached|no box/i.test(e.message)) throw e
        await sleep(200)
      }
    }
  }

  // ---- narration: cards, captions, callouts

  async intro({ kicker = '', title = '', sub = '', hold = 3000, chain = false } = {}) {
    this.mark('chapter', { title: 'Introduction' })
    await this.ev('card', { kind: 'intro', kicker, title, sub, logo: true })
    await sleep(hold)
    if (!chain) await this.ev('hideCard')
  }
  /** The overview card: steps with the app's own (lucide) icons, revealed one after the other. */
  async flow({ kicker = '', title = '', steps = [], hold = 3600, chain = false }) {
    this.mark('chapter', { title: 'How it works' })
    const withSvg = []
    for (const st of steps) {
      const mod = await import(`lucide-react/dist/esm/icons/${st.icon}.mjs`)
      const svg = mod.__iconData.node.map(([tag, attrs]) => `<${tag} ${Object.entries(attrs).filter(([k]) => k !== 'key').map(([k, v]) => `${k}="${v}"`).join(' ')}/>`).join('')
      withSvg.push({ svg, title: st.title, sub: st.sub })
    }
    await this.ev('flow', { kicker, title, steps: withSvg })
    await sleep(hold)
    if (!chain) await this.ev('hideCard')
  }
  /** A terminal card: the commands that mounted the evidence, typed out with their real output. */
  async terminal({ kicker = '', title = '', window = 'Terminal', lines = [], hold = 3200 }) {
    this.mark('chapter', { title: 'Mounting the image' })
    await this.ev('terminal', { kicker, title, window, lines })
    await sleep(hold)
    await this.ev('hideCard')
  }
  async outro(opts = {}) {
    const { kicker = '', title = '', sub = '', hold = 3600 } = opts
    this.mark('chapter', { title: 'Wrap-up' })
    await this.ev('card', { kind: 'outro', kicker, title, sub, logo: true })
    await sleep(hold)
  }
  async chapter(n, title, sub = '', { hold = 1700 } = {}) {
    this.mark('chapter', { title })
    await this.ev('card', { kind: 'chapter', n: String(n).padStart(2, '0'), title, sub })
    await sleep(hold)
    await this.ev('hideCard')
  }

  /** Lower-third caption. With `hold` it stays that long and goes away; without, it stays until unsay(). */
  async say(text, { chip = '', sub = '', pos = 'bottom', hold = 0 } = {}) {
    await this.ev('caption', { text, chip, sub, pos })
    if (hold) {
      await sleep(hold)
      await this.unsay()
    }
  }
  unsay() {
    return this.ev('hideCaption')
  }

  /** Ring round a target with a card that explains it. */
  async point(target, text, { id = 'c', title = '', n = '', side = 'right', align, pad, radius, width, hold = 3000, keep = false } = {}) {
    await this.ev('callout', id, { ...(await this.spec(target, { pad, radius, side, align })), n, title, text, width })
    if (hold) await sleep(hold)
    if (!keep) await this.ev('removeCallout', id)
  }
  unpoint(id = 'c') {
    return this.ev('removeCallout', id)
  }
  async dim(target, { pad, radius } = {}) {
    await this.ev('spotlight', await this.spec(target, { pad, radius }))
  }
  undim() {
    return this.ev('clearSpotlight')
  }
  async clear() {
    await this.ev('clearAll')
  }

  // ---- hands

  async glide(x, y, ms) {
    await this.ev('cursorTo', x, y, ms)
    await this.page.mouse.move(x, y)
  }
  async hover(target, { dx = 0, dy = 0, ms } = {}) {
    const c = await this.center(target)
    await this.glide(c.x + dx, c.y + dy, ms)
    return c
  }
  async click(target, { dx = 0, dy = 0, before = 220, after = 380, ms } = {}) {
    const c = await this.hover(target, { dx, dy, ms })
    await sleep(before)
    await this.page.evaluate(() => window.__demo.clickFx())
    await c.loc.click({ position: { x: c.box.width / 2 + dx, y: c.box.height / 2 + dy }, timeout: 8000 })
    await sleep(after)
  }
  /** Clicks into a field and types like a person: uneven pace, no pasting. */
  async type(target, text, { delay = 60, clear = false, after = 450 } = {}) {
    // click near the left end of a wide field so the caret lands where typing starts
    await this.click(target, { after: 160 })
    if (clear) {
      await this.page.keyboard.press('ControlOrMeta+A')
      await this.page.keyboard.press('Backspace')
    }
    for (const ch of text) {
      await this.page.keyboard.type(ch)
      await sleep(delay * (0.55 + Math.random() * 0.9))
    }
    await sleep(after)
  }
  async press(key, { cap, ms = 900, after = 300 } = {}) {
    const showing = this.ev('key', cap ?? key, ms)
    await sleep(120)
    await this.page.keyboard.press(key)
    await showing
    await sleep(after)
  }
  /** Smooth-scrolls whatever scrolls around the target so that it sits `top` px below the top of that scroll area. */
  async reveal(target, { top = 24, ms = 800 } = {}) {
    const loc = typeof target === 'string' ? this.page.locator(target) : target
    await loc.first().evaluate((el, top) => {
      let p = el.parentElement
      while (p && !(p.scrollHeight > p.clientHeight + 4 && /(auto|scroll)/.test(getComputedStyle(p).overflowY))) p = p.parentElement
      if (!p) return
      const dy = el.getBoundingClientRect().top - p.getBoundingClientRect().top - top
      p.scrollTo({ top: p.scrollTop + dy, behavior: 'smooth' })
    }, top)
    await sleep(ms)
  }
  /** Smooth scroll of a scroll container to `top` px. */
  async scroll(target, top, { ms = 700 } = {}) {
    const loc = typeof target === 'string' ? this.page.locator(target) : target
    await loc.first().evaluate((el, top) => el.scrollTo({ top, behavior: 'smooth' }), top)
    await sleep(ms)
  }

  // ---- time

  /**
   * Plays what `fn` does at `speed` x (a time-lapse), with a badge on screen so nobody mistakes it for real time. `ramp` makes it faster
   * the longer it lasts: [{ after: 15000, speed: 40 }] switches to 40x after 15 s of real time.
   */
  async timelapse(speed, fn, { label = '', ramp = [] } = {}) {
    await this.ev('badge', `${speed}× faster`, label)
    await sleep(350)
    this.mark('speed', { value: speed })
    const timers = ramp.map((r) =>
      setTimeout(() => {
        this.mark('speed', { value: r.speed })
        this.ev('badge', `${r.speed}× faster`, label).catch(() => {})
      }, r.after)
    )
    try {
      return await fn()
    } finally {
      timers.forEach(clearTimeout)
      this.mark('speed', { value: 1 })
      await this.ev('hideBadge')
      await sleep(300)
    }
  }
  /** Drops the footage `fn` takes from the video (for waiting that is neither interesting nor worth a time-lapse). */
  async skip(fn) {
    this.mark('cut')
    try {
      return await fn()
    } finally {
      this.mark('resume')
    }
  }
}
