import type { SecretPart, SecretSpot, WfValue } from '../../shared/workflow/types'

/** Shortest secret that can be concealed: a shorter one would turn up in ordinary output by chance and could not be told apart. */
export const MIN_SECRET_LENGTH = 4
export const CONCEALED = '«secret»'

/**
 * Shortest encoded form that is concealed. Part of a base64 text this short turns up in other base64 text by chance; concealing it there
 * would hide output nobody needs hidden.
 */
const MIN_FORM_LENGTH = 6

/**
 * What a secret looks like in output (audit L-09: only the secret as typed was concealed). Besides itself, the forms commands and tools
 * print it in:
 * - base64, as in an HTTP Basic authorization header: the secret can start at any of three places of a base64 group, and the characters
 *   that hold only its bytes differ for each, so each start has its form (in the standard and the URL-safe alphabet), and one for a secret
 *   at the end of what was encoded, with the padding;
 * - URL-encoded: encodeURIComponent, every reserved character encoded (Python's quote), lower-case hex, + for a space;
 * - JSON-escaped, also with \u escapes for non-ASCII characters;
 * - as bash's set -x quotes it ('it'\''s');
 * - UTF-16 output read as UTF-8 (Windows PowerShell 5.1), for an ASCII secret.
 * Not covered: a secret a command transforms otherwise (hashed, encrypted, printed in parts, in another encoding). The guide says so.
 * Each form has a name, so that a concealed value can be put together again (reveal).
 */
export function secretForms(secret: string): Record<string, string> {
  const forms: Record<string, string> = { plain: secret }
  const add = (name: string, form: string) => {
    if (form !== secret && form.length >= MIN_FORM_LENGTH && !Object.values(forms).includes(form)) forms[name] = form
  }
  const bytes = Buffer.from(secret, 'utf8')
  for (let k = 0; k < 3; k++) {
    const encoded = Buffer.concat([Buffer.alloc(k), bytes]).toString('base64')
    // The characters of the first group that also hold bytes before the secret are left out: they depend on what came before.
    const first = k === 0 ? 0 : k === 1 ? 2 : 3
    const whole = Math.floor((k + bytes.length) / 3) * 4
    const urlSafe = (s: string) => s.replace(/\+/g, '-').replace(/\//g, '_')
    add(`base64-${k}`, encoded.slice(first, whole))
    add(`base64-end-${k}`, encoded.slice(first))
    add(`base64url-${k}`, urlSafe(encoded.slice(first, whole)))
    add(`base64url-end-${k}`, urlSafe(encoded.slice(first)).replace(/=+$/, ''))
  }
  const url = encodeURIComponent(secret)
  const strict = url.replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
  const lower = (s: string) => s.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase())
  add('url', url)
  add('url-strict', strict)
  add('url-lower', lower(url))
  add('url-strict-lower', lower(strict))
  add('url-plus', url.replace(/%20/g, '+'))
  add('url-strict-plus', strict.replace(/%20/g, '+'))
  const json = JSON.stringify(secret).slice(1, -1)
  add('json', json)
  add('json-ascii', json.replace(/[\u0080-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`))
  if (secret.includes("'")) add('shell', secret.replace(/'/g, `'\\''`))
  if (/^[\x20-\x7e]+$/.test(secret)) add('utf16', [...secret].join('\u0000'))
  return forms
}

interface Form {
  text: string
  secret: string
  form: string
}

/** Every form of every secret, longest first: where two match at the same place, the longer one is concealed. */
function formsOf(secrets: Record<string, string> | string[]): Form[] {
  const named = Array.isArray(secrets) ? secrets.map((s, i) => [String(i), s] as const) : Object.entries(secrets)
  const all: Form[] = []
  const seen = new Set<string>()
  for (const [name, value] of named) {
    if (value.length < MIN_SECRET_LENGTH) continue
    for (const [form, text] of Object.entries(secretForms(value))) {
      if (seen.has(text)) continue
      seen.add(text)
      all.push({ text, secret: name, form })
    }
  }
  return all.sort((a, b) => b.text.length - a.text.length)
}

/** The text split into what is shown as it is and the forms of secrets in it, from left to right. */
function split(text: string, forms: Form[]): SecretPart[] {
  const parts: SecretPart[] = []
  const next = forms.map((f) => text.indexOf(f.text))
  let at = 0
  for (;;) {
    let best = -1
    for (let i = 0; i < forms.length; i++) {
      if (next[i] !== -1 && next[i] < at) next[i] = text.indexOf(forms[i].text, at)
      if (next[i] === -1) continue
      if (best === -1 || next[i] < next[best]) best = i
    }
    if (best === -1) break
    const f = forms[best]
    if (next[best] > at) parts.push(text.slice(at, next[best]))
    parts.push({ secret: f.secret, form: f.form })
    at = next[best] + f.text.length
  }
  if (at < text.length) parts.push(text.slice(at))
  return parts
}

const shown = (parts: SecretPart[]) => parts.map((p) => (typeof p === 'string' ? p : CONCEALED)).join('')

export function redact(text: string, secrets: string[]): string {
  const forms = formsOf(secrets)
  return forms.length ? shown(split(text, forms)) : text
}

/**
 * Conceals secrets in output that arrives in pieces. A secret can be split between two pieces, so the end of each piece that could be the
 * start of a secret is held back until the next one shows whether it is.
 */
export class StreamRedactor {
  private carry = ''
  private readonly forms: Form[]
  private readonly hold: number

  constructor(secrets: string[]) {
    this.forms = formsOf(secrets)
    this.hold = Math.max(0, ...this.forms.map((f) => f.text.length - 1))
  }

  push(text: string): string {
    const parts = split(this.carry + text, this.forms)
    if (this.hold === 0) {
      this.carry = ''
      return shown(parts)
    }
    // Hold back only what could still become a secret: the longest end of the plain text that is the beginning of a form.
    const last = parts.at(-1)
    const tail = typeof last === 'string' ? last : ''
    let keep = 0
    for (const f of this.forms) {
      for (let n = Math.min(f.text.length - 1, tail.length); n > keep; n--) {
        if (tail.endsWith(f.text.slice(0, n))) {
          keep = n
          break
        }
      }
    }
    this.carry = tail.slice(tail.length - keep)
    if (keep) parts[parts.length - 1] = tail.slice(0, tail.length - keep)
    return shown(parts)
  }

  end(): string {
    const out = this.forms.length ? shown(split(this.carry, this.forms)) : this.carry
    this.carry = ''
    return out
  }
}

/**
 * A value with every secret in it concealed, for what is kept and shown, and where each was, so that the real value can be put together
 * again for the steps that use it (audit L-10: concealing it in what later steps received turned …/work/mnt into …/«secret»/mnt when the
 * secret was "work"). A spot names the secret and its form, never the secret itself.
 */
export function conceal(value: WfValue, secrets: Record<string, string>): { value: WfValue; spots: SecretSpot[] } {
  const forms = formsOf(secrets)
  const spots: SecretSpot[] = []
  const walk = (v: WfValue, at: (string | number)[]): WfValue => {
    if (typeof v === 'string') {
      if (!forms.length) return v
      const parts = split(v, forms)
      if (!parts.some((p) => typeof p !== 'string')) return v
      spots.push({ at, parts })
      return shown(parts)
    }
    if (Array.isArray(v)) return v.map((x, i) => walk(x, [...at, i]))
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, [...at, k]) as string]))
    return v
  }
  return { value: walk(value, []), spots }
}

/**
 * The real value of a concealed one. Undefined when a secret it holds is not known (after a restart, until it is entered again) or the spots
 * do not fit the value.
 */
export function reveal(value: WfValue, spots: SecretSpot[] | undefined, secrets: Record<string, string>): WfValue | undefined {
  if (!spots?.length) return value
  let out: WfValue = structuredClone(value)
  for (const spot of spots) {
    if (!Array.isArray(spot?.at) || !Array.isArray(spot.parts)) return undefined
    let text = ''
    for (const p of spot.parts) {
      if (typeof p === 'string') text += p
      else {
        const secret = secrets[p?.secret]
        const form = secret === undefined ? undefined : secretForms(secret)[p.form]
        if (form === undefined) return undefined
        text += form
      }
    }
    if (!spot.at.length) {
      out = text
      continue
    }
    let holder: unknown = out
    for (const key of spot.at.slice(0, -1)) holder = holder && typeof holder === 'object' ? (holder as Record<string | number, unknown>)[key] : undefined
    const last = spot.at[spot.at.length - 1]
    if (!holder || typeof holder !== 'object' || typeof (holder as Record<string | number, unknown>)[last] !== 'string') return undefined
    ;(holder as Record<string | number, unknown>)[last] = text
  }
  return out
}

/** The names of the secrets a concealed value needs to be put together again. */
export const secretsIn = (spots: SecretSpot[] | undefined): string[] => [...new Set((spots ?? []).flatMap((s) => (s.parts ?? []).flatMap((p) => (typeof p === 'string' ? [] : [p.secret]))))]
