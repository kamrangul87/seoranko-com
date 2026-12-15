#!/usr/bin/env node
// Read-only route/page inventory for the SEORANKO audit (section A).
// Usage: node docs/audit/2026-12/scripts/route-inventory.mjs > evidence/A-01-route-inventory.json
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const APP = 'src/app'
const sh = (c) => execSync(c, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 }).trim()

const files = sh(`find ${APP} -type f \\( -name 'page.tsx' -o -name 'page.ts' -o -name 'page.jsx' -o -name 'route.ts' -o -name 'route.tsx' -o -name 'route.js' \\)`).split('\n').filter(Boolean).sort()
const vercel = JSON.parse(fs.readFileSync('vercel.json', 'utf8'))
const mw = fs.readFileSync('src/middleware.ts', 'utf8')
const legacy = fs.existsSync('src/lib/legacy-dashboard-routes.ts') ? fs.readFileSync('src/lib/legacy-dashboard-routes.ts', 'utf8') : ''

// All UI source (components + app) for inbound-link search
const uiFiles = sh(`find src/components src/app src/lib -type f \\( -name '*.tsx' -o -name '*.ts' \\) -not -name '*.test.ts' -not -name '*.test.tsx'`).split('\n')
const uiText = Object.fromEntries(uiFiles.map((f) => [f, fs.readFileSync(f, 'utf8')]))

function toUrl(f) {
  let p = f.replace(/^src\/app/, '').replace(/\/(page|route)\.(t|j)sx?$/, '')
  p = p.split('/').filter((s) => !/^\(.*\)$/.test(s)).join('/')
  return p === '' ? '/' : p
}

const AUTH_RX = {
  requireSignedInUser: /requireSignedInUser\(/,
  requireUser: /requireUser\(/,
  requireMasterUser: /requireMasterUser\(/,
  getUser: /auth\.getUser\(|getUser\(/,
  requireCronSecret: /requireCronSecret\(|CRON_SECRET/,
  stripeSignature: /constructEvent\(/,
  githubSignature: /verifyGithubWebhookSignature\(/,
  customerWriteGate: /requireActiveCustomerWriteGate\(/,
  redirectToLogin: /redirect\(['"`]\/login/,
  turnstile: /turnstile|Turnstile/,
}
const DB_RX = /\.from\(\s*['"`]|createServiceRoleClient|createClient\(|SUPABASE_SERVICE_ROLE_KEY|\.rpc\(/

function mwPublic(url) {
  const listed = [...mw.matchAll(/'(\/[^']*)'/g)].map((m) => m[1])
  const starts = [...mw.matchAll(/startsWith\('([^']+)'\)/g)].map((m) => m[1])
  if (listed.includes(url)) return 'public-listed'
  if (starts.some((s) => url.startsWith(s))) return 'public-prefix'
  if (url.startsWith('/dashboard')) return 'cookie-presence-redirect'
  return 'passes-through (no middleware gate)'
}

const out = []
for (const f of files) {
  const src = fs.readFileSync(f, 'utf8')
  const url = toUrl(f)
  const type = /\/route\.(t|j)sx?$/.test(f) ? 'API' : 'page'
  const methods = type === 'API'
    ? [...new Set([...src.matchAll(/export\s+(?:async\s+)?(?:function|const)\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g)].map((m) => m[1]))]
    : ['GET']
  const reexport = /export\s*\{[^}]*\b(GET|POST|PUT|PATCH|DELETE)\b[^}]*\}\s*from/.exec(src)
  if (reexport) methods.push(...[...reexport[0].matchAll(/\b(GET|POST|PUT|PATCH|DELETE)\b/g)].map((m) => m[1] + '(re-export)'))
  const md = /export\s+const\s+maxDuration\s*=\s*(\d+)/.exec(src)?.[1] ?? vercel.functions?.[f]?.maxDuration ?? null
  const auth = Object.entries(AUTH_RX).filter(([, rx]) => rx.test(src)).map(([k]) => k)
  const touchesDb = DB_RX.test(src)
  const tables = [...new Set([...src.matchAll(/\.from\(\s*['"`]([a-z0-9_]+)['"`]/g)].map((m) => m[1]))]
  const gone = /apiGone|410/.test(src) && src.length < 1200
  let lastCommit = ''
  try { lastCommit = sh(`git log -1 --format=%cs -- '${f}'`) } catch {}
  // inbound link: literal path string appears in another non-test source file
  let inbound = []
  if (url !== '/') {
    const needle = url.replace(/\/\[[^\]]+\]/g, '/') // dynamic segment -> prefix
    const base = needle.replace(/\/$/, '')
    for (const [uf, t] of Object.entries(uiText)) {
      if (uf === f) continue
      if (t.includes(`'${base}`) || t.includes(`"${base}`) || t.includes('`' + base)) inbound.push(uf)
    }
  }
  const isCron = vercel.crons.some((c) => c.path === url)
  const legacyRedirect = legacy.includes(`'${url}`) || false
  out.push({
    file: f, path: url, type, methods: [...new Set(methods)], maxDuration: md ? Number(md) : null,
    middleware: mwPublic(url), handlerAuth: auth, touchesDb, tables, gone410Stub: gone,
    lastCommit, inboundRefs: inbound.length, inboundSample: inbound.slice(0, 3), vercelCron: isCron, legacyRedirect,
  })
}
console.log(JSON.stringify(out, null, 2))
