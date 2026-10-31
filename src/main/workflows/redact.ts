/** Shortest secret that can be concealed: a shorter one would turn up in ordinary output by chance and could not be told apart. */
export const MIN_SECRET_LENGTH = 4
export const CONCEALED = '«secret»'

export function redact(text: string, secrets: string[]): string {
  let out = text
  for (const s of longestFirst(secrets)) out = out.split(s).join(CONCEALED)
  return out
}

const longestFirst = (secrets: string[]) => [...new Set(secrets.filter((s) => s.length >= MIN_SECRET_LENGTH))].sort((a, b) => b.length - a.length)

/**
 * Conceals secrets in output that arrives in pieces. A secret can be split between two pieces, so the end of each piece that could be the
 * start of a secret is held back until the next one shows whether it is.
 */
export class StreamRedactor {
  private carry = ''
  private readonly secrets: string[]
  private readonly hold: number

  constructor(secrets: string[]) {
    this.secrets = longestFirst(secrets)
    this.hold = Math.max(0, ...this.secrets.map((s) => s.length - 1))
  }

  push(text: string): string {
    const all = redact(this.carry + text, this.secrets)
    if (this.hold === 0) {
      this.carry = ''
      return all
    }
    // Hold back only what could still become a secret: the longest end of the text that is the beginning of one.
    let keep = 0
    for (const s of this.secrets) {
      for (let n = Math.min(s.length - 1, all.length); n > keep; n--) {
        if (all.endsWith(s.slice(0, n))) {
          keep = n
          break
        }
      }
    }
    this.carry = all.slice(all.length - keep)
    return all.slice(0, all.length - keep)
  }

  end(): string {
    const rest = redact(this.carry, this.secrets)
    this.carry = ''
    return rest
  }
}
