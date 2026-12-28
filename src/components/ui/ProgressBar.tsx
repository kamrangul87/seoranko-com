/** Determinate progress. `idle` = the work has ended; the bar keeps its length in slate. */
export function ProgressBar({
  percent,
  label,
  idle,
}: {
  percent: number
  label: string
  idle?: boolean
}) {
  const value = Math.max(0, Math.min(100, Math.round(percent)))
  return (
    <div
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value}
      aria-label={label}
      className="h-2 w-full overflow-hidden rounded-full bg-line"
    >
      <div
        className={`h-full rounded-full transition-[width] duration-500 ${idle ? 'bg-info' : 'bg-working'}`}
        style={{ width: `${value}%` }}
      />
    </div>
  )
}
