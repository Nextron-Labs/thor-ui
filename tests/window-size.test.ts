import { describe, expect, it } from 'vitest'
import { defaultWindowSize, WINDOW_MIN } from '../src/main/windowSize'

describe('the size of the window when it is restored (it opens maximized)', () => {
  it('is 1620 x 900 when the display has room for it: 1440 for the content and 180 for the sidebar', () => {
    expect(defaultWindowSize({ width: 2560, height: 1415 })).toEqual({ width: 1620, height: 900 })
    expect(defaultWindowSize({ width: 1620, height: 900 })).toEqual({ width: 1620, height: 900 })
  })

  it('fits the usable area of a smaller display', () => {
    expect(defaultWindowSize({ width: 1366, height: 728 })).toEqual({ width: 1366, height: 728 })
    expect(defaultWindowSize({ width: 1512, height: 860 })).toEqual({ width: 1512, height: 860 })
  })

  it('never goes below the smallest size the window allows', () => {
    expect(defaultWindowSize({ width: 800, height: 500 })).toEqual(WINDOW_MIN)
  })
})
