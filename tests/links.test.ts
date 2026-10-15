import { describe, it, expect } from 'vitest'
import { COMPARE_URL, isOpenableLink } from '../src/shared/links'

describe('isOpenableLink', () => {
  it('opens the comparison of the scanners and licenses', () => {
    expect(COMPARE_URL).toBe('https://www.nextron-systems.com/compare-our-scanners/')
    expect(isOpenableLink(COMPARE_URL)).toBe(true)
  })
  it('opens nothing else: not a lookalike, another scheme, another page, or a changed address', () => {
    for (const url of [
      'http://www.nextron-systems.com/compare-our-scanners/',
      'https://www.nextron-systems.com/compare-our-scanners',
      'https://www.nextron-systems.com/compare-our-scanners/?x=1',
      'https://www.nextron-systems.com/get-started/', // the page the links went to before; nothing links there any more
      'https://www.nextron-systems.com/',
      'https://www.nextron-systems.com.example.org/compare-our-scanners/',
      'https://example.org/',
      'file:///etc/passwd',
      'javascript:alert(1)',
      ''
    ]) {
      expect(isOpenableLink(url), url).toBe(false)
    }
  })
})
