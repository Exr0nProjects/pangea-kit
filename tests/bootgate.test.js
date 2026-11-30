// @vitest-environment node
// The boot smoke gate (lib/bootgate.mjs) on two tiny fixture pages: a clean one passes, one with a promise that blows the
// stack fails with the overflow text. Skipped without a Chrome on the machine.
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { bootGate, findChrome, formatBootGate } from '../lib/bootgate.mjs'

const chrome = findChrome()
const page = (script) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'bgfix-')); fs.writeFileSync(path.join(d, 'index.html'), `<!doctype html><html><body><div id=x>hi</div><script>${script}</script></body></html>`); return d }

describe.skipIf(!chrome)('boot smoke gate', () => {
  it('a clean page passes both loads (ResizeObserver noise is allowed)', async () => {
    const d = page(`document.getElementById('x').textContent='ok'; console.error('ResizeObserver loop completed with undelivered notifications.')`)
    const r = await bootGate(d, { waitMs: 800, chrome })
    expect(r.errors, formatBootGate(r)).toEqual([]); expect(r.ok).toBe(true); expect(r.loads.length).toBe(2)
  }, 30000)
  it('a stack overflow inside a promise fails the gate with the overflow text', async () => {
    const d = page(`function f(){f()}; Promise.resolve().then(f)`)
    const r = await bootGate(d, { waitMs: 800, chrome })
    expect(r.ok).toBe(false); expect(formatBootGate(r)).toMatch(/Maximum call stack/); expect(r.errors.some((e) => /stack overflow/.test(e.kind))).toBe(true)
  }, 30000)
  it('a console.error or a falsy app check fails', async () => {
    const r = await bootGate(page(`console.error('boom')`), { waitMs: 500, chrome }); expect(r.ok).toBe(false); expect(r.errors[0].kind).toBe('console.error')
    const r2 = await bootGate(page(`window.ready = false`), { waitMs: 500, chrome, extraChecks: ['window.ready'] }); expect(r2.ok).toBe(false); expect(r2.errors[0].kind).toBe('extraCheck')
  }, 40000)
})

// The deploy gate runs every suite under a fresh HOME (hermeticEnv). Two things used to break only there: raw Chrome with no login
// keychain waits on it for ever (bootGate now passes --use-mock-keychain), and the registry's `~/...` wrangler path expanded under the
// temp HOME (hermeticEnv now resolves it from the real home). Both are asserted here so a regression is red on a plain run too.
import { hermeticEnv } from '../lib/deploy/suites.mjs'
describe('hermetic suite environment', () => {
  it('hands the suite the registry and wrangler resolved from the real home, not the temp HOME', () => {
    const e = hermeticEnv(fs.mkdtempSync(path.join(os.tmpdir(), 'hh-')))
    expect(e.HOME).not.toBe(process.env.HOME)
    expect(e.QK_DEPLOY_REGISTRY).toBeTruthy(); expect(fs.existsSync(e.QK_DEPLOY_REGISTRY)).toBe(true)
    if (e.QK_WRANGLER) expect(e.QK_WRANGLER.startsWith(e.HOME)).toBe(false)
  })
  it.skipIf(!chrome)('bootGate passes with a fresh HOME (no login keychain)', async () => {
    const prev = process.env.HOME; process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'bghome-'))
    try { const r = await bootGate(page(`document.getElementById('x').textContent='ok'`), { waitMs: 800, chrome }); expect(r.ok, formatBootGate(r)).toBe(true) } finally { process.env.HOME = prev }
  }, 30000)
})
