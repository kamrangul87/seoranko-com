/**
 * Injectable GitHub ops for one-run Fix Agent.
 * Production uses the Contents API; tests inject FixtureGithubRepo.
 */

export type GithubPrCreds = {
  owner: string
  repo: string
  baseBranch?: string
  accessToken: string
}

export type GithubOps = {
  createBranch(input: {
    creds: GithubPrCreds
    branchName: string
  }): Promise<{ ok: true; baseSha: string } | { ok: false; error: string }>

  readFile(input: {
    creds: GithubPrCreds
    path: string
    ref: string
  }): Promise<{ ok: true; content: string; sha: string } | { ok: false; error: string }>

  commitFile(input: {
    creds: GithubPrCreds
    path: string
    content: string
    branchName: string
    message: string
  }): Promise<{ ok: true; commitSha: string } | { ok: false; error: string }>

  /**
   * Restore file content from before a commit (partial-failure isolation).
   * Does not remove the failed commit from history — adds a revert commit.
   */
  revertFileCommit(input: {
    creds: GithubPrCreds
    path: string
    branchName: string
    /** Content to restore (pre-failed-commit). */
    previousContent: string
    message: string
  }): Promise<{ ok: true; commitSha: string } | { ok: false; error: string }>

  ensurePullRequest(input: {
    creds: GithubPrCreds
    branchName: string
    title: string
    body: string
  }): Promise<
    | { ok: true; prNumber: number; prUrl: string; openedAt?: string | null }
    | { ok: false; error: string }
  >

  mergePullRequest(input: {
    creds: GithubPrCreds
    prNumber: number
  }): Promise<{ ok: true; mergeSha: string } | { ok: false; error: string }>

  /** Read PR state to detect manual merges/closures. */
  getPullRequest?(input: {
    creds: GithubPrCreds
    prNumber: number
  }): Promise<
    | {
        ok: true
        state: 'open' | 'closed'
        merged: boolean
        mergedSha?: string | null
        mergedAt?: string | null
      }
    | { ok: false; error: string }
  >

  /** Close a PR without merging (e.g. supersede a destructive fix-run PR). */
  closePullRequest?(input: {
    creds: GithubPrCreds
    prNumber: number
    comment?: string
  }): Promise<{ ok: true } | { ok: false; error: string }>

  /**
   * Resolve the preview deployment URL for the PR head (one poll).
   * Production must implement this via checkPreviewOnce — never a placeholder.
   * Return pending errors so the tick can stay on wait_preview.
   */
  waitForPreview?(input: {
    creds: GithubPrCreds
    prNumber: number
    /** Fix-run branch name (PR head). Required for live preview resolution. */
    branchName?: string | null
    pagePath?: string
    /**
     * Item commit SHA — resolve a deployment for this exact SHA, never an
     * earlier item's preview on the same PR branch.
     */
    commitSha?: string | null
  }): Promise<
    | { ok: true; previewUrl: string; sha: string }
    | { ok: false; error: string; pending?: boolean }
  >

  /**
   * One poll: production deployment for mergeSha is READY.
   * Caller stays on verify_production_next while pending.
   */
  waitForProductionDeploy?(input: {
    creds: GithubPrCreds
    mergeSha: string
  }): Promise<
    | { ok: true; detail: string; deploymentId?: string }
    | { ok: false; error: string; pending?: boolean }
  >
}

/** True when a stored preview URL is a fixture/placeholder host — never verify against it. */
export function isPlaceholderPreviewUrl(url: string | null | undefined): boolean {
  if (!url) return false
  try {
    const host = new URL(url).hostname.toLowerCase()
    return (
      host === 'preview.example.com' ||
      host === 'example.com' ||
      host.endsWith('.example.com') ||
      host === 'fixture.example' ||
      host.endsWith('.fixture.example')
    )
  } catch {
    return /preview\.example\.com|fixture\.example/i.test(url)
  }
}

const GH = 'https://api.github.com'

function ghHeaders(token: string) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'Content-Type': 'application/json',
  }
}

async function ghJson<T>(
  token: string,
  url: string,
  init?: RequestInit,
): Promise<{ ok: boolean; status: number; data: T; text: string }> {
  const res = await fetch(url, {
    ...init,
    headers: { ...ghHeaders(token), ...(init?.headers ?? {}) },
    signal: AbortSignal.timeout(30000),
  })
  const text = await res.text()
  let data = {} as T
  try {
    data = text ? (JSON.parse(text) as T) : ({} as T)
  } catch {
    /* non-JSON */
  }
  return { ok: res.ok, status: res.status, data, text }
}

export function createLiveGithubOps(): GithubOps {
  return {
    async createBranch({ creds, branchName }) {
      const { requireActiveCustomerWriteGate } = await import(
        '@/lib/customer-write-gate'
      )
      requireActiveCustomerWriteGate('fix-run.createBranch')
      const token = creds.accessToken
      const base = creds.baseBranch || 'main'
      const baseRef = await ghJson<{ object?: { sha?: string } }>(
        token,
        `${GH}/repos/${creds.owner}/${creds.repo}/git/ref/heads/${encodeURIComponent(base)}`,
      )
      if (!baseRef.ok || !baseRef.data.object?.sha) {
        return {
          ok: false,
          error: `Cannot read base branch ${base} (HTTP ${baseRef.status})`,
        }
      }
      const baseSha = baseRef.data.object.sha
      const createRef = await ghJson(
        token,
        `${GH}/repos/${creds.owner}/${creds.repo}/git/refs`,
        {
          method: 'POST',
          body: JSON.stringify({
            ref: `refs/heads/${branchName}`,
            sha: baseSha,
          }),
        },
      )
      if (
        !createRef.ok &&
        createRef.status !== 422 &&
        !/already exists/i.test(createRef.text)
      ) {
        return {
          ok: false,
          error: `Cannot create branch ${branchName}: ${createRef.text.slice(0, 300)}`,
        }
      }
      return { ok: true, baseSha }
    },

    async readFile({ creds, path, ref }) {
      const token = creds.accessToken
      const encoded = path.split('/').map(encodeURIComponent).join('/')
      const fileRes = await ghJson<{
        content?: string
        sha?: string
      }>(
        token,
        `${GH}/repos/${creds.owner}/${creds.repo}/contents/${encoded}?ref=${encodeURIComponent(ref)}`,
      )
      if (!fileRes.ok || !fileRes.data.sha) {
        return {
          ok: false,
          error: `Cannot read ${path} @ ${ref} (HTTP ${fileRes.status})`,
        }
      }
      const content = Buffer.from(fileRes.data.content ?? '', 'base64').toString(
        'utf-8',
      )
      return { ok: true, content, sha: fileRes.data.sha }
    },

    async commitFile({ creds, path, content, branchName, message }) {
      const { requireActiveCustomerWriteGate } = await import(
        '@/lib/customer-write-gate'
      )
      requireActiveCustomerWriteGate('fix-run.commitFile')
      const token = creds.accessToken
      const encoded = path.split('/').map(encodeURIComponent).join('/')
      const current = await this.readFile({ creds, path, ref: branchName })
      // Missing file → create (SPA per-page static HTML). Existing → update.
      if (current.ok && current.content === content) {
        return { ok: true, commitSha: current.sha }
      }
      if (!current.ok && !/HTTP 404/i.test(current.error)) {
        return current
      }
      const put = await ghJson<{ commit?: { sha?: string } }>(
        token,
        `${GH}/repos/${creds.owner}/${creds.repo}/contents/${encoded}`,
        {
          method: 'PUT',
          body: JSON.stringify({
            message,
            content: Buffer.from(content, 'utf-8').toString('base64'),
            ...(current.ok ? { sha: current.sha } : {}),
            branch: branchName,
          }),
        },
      )
      if (!put.ok) {
        return {
          ok: false,
          error: `Commit failed: ${put.text.slice(0, 400)}`,
        }
      }
      return {
        ok: true,
        commitSha: put.data.commit?.sha || 'unknown',
      }
    },

    async revertFileCommit({ creds, path, branchName, previousContent, message }) {
      return this.commitFile({
        creds,
        path,
        content: previousContent,
        branchName,
        message,
      })
    },

    async ensurePullRequest({ creds, branchName, title, body }) {
      const { requireActiveCustomerWriteGate } = await import(
        '@/lib/customer-write-gate'
      )
      requireActiveCustomerWriteGate('fix-run.ensurePullRequest')
      const token = creds.accessToken
      const base = creds.baseBranch || 'main'
      const existing = await ghJson<
        Array<{ html_url: string; number: number; created_at?: string }>
      >(
        token,
        `${GH}/repos/${creds.owner}/${creds.repo}/pulls?state=open&head=${encodeURIComponent(
          `${creds.owner}:${branchName}`,
        )}&base=${encodeURIComponent(base)}`,
      )
      if (existing.ok && Array.isArray(existing.data) && existing.data[0]) {
        return {
          ok: true,
          prNumber: existing.data[0].number,
          prUrl: existing.data[0].html_url,
          openedAt: existing.data[0].created_at ?? null,
        }
      }
      const pr = await ghJson<{ html_url?: string; number?: number; created_at?: string }>(
        token,
        `${GH}/repos/${creds.owner}/${creds.repo}/pulls`,
        {
          method: 'POST',
          body: JSON.stringify({
            title,
            body,
            head: branchName,
            base,
            draft: false,
          }),
        },
      )
      if (!pr.ok || !pr.data.html_url || pr.data.number == null) {
        // 422 A pull request already exists — re-list and return it.
        if (/already exists|422/i.test(pr.text)) {
          const again = await ghJson<
            Array<{ html_url: string; number: number; created_at?: string }>
          >(
            token,
            `${GH}/repos/${creds.owner}/${creds.repo}/pulls?state=open&head=${encodeURIComponent(
              `${creds.owner}:${branchName}`,
            )}&base=${encodeURIComponent(base)}`,
          )
          if (again.ok && again.data[0]) {
            return {
              ok: true,
              prNumber: again.data[0].number,
              prUrl: again.data[0].html_url,
              openedAt: again.data[0].created_at ?? null,
            }
          }
        }
        return {
          ok: false,
          error: `PR open failed: ${pr.text.slice(0, 400)}`,
        }
      }
      return {
        ok: true,
        prNumber: pr.data.number,
        prUrl: pr.data.html_url,
        openedAt: pr.data.created_at ?? null,
      }
    },

    async closePullRequest({ creds, prNumber, comment }) {
      const { requireActiveCustomerWriteGate } = await import(
        '@/lib/customer-write-gate'
      )
      requireActiveCustomerWriteGate('fix-run.closePullRequest')
      const token = creds.accessToken
      if (comment?.trim()) {
        await ghJson(
          token,
          `${GH}/repos/${creds.owner}/${creds.repo}/issues/${prNumber}/comments`,
          {
            method: 'POST',
            body: JSON.stringify({ body: comment }),
          },
        )
      }
      const res = await ghJson(
        token,
        `${GH}/repos/${creds.owner}/${creds.repo}/pulls/${prNumber}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ state: 'closed' }),
        },
      )
      if (!res.ok) {
        return { ok: false, error: `PR close failed: ${res.text.slice(0, 400)}` }
      }
      return { ok: true }
    },

    async mergePullRequest({ creds, prNumber }) {
      const { requireActiveCustomerWriteGate } = await import(
        '@/lib/customer-write-gate'
      )
      requireActiveCustomerWriteGate('fix-run.mergePullRequest')
      const token = creds.accessToken
      const res = await ghJson<{ sha?: string }>(
        token,
        `${GH}/repos/${creds.owner}/${creds.repo}/pulls/${prNumber}/merge`,
        {
          method: 'PUT',
          body: JSON.stringify({ merge_method: 'merge' }),
        },
      )
      if (!res.ok) {
        return { ok: false, error: `Merge failed: ${res.text.slice(0, 400)}` }
      }
      return { ok: true, mergeSha: res.data.sha || 'merged' }
    },

    async getPullRequest({ creds, prNumber }) {
      const token = creds.accessToken
      const res = await ghJson<{
        state?: string
        merged_at?: string | null
        merge_commit_sha?: string | null
      }>(token, `${GH}/repos/${creds.owner}/${creds.repo}/pulls/${prNumber}`)
      if (!res.ok) return { ok: false, error: `PR read failed: ${res.text.slice(0, 400)}` }
      const state = String(res.data.state || 'open') as 'open' | 'closed'
      const mergedAt = res.data.merged_at ?? null
      const mergedSha = res.data.merge_commit_sha ?? null
      // Do not treat merge_commit_sha as proof of merge — GitHub provides a test-merge
      // SHA on open PRs. Only merged_at (non-null) confirms a merge here.
      const merged = Boolean(mergedAt)
      return {
        ok: true,
        state,
        merged,
        mergedSha: mergedSha || null,
        mergedAt: mergedAt || null,
      }
    },

    /**
     * Same mechanism as per-finding verify (wait-vercel-deploy.checkPreviewOnce):
     * GitHub Deployments → commit status / check-run → vercel[bot] PR comment.
     * One poll per tick — caller stays on wait_preview while pending.
     */
    async waitForPreview({ creds, prNumber, branchName, commitSha }) {
      const { checkPreviewOnce } = await import(
        '../fix-flow/wait-vercel-deploy'
      )
      let branch = branchName?.trim() || ''
      if (!branch) {
        const pr = await ghJson<{ head?: { ref?: string } }>(
          creds.accessToken,
          `${GH}/repos/${creds.owner}/${creds.repo}/pulls/${prNumber}`,
        )
        branch = pr.data.head?.ref?.trim() || ''
      }
      if (!branch) {
        return {
          ok: false,
          pending: true,
          error: `Cannot resolve PR #${prNumber} head branch for preview`,
        }
      }
      const once = await checkPreviewOnce({
        owner: creds.owner,
        repo: creds.repo,
        branchName: branch,
        accessToken: creds.accessToken,
        prNumber,
        fetchImpl: fetch,
        commitSha,
      })
      if (once.ok) {
        if (isPlaceholderPreviewUrl(once.previewUrl)) {
          return {
            ok: false,
            error: 'Preview resolver returned a placeholder host — refusing',
          }
        }
        return {
          ok: true,
          previewUrl: once.previewUrl,
          sha: once.sha || String(commitSha || '').trim(),
        }
      }
      return {
        ok: false,
        pending: once.pending !== false,
        error: once.error,
      }
    },

    async waitForProductionDeploy({ creds, mergeSha }) {
      const { checkProductionDeployOnce } = await import(
        '../fix-flow/wait-vercel-deploy'
      )
      const once = await checkProductionDeployOnce({
        owner: creds.owner,
        repo: creds.repo,
        mergeSha,
        accessToken: creds.accessToken,
        fetchImpl: fetch,
        requireDeploymentId: true,
      })
      if (once.ok) {
        return { ok: true, detail: once.detail, deploymentId: once.deploymentId }
      }
      return {
        ok: false,
        pending: once.pending !== false,
        error: once.error,
      }
    },
  }
}
