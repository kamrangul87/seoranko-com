/**
 * Site overview (/dashboard) copy. Kept separate from the page file so
 * owner-copy tests can scan it without pulling in client-only imports.
 */
export const DASHBOARD_OVERVIEW_COPY = {
  empty: {
    title: 'Add your first site',
    lead: 'Enter a domain to see which pages Google can reach, and what stops the rest.',
    how: 'It works on any public site. You don\'t need to connect anything to run the audit.',
    action: 'Add your first site',
    secondary: 'Check a public URL without adding it',
  },
  firstCrawl: {
    title: 'Run the first crawl',
    lead: 'The crawl reads your public pages the way a search engine does, then lists the problems it finds.',
    action: 'Go to Audit',
  },
  changes: {
    title: 'Since last crawl',
    noEarlier: 'This is the first finished crawl, so there is nothing to compare with yet.',
  },
  problems: {
    title: 'Problems to fix',
    none: 'No open problems on the pages we checked.',
  },
  metrics: {
    pages: 'Pages checked',
    blocking: 'Problems blocking indexing',
    verified: 'Fixes verified live',
    last: 'Last crawl',
  },
  passwordUpdated: 'Password updated. You are signed in.',
} as const
