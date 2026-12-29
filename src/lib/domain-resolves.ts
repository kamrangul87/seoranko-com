import 'server-only'
import dns from 'node:dns/promises'

/** The name does not exist. A timeout or a failing DNS server is not that. */
const NO_SUCH_NAME = new Set(['ENOTFOUND', 'ENODATA'])

/**
 * False only when neither the domain nor its www name exists. A lookup that
 * failed for another reason counts as "exists", so a DNS outage on our side
 * never takes a real site off the schedule.
 */
export async function domainResolves(
  domain: string,
  lookup: (host: string) => Promise<unknown> = (host) => dns.lookup(host),
): Promise<boolean> {
  const bare = domain.replace(/^www\./, '')
  for (const host of [bare, `www.${bare}`]) {
    try {
      await lookup(host)
      return true
    } catch (err) {
      if (!NO_SUCH_NAME.has((err as NodeJS.ErrnoException)?.code ?? '')) return true
    }
  }
  return false
}
