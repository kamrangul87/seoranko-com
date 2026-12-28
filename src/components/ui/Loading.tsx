/** Loading placeholder with words for screen readers and for slow connections. */
export function Loading({ label, testId }: { label: string; testId?: string }) {
  return (
    <div
      role="status"
      data-testid={testId}
      className="rounded-card border border-line bg-surface p-6 text-reading text-subtle"
    >
      {label}
    </div>
  )
}
