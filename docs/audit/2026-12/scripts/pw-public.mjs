// Playwright, unauthenticated: screenshot public pages and run the public Index Diagnosis tool on autodun.com (Live test 6).
// Does NOT submit the email-unlock form. Records console errors + failed requests per page.
// Usage: NODE_USE_ENV_PROXY=1 node docs/audit/2026-12/scripts/pw-public.mjs
import { createRequire } from 'node:module'
const { chromium } = createRequire(import.meta.url)('playwright')
import fs from 'node:fs'
const EV = 'docs/audit/2026-12/evidence'
const proxy = process.env.HTTPS_PROXY || process.env.https_proxy
const browser = await chromium.launch({ proxy: proxy ? { server: proxy } : undefined })
const ctx = await browser.newContext({ ignoreHTTPSErrors: false, viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 })
const log = []
async function visit(id, path, act) {
  const page = await ctx.newPage(); const errs = [], failed = []
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 200)) })
  page.on('requestfailed', (r) => failed.push(`${r.method()} ${r.url().slice(0, 120)} ${r.failure()?.errorText}`))
  page.on('response', (r) => { if (r.status() >= 400) failed.push(`${r.request().method()} ${r.url().slice(0, 120)} ${r.status()}`) })
  const t0 = Date.now(); let status = null, extra = {}
  try {
    const res = await page.goto(`https://www.seoranko.com${path}`, { waitUntil: 'networkidle', timeout: 60000 }); status = res?.status()
    if (act) extra = await act(page)
  } catch (e) { extra.error = String(e).slice(0, 200) }
  await page.screenshot({ path: `${EV}/screens/${id}.png`, fullPage: true })
  log.push({ id, path, status, ms: Date.now() - t0, consoleErrors: errs, failedRequests: failed, ...extra })
  await page.close()
}
for (const [id, p] of [['H-20-home', '/'], ['H-21-pricing', '/pricing'], ['H-22-about', '/about'], ['H-23-case-study', '/case-studies/autodun'], ['H-24-signup', '/signup'], ['H-25-login', '/login']]) await visit(id, p)
await visit('L6-01-index-diagnosis-autodun', '/tools/index-diagnosis', async (page) => {
  await page.fill('input[placeholder="example.com"]', 'autodun.com')
  const t0 = Date.now()
  const respP = page.waitForResponse((r) => r.url().includes('/api/public/index-diagnosis') && r.request().method() === 'POST', { timeout: 240000 })
  await page.click('form button[type="submit"]')
  const resp = await respP
  const body = await resp.json().catch(() => null)
  await page.waitForTimeout(1500)
  const text = (await page.locator('main').innerText().catch(() => '')).slice(0, 3000)
  return { apiStatus: resp.status(), apiMs: Date.now() - t0, apiSummary: body ? { keys: Object.keys(body), ok: body.ok, code: body.code, scanned: body.result?.pagesFetched ?? body.pagesFetched, issues: (body.result?.issues || body.issues || []).length } : null, visibleText: text }
})
fs.writeFileSync(`${EV}/L6-00-playwright-public.json`, JSON.stringify(log, null, 1))
for (const l of log) fs.appendFileSync(`${EV}/request-log.tsv`, `${new Date().toISOString()}\tGET\thttps://www.seoranko.com${l.path}\t${l.status}\tPlaywright Chromium (default UA)\tseoranko.com\tbrowser page load${l.apiStatus ? '; + POST /api/public/index-diagnosis ' + l.apiStatus + ' (Live test 6)' : ''}\n`)
await browser.close()
console.log(JSON.stringify(log.map(({ visibleText, ...r }) => r), null, 1))
