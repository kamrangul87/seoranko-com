import 'server-only'
import tls from 'node:tls'
import { assertSafePublicUrlResolved } from '@/lib/assert-safe-public-url-resolved'
import { FETCH_TIMEOUT_MS } from './constants'
import type { TlsValue } from './types'

/** The certificate's expiry date. Verification is off so an expired one can still be read. */
export async function readTls(host: string): Promise<TlsValue> {
  if (!(await assertSafePublicUrlResolved(`https://${host}/`))) return { host, error: 'Address not found or not public' }
  return new Promise((resolve) => {
    const socket = tls.connect({ host, port: 443, servername: host, rejectUnauthorized: false }, () => {
      const cert = socket.getPeerCertificate()
      const validTo = cert?.valid_to ? new Date(cert.valid_to) : null
      done(validTo && !Number.isNaN(validTo.getTime()) ? { host, validTo: validTo.toISOString() } : { host, error: 'No certificate' })
    })
    const done = (v: TlsValue) => {
      socket.destroy()
      resolve(v)
    }
    socket.setTimeout(FETCH_TIMEOUT_MS, () => done({ host, error: 'Timed out' }))
    socket.on('error', (e) => done({ host, error: e.message.slice(0, 200) }))
  })
}
