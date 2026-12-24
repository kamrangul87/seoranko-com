/**
 * Hard wall-clock budget for a single crawl step (fetch / render / probe /
 * detectors). One hung page must never stall the tick.
 */

export class StepTimeoutError extends Error {
  readonly step: string
  readonly budgetMs: number

  constructor(step: string, budgetMs: number) {
    super(`step_timeout:${step}:${budgetMs}ms`)
    this.name = 'StepTimeoutError'
    this.step = step
    this.budgetMs = budgetMs
  }
}

export function isStepTimeoutError(err: unknown): err is StepTimeoutError {
  return err instanceof StepTimeoutError
}

/**
 * Race `work` against a timer. Does not cancel the underlying work (fetch
 * AbortSignal should be used where available); guarantees the await returns.
 */
/**
 * Like withStepTimeout, but the clock starts only when `work` calls `start()`
 * (e.g. once the host politeness slot is held). Waiting for a turn under a
 * robots Crawl-delay is not the request taking too long.
 */
export async function withStepTimeoutFromStart<T>(
  step: string,
  budgetMs: number,
  work: (start: () => void) => Promise<T>,
  /**
   * Backstop: give up after this long whether or not `start()` was called,
   * so work that hangs before its clock starts still returns.
   */
  backstopMs: number = budgetMs,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  let rejectTimeout: ((err: Error) => void) | undefined
  const timeout = new Promise<T>((_, reject) => {
    rejectTimeout = reject
  })
  const start = () => {
    if (timer !== undefined || !Number.isFinite(budgetMs) || budgetMs <= 0) return
    timer = setTimeout(() => rejectTimeout?.(new StepTimeoutError(step, budgetMs)), budgetMs)
  }
  const backstop =
    Number.isFinite(backstopMs) && backstopMs > 0
      ? setTimeout(() => rejectTimeout?.(new StepTimeoutError(step, Math.round(backstopMs))), Math.max(backstopMs, budgetMs))
      : undefined
  try {
    return await Promise.race([work(start), timeout])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    if (backstop !== undefined) clearTimeout(backstop)
  }
}

export async function withStepTimeout<T>(
  step: string,
  budgetMs: number,
  work: () => Promise<T>,
): Promise<T> {
  if (!Number.isFinite(budgetMs) || budgetMs <= 0) {
    return work()
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work(),
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          reject(new StepTimeoutError(step, budgetMs))
        }, budgetMs)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}
