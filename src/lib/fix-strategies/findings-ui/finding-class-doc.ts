/**
 * Renders docs/FINDINGS-CLASSIFICATION.md from FINDING_CLASSIFICATION.
 * `npm run docs:findings-classification` writes it; a test keeps them equal.
 */
import { FINDING_CLASSIFICATION, FINDING_CLASS_LABEL, type FindingClass } from './finding-class'

const ORDER: FindingClass[] = ['BLOCKS_INDEXING', 'QUALITY', 'ENHANCEMENT', 'NOT_A_FINDING', 'TOOL_LIMITATION']

function cell(s: string): string {
  return s.replace(/\|/g, '\\|').replace(/\n/g, ' ')
}

export function renderFindingsClassificationDoc(): string {
  const lines: string[] = []
  lines.push('# Findings classification')
  lines.push('')
  lines.push('> Generated from `src/lib/fix-strategies/findings-ui/finding-class.ts` — edit the table there and run `npm run docs:findings-classification`. A test fails if this file and the table disagree.')
  lines.push('')
  lines.push('Product promise: *"Finds the technical problems that stop Google indexing your site properly, fixes them, and proves the fix is live."*')
  lines.push('')
  lines.push('| Class | Meaning | Shown as |')
  lines.push('|---|---|---|')
  lines.push('| **BLOCKS_INDEXING** | Stops crawling, indexing, canonicalisation or rendering. | The only class that can be actionable: **Ready to fix** / **Needs you**. |')
  lines.push('| **QUALITY** | Real, but Google still crawls and indexes the page. | Informational, collapsed by default. |')
  lines.push('| **ENHANCEMENT** | Optional structured data / rich-result markup. | Informational, collapsed by default. |')
  lines.push('| **NOT_A_FINDING** | Checked, but not something Google Search asks for (legal compliance, tags Google ignores). | Never shown to customers: engineering view only. |')
  lines.push('| **TOOL_LIMITATION** | SEORANKO couldn\'t measure something. | Never a site finding: listed under "Couldn\'t be measured" in the run\'s coverage note. |')
  lines.push('')
  lines.push('Rules applied everywhere (`classifyFindingBucket`):')
  lines.push('')
  lines.push('- A finding is actionable only if its code is BLOCKS_INDEXING **and** its verdict is an actionable one (`auto-*`, `human-review*`, `observation-*` or a dossier verdict). Verdicts that are already informational stay informational.')
  lines.push('- "Needs you" and "Blocks indexing" list BLOCKS_INDEXING findings only, whatever the verdict or the stored surface class says.')
  lines.push('- Unknown codes are QUALITY, never actionable.')
  lines.push('- Verdicts meaning "couldn\'t measure" (`*-unreadable-dimensions`, `indeterminate-*`, `human-review-indeterminate`, `client_only-limited`) are TOOL_LIMITATION whatever the code.')
  lines.push('- Non-blocking findings with the same cause on many pages (same code, verdict and detail — one template or markup block) are one finding that "affects N pages".')
  lines.push('')
  for (const cls of ORDER) {
    const rows = FINDING_CLASSIFICATION.filter(
      (e) => e.cls === cls || Object.values(e.verdictClass ?? {}).includes(cls),
    )
    lines.push(`## ${cls} — ${FINDING_CLASS_LABEL[cls]}`)
    lines.push('')
    if (cls === 'TOOL_LIMITATION') {
      lines.push('Verdict-level only (see the codes below and the rules above).')
      lines.push('')
    }
    lines.push('| Code | Topic | Customer title | Why (indexing) | Verdict exceptions | Primary source |')
    lines.push('|---|---|---|---|---|---|')
    for (const e of rows) {
      const ex = Object.entries(e.verdictClass ?? {})
        .map(([v, c]) => `\`${v}\` → ${c}`)
        .join('; ')
      const note = e.note ? ` ${e.note}` : ''
      lines.push(
        `| \`${e.kind}\` | ${e.topicIds.join(', ')} | ${cell(e.title)} | ${cell(e.why)} | ${cell(ex + note) || '—'} | [${cell(e.source.title)}](${e.source.url}) |`,
      )
    }
    lines.push('')
  }
  return lines.join('\n')
}
