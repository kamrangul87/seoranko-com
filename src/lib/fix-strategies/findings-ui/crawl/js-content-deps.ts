/** The real browser, database and key pages behind js-content-phase.ts. */
import { renderPageHtml } from '@/lib/crawl-render'
import { createServiceRoleClient } from '@/lib/supabase/service-role'
import { acquireHostFetchSlot } from './rate-limit'
import type { CrawlRunRecord } from './constants'
import type { JsContentDeps } from './js-content-phase'
import type { FindingsStore } from './store'

export function jsContentDeps(store: FindingsStore, run: Pick<CrawlRunRecord, 'id' | 'origin' | 'siteId'>): JsContentDeps | undefined {
  if (process.env.CRAWL_RENDER_DISABLED === '1') return undefined
  return {
    keyPages: async () => [new URL('/', run.origin).href, ...(await watchedPages(run))],
    render: async (url) => {
      const release = await acquireHostFetchSlot(url)
      try {
        return await renderPageHtml(url)
      } finally {
        release()
      }
    },
    save: async (jobId, pageSummary) => {
      await store.updateUrlJob(jobId, { pageSummary })
    },
  }
}

async function watchedPages(run: Pick<CrawlRunRecord, 'id' | 'siteId'>): Promise<string[]> {
  try {
    const { data, error } = await createServiceRoleClient()
      .from('monitor_watched_urls')
      .select('url')
      .eq('site_id', run.siteId)
      .order('position')
      .limit(20)
    if (error) throw new Error(error.message)
    return ((data ?? []) as Array<{ url: string }>).map((r) => r.url)
  } catch (err) {
    // The homepage and one page per template are still compared.
    console.error('[js-content] watched pages could not be read', { runId: run.id, siteId: run.siteId, error: String(err) })
    return []
  }
}
