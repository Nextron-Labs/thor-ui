// Records the app window as a sequence of timestamped frames (Chromium's screencast over CDP) plus a list of timeline events.
// Nothing is shown on screen: the window can stay hidden. assemble.mjs turns the frames into a video.
import fs from 'node:fs'
import path from 'node:path'

export class Recorder {
  /**
   * @param page  Playwright page of the Electron window
   * @param dir   empty folder that receives frame-000001.jpg, ... and timeline.json
   * @param opts  width/height: size of the frames; quality: JPEG quality; every: deliver every n-th compositor frame
   */
  constructor(page, dir, { width = 1920, height = 1080, quality = 94, every = 2, format = 'jpeg', fps = 30 } = {}) {
    this.page = page
    this.dir = dir
    this.opts = { width, height, quality, every, format, fps }
    this.minGap = 0 // seconds between stored frames; larger during a time-lapse, where most frames would never be used
    this.paused = false
    this.lastStored = 0
    this.frames = []
    this.events = []
    this.writes = new Set()
    this.running = false
    this.ext = format === 'png' ? 'png' : 'jpg'
  }

  async start() {
    fs.mkdirSync(this.dir, { recursive: true })
    this.cdp = await this.page.context().newCDPSession(this.page)
    this.cdp.on('Page.screencastFrame', (f) => {
      // Acknowledge at once, or Chromium stops sending; the write happens in the background.
      this.cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {})
      if (!this.running || this.paused) return
      const t = f.metadata.timestamp ?? Date.now() / 1000
      if (t - this.lastStored < this.minGap) return
      this.lastStored = t
      const i = this.frames.length + 1
      const file = path.join(this.dir, `frame-${String(i).padStart(6, '0')}.${this.ext}`)
      this.frames.push({ i, t })
      const w = fs.promises.writeFile(file, Buffer.from(f.data, 'base64')).finally(() => this.writes.delete(w))
      this.writes.add(w)
    })
    this.running = true
    this.startedAt = Date.now() / 1000
    const { width, height, quality, every, format } = this.opts
    await this.cdp.send('Page.startScreencast', { format, quality, maxWidth: width, maxHeight: height, everyNthFrame: every })
    this.mark('start')
  }

  /** A point on the timeline that assemble.mjs acts on: speed (time-lapse), cut/resume (skip footage), or just a label. */
  mark(kind, data = {}) {
    this.events.push({ t: Date.now() / 1000, kind, ...data })
    // A time-lapse samples one frame in `value` and a cut drops everything: do not write what the video will not use.
    if (kind === 'speed') this.minGap = data.value > 1 ? data.value / this.opts.fps / 2 : 0
    if (kind === 'cut') this.paused = true
    if (kind === 'resume') this.paused = false
  }

  async stop() {
    this.mark('end')
    this.running = false
    await this.cdp.send('Page.stopScreencast').catch(() => {})
    await Promise.all([...this.writes])
    fs.writeFileSync(path.join(this.dir, 'timeline.json'), JSON.stringify({ ext: this.ext, frames: this.frames, events: this.events, opts: this.opts }))
    return { frames: this.frames.length, seconds: this.events.at(-1).t - this.startedAt }
  }
}
