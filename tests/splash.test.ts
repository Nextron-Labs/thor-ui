import { describe, expect, it } from 'vitest'
import { splashEnabled } from '../src/main/splash'

describe('the logo at the start of the application', () => {
  it('is shown when the application is started the normal way', () => {
    expect(splashEnabled({}, false)).toBe(true)
    // Variables that have nothing to do with it change nothing, and the settings folder override is used by people too.
    expect(splashEnabled({ PATH: '/usr/bin', THORLAB_USER_DATA: '/somewhere' }, false)).toBe(true)
  })

  it('is not shown to the smoke test, which renders the window and must not wait', () => {
    expect(splashEnabled({}, true)).toBe(false)
  })

  it('is not shown when the window is hidden for the test harness', () => {
    expect(splashEnabled({ THORLAB_E2E_HIDDEN: '1' }, false)).toBe(false)
  })

  it('follows THORLAB_SPLASH when that is 1 or 0, whatever else is set', () => {
    expect(splashEnabled({ THORLAB_SPLASH: '0' }, false)).toBe(false)
    expect(splashEnabled({ THORLAB_SPLASH: '1', THORLAB_E2E_HIDDEN: '1' }, false)).toBe(true)
    expect(splashEnabled({ THORLAB_SPLASH: '1' }, true)).toBe(true)
  })

  it('ignores any other value of THORLAB_SPLASH', () => {
    for (const v of ['', 'yes', 'true', '2', ' 1']) {
      expect(splashEnabled({ THORLAB_SPLASH: v }, false)).toBe(true)
      expect(splashEnabled({ THORLAB_SPLASH: v, THORLAB_E2E_HIDDEN: '1' }, false)).toBe(false)
    }
  })
})
