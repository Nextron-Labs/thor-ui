#!/usr/bin/env node
/**
 * Builds the application icons from the artwork in build/icon-source.png.
 *
 *   node scripts/make-icons.mjs [--source build/icon-source.png] [--out build]
 *
 * Writes build/icon.icns (macOS), build/icon.ico (Windows) and build/icons/<size>x<size>.png (Linux AppImage and the window icon).
 * electron-builder takes these files as they are, so the results are committed and this only has to run when the artwork changes.
 * Needs ImageMagick 7 (`magick`). The .icns is assembled with macOS's `iconutil`, so run it on a Mac.
 *
 * The artwork is a dark square. It is cropped a little (so the bolt is larger in the small icons), set into a rounded square and
 * drawn twice: macOS gets the margin and soft shadow of its icon grid (an 824 px shape on a 1024 px canvas), Windows and Linux
 * fill their canvas because their icons are not inset.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const opt = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 && process.argv[i + 1] ? path.resolve(process.argv[i + 1]) : fallback
}
const source = opt('source', path.join(root, 'build', 'icon-source.png'))
const out = opt('out', path.join(root, 'build'))

const CANVAS = 1024
const CROP = 0.06 // share of the artwork cut off at each edge
const SQUIRCLE = 5 // exponent of the superellipse that stands in for the macOS icon shape
const RIM = { width: 6, color: 'rgb(110,230,235)', opacity: 0.3 } // a faint inner outline, so the dark shape reads on a dark Dock
const SHADOW = { dy: 14, blur: 16, opacity: 0.45 }
const MAC = { body: 824, shadow: true }
const PLAIN = { body: 960, shadow: false }

const magick = (...args) => execFileSync('magick', args.flat(), { stdio: ['ignore', 'inherit', 'inherit'] })
const tmp = mkdtempSync(path.join(os.tmpdir(), 'thor-icons-'))
const tmpFile = (name) => path.join(tmp, name)

/** A square-sized mask (white inside a superellipse, black outside), drawn at 4x and reduced for smooth edges. */
function makeMask(file, size, inset = 0) {
  const ss = 4
  const c = (size * ss) / 2
  const a = c - inset * ss
  const points = []
  for (let i = 0; i < 720; i++) {
    const t = (i / 720) * 2 * Math.PI
    const cos = Math.cos(t)
    const sin = Math.sin(t)
    points.push(`${(c + a * Math.sign(cos) * Math.abs(cos) ** (2 / SQUIRCLE)).toFixed(2)},${(c + a * Math.sign(sin) * Math.abs(sin) ** (2 / SQUIRCLE)).toFixed(2)}`)
  }
  const mvg = tmpFile(`poly-${size}-${inset}.mvg`)
  writeFileSync(mvg, `polygon ${points.join(' ')}`)
  magick('-size', `${size * ss}x${size * ss}`, 'xc:black', '-fill', 'white', '-draw', `@${mvg}`, '-filter', 'Box', '-resize', `${size}x${size}`, '-colorspace', 'Gray', file)
}

/** One 1024 px master: the artwork in a rounded square, with the rim and (for macOS) the shadow. */
function buildMaster(name, { body, shadow }) {
  const offset = (CANVAS - body) / 2
  const side = Number(execFileSync('magick', ['identify', '-format', '%w', source]).toString())
  const cut = Math.round(side * CROP)
  const art = tmpFile(`${name}-art.png`)
  magick(source, '-crop', `${side - 2 * cut}x${side - 2 * cut}+${cut}+${cut}`, '+repage', '-filter', 'Lanczos', '-resize', `${body}x${body}!`, art)

  const mask = tmpFile(`${name}-mask.png`)
  makeMask(mask, body)
  const tile = tmpFile(`${name}-tile.png`)
  magick(art, mask, '-alpha', 'off', '-compose', 'CopyOpacity', '-composite', tile)

  // The rim: the band between the shape and the same shape drawn a few pixels smaller, in a translucent light colour.
  const inner = tmpFile(`${name}-inner.png`)
  makeMask(inner, body - 2 * RIM.width)
  const band = tmpFile(`${name}-band.png`)
  magick(mask, '(', inner, '-background', 'black', '-gravity', 'center', '-extent', `${body}x${body}`, ')', '-compose', 'Difference', '-composite', band)
  const rim = tmpFile(`${name}-rim.png`)
  magick('-size', `${body}x${body}`, `xc:${RIM.color}`, band, '-alpha', 'off', '-compose', 'CopyOpacity', '-composite', '-channel', 'A', '-evaluate', 'multiply', RIM.opacity, '+channel', rim)
  const rimmed = tmpFile(`${name}-rimmed.png`)
  magick(tile, rim, '-compose', 'Over', '-composite', rimmed)

  const master = tmpFile(`${name}-master.png`)
  const base = ['-size', `${CANVAS}x${CANVAS}`, 'xc:none']
  if (shadow) {
    const dark = tmpFile(`${name}-shadow.png`)
    magick('-size', `${body}x${body}`, 'xc:black', mask, '-alpha', 'off', '-compose', 'CopyOpacity', '-composite', '-channel', 'A', '-evaluate', 'multiply', SHADOW.opacity, '+channel', dark)
    magick(base, dark, '-geometry', `+${offset}+${offset + SHADOW.dy}`, '-compose', 'Over', '-composite', '-channel', 'RGBA', '-blur', `0x${SHADOW.blur}`, '+channel', rimmed, '-geometry', `+${offset}+${offset}`, '-compose', 'Over', '-composite', master)
  } else {
    magick(base, rimmed, '-geometry', `+${offset}+${offset}`, '-compose', 'Over', '-composite', master)
  }
  return master
}

/** The master at one size; the smallest sizes get a little sharpening back. */
function resized(master, size, file) {
  magick(master, '-filter', 'Lanczos', '-resize', `${size}x${size}`, size <= 48 ? ['-unsharp', '0x0.5+0.6+0.02'] : [], '-define', 'png:color-type=6', file)
}

try {
  const mac = buildMaster('mac', MAC)
  const plain = buildMaster('plain', PLAIN)

  // macOS: an .iconset of the sizes iconutil expects (name = point size, @2x = twice the pixels)
  const iconset = path.join(tmp, 'icon.iconset')
  mkdirSync(iconset)
  for (const [points, scale] of [[16, 1], [16, 2], [32, 1], [32, 2], [128, 1], [128, 2], [256, 1], [256, 2], [512, 1], [512, 2]]) {
    resized(mac, points * scale, path.join(iconset, `icon_${points}x${points}${scale === 2 ? '@2x' : ''}.png`))
  }
  mkdirSync(out, { recursive: true })
  execFileSync('iconutil', ['-c', 'icns', iconset, '-o', path.join(out, 'icon.icns')], { stdio: 'inherit' })

  // Windows: one .ico with every size Explorer and the taskbar ask for (the 256 px image is stored as PNG)
  const icoSizes = [256, 128, 64, 48, 32, 24, 16]
  const icoFiles = icoSizes.map((s) => {
    const f = tmpFile(`ico-${s}.png`)
    resized(plain, s, f)
    return f
  })
  magick(icoFiles, path.join(out, 'icon.ico'))

  // Linux: the PNG set electron-builder puts into the AppImage; 512x512 is also the window icon the app loads
  mkdirSync(path.join(out, 'icons'), { recursive: true })
  for (const s of [16, 24, 32, 48, 64, 128, 256, 512]) resized(plain, s, path.join(out, 'icons', `${s}x${s}.png`))

  const shown = path.relative(root, out)
  console.log(`wrote icon.icns, icon.ico and icons/*.png to ${shown.startsWith('..') ? out : shown}`)
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
