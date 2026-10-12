// Turns a recording (frames + timeline.json from recorder.mjs) into an MP4.
//   node scripts/demo/assemble.mjs <recording-dir> <out.mp4> [--fps 30] [--preview] [--size 1920x1080]
//
// Timeline events act on the footage:  speed {value}   plays the following footage at value x (time-lapse)
//                                      cut             drops the footage until the next resume
//                                      resume          ends a cut
//                                      chapter {title} becomes a chapter of the video (and a line in <out>.chapters.txt)
// Frames arrive only when the picture changes, so each output frame takes the latest frame at or before its source time.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** The first ffmpeg that actually starts: $FFMPEG, then the one on PATH, then Homebrew's versioned ones (a stale link breaks the default). */
export function findFfmpeg() {
  const candidates = [process.env.FFMPEG, 'ffmpeg', '/opt/homebrew/opt/ffmpeg@7/bin/ffmpeg', '/opt/homebrew/opt/ffmpeg@6/bin/ffmpeg', '/opt/homebrew/opt/ffmpeg@4/bin/ffmpeg', '/usr/local/opt/ffmpeg/bin/ffmpeg'].filter(Boolean)
  for (const c of candidates) {
    const r = spawnSync(c, ['-hide_banner', '-version'], { encoding: 'utf8' })
    if (r.status === 0 && /libx264/.test(spawnSync(c, ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout ?? '')) return c
  }
  throw new Error('no working ffmpeg with libx264 found (set FFMPEG=/path/to/ffmpeg)')
}

/** Output frame -> source frame, following speed and cut events, and where each chapter lands. Pure, so it can be tested. */
export function plan({ frames, events }, fps = 30, tailSeconds = 0.8) {
  if (frames.length === 0) return { order: [], chapters: [] }
  const t0 = frames[0].t
  const tEnd = Math.max(frames.at(-1).t, events.find((e) => e.kind === 'end')?.t ?? 0)
  const marks = events.filter((e) => ['speed', 'cut', 'resume'].includes(e.kind)).sort((a, b) => a.t - b.t)
  const chapterEvents = events.filter((e) => e.kind === 'chapter').sort((a, b) => a.t - b.t)
  let mi = 0
  let ci = 0
  let speed = 1
  let cut = false
  const order = []
  const chapters = []
  let fi = 0
  for (let s = t0; s < tEnd; ) {
    while (mi < marks.length && marks[mi].t <= s) {
      const m = marks[mi++]
      if (m.kind === 'speed') speed = m.value
      else cut = m.kind === 'cut'
    }
    if (cut) {
      // jump to the next resume without emitting anything
      const next = marks.slice(mi).find((m) => m.kind === 'resume')
      s = next ? next.t : tEnd
      continue
    }
    while (ci < chapterEvents.length && chapterEvents[ci].t <= s) chapters.push({ title: chapterEvents[ci++].title, at: order.length / fps })
    while (fi + 1 < frames.length && frames[fi + 1].t <= s) fi++
    order.push(frames[fi].i)
    s += speed / fps
  }
  // hold the last picture a moment so the video does not end on a cut
  for (let k = 0; k < Math.round(tailSeconds * fps); k++) order.push(frames.at(-1).i)
  return { order, chapters }
}

const clock = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`

export function assemble(recording, outFile, { fps = 30, preview = false, size = '1920x1080', fadeIn = 0.5, fadeOut = 0.8, title = 'THOR UI demo' } = {}) {
  const dir = path.resolve(recording) // symlinks below need absolute targets
  outFile = path.resolve(outFile)
  const tl = JSON.parse(fs.readFileSync(path.join(dir, 'timeline.json'), 'utf8'))
  const { order, chapters } = plan(tl, fps)
  if (order.length === 0) throw new Error('the recording holds no frames')
  const seq = path.join(dir, 'seq')
  fs.rmSync(seq, { recursive: true, force: true })
  fs.mkdirSync(seq)
  order.forEach((i, k) => fs.symlinkSync(path.join(dir, `frame-${String(i).padStart(6, '0')}.${tl.ext}`), path.join(seq, `${String(k + 1).padStart(6, '0')}.${tl.ext}`)))
  const dur = order.length / fps
  const [w, h] = size.split('x').map(Number)

  // chapters: a list for people, and metadata so players show them
  const meta = path.join(dir, 'chapters.ffmetadata')
  const lines = [';FFMETADATA1', `title=${title}`]
  chapters.forEach((c, k) => {
    const end = k + 1 < chapters.length ? chapters[k + 1].at : dur
    lines.push('[CHAPTER]', 'TIMEBASE=1/1000', `START=${Math.round(c.at * 1000)}`, `END=${Math.max(Math.round(end * 1000), Math.round(c.at * 1000) + 1)}`, `title=${c.title}`)
  })
  fs.writeFileSync(meta, lines.join('\n') + '\n')
  fs.mkdirSync(path.dirname(outFile), { recursive: true })
  fs.writeFileSync(outFile.replace(/\.mp4$/, '') + '.chapters.txt', chapters.map((c) => `${clock(c.at)} ${c.title}`).join('\n') + '\n')

  // JPEG frames are full-range BT.601; the video is limited-range BT.709, which every player assumes for HD.
  const vf = [
    `scale=${w}:${h}:flags=lanczos:in_range=full:in_color_matrix=bt601:out_range=limited:out_color_matrix=bt709`,
    `fade=t=in:st=0:d=${fadeIn}`,
    `fade=t=out:st=${Math.max(0, dur - fadeOut).toFixed(2)}:d=${fadeOut}`,
    'format=yuv420p'
  ].join(',')
  const args = [
    '-y', '-hide_banner', '-loglevel', 'error', '-stats',
    '-framerate', String(fps), '-i', path.join(seq, `%06d.${tl.ext}`),
    '-i', meta, '-map_metadata', '1', '-map_chapters', '1',
    '-vf', vf,
    '-c:v', 'libx264', '-preset', preview ? 'veryfast' : 'slow', '-crf', preview ? '26' : '17', '-tune', 'animation',
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
    '-movflags', '+faststart', '-r', String(fps), outFile
  ]
  const r = spawnSync(findFfmpeg(), args, { stdio: 'inherit' })
  fs.rmSync(seq, { recursive: true, force: true })
  if (r.status !== 0) throw new Error('ffmpeg failed')
  return { seconds: dur, frames: order.length, chapters }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [dir, out, ...rest] = process.argv.slice(2)
  if (!dir || !out) {
    console.error('usage: node scripts/demo/assemble.mjs <recording-dir> <out.mp4> [--fps 30] [--preview] [--size 1920x1080]')
    process.exit(2)
  }
  const opt = (n, d) => (rest.includes(n) ? rest[rest.indexOf(n) + 1] : d)
  const r = assemble(dir, out, { fps: Number(opt('--fps', 30)), preview: rest.includes('--preview'), size: opt('--size', '1920x1080') })
  console.log(`wrote ${out}: ${r.seconds.toFixed(1)} s, ${r.frames} frames`)
  for (const c of r.chapters) console.log(`  ${clock(c.at)} ${c.title}`)
}
