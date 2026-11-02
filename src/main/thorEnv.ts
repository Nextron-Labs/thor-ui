/**
 * THOR runs the values of some flags through the environment before it uses them (thorx lib/config/flags/parseflags.go, expandVariables:
 * the scan paths, the host name, the output files and folder, the scan ID, the audit trail; the scan paths once more when the file scan
 * starts). On macOS and Linux it uses Go's os.ExpandEnv, which replaces $NAME and ${NAME} and drops a name that is not set; on Windows it
 * uses ExpandEnvironmentStrings, which replaces %NAME% when NAME is set. So a Windows folder such as $Recycle.Bin, scanned from a mounted
 * image on a Mac, became ".Bin" ("Could not scan path"), and the host name "$Recycle.Bin" became ".Bin".
 *
 * THOR UI starts THOR with an environment of its own, so it gives each such name its own text as value (Recycle=$Recycle): the expansion
 * then changes nothing, however often THOR runs it. A name that is set in that environment already ($HOME) cannot be treated so without
 * changing what THOR itself sees, and some text cannot be kept at all (${ without its }); such a value is refused before the scan starts.
 */

/** Go's isShellSpecialVar: a $ followed by one of these is a name of one character. */
const special = (c: string | undefined) => c !== undefined && '*#$@!?-0123456789'.includes(c)
const alnum = (c: string | undefined) => c !== undefined && /^[A-Za-z0-9_]$/.test(c)

/** Go's getShellName: the name after a $, and how many characters it takes. No name but characters taken: invalid, those are dropped. */
function shellName(s: string): [string, number] {
  if (s[0] === '{') {
    if (s.length > 2 && special(s[1]) && s[2] === '}') return [s.slice(1, 2), 3]
    for (let i = 1; i < s.length; i++) if (s[i] === '}') return i === 1 ? ['', 2] : [s.slice(1, i), i + 1]
    return ['', 1]
  }
  if (special(s[0])) return [s[0], 1]
  let i = 0
  while (i < s.length && alnum(s[i])) i++
  return [s.slice(0, i), i]
}

/** The $ references of a text as Go's os.Expand reads them: where each starts, the text it takes and the name (empty: invalid). */
function references(s: string): { token: string; name: string }[] {
  const found: { token: string; name: string }[] = []
  for (let j = 0; j < s.length; j++) {
    if (s[j] !== '$' || j + 1 >= s.length) continue
    const [name, w] = shellName(s.slice(j + 1))
    if (name || w > 0) found.push({ token: s.slice(j, j + 1 + w), name })
    j += w
  }
  return found
}

/** Go's os.Expand, with the lookup it is given (os.ExpandEnv: the environment, unset names as empty text). */
export function goExpand(s: string, lookup: (name: string) => string): string {
  let out = ''
  let from = 0
  for (let j = 0; j < s.length; j++) {
    if (s[j] !== '$' || j + 1 >= s.length) continue
    out += s.slice(from, j)
    const [name, w] = shellName(s.slice(j + 1))
    if (name) out += lookup(name)
    else if (w === 0) out += '$'
    j += w
    from = j + 1
  }
  return out + s.slice(from)
}

export interface LiteralEnv {
  /** Variables to add to THOR's environment so that the values reach it as they are. */
  env: Record<string, string>
  /** Values that cannot reach THOR as they are, and why, as a clause after "THOR …" (for example "replaces “$HOME” with …"). */
  refused: { value: string; why: string }[]
}

/** What THOR's environment needs so that these values reach it unchanged (see the top of this file). */
export function literalEnv(values: string[], env: Record<string, string | undefined>, platform: NodeJS.Platform = process.platform): LiteralEnv {
  const add: Record<string, string> = {}
  const refused: LiteralEnv['refused'] = []
  if (platform === 'win32') {
    // ExpandEnvironmentStrings leaves %NAME% alone when NAME is not set; names are not case-sensitive.
    const set = new Map(Object.entries(env).filter(([, v]) => v !== undefined).map(([k]) => [k.toLowerCase(), k]))
    for (const value of values) {
      const marks = [...value.matchAll(/%/g)].map((m) => m.index!)
      for (let k = 0; k + 1 < marks.length; k++) {
        const name = value.slice(marks[k] + 1, marks[k + 1])
        const real = name && set.get(name.toLowerCase())
        if (real) refused.push({ value, why: `replaces “%${name}%” with the value of the environment variable ${real}` })
      }
    }
    return { env: add, refused }
  }
  for (const value of values) {
    for (const { token, name } of references(value)) {
      if (!name) refused.push({ value, why: `leaves out “${token}”` })
      else if (env[name] !== undefined && env[name] !== token) refused.push({ value, why: `replaces “${token}” with the value of the environment variable ${name}` })
      else if (add[name] !== undefined && add[name] !== token) refused.push({ value, why: `reads “${add[name]}” and “${token}” as the same environment variable` })
      else add[name] = token
    }
  }
  // Whatever the reading above missed: each value has to come back from the expansion as it went in.
  const lookup = (n: string) => add[n] ?? env[n] ?? ''
  for (const value of values) {
    if (goExpand(value, lookup) !== value && !refused.some((r) => r.value === value)) refused.push({ value, why: `reads it as “${goExpand(value, lookup)}”` })
  }
  return { env: add, refused }
}
