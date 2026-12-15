#!/usr/bin/env node
// Fills the generated tables in STATE-OF-SEORANKO.md between <!-- GEN:X --> ... <!-- /GEN:X --> markers.
// Usage (repo root): node docs/audit/2026-12/scripts/build-report-tables.mjs
import fs from 'node:fs'
const D = 'docs/audit/2026-12'
const EV = `${D}/evidence`
const REPORT = `${D}/STATE-OF-SEORANKO.md`
const inv = JSON.parse(fs.readFileSync(`${EV}/A-01-route-inventory.json`, 'utf8'))
const live = JSON.parse(fs.readFileSync(`${EV}/A-02-live-status-unauth.json`, 'utf8'))
const det = JSON.parse(fs.readFileSync(`${EV}/C-01-detectors-dossiers-fixers.json`, 'utf8'))
const anon = fs.readFileSync(`${EV}/D-02-anon-exposure.tsv`, 'utf8').trim().split('\n').slice(1).map((l) => l.split('\t'))
const mig = fs.readFileSync(`${EV}/D-03-migrations-static.txt`, 'utf8')
const esc = (s) => String(s ?? '').replace(/\|/g, '\\|')

function routes() {
  const liveBy = Object.fromEntries(live.map((l) => [l.path, l]))
  const rows = inv.map((r) => {
    const src = fs.readFileSync(r.file, 'utf8')
    const gone = /goneLegacy/.test(src)
    const l = liveBy[r.path] || {}
    const liveS = l.skipped ? `not probed (${l.skipped})` : `${l.status}${l.location ? ' → ' + l.location.split('?')[0] : ''}`
    const auth = gone ? 'n/a (410 stub)' : r.handlerAuth.length ? r.handlerAuth.join(', ') : (r.middleware.startsWith('cookie') ? 'middleware cookie only' : 'NONE in handler')
    const flags = []
    if (gone) flags.push('410-gone')
    if (r.type === 'API' && r.touchesDb && !r.handlerAuth.length && !gone) flags.push('DB-without-auth')
    if (r.inboundRefs === 0 && !r.vercelCron) flags.push('orphan')
    if (r.legacyRedirect) flags.push('legacy-307')
    if (typeof l.status === 'number' && l.status >= 500) flags.push('5xx')
    return `| ${esc(r.path)} | ${r.type} | ${r.methods.join(',')} | ${esc(r.middleware)} | ${esc(auth)} | ${r.maxDuration ?? ''} | ${r.lastCommit} | ${r.inboundRefs} | ${esc(liveS)} | ${flags.join(' ')} | \`${esc(r.file)}\` |`
  })
  const pages = inv.filter((r) => r.type === 'page').length
  return [`Route files in app tree: **${inv.length}** (pages ${pages}, API ${inv.length - pages}). Unauthenticated live GET status from [ev:A-02]; code facts from [ev:A-01]. Authenticated GET: UNTESTED (no AUDIT_USER credentials, [ev:PRE-05]).`, '',
    '| path | type | methods | middleware | handler auth (code) | maxDuration | last commit | inbound refs | live unauth GET | flags | file |', '|---|---|---|---|---|---|---|---|---|---|---|', ...rows].join('\n')
}

function detectors() {
  const rows = det.rows.map((r) => {
    const dossier = r.dossiersByTopicLine.map((d) => `${d.slug}`).join('; ') || (r.registrySlug ? `${r.registrySlug} (registry only, file missing)` : '—')
    const verdict = r.dossiersByTopicLine.map((d) => d.verdict).join('; ') || '—'
    const autoNoFixer = /auto-fixable/.test(verdict) && !r.applyFixerInRegistry
    const orphan = []
    if (!r.emittedByCrawler && r.dossiersByTopicLine.length) orphan.push('dossier-no-detector')
    if (r.emittedByCrawler && !r.dossiersByTopicLine.length) orphan.push('detector-no-dossier')
    if (r.applyFixerInRegistry && !r.emittedByCrawler) orphan.push('fixer-no-detector')
    if (autoNoFixer) orphan.push('auto-fixable-dossier-no-fixer')
    if (r.registryDossierMismatch) orphan.push('registry≠dossier')
    return `| ${r.topic} | ${esc(r.kinds.join(', ') || '—')} | ${r.emittedByCrawler ? 'yes' : 'no'} | ${esc(dossier)} | ${esc(verdict)} | ${r.applyFixerInRegistry ? 'yes: ' + r.applyVerdicts.join(', ') : 'no'} | ${r.applyFixerInRegistry ? 'GitHub only' : '—'} | UNTESTED (DB) | UNTESTED (DB) | ${orphan.join(' ')} |`
  })
  return [`Counts [ev:C-01]: topics emitted by crawler **${det.counts.topicsEmitted}** (distinct kinds ${det.counts.distinctKinds}); dossiers **${det.counts.dossiers}**; supporting docs ${det.counts.supportingDocs}; files in docs/fix-strategies **${det.counts.docsTotal}**; fixer registry entries ${det.counts.applyRegistryEntries} over ${det.counts.topicsWithApplyFixer} topic ids (incl. non-detector ids \`titlemeta\`, \`fixture\`, \`related\`).`, '',
    '| finding (topic) | kind(s) emitted | emitted by detector? | dossier | dossier verdict | fixer implemented? | platforms | ever applied live | ever verified live | orphan flags |', '|---|---|---|---|---|---|---|---|---|---|', ...rows].join('\n')
}

function dossierFiles() {
  const rows = [
    ...Object.values(det.dossiers).map((d) => `| \`${d.file}\` | dossier | ${d.topic} | ${esc(d.status.slice(0, 70))} | ${esc(d.verdict)} |`),
    ...det.supporting.map((f) => `| \`${f}\` | supporting (report / shared facts / index) | — | — | — |`),
  ]
  return [`All ${det.counts.docsTotal} files in docs/fix-strategies/ [ev:C-01]:`, '', '| file | kind | topic | status line | verdict |', '|---|---|---|---|---|', ...rows].join('\n')
}

function tables() {
  const migRls = Object.fromEntries(mig.split('\n').filter((l) => l.includes('rls_enabled_in_migrations')).map((l) => { const [t, r, p] = l.split('\t'); return [t, { rls: r.split('=')[1], pol: p.split('=')[1] }] }))
  const codeRefs = {}
  const tablesTxt = fs.readFileSync(`${EV}/D-04-code-table-refs.txt`, 'utf8').trim().split('\n')
  for (const l of tablesTxt) { const m = /^\s*(\d+)\s+(\S+)/.exec(l); if (m) codeRefs[m[2]] = Number(m[1]) }
  const rows = anon.map(([t, status, rows, code, msg]) => {
    const m = migRls[t]
    const exposure = rows && Number(rows) > 0 ? '**ROWS RETURNED (P0)**' : status === '200' ? 'granted to anon, 0 rows (RLS-filtered or empty)' : code === '42501' ? 'no anon grant (42501)' : code === 'PGRST205' ? 'table not found live' : `${status} ${code}`
    return `| ${t} | UNTESTED (DB) | ${m ? m.rls : 'not created in migrations'} | UNTESTED (DB) | ${m ? m.pol : '—'} | ${codeRefs[t] ?? 0} | UNTESTED (DB) | ${exposure} |`
  })
  return [`Candidate tables: **${anon.length}** = union of tables created in supabase/ and tables referenced via \`.from()\` in src ([ev:D-01]). Live pg_tables count UNTESTED (no SUPABASE_DB_URL, [ev:PRE-08]).`, '',
    '| table | row count | RLS enabled (migrations, static) | RLS forced | policies in migrations | `.from()` refs in src | max(created_at) | anon PostgREST `select=*&limit=1` [ev:D-02] |', '|---|---|---|---|---|---|---|---|', ...rows].join('\n')
}

let rep = fs.readFileSync(REPORT, 'utf8')
for (const [k, fn] of Object.entries({ ROUTES: routes, DETECTORS: detectors, DOSSIERS: dossierFiles, TABLES: tables })) {
  const rx = new RegExp(`<!-- GEN:${k} -->[\\s\\S]*?<!-- /GEN:${k} -->`)
  rep = rep.replace(rx, `<!-- GEN:${k} -->\n${fn()}\n<!-- /GEN:${k} -->`)
}
fs.writeFileSync(REPORT, rep)
console.log('tables generated')
