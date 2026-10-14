import { describe, expect, it } from 'vitest'
import { excludeIssues, excludesEvidence, exclusionForms } from '../src/shared/excludes'

// Every expectation below was measured with THOR 11.0.0-dev.261013 (lab mode, macOS): a tree of five files under a directory called
// "evidence", scanned with one --exclude-path at a time. The number is how many elements THOR then scanned (13 without exclusions).
const mount = '/Users/analyst/Downloads/mounted-image'

describe('which exclusions make THOR skip the whole evidence directory', () => {
  it('finds \\\\Users, which was meant for C:\\Users inside the image and also matches the folder the image is mounted in (THOR: 0 elements)', () => {
    expect(excludesEvidence('\\\\Users', [mount])).toBe(true)
  })

  it('leaves alone patterns that only match what is inside (THOR: \\\\Windows\\\\ 11 elements, \\\\Program Files 10)', () => {
    expect(excludesEvidence('\\\\Windows\\\\', [mount])).toBe(false)
    expect(excludesEvidence('\\\\Program Files', [mount])).toBe(false)
    expect(excludesEvidence('\\.tmp$', [mount])).toBe(false)
  })

  it('matches without regard to case, as THOR does', () => {
    expect(excludesEvidence('\\\\USERS', [mount])).toBe(true)
    expect(excludesEvidence('MOUNTED-IMAGE$', [mount])).toBe(true)
  })

  it('reads / and \\ alike, because THOR tests the path as it is and with every / written as \\ (THOR: /Windows/ and \\\\Windows\\\\ both exclude)', () => {
    expect(exclusionForms('/a/b')).toEqual(['/a/b', '\\a\\b'])
    expect(exclusionForms('C:\\a\\b')).toEqual(['C:\\a\\b'])
    expect(excludesEvidence('/Users/', [mount])).toBe(true)
    expect(excludesEvidence('^\\\\Users\\\\analyst', [mount])).toBe(true)
    expect(excludesEvidence('^/', [mount])).toBe(true) // the path starts with / (THOR: 0 elements)
    expect(excludesEvidence('^\\\\', [mount])).toBe(true) // and, in the second form, with \ (THOR: 0 elements)
  })

  it('matches the directory itself without a separator at the end (THOR: evidence$ 0 elements, evidence\\\\$ 13)', () => {
    expect(excludesEvidence('evidence$', ['/var/folders/x/evidence'])).toBe(true)
    expect(excludesEvidence('evidence\\\\$', ['/var/folders/x/evidence'])).toBe(false)
  })

  it('finds a pattern that matches everything inside but not the directory itself (THOR: \\\\evidence\\\\ scanned 1 element, the directory)', () => {
    expect(excludesEvidence('\\\\evidence\\\\', ['/var/folders/x/evidence'])).toBe(true)
    expect(excludesEvidence('mounted-image/', [mount])).toBe(true)
  })

  it('is not fooled by the original location: THOR matches the path on this computer, so a C:\\ pattern matches nothing there (THOR: 13)', () => {
    expect(excludesEvidence('^C:\\\\Windows\\\\', [mount])).toBe(false)
    expect(excludesEvidence('^C:\\\\', [mount])).toBe(false)
  })

  it('knows that a pattern that limits itself to a name inside the image does not match', () => {
    expect(excludesEvidence('mounted-image\\\\Users', [mount])).toBe(false)
    expect(excludesEvidence('mounted-image[\\\\/]Users', [mount])).toBe(false)
  })

  it('looks at the directory as it resolves as well (THOR scans /private/var for /var)', () => {
    expect(excludesEvidence('^/private/', ['/var/folders/x/evidence', '/private/var/folders/x/evidence'])).toBe(true)
    expect(excludesEvidence('^/private/', ['/var/folders/x/evidence'])).toBe(false)
  })

  it('works for evidence on a Windows computer, and for a directory given with a separator at the end', () => {
    const win = 'C:\\Evidence\\Case1'
    expect(excludesEvidence('\\\\Users', [win])).toBe(false)
    expect(excludesEvidence('\\\\Evidence\\\\', [win])).toBe(true)
    expect(excludesEvidence('^C:\\\\', [win])).toBe(true)
    expect(excludesEvidence('\\\\Users', [`${mount}/`])).toBe(true)
    expect(excludesEvidence('\\\\Users', ['/'])).toBe(false)
    expect(excludesEvidence('^/', ['/'])).toBe(true)
  })

  it('says nothing about a pattern it cannot read (THOR reads Go regular expressions, which differ a little)', () => {
    expect(excludesEvidence('(', [mount])).toBe(false)
    expect(excludesEvidence('[', [mount])).toBe(false)
  })
})

describe('the issues for the form', () => {
  const roots = [
    { path: mount, real: mount },
    { path: '/Volumes/second', real: '/Volumes/second' }
  ]

  it('gives one issue per pattern that would exclude a directory, naming the pattern and the directory', () => {
    const issues = excludeIssues(['\\\\Windows\\\\', '\\\\Users', 'Volumes/second$'], roots)
    expect(issues.map((i) => [i.field, i.index])).toEqual([
      ['excludes', 1],
      ['excludes', 2]
    ])
    expect(issues[0].message).toContain(`\\\\Users matches the evidence directory ${mount}`)
    expect(issues[0].message).toMatch(/skip everything in it/)
    expect(issues[0].message).toMatch(/not against the original location/)
    expect(issues[1].message).toContain('/Volumes/second')
  })

  it('suggests the pattern limited to what is inside: the name of the directory in front of a pattern that begins with a separator', () => {
    const [a, b, c] = excludeIssues(['\\\\Users', '/Users/', 'Users'], [{ path: mount, real: mount }])
    expect(a.message).toMatch(/, for example mounted-image\\\\Users\.$/)
    expect(b.message).toMatch(/, for example mounted-image\/Users\/\.$/)
    expect(c.message).toMatch(/what is inside\.$/) // a pattern that does not begin with a separator gets no suggestion
    // the suggestion itself must be one that THOR would not read as the whole directory
    expect(excludesEvidence('mounted-image\\\\Users', [mount])).toBe(false)
    expect(excludesEvidence('mounted-image/Users/', [mount])).toBe(false)
    // regular expression characters in the name are escaped
    const [d] = excludeIssues(['\\\\Users'], [{ path: '/Users/analyst/Case (1).x/Users', real: '/Users/analyst/Case (1).x/Users' }])
    expect(d.message).toContain('for example Users\\\\Users.')
    const [e] = excludeIssues(['\\\\Users'], [{ path: '/Users/analyst/Case (1).x', real: '/Users/analyst/Case (1).x' }])
    expect(e.message).toContain('for example Case \\(1\\)\\.x\\\\Users.')
    // no name, no suggestion
    expect(excludeIssues(['^/'], [{ path: '/', real: '/' }])[0].message).toMatch(/what is inside\.$/)
  })

  it('has no issue for patterns that only match what is inside, for blank ones, or for none at all', () => {
    expect(excludeIssues(['\\\\Windows\\\\', '', '  ', 'Program Files'], roots)).toEqual([])
    expect(excludeIssues([], roots)).toEqual([])
  })
})
