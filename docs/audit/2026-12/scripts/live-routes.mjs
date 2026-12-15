#!/usr/bin/env node
// Section A live status: unauthenticated GET (redirect: manual) to every page and to safe API GET routes on www.seoranko.com.
// Skips: /api/debug/* (would emit Sentry test errors), /api/gsc/title-meta/suggest & content-gaps (server fetches arbitrary URL),
// any API route with a dynamic segment. Logs each request to evidence/request-log.tsv.
import fs from 'node:fs'
const EV = 'docs/audit/2026-12/evidence'
const inv = JSON.parse(fs.readFileSync(`${EV}/A-01-route-inventory.json`, 'utf8'))
const UA = 'SEORANKO-Audit/1.0 (read-only; owner audit)'
const SKIP = [/^\/api\/debug\//, /^\/api\/gsc\/title-meta\/suggest$/, /^\/api\/gsc\/content-gaps\/suggest$/]
const out = []
for (const r of inv) {
  let path = r.path, skipped = null
  if (r.type === 'API') {
    if (!r.methods.some((m) => m.startsWith('GET'))) skipped = 'no GET handler'
    else if (/\[/.test(path)) skipped = 'dynamic segment'
    else if (SKIP.some((rx) => rx.test(path))) skipped = 'unsafe side effect on GET'
  } else path = path.replace(/\[\[?\.{0,3}([^\]]+)\]\]?/g, 'audit-probe')
  if (skipped) { out.push({ path: r.path, type: r.type, status: null, skipped }); continue }
  const url = `https://www.seoranko.com${path}`
  let status = 0, location = '', err = ''
  const t0 = Date.now()
  try {
    const res = await fetch(url, { redirect: 'manual', headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000) })
    status = res.status; location = res.headers.get('location') || ''
    await res.arrayBuffer()
  } catch (e) { err = String(e).slice(0, 120) }
  fs.appendFileSync(`${EV}/request-log.tsv`, `${new Date().toISOString()}\tGET\t${url}\t${status}\t${UA}\tseoranko.com\t${err}\n`)
  out.push({ path: r.path, probed: path, type: r.type, status, location: location.replace('https://www.seoranko.com', ''), ms: Date.now() - t0, err })
  await new Promise((s) => setTimeout(s, 150))
}
console.log(JSON.stringify(out, null, 1))
