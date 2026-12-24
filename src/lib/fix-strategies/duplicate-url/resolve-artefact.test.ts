import { describe, expect, it } from 'vitest'
import { resolveDuplicateUrlArtefactPath } from './resolve-artefact'

describe('resolveDuplicateUrlArtefactPath', () => {
  it('prefers next.config when present in repo files', () => {
    expect(
      resolveDuplicateUrlArtefactPath({
        repoFiles: ['package.json', 'next.config.mjs', 'vercel.json'],
      }),
    ).toBe('next.config.mjs')
  })

  it('uses vercel.json when repo has no next.config', () => {
    expect(
      resolveDuplicateUrlArtefactPath({
        repoFiles: ['vite.config.ts', 'vercel.json', 'index.html'],
      }),
    ).toBe('vercel.json')
  })

  it('never assumes Vercel from non-Next HTML: generic server config', () => {
    expect(
      resolveDuplicateUrlArtefactPath({
        htmlSamples: ['<!doctype html><html><body>Vite SPA</body></html>'],
      }),
    ).toBe('server-config')
  })

  it('WordPress and Shopify point at their own URL settings', () => {
    expect(
      resolveDuplicateUrlArtefactPath({ htmlSamples: ['<link rel="stylesheet" href="/wp-content/themes/x/style.css">'] }),
    ).toBe('wordpress:permalink-settings')
    expect(
      resolveDuplicateUrlArtefactPath({ htmlSamples: ['<script src="https://cdn.shopify.com/s/files/x.js"></script>'] }),
    ).toBe('shopify:url-settings')
  })

  it('infers next.config.js from Next HTML markers', () => {
    expect(
      resolveDuplicateUrlArtefactPath({
        htmlSamples: ['<script id="__NEXT_DATA__" type="application/json">{}</script>'],
      }),
    ).toBe('next.config.js')
  })

  it('defaults to next.config.js only when there is no HTML or repo context at all', () => {
    expect(resolveDuplicateUrlArtefactPath()).toBe('next.config.js')
  })
})
