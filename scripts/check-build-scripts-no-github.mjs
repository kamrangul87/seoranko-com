#!/usr/bin/env node
/**
 * Gate: SEORANKO's own build and deploy must never read or write a customer
 * repository. Customer repos are touched only by the product's fix flow.
 *
 * Starts at the `build` script (with prebuild/postbuild and vercel.json's
 * commands) and the migration workflow, follows every script and local import
 * they reach, and fails on any GitHub API or git-remote call, on a reference to
 * a script that does not exist, and (build only) on the key that decrypts
 * customer credentials.
 *
 * Usage:
 *   node scripts/check-build-scripts-no-github.mjs
 *   node scripts/check-build-scripts-no-github.mjs --self-test
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DEPLOY_WORKFLOWS = ['.github/workflows/supabase-migrate.yml']

const GITHUB = [
  [/\bapi\.github\.com\b/i, 'GitHub API'],
  [/@?\boctokit\b/i, 'GitHub API client'],
  [/\bsite-adapters\/github-adapter\b|\bfix-run\/github-ops\b/, 'customer repository code'],
  [/(^|[\s;&|(])gh\s+(api|pr|repo|issue|release|workflow|secret|auth)\b/m, 'gh command'],
  [/\bgit\s+(push|clone|fetch|pull|ls-remote|remote\s+(add|set-url))\b/, 'git remote command'],
]
const CUSTOMER_KEY = [/\bSITE_CONNECTION_ENCRYPTION_KEY\b/, 'key that decrypts customer credentials']

const SCRIPT_REF = /(?:^|[\s"'=(])(?:\.\/)?(scripts\/[\w./-]+\.(?:sh|mjs|cjs|js|ts|mts|tsx|py))/gm
const IMPORT_REF = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\(\s*)['"]([^'"]+)['"]/g
const EXTENSIONS = ['', '.ts', '.tsx', '.mts', '.mjs', '.js', '/index.ts', '/index.js']

/** Comments may name what is forbidden; code may not. */
function withoutComments(path, text) {
  return /\.(sh|ya?ml|py)$/.test(path)
    ? text.replace(/(^|\s)#.*$/gm, '$1')
    : text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|\s)\/\/.*$/gm, '$1')
}

function resolveImport(root, from, spec) {
  const base = spec.startsWith('@/') ? join(root, 'src', spec.slice(2)) : spec.startsWith('.') ? resolve(dirname(from), spec) : null
  if (!base) return null
  return EXTENSIONS.map((e) => base + e).find((p) => existsSync(p) && statSync(p).isFile()) ?? null
}

/** Problems found in everything reachable from `text`. */
function walk(root, label, text, rules) {
  const problems = []
  const seen = new Set()
  const visit = (name, file, body) => {
    const code = withoutComments(name, body)
    for (const [re, what] of rules) {
      const hit = code.match(re)
      if (hit) problems.push(`${name}: ${what} ("${hit[0].trim()}")`)
    }
    const next = []
    for (const m of code.matchAll(SCRIPT_REF)) {
      const path = join(root, m[1])
      if (existsSync(path)) next.push(path)
      else problems.push(`${name}: runs ${m[1]}, which does not exist`)
    }
    if (file) for (const m of code.matchAll(IMPORT_REF)) next.push(resolveImport(root, file, m[1]))
    for (const path of next) {
      if (!path || seen.has(path)) continue
      seen.add(path)
      visit(relative(root, path), path, readFileSync(path, 'utf8'))
    }
  }
  visit(label, null, text)
  return { problems: [...new Set(problems)], files: [...seen].map((p) => relative(root, p)) }
}

export function checkBuild(root) {
  const { scripts = {} } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const commands = ['prebuild', 'build', 'postbuild', 'vercel-build'].map((k) => scripts[k])
  const vercel = join(root, 'vercel.json')
  if (existsSync(vercel)) {
    const v = JSON.parse(readFileSync(vercel, 'utf8'))
    commands.push(v.buildCommand, v.installCommand)
  }
  const build = walk(root, 'build', commands.filter(Boolean).join('\n'), [...GITHUB, CUSTOMER_KEY])
  const problems = [...build.problems]
  const files = [...build.files]
  for (const wf of DEPLOY_WORKFLOWS) {
    if (!existsSync(join(root, wf))) continue
    const r = walk(root, wf, readFileSync(join(root, wf), 'utf8'), GITHUB)
    problems.push(...r.problems)
    files.push(...r.files)
  }
  return { problems: [...new Set(problems)], files: [...new Set(files)] }
}

function selfTest() {
  const run = (files) => {
    const root = mkdtempSync(join(tmpdir(), 'build-check-'))
    try {
      for (const [p, body] of Object.entries(files)) {
        mkdirSync(dirname(join(root, p)), { recursive: true })
        writeFileSync(join(root, p), body)
      }
      return checkBuild(root).problems
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
  const pkg = JSON.stringify({ scripts: { build: 'bash scripts/a.sh && next build' } })
  assert.deepEqual(run({ 'package.json': pkg, 'scripts/a.sh': '# never calls api.github.com\necho ok\n' }), [])
  assert.match(
    run({ 'package.json': pkg, 'scripts/a.sh': 'node scripts/b.mjs\n', 'scripts/b.mjs': "import './c.mjs'\n", 'scripts/c.mjs': "fetch('https://api.github.com/x', { method: 'DELETE' })\n" })[0],
    /scripts\/c\.mjs: GitHub API/,
  )
  assert.match(run({ 'package.json': pkg, 'scripts/a.sh': 'git push origin main\n' })[0], /git remote command/)
  assert.match(run({ 'package.json': pkg, 'scripts/a.sh': 'gh api -X DELETE x\n' })[0], /gh command/)
  assert.match(run({ 'package.json': pkg, 'scripts/a.sh': 'echo $SITE_CONNECTION_ENCRYPTION_KEY\n' })[0], /customer credentials/)
  assert.match(run({ 'package.json': pkg, 'scripts/a.sh': 'npx tsx scripts/gone.ts\n' })[0], /does not exist/)
  assert.match(
    run({
      'package.json': pkg,
      'scripts/a.sh': 'npx tsx scripts/b.ts\n',
      'scripts/b.ts': "import { x } from '@/lib/site-adapters/github-adapter'\n",
      'src/lib/site-adapters/github-adapter.ts': 'export const x = 1\n',
    })[0],
    /customer repository code/,
  )
  console.log('check-build-scripts-no-github: self-test passed')
}

if (process.argv.includes('--self-test')) selfTest()
else {
  const { problems, files } = checkBuild(ROOT)
  if (problems.length) {
    console.error('SEORANKO\'s build must never read or write a customer repository:')
    for (const p of problems) console.error(`  - ${p}`)
    process.exit(1)
  }
  console.log(`check-build-scripts-no-github: ${files.length} reachable files, no GitHub calls`)
}
