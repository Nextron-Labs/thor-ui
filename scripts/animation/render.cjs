// Renders index.html frame by frame (window.seek(t)) in a hidden Electron window and pipes the frames to ffmpeg.
//   electron scripts/animation/render.cjs <out.mp4> [--fps 30] [--from 0 --to 10] [--still 12.5 ...] [--ffmpeg /path]
// render.sh runs it in segments and joins them (a long single run can be killed by other Electron cleanups).
const { app, BrowserWindow } = require('electron')
const { spawn } = require('node:child_process')
const path = require('node:path')
const fs = require('node:fs')
const argv = process.argv.slice(2).filter((a) => a !== '.' )
const out = argv.find((a) => a.endsWith('.mp4') || a.endsWith('.png') || a.endsWith('.jpg'))
const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d }
const fps = Number(opt('--fps', 30))
const stills = argv.reduce((a, x, i) => (x === '--still' ? [...a, Number(argv[i + 1])] : a), [])
app.disableHardwareAcceleration()
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1920, height: 1080, show: false, useContentSize: true, webPreferences: { offscreen: false, zoomFactor: 1, backgroundThrottling: false } })
  win.webContents.on('render-process-gone', (_e, d) => { console.error('renderer gone', d); process.exit(2) })
  process.on('exit', (c) => console.error('exit', c))
  await win.loadFile(path.join(__dirname, 'index.html'))
  const shot = async (t) => {
    await win.webContents.executeJavaScript(`seek(${t}); new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))`)
    await new Promise((r) => setTimeout(r, 60)) // a hidden window paints a frame late otherwise
    let img = await win.webContents.capturePage()
    const s = img.getSize()
    if (s.width !== 1920) img = img.resize({ width: 1920, height: 1080, quality: 'best' })
    return img
  }
  if (stills.length) {
    for (const t of stills) fs.writeFileSync(out.replace(/(\.\w+)$/, `-${t}$1`), (await shot(t)).toPNG())
    return app.quit()
  }
  const total = await win.webContents.executeJavaScript('TOTAL')
  const ff = spawn(opt('--ffmpeg', 'ffmpeg'), ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'mjpeg', '-i', '-', '-c:v', 'libx264', '-preset', 'slow', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out], { stdio: ['pipe', 'inherit', 'inherit'] })
  const i0 = Math.round(Number(opt('--from', 0)) * fps)
  const n = Math.min(Math.round(total * fps), Math.round(Number(opt('--to', total)) * fps))
  for (let i = i0; i < n; i++) {
    const img = await shot(i / fps)
    if (!ff.stdin.write(img.toJPEG(95))) await new Promise((r) => ff.stdin.once('drain', r))
    if (i % 150 === 0) console.log(`frame ${i}/${n}`)
  }
  ff.stdin.end()
  await new Promise((r) => ff.on('close', r))
  console.log('done', out)
  app.quit()
})
