#!/usr/bin/env node
/**
 * Gate: files that feed the test environment hold no production access.
 *
 * Checks every tracked .env* file, vitest config, CI workflow and test file for a
 * service-role key or a key of the production project. Env files and the test
 * workflow may not name the production project at all.
 *
 * Usage: node scripts/check-test-env.mjs [--self-test]
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const PRODUCTION_REF = 'ddfboapzwclecbdjoqex'
const ENV_FILE = /(^|\/)\.env[^/]*$/
const SCANNED = [ENV_FILE, /(^|\/)vitest\.[^/]*$/, /^\.github\/workflows\//, /\.test\.[cm]?[jt]sx?$/, /^src\/test\//]
const NO_PRODUCTION_REF = [ENV_FILE, /(^|\/)vitest\.[^/]*$/, /^\.github\/workflows\/test\.yml$/]

export function problemsIn(file, text) {
  const out = []
  for (const [token, body] of text.matchAll(/eyJ[\w-]{8,}\.(eyJ[\w-]{8,})\.[\w-]{8,}/g)) {
    try {
      const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
      if (p.role === 'service_role') out.push('a service-role key')
      else if (p.ref === PRODUCTION_REF) out.push('a key of the production project')
    } catch {
      void token
    }
  }
  if (/sb_secret_[\w-]{16,}/.test(text)) out.push('a Supabase secret key')
  if (NO_PRODUCTION_REF.some((r) => r.test(file))) {
    if (text.includes(PRODUCTION_REF)) out.push('the production project address')
    const m = /^\s*(?:export\s+)?\w*SERVICE_ROLE\w*[ \t]*[:=][ \t]*(\S+)/m.exec(text)
    if (m) out.push('a value for a service-role variable')
  }
  return [...new Set(out)]
}

if (process.argv.includes('--self-test')) {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
  const jwt = (o) => `${enc({ alg: 'HS256', typ: 'JWT' })}.${enc(o)}.signature-part`
  assert.deepEqual(problemsIn('.env.test', 'SUPABASE_SERVICE_ROLE_KEY=\nA=https://example.supabase.co'), [])
  assert.equal(problemsIn('.env.test', `A=https://${PRODUCTION_REF}.supabase.co`).length, 1)
  assert.equal(problemsIn('.env.test', 'SUPABASE_SERVICE_ROLE_KEY=x').length, 1)
  assert.equal(problemsIn('src/a.test.ts', `const k = '${jwt({ role: 'service_role' })}'`).length, 1)
  assert.equal(problemsIn('src/a.test.ts', `const k = '${jwt({ role: 'anon', ref: PRODUCTION_REF })}'`).length, 1)
  assert.deepEqual(problemsIn('src/a.test.ts', `'${jwt({ role: 'anon', ref: 'other' })}' ${PRODUCTION_REF}`), [])
  console.log('check-test-env self-test passed')
  process.exit(0)
}

const files = execFileSync('git', ['ls-files'], { encoding: 'utf8' })
  .split('\n')
  .filter((f) => SCANNED.some((r) => r.test(f)))
let bad = 0
for (const f of files) {
  for (const p of problemsIn(f, readFileSync(f, 'utf8'))) {
    bad++
    console.error(`::error file=${f}::${f} contains ${p}. Tests must not be able to reach production.`)
  }
}
if (bad) process.exit(1)
console.log(`check-test-env: ${files.length} files, no production access.`)
