// The lost-tap oracle and the touch mode of the fuzz (lib/testing/tap-fuzz.mjs), proven by a planted bug: the shop's Lights card
// (2026-11-29) rebuilt itself on a 0 ms timer after pointerup, so on a phone the button under the finger was gone before the tap's
// click came, and every tap did nothing; a mouse click (dispatched in the same task as mouseup) and el.click() both still worked,
// which is why every desktop and happy-dom test was green. A check that stays green with its bug planted proves nothing.
import { describe, expect, it, beforeAll, afterAll } from 'vitest'
import { createServer } from 'node:http'
import { fuzzUrl, LOST_TAP } from '../lib/testing/tap-fuzz.mjs'
import { loadPlaywright } from '../lib/editor/browser-check.mjs'

// One card with three buttons. `bug=1`: pointerdown marks a drag, pointerup schedules a rebuild of the card with setTimeout 0 (the
// shop's band-aid against redrawing under a dragging finger). `bug=0`: the same rebuild, but buttons are patched in place (kept by key).
const PAGE = (bug, press) => `<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><title>t</title>
<div id=card></div><p id=out>none</p>
<script>
const card = document.getElementById('card'), out = document.getElementById('out');
let dragging = false, hits = 0;
const make = (k) => { const b = document.createElement('button'); b.dataset.k = k; b.textContent = k; b.onclick = () => { hits++; out.textContent = k + ' ' + hits; }; return b; };
function paint() {
  ${bug ? "card.replaceChildren(...['On', 'Off', 'Bay'].map(make));" : "for (const k of ['On', 'Off', 'Bay']) if (!card.querySelector('[data-k=\"' + k + '\"]')) card.append(make(k));"}
}
paint();
card.addEventListener('pointerdown', () => { dragging = true; }, true);
addEventListener('pointerup', () => { if (!dragging) return; dragging = false; setTimeout(paint, 0); });
${press ? "card.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); hits++; out.textContent = 'press ' + hits; });" : ''}
</script>`

let srv, origin, browser
beforeAll(async () => {
  srv = createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end(PAGE(req.url.includes('bug=1'), req.url.includes('press=1'))) })
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok))
  origin = `http://127.0.0.1:${srv.address().port}`
  browser = await (await loadPlaywright()).chromium.launch({ headless: true })
})
afterAll(async () => { await browser?.close(); srv?.close() })

describe('tap-fuzz lost-tap oracle (real Chromium)', () => {
  it('PLANTED: rebuild on pointerup with setTimeout 0 is red under touch, with the lost-tap message', async () => {
    const r = await fuzzUrl(`${origin}/?bug=1`, { browser, modes: ['touch'], random: 0 })
    expect(r.ok).toBe(false)
    expect(r.runs[0].lost).toBeGreaterThan(0)
    expect(r.runs[0].errors[0].kind).toBe('lost-tap')
    expect(r.failures[0]).toContain(LOST_TAP)
  }, 60_000)
  it('the same bug is green with a mouse: why desktop tests missed it (and why the gate runs both)', async () => {
    const r = await fuzzUrl(`${origin}/?bug=1`, { browser, modes: ['mouse'], random: 0 })
    expect(r.runs[0].clicks).toBe(3)
    expect(r.runs[0].lost).toBe(0)
  }, 60_000)
  it('fixed twin (controls kept in place) is green in both modes, and every tap landed', async () => {
    const r = await fuzzUrl(`${origin}/?bug=0`, { browser, modes: ['mouse', 'touch'], random: 5 })
    expect(r.failures).toEqual([])
    expect(r.runs.map((x) => x.input)).toEqual(['mouse', 'touch'])
    for (const run of r.runs) { expect(run.clicks).toBeGreaterThanOrEqual(3); expect(run.lost).toBe(0) }
  }, 60_000)
  it('a control that takes the press (preventDefault on pointerdown, acting there) owes no click: not a lost tap', async () => {
    const r = await fuzzUrl(`${origin}/?bug=1&press=1`, { browser, modes: ['mouse', 'touch'], random: 0 })
    expect(r.failures).toEqual([])
  }, 60_000)
  it('touch mode refuses a context without touch instead of silently skipping every tap', async () => {
    const { clickFuzz } = await import('../lib/testing/tap-fuzz.mjs')
    const ctx = await browser.newContext(); const page = await ctx.newPage(); await page.goto(`${origin}/?bug=0`)
    await expect(clickFuzz(page, { input: 'touch', random: 0 })).rejects.toThrow(/needs a touch context/)
    await ctx.close()
  }, 30_000)
})
