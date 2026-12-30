import { assertRequestAllowed } from './prod-guard'

// No test opens a real browser on its made-up sites.
process.env.CRAWL_RENDER_DISABLED ??= '1'

const realFetch = globalThis.fetch

globalThis.fetch = async function guardedFetch(input: RequestInfo | URL, init?: RequestInit) {
  const url = input instanceof Request ? input.url : String(input)
  const method = init?.method ?? (input instanceof Request ? input.method : 'GET')
  assertRequestAllowed(url, method, process.env)
  return realFetch(input, init)
} as typeof fetch
