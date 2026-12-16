import type { MetadataRoute } from 'next'
import { buildRobotsConfig } from '@/lib/public-site'

// Next's robots.ts convention — auto-served at /robots.txt.
// Lists https://www.seoranko.com/sitemap.xml; dashboard, API and auth paths
// are disallowed.
export default function robots(): MetadataRoute.Robots {
  return buildRobotsConfig()
}
