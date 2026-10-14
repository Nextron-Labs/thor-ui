import { describe, expect, it } from 'vitest'
import { DEEP_FILE_SIZE_LIMIT, describeSizeLimit, parseSize, SIZE_LIMIT_COVERAGE, SIZE_LIMIT_HELP } from '../src/shared/sizelimit'

describe('file size limit', () => {
  it('reads sizes the way THOR is given them', () => {
    expect(parseSize('200MB')).toBe(200 * 1024 ** 2)
    expect(parseSize('200 mb')).toBe(200 * 1024 ** 2)
    expect(parseSize('1GB')).toBe(1024 ** 3)
    expect(parseSize('1.5MB')).toBe(1.5 * 1024 ** 2)
    expect(parseSize('64k')).toBe(64 * 1024)
    expect(parseSize('500000')).toBe(500000)
    expect(parseSize('0')).toBe(0)
  })
  it('has nothing to read in anything else', () => {
    for (const v of ['', 'big', 'MB', '12XB', '-5MB', '1,5MB', '10 MB MB']) expect(parseSize(v)).toBeUndefined()
  })

  it('is the limit of the deep scan when nothing was chosen', () => {
    for (const v of [undefined, '', '  ']) expect(describeSizeLimit(v)).toEqual({ label: DEEP_FILE_SIZE_LIMIT, source: 'default', reduces: false })
    expect(DEEP_FILE_SIZE_LIMIT).toBe('200MB')
  })
  it('says a lower limit than the default reduces what THOR looks at', () => {
    expect(describeSizeLimit('64MB')).toEqual({ label: '64MB', source: 'chosen', reduces: true })
    expect(describeSizeLimit(' 10 MB ').reduces).toBe(true)
  })
  it('does not say that of a limit that is as high as the default or higher', () => {
    expect(describeSizeLimit('200MB').reduces).toBe(false)
    expect(describeSizeLimit('1GB')).toEqual({ label: '1GB', source: 'chosen', reduces: false })
  })
  it('does not claim a reduction for a value it cannot read', () => {
    expect(describeSizeLimit('lots')).toEqual({ label: 'lots', source: 'chosen', reduces: false })
  })
  it('knows that 0 means no limit, which THOR documents', () => {
    expect(describeSizeLimit('0')).toEqual({ label: 'No limit', source: 'none', reduces: false })
    expect(describeSizeLimit('0MB').source).toBe('none')
  })

  it('tells what the limit does not apply to, as well as what it does', () => {
    const text = JSON.stringify(SIZE_LIMIT_COVERAGE)
    expect(text).toMatch(/archives/)
    expect(text).toMatch(/names and paths/)
    expect(text).toMatch(/log files/)
    expect(text).toMatch(/registry hives/)
    expect(text).toMatch(/whatever their size/)
    expect(SIZE_LIMIT_HELP).toMatch(/names and paths/)
    expect(SIZE_LIMIT_HELP).toMatch(/0 for no limit/)
  })
  it('no longer says that files above the limit are simply skipped', () => {
    expect(SIZE_LIMIT_HELP).not.toMatch(/are skipped/)
    expect(JSON.stringify(SIZE_LIMIT_COVERAGE.skipped)).not.toMatch(/^"files above/)
  })
})
