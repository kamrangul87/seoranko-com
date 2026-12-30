# content__only_after_javascript

Status: READY — report-only
Topic: 75 of the issue register
Tier: A — raw HTML vs rendered DOM
Shared facts: R1–R32 in [`plumbing__pre_hydration_crawl_false_findings.md`](./plumbing__pre_hydration_crawl_false_findings.md)
Research date: 2026-12-30

---

## finding_code

`content/only-after-javascript`. Verdicts: `human-review-js-only-indexing`
(BLOCKS_INDEXING) and `human-review-js-only-content` (QUALITY, labelled
"AI crawlers may not see this").

## what_is_wrong

The HTML the server sends lacks content, links or head tags that the page has
after JavaScript has run, or states them differently. A crawler that runs no
JavaScript gets only the first version.

## primary_source

| Claim | Source |
|---|---|
| Google queues rendering separately from crawling | https://developers.google.com/search/docs/crawling-indexing/javascript/javascript-seo-basics |
| Server-side or pre-rendering is worth doing; "not all bots can run JavaScript" | same page |
| Set the canonical in the HTML; JavaScript must keep the same value | same page |
| When the HTML says noindex, Google may skip rendering, so JavaScript can't be relied on to remove it | same page |
| CCBot (Common Crawl) executes no JavaScript | https://commoncrawl.org/faq |

Read through search results on 2026-12-30: the hosts were not reachable from the
build environment. CI requests both URLs and requires HTTP 200.

**Not claimed.** OpenAI, Anthropic and Perplexity document their crawlers'
tokens but not whether they run JavaScript, and Apple says Applebot may render
pages. So the finding names only CCBot and says "may not see".
Google does see client-rendered content (R7, R10): never say it can't.

## threshold

Constants in `src/lib/crawl-render/page-facts.ts`:

| Constant | Value | Meaning |
|---|---|---|
| `RAW_WORDS_MIN_SHARE` | 0.30 | raw has less than this share of the rendered words |
| `MIN_EXTRA_RENDERED_WORDS` | 50 | and JavaScript adds at least this many words |
| `MIN_RENDERED_INTERNAL_LINKS` | 3 | rendered links needed before "no links in raw" counts |

The numbers are product decisions, not a vendor's.

## detect

Compare raw and rendered: visible words, title, H1, canonical, robots, internal
links. Structured data is shown but never triggers the finding.

- BLOCKS_INDEXING: noindex differs, the canonical names a different page, or
  the internal links exist only after rendering.
- QUALITY: less than 30% of the words in raw, or a different title or H1.

The crawl renders pages that look empty. The `js_content` phase then renders,
for this comparison only, the homepage, the watched pages and one page per
template, at most 25 per crawl. One finding per template: pages of one
client-side app (same mount node) are one template, other pages share one per
first path segment.

## false_positive_guards

1. A page that wasn't rendered, or whose render failed, is never judged. It is
   shown as "Not compared".
2. JavaScript adding a canonical that names the page itself is not a change.
3. Fewer than 50 added words never count (cookie notices, widgets).
4. No finding is resolved unless the same run compared the page again.
5. Title and H1 are compared without case and repeated spaces.

## fix

None automatic: it changes how a site is built. Advice names the framework only
when the HTML shows it (Next.js, Nuxt, Gatsby, Vite, React, Angular, Vue).
Never recommend dynamic rendering (R19, R21).

## postcondition

The page's raw HTML has at least 30% of the rendered words, the same title, H1,
canonical and robots rule, and its internal links, on a later crawl.

## idempotence, blast_radius, rollback

Not applicable: nothing is changed.

## verdict

`not_mechanically_fixable`. Report only.

## fixture

`src/lib/fix-strategies/topic-75/detect.test.ts`,
`src/lib/fix-strategies/findings-ui/crawl/js-content-phase.test.ts`.

## outcome_metric

Share of a site's key pages readable without JavaScript ("Readable by crawlers"
on the overview).

## Relation to other topics

- 67 (`crawl/raw-render-mismatch`) stays as internal evidence.
- 32 (`content/client-rendered-shell`) is shown only for pages that could not be
  rendered; a rendered page is judged here, on both versions.
