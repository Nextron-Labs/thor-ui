import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { composite, contrastRatio, parseColor, type RGB } from '../src/shared/contrast'

/** Static guard for the design tokens; the running app is measured separately (scripts/capture.mjs). */
const css = fs.readFileSync(path.join(__dirname, '../src/renderer/styles/tokens.css'), 'utf8')
const tokens = new Map<string, string>()
for (const m of css.matchAll(/--([\w-]+):\s*([^;]+);/g)) tokens.set(m[1], m[2].trim())

const color = (name: string) => {
  const v = tokens.get(name)
  const c = v ? parseColor(v) : undefined
  if (!c) throw new Error(`token --${name} is missing or not a colour: ${v}`)
  return c
}
const solid = (name: string): RGB => {
  const c = color(name)
  return [c[0], c[1], c[2]]
}
/** Colour as it appears on a surface (translucent tokens are composited). */
const on = (name: string, surface: string): RGB => composite(color(name), solid(surface))
const ratio = (fg: RGB, bg: RGB) => contrastRatio(fg, bg)

const SURFACES = ['bg', 'frame', 'inset', 'surface', 'raised', 'tint']

describe('design tokens: text contrast (WCAG AA 4.5:1)', () => {
  for (const t of ['text', 'text-2', 'text-3', 'accent', 'alert', 'warning', 'notice', 'success', 'mark']) {
    for (const s of SURFACES) {
      it(`--${t} on --${s}`, () => expect(ratio(solid(t), solid(s))).toBeGreaterThanOrEqual(4.5))
    }
  }
  it('dark ink on the filled accent button, in every state', () => {
    for (const a of ['accent', 'accent-hover', 'accent-press']) expect(ratio(solid('accent-ink'), solid(a))).toBeGreaterThanOrEqual(4.5)
  })
  for (const [fg, bg] of [['alert', 'alert-bg'], ['warning', 'warning-bg'], ['notice', 'notice-bg'], ['success', 'success-bg'], ['accent', 'accent-bg'], ['mark', 'mark-bg'], ['text-2', 'neutral-bg']] as const) {
    for (const s of ['bg', 'surface']) {
      it(`--${fg} text on its tinted badge over --${s}`, () => expect(ratio(solid(fg), on(bg, s))).toBeGreaterThanOrEqual(4.5))
    }
  }
})

describe('design tokens: control and state indicators (3:1)', () => {
  for (const s of ['bg', 'frame', 'inset', 'surface', 'raised']) {
    it(`control boundary on --${s}`, () => expect(ratio(solid('control-line'), solid(s))).toBeGreaterThanOrEqual(3))
  }
  for (const s of ['bg', 'surface', 'tint']) {
    it(`focus ring on --${s}`, () => expect(ratio(solid('focus'), solid(s))).toBeGreaterThanOrEqual(3))
    it(`selection / active accent on --${s}`, () => expect(ratio(solid('accent'), solid(s))).toBeGreaterThanOrEqual(3))
  }
  it('focus is a different colour from the accent used for active and selected states', () => {
    expect(tokens.get('focus')).not.toBe(tokens.get('accent'))
  })
})

describe('design tokens: a finding marked relevant', () => {
  // The row is tinted with --mark-bg over the page; everything a row says has to stay readable on it.
  for (const t of ['text', 'text-2', 'text-3', 'accent', 'alert', 'warning', 'notice', 'mark']) {
    it(`--${t} on a row tinted with --mark-bg`, () => expect(ratio(solid(t), on('mark-bg', 'bg'))).toBeGreaterThanOrEqual(4.5))
  }
  for (const s of ['bg', 'surface', 'tint']) {
    it(`the star and the bar of a relevant finding on --${s}`, () => expect(ratio(solid('mark'), solid(s))).toBeGreaterThanOrEqual(3))
  }
})

describe('design tokens: the greys and the accent of the desktop look', () => {
  // One hue for every grey, each with one role (tokens.css); the accent keeps the hue of the brand's #13d1d6, calmer.
  it('keeps the palette', () => {
    expect(tokens.get('frame')).toBe('#25262b')
    expect(tokens.get('bg')).toBe('#1b1c1f')
    expect(tokens.get('inset')).toBe('#141517')
    expect(tokens.get('accent')).toBe('#45c0c4')
    expect(tokens.get('text')).toBe('#e4e5e9')
    expect(tokens.get('text-2')).toBe('#b4b7bf')
  })
  it('the frame, the content and an inset are told apart, darkest inside', () => {
    const l = (n: string) => contrastRatio(solid(n), [0, 0, 0])
    expect(l('frame')).toBeGreaterThan(l('bg'))
    expect(l('bg')).toBeGreaterThan(l('inset'))
  })
})
