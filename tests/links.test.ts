import { describe, it, expect } from 'vitest'
import { GET_STARTED_URL, isOpenableLink } from '../src/shared/links'

describe('isOpenableLink', () => {
  it('opens the get started page', () => {
    expect(GET_STARTED_URL).toBe('https://www.nextron-systems.com/get-started/')
    expect(isOpenableLink(GET_STARTED_URL)).toBe(true)
  })
  it('opens nothing else: not a lookalike, another scheme, another page, or a changed address', () => {
    for (const url of [
      'http://www.nextron-systems.com/get-started/',
      'https://www.nextron-systems.com/get-started',
      'https://www.nextron-systems.com/get-started/?x=1',
      'https://www.nextron-systems.com/',
      'https://www.nextron-systems.com.example.org/get-started/',
      'https://example.org/',
      'file:///etc/passwd',
      'javascript:alert(1)',
      ''
    ]) {
      expect(isOpenableLink(url), url).toBe(false)
    }
  })
})
