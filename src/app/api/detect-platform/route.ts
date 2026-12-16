import { NextRequest, NextResponse } from 'next/server'
import { requireSignedInUser } from '@/lib/require-signed-in-user'
import { detectCMS, PLATFORM_LABELS } from '@/lib/site-adapters/detect-cms'

/**
 * GET /api/detect-platform?domain=example.com
 *
 * Signed-in only. Wraps the single platform detector, detectCMS(), which sends
 * exactly one GET to the site's homepage. Always 200 with an explicit result:
 *   { ok: true, platform, name, hosting, httpStatus, signals }
 *   { ok: false, reason, httpStatus, message }
 * 400 only when `domain` is missing.
 */
export async function GET(req: NextRequest) {
  const auth = await requireSignedInUser()
  if (!auth.ok) return auth.response

  const domain = new URL(req.url).searchParams.get('domain')?.trim()
  if (!domain) {
    return NextResponse.json({ error: 'domain is required' }, { status: 400 })
  }

  const result = await detectCMS(domain)
  if (!result.ok) {
    return NextResponse.json({
      ok: false,
      domain: result.domain,
      reason: result.reason,
      httpStatus: result.httpStatus,
      message: result.message,
    })
  }
  return NextResponse.json({
    ok: true,
    domain: result.domain,
    platform: result.platform,
    name: PLATFORM_LABELS[result.platform],
    hosting: result.hosting,
    httpStatus: result.httpStatus,
    signals: result.signals,
  })
}
