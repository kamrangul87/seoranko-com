import { assertRequestAllowed } from './prod-guard'

const realFetch = globalThis.fetch

globalThis.fetch = async function guardedFetch(input: RequestInfo | URL, init?: RequestInit) {
  const url = input instanceof Request ? input.url : String(input)
  const method = init?.method ?? (input instanceof Request ? input.method : 'GET')
  assertRequestAllowed(url, method, process.env)
  return realFetch(input, init)
} as typeof fetch
