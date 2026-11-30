// @vitest-environment node
// The gate's harness-ready wait names its failure: a harness that sets a pre-rename __qk* global (zai3, 2026-11-21) used to die as an
// anonymous "page.waitForFunction: Timeout 15000ms exceeded" in the deploy log.
import { describe, expect, it } from 'vitest'
import { waitReady } from '../lib/editor/browser-check.mjs'

const pageWith = (globals, ready = false) => ({
  waitForFunction: async () => { if (!ready) throw new Error('page.waitForFunction: Timeout 15000ms exceeded.') },
  evaluate: async () => globals,
})

describe('waitReady', () => {
  it('passes when the harness set the flag', async () => { await expect(waitReady(pageWith([], true))).resolves.toBeUndefined() })
  it('says which flag it waited for, and which old-named globals the page has instead', async () => {
    await expect(waitReady(pageWith(['__qkReady', '__qkHarness']), { timeout: 15000 })).rejects.toThrow(/window\.__pangeaReady.*__qkReady, __qkHarness.*__pangea\* since 2026-11-18/)
  })
  it('carries the page errors it logged', async () => {
    await expect(waitReady(pageWith([]), { errors: ['boom at harness.js:3'] })).rejects.toThrow(/page errors: boom at harness\.js:3/)
  })
})
