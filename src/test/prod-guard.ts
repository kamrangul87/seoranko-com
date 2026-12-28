/**
 * Tests must never reach production data.
 *
 * On 28 Dec 2026 a local run had the real Supabase keys loaded and one test
 * reached production. Two layers stop that:
 *   1. global-setup.ts refuses to start when the environment holds production access.
 *   2. setup-network.ts refuses any request to the production project, for a
 *      key or URL that arrives after start-up (a dotenv import, a literal).
 *
 * ALLOW_PROD_READONLY=1 opens reads only: writes and direct database URLs stay refused.
 */

export const PRODUCTION_PROJECT_REF = 'ddfboapzwclecbdjoqex'
export const ALLOW_FLAG = 'ALLOW_PROD_READONLY'
const SERVICE_KEY_NAME = /SERVICE_ROLE/i
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

type Env = Record<string, string | undefined>

function jwtPayload(value: string): { role?: string; ref?: string } | null {
  const m = /^eyJ[\w-]+\.([\w-]+)\.[\w-]+$/.exec(value.trim())
  if (!m) return null
  try {
    return JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8'))
  } catch {
    return null
  }
}

/** An address or bare ref, as opposed to prose that happens to mention the project. */
function pointsAtProduction(value: string): boolean {
  const v = value.trim()
  if (!v.includes(PRODUCTION_PROJECT_REF)) return false
  return !/\s/.test(v) || new RegExp(`://\\S*${PRODUCTION_PROJECT_REF}`).test(v)
}

/** Names (never values) of the variables that give access to production. */
export function productionAccessVars(env: Env): string[] {
  return Object.entries(env)
    .filter(([name, value]) => {
      if (!value?.trim()) return false
      if (SERVICE_KEY_NAME.test(name)) return true
      if (pointsAtProduction(value) || value.trim().startsWith('sb_secret_')) return true
      const jwt = jwtPayload(value)
      return jwt?.role === 'service_role' || jwt?.ref === PRODUCTION_PROJECT_REF
    })
    .map(([name]) => name)
    .sort()
}

export function readonlyAllowed(env: Env): boolean {
  return env[ALLOW_FLAG] === '1' || env[ALLOW_FLAG] === 'true'
}

export function assertTestEnvironmentSafe(env: Env): void {
  const vars = productionAccessVars(env)
  if (vars.length === 0) return
  if (readonlyAllowed(env)) {
    const dbUrls = vars.filter((v) => /^postgres(ql)?:/i.test(env[v] ?? ''))
    if (dbUrls.length === 0) return
    throw new Error(
      `Tests refused to start: ${dbUrls.join(', ')} is a direct database connection to production. ` +
        `${ALLOW_FLAG} covers read-only HTTP checks only.`,
    )
  }
  throw new Error(
    `Tests refused to start: these variables give access to production: ${vars.join(', ')}.\n` +
      `Run without them:\n  env ${vars.map((v) => `-u ${v}`).join(' ')} npm test\n` +
      `For a read-only check against production, set ${ALLOW_FLAG}=1 (writes stay blocked).`,
  )
}

/** Throws when a request would touch production in a way the environment doesn't allow. */
export function assertRequestAllowed(url: string, method: string, env: Env): void {
  if (!url.includes(PRODUCTION_PROJECT_REF)) return
  if (readonlyAllowed(env) && SAFE_METHODS.has(method.toUpperCase())) return
  throw new Error(`Test tried to ${method.toUpperCase()} the production database project. Refused.`)
}
