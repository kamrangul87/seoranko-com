/** "Readable by crawlers": the key pages of a site, from its latest finished crawl. */
import type { SupabaseClient } from '@supabase/supabase-js'
import { MIN_RENDERED_INTERNAL_LINKS, contentMissing, type PageFacts, type PageSummary } from './page-facts'

export type ReadablePage = {
  url: string
  state: 'readable' | 'not_readable' | 'not_compared'
  raw: PageFacts | null
  rendered: PageFacts | null
}
export type ReadableView = { checkedAt: string; pages: ReadablePage[] }

/** Without JavaScript, does the page still have its text and links? Null = not compared. */
export function isReadable(s: PageSummary | null | undefined): boolean | null {
  if (!s?.rendered) return null
  const linksMissing = s.raw.links === 0 && s.rendered.links >= MIN_RENDERED_INTERNAL_LINKS
  return !contentMissing(s.raw, s.rendered) && !linksMissing
}

const bare = (u: string) => {
  try {
    const x = new URL(u)
    return `${x.hostname.toLowerCase().replace(/^www\./, '')}${x.pathname.replace(/\/$/, '')}${x.search}`
  } catch {
    return u
  }
}

export function readablePages(
  keyPages: string[],
  jobs: Array<{ url: string; final_url: string | null; page_summary: PageSummary | null }>,
): ReadablePage[] {
  return keyPages.map((url) => {
    const want = bare(url)
    const s = jobs.find((j) => bare(j.url) === want || (j.final_url != null && bare(j.final_url) === want))?.page_summary ?? null
    const ok = isReadable(s)
    return { url, state: ok == null ? 'not_compared' : ok ? 'readable' : 'not_readable', raw: s?.raw ?? null, rendered: s?.rendered ?? null }
  })
}

export async function loadReadableView(db: SupabaseClient, siteId: string, keyPages: string[]): Promise<ReadableView | null> {
  const run = await db
    .from('fix_strategies_crawl_runs')
    .select('id, finished_at')
    .eq('site_id', siteId)
    .in('status', ['complete', 'partial'])
    .order('finished_at', { ascending: false, nullsFirst: false })
    .limit(1)
    .maybeSingle()
  if (run.error) throw new Error(run.error.message)
  if (!run.data?.finished_at) return null
  const { data, error } = await db
    .from('fix_strategies_crawl_url_jobs')
    .select('url, final_url, page_summary')
    .eq('run_id', run.data.id)
    .not('page_summary->raw', 'is', null)
    .in('url', keyPages.flatMap(variants))
  if (error) throw new Error(error.message)
  return { checkedAt: String(run.data.finished_at), pages: readablePages(keyPages, (data ?? []) as Parameters<typeof readablePages>[1]) }
}

/** The spellings a crawl may have stored the same page under. */
function variants(url: string): string[] {
  const u = new URL(url)
  const host = u.hostname.replace(/^www\./, '')
  const path = u.pathname.replace(/\/$/, '')
  return [host, `www.${host}`].flatMap((h) => ['', '/'].map((s) => `${u.protocol}//${h}${path}${s}${u.search}`))
}
