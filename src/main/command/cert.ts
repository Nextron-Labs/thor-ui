import crypto from 'node:crypto'

/** The name THOR's command server certificate is issued for (the ThorCommand library uses the same). */
export const SERVER_NAME = 'thor-command'

export interface CommandCert {
  /** DER encoded certificate: what THOR presents, and what the connection is pinned to. */
  certDer: Buffer
  /** PKCS#8 DER private key. */
  keyDer: Buffer
  /** What the first protocol passes to THOR (the application listens): base64 of the key and of the certificate. */
  env: { ENVPASS_KEY: string; ENVPASS_CERT: string }
  /** What the second protocol passes to THOR (THOR listens): only the client certificate, base64 of the DER; the key stays here. */
  clientEnv: { ENVPASS_CLIENT_CERT: string }
}

const tlv = (tag: number, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts)
  const n = body.length
  const len = n < 128 ? Buffer.from([n]) : n < 256 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 255])
  return Buffer.concat([Buffer.from([tag]), len, body])
}
const seq = (...p: Buffer[]) => tlv(0x30, ...p)
const set = (...p: Buffer[]) => tlv(0x31, ...p)
const oid = (s: string) => {
  const a = s.split('.').map(Number)
  const out = [a[0] * 40 + a[1]]
  for (const x of a.slice(2)) {
    const t = [x & 127]
    for (let v = x >> 7; v > 0; v >>= 7) t.unshift((v & 127) | 128)
    out.push(...t)
  }
  return tlv(0x06, Buffer.from(out))
}
const two = (n: number) => String(n).padStart(2, '0')
const stamp = (d: Date, fourDigitYear: boolean) =>
  `${fourDigitYear ? d.getUTCFullYear() : two(d.getUTCFullYear() % 100)}${two(d.getUTCMonth() + 1)}${two(d.getUTCDate())}${two(d.getUTCHours())}${two(d.getUTCMinutes())}${two(d.getUTCSeconds())}Z`

/**
 * A fresh RSA-2048 key and a self-signed certificate valid for SERVER_NAME, built with Node's own crypto (it cannot create
 * certificates, so the few DER structures needed are written out). THOR only needs to parse it and use it for TLS; this side
 * pins the connection to exactly this certificate, so nothing else is ever trusted.
 */
export function createCommandCert(now = new Date()): CommandCert {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
  const sigAlg = seq(oid('1.2.840.113549.1.1.11'), tlv(0x05)) // sha256WithRSAEncryption, NULL parameters
  const name = seq(set(seq(oid('2.5.4.3'), tlv(0x0c, Buffer.from(SERVER_NAME)))))
  const serial = crypto.randomBytes(16)
  serial[0] = (serial[0] & 0x7f) | 0x01 // positive and minimally encoded
  const notBefore = new Date(now.getTime() - 24 * 3600 * 1000)
  const notAfter = new Date(now.getTime() + 100 * 365 * 24 * 3600 * 1000)
  const san = seq(oid('2.5.29.17'), tlv(0x04, seq(tlv(0x82, Buffer.from(SERVER_NAME)))))
  const tbs = seq(
    tlv(0xa0, tlv(0x02, Buffer.from([2]))), // version 3
    tlv(0x02, serial),
    sigAlg,
    name,
    seq(tlv(0x17, Buffer.from(stamp(notBefore, false))), tlv(0x18, Buffer.from(stamp(notAfter, true)))),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    tlv(0xa3, seq(san))
  )
  const signature = crypto.sign('sha256', tbs, privateKey)
  const certDer = seq(tbs, sigAlg, tlv(0x03, Buffer.from([0]), signature))
  const keyDer = privateKey.export({ type: 'pkcs8', format: 'der' })
  return {
    certDer,
    keyDer,
    env: { ENVPASS_KEY: keyDer.toString('base64'), ENVPASS_CERT: certDer.toString('base64') },
    clientEnv: { ENVPASS_CLIENT_CERT: certDer.toString('base64') }
  }
}
