// Runs the REAL src/lib/site-adapters/detect-cms.ts against a saved HTML body with fetch mocked (no network).
// Usage: npx tsx docs/audit/2026-12/scripts/run-detect-cms-offline.ts <saved-body.html>
import fs from 'node:fs'
const body = fs.readFileSync(process.argv[2], 'utf8')
;(globalThis as any).fetch = async (url: string, init: any) => {
  console.log('mock fetch', url, 'UA=', init?.headers?.['User-Agent'])
  return new Response(body, { status: 200, headers: { 'content-type': 'text/html' } })
}
;(async () => { const { detectCMS } = await import("../../../../src/lib/site-adapters/detect-cms")
console.log("detectCMS() result:", await detectCMS("minsofurniture.co.uk")) })()
