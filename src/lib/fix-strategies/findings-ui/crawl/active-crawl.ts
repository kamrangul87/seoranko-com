/** A new crawl never resumes or overlaps an active one (server-enforced, HTTP 409). */
export const ACTIVE_CRAWL_MESSAGE = 'A crawl is already running: cancel it to start again.'

export function findActiveCrawlRun<T extends { id: string; status: string }>(runs: T[]): T | null {
  return runs.find((r) => r.status === 'queued' || r.status === 'running') ?? null
}
