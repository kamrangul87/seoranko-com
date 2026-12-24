/**
 * Node-only: marks background database work (crawl ticks, heartbeat, cron)
 * so the 1 MB request-path egress warning (db-egress.ts) skips it.
 */
import { AsyncLocalStorage } from 'node:async_hooks'

const store = new AsyncLocalStorage<string>()
;(globalThis as { __seorankoDbEgressContext?: () => string | undefined }).__seorankoDbEgressContext = () =>
  store.getStore()

export function runAsBackgroundDbWork<T>(label: string, fn: () => Promise<T>): Promise<T> {
  return store.run(label, fn)
}
