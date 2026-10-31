/**
 * Name patterns for Find files and Find folders: * (any characters but a separator), ? (one), [abc], [a-z] and [!abc], and ** (any
 * number of directories) in a pattern that contains "/". A pattern without "/" is matched against the name alone, one with "/" against the
 * path below the directory searched, written with "/" on every platform. Letter case is ignored on Windows and macOS, whose file systems
 * usually do so too.
 */
export function globToRegExp(pattern: string, ignoreCase: boolean): RegExp {
  let re = ''
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]
    if (c === '*') {
      if (pattern[i + 1] === '*') {
        // "**/" matches no directory as well as several.
        if (pattern[i + 2] === '/') {
          re += '(?:.*/)?'
          i += 2
        } else {
          re += '.*'
          i += 1
        }
      } else re += '[^/]*'
    } else if (c === '?') re += '[^/]'
    else if (c === '[') {
      const close = pattern.indexOf(']', i + 2)
      if (close < 0) re += '\\['
      else {
        let body = pattern.slice(i + 1, close)
        const negate = body[0] === '!' || body[0] === '^'
        if (negate) body = body.slice(1)
        re += `[${negate ? '^' : ''}${body.replace(/[\\\]]/g, '\\$&')}]`
        i = close
      }
    } else re += c.replace(/[.+^${}()|\\]/g, '\\$&')
  }
  return new RegExp(`^${re}$`, ignoreCase ? 'i' : '')
}

export const ignoresCase = (platform: string) => platform === 'win32' || platform === 'darwin'

export interface GlobMatcher {
  /** `rel` is the path below the directory searched, with "/" separators; `name` its last part. */
  test(rel: string, name: string): boolean
}

export function matcher(patterns: string[], platform: string): GlobMatcher {
  const compiled = patterns
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => ({ withPath: p.includes('/'), re: globToRegExp(p.replace(/\\/g, '/'), ignoresCase(platform)) }))
  return { test: (rel, name) => compiled.some((c) => c.re.test(c.withPath ? rel : name)) }
}

/** Patterns as typed: one per line, or separated by commas or semicolons. */
export const splitPatterns = (text: string) => text.split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean)
