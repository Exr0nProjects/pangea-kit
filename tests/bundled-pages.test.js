// The bundled-page e2e (lib/testing/bundled-pages.mjs) and its lint (lib/testing/injected-helpers.mjs), proven by planted bugs
// (zai3, 2026-11-21: the share sheet's Links panel printed "__name is not defined": a page script built with `${fn.toString()}`
// worked in every unbundled test and threw only in the wrangler bundle). A check that stays green with its bug planted proves nothing.
import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import { bundleWorker, declaredPageFunctions, mulberry32 } from '../lib/testing/bundled-pages.mjs'
import { injectedFunctions, checkInjected } from '../lib/testing/injected-helpers.mjs'
import { injectFn } from '../lib/inject.js'

const FIX = join(import.meta.dirname, 'fixtures/bundled-app')
// the gate runs in plain node (the bundle is imported as a native module, which vitest's own loader cannot do), so the test does the same
const LIB = pathToFileURL(join(import.meta.dirname, '../lib/testing/bundled-pages.mjs')).href
const run = async (entry) => {
  const cfg = JSON.stringify({ bundled: { entry, config: 'wrangler.jsonc', world: 'world.mjs', pageSources: [], seed: 7, random: 12 } })
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `import { bundledPageGate } from ${JSON.stringify(LIB)}; const r = await bundledPageGate(${JSON.stringify(FIX)}, JSON.parse(${JSON.stringify(cfg)})); console.log('@@' + JSON.stringify(r));`], { maxBuffer: 1 << 24, timeout: 230_000 })
  return JSON.parse(stdout.split('@@').pop())
}

describe('injectFn', () => {
  it('rejects a non-function', () => { expect(() => injectFn('x')).toThrow(TypeError) })
  it('evaluates to the function itself', () => { const f = (a) => a * 2; expect(new Function(`return ${injectFn(f)}`)()(4)).toBe(8) })
  it('a bundled function (inner __name call) runs once injected', () => {
    const bundled = function () { return typeof __name }; // eslint-disable-line no-undef
    expect(new Function(`return ${injectFn(bundled)}`)()()).toBe('function')
  })
})

describe('injected-helpers lint', () => {
  it('flags a bare toString() injection into a template, with its line', () => {
    const f = injectedFunctions('const a = 1;\nconst page = `<script>(${inlineTitle.toString()})(el)</script>`;')
    expect(f).toHaveLength(1)
    expect(f[0].line).toBe(2)
  })
  it('flags String(fn) and dotted names', () => {
    expect(injectedFunctions('x = `${String(fn)}`')).toHaveLength(1)
    expect(injectedFunctions('x = `${kit.fns.pick.toString()}`')).toHaveLength(1)
  })
  it('accepts injectFn', () => { expect(injectedFunctions('x = `const t = ${injectFn(inlineTitle)};`')).toHaveLength(0) })
  it('accepts a bare injection that defines __name just before it', () => { expect(injectedFunctions('x = `const __name=(f)=>f;\nconst t=(${fn.toString()});`')).toHaveLength(0) })
  it('ignores comments', () => { expect(injectedFunctions('// `${fn.toString()}` is the bug\nconst ok = 1;')).toHaveLength(0) })
  it('checkInjected reads the listed files and names a missing one', () => {
    expect(checkInjected(FIX, ['worker-bad.js']).ok).toBe(false)
    expect(checkInjected(FIX, ['worker-good.js']).ok).toBe(true)
    expect(checkInjected(FIX, ['nope.js']).violations[0].text).toMatch(/missing/)
  })
})

describe('declaredPageFunctions', () => {
  it('lists every exported xxxPage function or const', () => {
    expect(declaredPageFunctions(join(import.meta.dirname, '..'), [])).toEqual([])
  })
})

describe('mulberry32', () => { it('is deterministic per seed', () => { const a = mulberry32(7), b = mulberry32(7); expect([a(), a(), a()]).toEqual([b(), b(), b()]) }) })

describe('bundled-page gate (real wrangler bundle, real Chromium)', () => {
  it('bundles with keepNames: the helper that broke production is in the bundle', () => {
    const b = bundleWorker(FIX, { entry: 'worker-good.js' })
    expect(b.helpers.name).toBe(true)
  }, 180_000)
  it('PLANTED: a bare fn.toString() injection is red (pageerror: __name is not defined)', async () => {
    const r = await run('worker-bad.js')
    expect(r.ok).toBe(false)
    expect(r.pages[0].errors.map((e) => e.text).join('|')).toMatch(/__name is not defined/)
  }, 240_000)
  it('PLANTED: a control that throws only when pressed is red (the fuzz presses it)', async () => {
    const r = await run('worker-boom.js')
    expect(r.ok).toBe(false)
    expect(r.pages[0].errors.some((e) => /nope|not defined/.test(e.text) && /boom/.test(e.at))).toBe(true)
  }, 240_000)
  it('clean twin (injectFn) is green and the fuzz pressed the controls', async () => {
    const r = await run('worker-good.js')
    expect(r.failures).toEqual([])
    expect(r.ok).toBe(true)
    expect(r.pages[0].signatures).toBeGreaterThanOrEqual(2) // the fixed button and the injected widget's button
    expect(r.pages[0].clicks).toBeGreaterThan(2)
    expect(r.pages.map((p) => p.input)).toEqual(['mouse', 'touch']) // every page is fuzzed with touch too (P33)
    expect(r.pages[1].clicks).toBeGreaterThan(2)
  }, 240_000)
})

describe('clickFuzz: a page it cannot come back to is trimmed, never a page error', () => {
  it('a reopen that the app refuses (a redirect during the open) trims the fuzz', async () => {
    const { createServer } = await import('node:http')
    const { loadPlaywright, launchGateBrowser } = await import('../lib/editor/browser-check.mjs')
    const { clickFuzz } = await import('../lib/testing/bundled-pages.mjs')
    let hits = 0
    const srv = createServer((req, res) => {
      if (req.url === '/') { hits++; if (hits > 1) { res.writeHead(302, { location: '/elsewhere' }); res.end(); return } res.setHeader('content-type', 'text/html'); res.end('<button onclick="location.href=\'/gone\'">leave</button>'); return }
      res.setHeader('content-type', 'text/html'); res.end('<p>there</p>')
    })
    await new Promise((ok) => srv.listen(0, '127.0.0.1', ok))
    const { chromium } = await loadPlaywright(); const browser = await launchGateBrowser(chromium)
    try {
      const page = await browser.newPage(); await page.goto(`http://127.0.0.1:${srv.address().port}/`)
      const err = await clickFuzz(page, { random: 0, reopen: async () => { throw new Error('page.goto: Navigation to "/login" is interrupted by another navigation to "/"') } }).then(() => null, (e) => e)
      expect(err?.trim).toBe(true); expect(err.message).toMatch(/could not reopen .*interrupted by another navigation/)
    } finally { await browser.close(); srv.close() }
  }, 60000)
})
