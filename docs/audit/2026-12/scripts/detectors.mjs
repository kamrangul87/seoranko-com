#!/usr/bin/env node
// Section C: extract every (topic_id, kind) the crawler can emit, from code; join with dossiers + fixers.
// Usage (repo root): node docs/audit/2026-12/scripts/detectors.mjs > docs/audit/2026-12/evidence/C-01-detectors-dossiers-fixers.json
import fs from 'node:fs'
import { execSync } from 'node:child_process'
const sh = (c) => execSync(c, { encoding: 'utf8', maxBuffer: 1 << 26 }).trim()

const emitters = [
  'src/lib/fix-strategies/findings-ui/crawl/run-detectors.ts',
  'src/lib/fix-strategies/findings-ui/crawl/post-crawl.ts',
]
const emits = new Map() // topic -> Set(kind)
const add = (t, k, file) => {
  if (!emits.has(t)) emits.set(t, { kinds: new Set(), files: new Set() })
  emits.get(t).kinds.add(k); emits.get(t).files.add(file.split('/').pop())
}
for (const f of emitters) {
  const src = fs.readFileSync(f, 'utf8')
  for (const m of src.matchAll(/takeBuckets\(\s*'([0-9a-z]+)'\s*,\s*'([^']+)'/g)) add(m[1], m[2], f)
  // generic loop form: [ '43', 'internal-links/orphan', ...] tuples or { topicId: 'NN', kind: '...' }
  for (const m of src.matchAll(/topicId:\s*'([0-9a-z]+)'\s*,\s*kind:\s*'([^']+)'/g)) add(m[1], m[2], f)
  for (const m of src.matchAll(/\[\s*'([0-9]{1,2}[a-z]?)'\s*,\s*'([a-z-]+\/[a-z0-9-]+)'/g)) add(m[1], m[2], f)
}
// DETECTOR_SCOPE registry (shipped topic packages)
const scopeSrc = fs.readFileSync('src/lib/fix-strategies/detector-scope.ts', 'utf8')
const scoped = [...scopeSrc.matchAll(/^\s*'([0-9a-z]+)':\s*t/gm)].map((m) => m[1])
// Topic registry (topic -> dossier slug) used by UI
const regSrc = fs.readFileSync('src/lib/fix-strategies/findings-ui/topic-registry.ts', 'utf8')
const registry = Object.fromEntries([...regSrc.matchAll(/'([0-9a-z]+)':\s*'([^']+)'/g)].map((m) => [m[1], m[2]]))

// Dossiers: docs/fix-strategies/*.md with "Topic: N of the issue register"
const dossierDir = 'docs/fix-strategies'
const allDocs = fs.readdirSync(dossierDir).sort()
const dossiers = {}
const supporting = []
for (const f of allDocs) {
  const t = fs.readFileSync(`${dossierDir}/${f}`, 'utf8')
  const topic = /^Topic:\s*([0-9]+[a-z]?)\b/m.exec(t)?.[1]
  if (!topic || !f.endsWith('.md')) { supporting.push(f); continue }
  const status = (/^Status:\s*(.+)$/m.exec(t)?.[1] || '').trim()
  const vsec = /^#+\s*verdict\s*\n+([\s\S]*?)(\n#+\s|\n---|$)/im.exec(t)?.[1] || ''
  const vInline = /verdict:\s*`([^`]+)`/i.exec(t)?.[1]
  const verdict = (/`([a-z_-]+)`/.exec(vsec)?.[1]) || vInline || (vsec.split('\n')[0] || '').slice(0, 60)
  dossiers[f.replace(/\.md$/, '')] = { file: f, topic, status, verdict }
}

// Fixers: apply-registry (callable apply functions per topic) + platform adapters
const applySrc = fs.readFileSync('src/lib/fix-strategies/findings-ui/fix-run/apply-registry.ts', 'utf8')
const regBlock = applySrc.slice(applySrc.indexOf('const REGISTRY'))
const applyEntries = [...regBlock.matchAll(/topicId:\s*'([^']+)',\s*verdict:\s*'([^']+)'/g)].map((m) => ({ topic: m[1], verdict: m[2] }))
const applyTopics = [...new Set(applyEntries.map((e) => e.topic))]

const topics = new Set([...emits.keys(), ...scoped, ...Object.keys(registry), ...Object.values(dossiers).map((d) => d.topic)])
const rows = []
for (const t of [...topics].sort((a, b) => parseInt(a) - parseInt(b) || a.localeCompare(b))) {
  const dossierBySlug = registry[t] ? dossiers[registry[t]] : undefined
  const dossierByTopic = Object.entries(dossiers).filter(([, d]) => d.topic === t || (t === '2b' && d.topic === '2'))
  rows.push({
    topic: t,
    kinds: emits.has(t) ? [...emits.get(t).kinds] : [],
    emittedByCrawler: emits.has(t),
    emitFiles: emits.has(t) ? [...emits.get(t).files] : [],
    inDetectorScope: scoped.includes(t),
    registrySlug: registry[t] || null,
    registrySlugHasDossierFile: registry[t] ? !!dossiers[registry[t]] || allDocs.includes(registry[t] + '.md') : null,
    dossiersByTopicLine: dossierByTopic.map(([slug, d]) => ({ slug, status: d.status.slice(0, 90), verdict: d.verdict })),
    registryDossierMismatch: !!(registry[t] && dossierByTopic.length && !dossierByTopic.some(([s]) => s === registry[t])),
    applyFixerInRegistry: applyTopics.includes(t),
    applyVerdicts: applyEntries.filter((e) => e.topic === t).map((e) => e.verdict),
  })
}
console.log(JSON.stringify({
  generatedFrom: { emitters, scopeFile: 'src/lib/fix-strategies/detector-scope.ts', registry: 'src/lib/fix-strategies/findings-ui/topic-registry.ts', applyRegistry: 'src/lib/fix-strategies/findings-ui/fix-run/apply-registry.ts' },
  counts: {
    topicsEmitted: emits.size,
    distinctKinds: [...emits.values()].reduce((a, v) => a + v.kinds.size, 0),
    topicsInDetectorScope: scoped.length,
    dossiers: Object.keys(dossiers).length,
    supportingDocs: supporting.length,
    docsTotal: allDocs.length,
    topicsWithApplyFixer: applyTopics.length,
    applyRegistryEntries: applyEntries.length,
  },
  applyTopics, applyEntries, rows, dossiers, supporting,
}, null, 2))
