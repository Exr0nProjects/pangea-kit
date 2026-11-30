// Seeded click/tap fuzz with a lost-tap oracle, usable on any page (2026-11-29, after the shop's Lights card: on a phone every
// button in the Whole floor card showed its hover and did nothing, while every desktop and happy-dom test was green).
//
// What went wrong there: the card was rebuilt (replaceChildren) on a 0 ms timer after pointerup. A mouse click is dispatched by the
// browser right after mouseup, in the same input task, so no timer runs in between and the click lands. A touch tap's click comes from
// the gesture recogniser in a LATER task: the timer ran first, the button under the finger was already detached, and the click never
// reached it. Synthetic `el.click()` (happy-dom, eval) fires no pointer events at all, so it cannot see this either.
//
// So the fuzz runs in two input modes, `mouse` (page.click) and `touch` (page.tap in a mobile context: hasTouch, isMobile), and for
// every control it presses it arms a capture-phase recorder: if the pointerdown reached the control but its click did not (the control
// was replaced or detached in between, or the click went somewhere else), that is a page error (unless the press was taken with
// preventDefault on pointerdown/mousedown/touchstart: such a control acts on press and owes no click):
//   "tap lost: control replaced between pointerdown and click".
// Proven by a planted bug in tests/tap-fuzz.test.js (rebuild on pointerup with setTimeout 0: touch must go red, the fixed twin green).
//
// Standalone: `fuzzUrl(url, { modes: ['mouse', 'touch'] })`, or the CLI `bin/tap-fuzz.mjs URL [--modes mouse,touch] [--json]`.
// The bundled-page gate (bundled-pages.mjs) uses clickFuzz from here for both modes.
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const mulberry32 = (seed) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

/** Browser context options for the touch mode: a phone (coarse pointer, touch events, mobile viewport meta honoured). */
export const TOUCH_CONTEXT = Object.freeze({ hasTouch: true, isMobile: true, viewport: Object.freeze({ width: 390, height: 844 }), deviceScaleFactor: 3 });
export const MOUSE_CONTEXT = Object.freeze({ viewport: Object.freeze({ width: 1280, height: 900 }) });
export const LOST_TAP = 'tap lost: control replaced between pointerdown and click';

export const CANDIDATES = 'button, [role=button], [role=menuitem], [role=menuitemradio], [role=menuitemcheckbox], [role=tab], [role=switch], summary, a[href], [aria-haspopup], input[type=checkbox], input[type=radio], select, [data-act], [data-action]';

/** Playwright from QK_PLAYWRIGHT_FROM, the given dirs, this kit, then the host-app webchat. */
export function loadPlaywright(from = []) {
  const dirs = [process.env.QK_PLAYWRIGHT_FROM, ...[from].flat(), import.meta.dirname, join(homedir(), 'projects/host-app/lib/host-app/webchat')].filter(Boolean);
  for (const dir of dirs) {
    for (const name of ['playwright', 'playwright-core']) {
      try { return createRequire(join(dir, 'x.js'))(name); } catch { /* next */ }
    }
  }
  throw new Error(`tap-fuzz: playwright not found (looked from ${dirs.join(', ')}); set QK_PLAYWRIGHT_FROM`);
}

/** Tag every visible, enabled, new control with data-qkfz and return [{ n, sig }] (sig: what it is, stable across runs). */
export function tagControls(page, all) {
  return page.evaluate(({ sel, all }) => {
    window.__qkfz ??= 0;
    const out = [];
    for (const el of document.querySelectorAll(sel)) {
      if (!all && el.hasAttribute('data-qkfz')) continue;
      const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
      if (r.width < 1 || r.height < 1 || cs.visibility === 'hidden' || cs.display === 'none' || cs.pointerEvents === 'none') continue;
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
      if (el.tagName === 'A' && (/^(mailto|tel|javascript):/.test(el.getAttribute('href') || '') || el.target === '_blank')) continue;
      if (!el.hasAttribute('data-qkfz')) el.setAttribute('data-qkfz', String(++window.__qkfz));
      const row = el.closest('[data-id]')?.getAttribute('data-id') || '';
      const sig = [el.tagName, el.id, el.getAttribute('role') || '', el.getAttribute('aria-label') || '', el.getAttribute('data-act') || el.getAttribute('data-action') || '', (el.innerText || el.value || el.getAttribute('title') || '').trim().slice(0, 30), row ? 'row' : ''].join('|');
      out.push({ n: el.getAttribute('data-qkfz'), sig });
    }
    return out;
  }, { sel: CANDIDATES, all });
}

// ---- the lost-tap oracle (runs in the page) --------------------------------------------------------------------------------------------
// Installed on demand (idempotent, survives nothing across navigations, so every press re-installs). arm(n) points it at one control;
// take() says whether that control got a pointerdown and whether its click reached it.
function armTap(n) {
  const w = window;
  if (!w.__qkTap) {
    const st = w.__qkTap = { el: null, down: false, clicked: false, stray: null, detachedAtClick: null };
    const inEl = (ev) => !!st.el && ev.composedPath().includes(st.el);
    const say = (t) => t ? `${t.tagName || t.nodeName}${t.id ? '#' + t.id : ''}${t.textContent ? ' "' + t.textContent.trim().slice(0, 24) + '"' : ''}` : 'nothing';
    addEventListener('pointerdown', (ev) => { if (inEl(ev)) { st.down = true; st.clicked = false; st.stray = null; st.downs = [ev]; } }, true);
    // A control that takes the gesture on press (preventDefault on pointerdown, mousedown or touchstart: an editor glyph, a drag handle)
    // has acted already and owes no click; the Event objects are kept and read after dispatch, so stopPropagation cannot hide it.
    for (const t of ['mousedown', 'touchstart']) addEventListener(t, (ev) => { if (st.down && inEl(ev)) st.downs.push(ev); }, { capture: true, passive: false });
    addEventListener('click', (ev) => {
      if (!st.down || st.clicked) return;
      if (inEl(ev)) st.clicked = true; else if (!st.stray) { st.stray = say(ev.target); st.detachedAtClick = !st.el.isConnected; }
    }, true);
  }
  const st = w.__qkTap;
  Object.assign(st, { el: document.querySelector(`[data-qkfz="${n}"]`), down: false, clicked: false, stray: null, detachedAtClick: null, downs: [] });
  return !!st.el;
}
function takeTap() {
  const st = window.__qkTap;
  if (!st || !st.el) return null;
  const r = { down: st.down, clicked: st.clicked, stray: st.stray, connected: st.el.isConnected, taken: (st.downs || []).some((e) => e.defaultPrevented) };
  st.el = null; st.down = false;
  return r;
}

/**
 * Press every control on `page`, then `random` seeded random actions. Errors land in `sink` (array of { kind, text, at }) when given,
 * and via watchPage otherwise. `input`: 'mouse' (page.click) or 'touch' (page.tap; the page's context must have hasTouch).
 * Returns { input, clicks, skipped, signatures, lost }.
 * After a click that navigated away the page is re-opened at its starting URL and `ready(page)` runs again; when that fails (the click signed out or
 * deleted what the page showed) `reopen(page)` makes the page from scratch.
 */
export async function clickFuzz(page, { input = 'mouse', seed = 7, random = 20, maxClicks = 25, maxReopens = 3, budgetMs = 60_000, actionMs = 3000, settleMs = 60, clickWaitMs = 500, ready, reopen, setAt = () => {}, sink = null } = {}) {
  if (input !== 'mouse' && input !== 'touch') throw new Error(`clickFuzz: input must be mouse or touch, not ${input}`);
  if (input === 'touch') {
    const touch = await page.evaluate(() => navigator.maxTouchPoints > 0 && matchMedia('(pointer: coarse)').matches);
    if (!touch) throw new Error('clickFuzz: touch mode needs a touch context (newContext({ ...TOUCH_CONTEXT })); this page has a fine pointer and no touch points');
  }
  const rnd = mulberry32(seed); let start = page.url(), reopens = 0;
  const until = Date.now() + budgetMs, over = () => Date.now() > until; // a hard wall-clock budget per page: the fuzz can trim itself, never hang
  let clicks = 0, skipped = 0, lost = 0, label = '';
  const done = new Set();
  const report = (text) => { lost++; if (sink) sink.push({ kind: 'lost-tap', text, at: `${input} ${label}` }); };
  page.on('dialog', (d) => { (d.type() === 'prompt' ? d.accept('qk') : rnd() < 0.5 ? d.accept() : d.dismiss()).catch(() => {}); });
  // a click may leave the page (a link) or end the session (sign out, delete): go back to the start; if the start no longer answers, open it again from scratch
  const back = async () => {
    if (page.url() === start) return;
    try { await page.goto(start, { timeout: actionMs }); if (page.url() !== start) throw new Error('redirected'); if (ready) await ready(page); }
    catch {
      if (!reopen || ++reopens > maxReopens) throw Object.assign(new Error(`could not return to ${start}`), { trim: true });
      // The page is a new one now (new doc id, new account): that is the place to come back to. Opening can itself be refused by the app
      // (a signed-in session sent on from /login to /: "Navigation is interrupted by another navigation", zai3 2026-11-21): the fuzz cannot
      // go on from there, which trims it; it is not a page error of the app and must not read as one.
      try { await reopen(page); } catch (e) { throw Object.assign(new Error(`could not reopen ${start}: ${String(e?.message || e).split('\n')[0].slice(0, 160)}`), { trim: true }); }
      start = page.url();
    }
    await page.waitForTimeout(200);
  };
  const press = async (c, sig) => {
    label = sig; setAt(`${input === 'touch' ? 'tap' : 'click'} ${sig}`);
    const armed = await page.evaluate(armTap, c.n).catch(() => false);
    const sel = `[data-qkfz="${c.n}"]`;
    try { await (input === 'touch' ? page.tap(sel, { timeout: actionMs }) : page.click(sel, { timeout: actionMs })); clicks++; } catch { skipped++; return false; }
    await page.waitForTimeout(settleMs);
    if (armed) {
      // a touch click comes from the gesture recogniser a task or more after pointerup: give it time before calling it lost
      let t = null;
      for (let waited = 0; ; waited += 50) {
        t = await page.evaluate(() => { const s = window.__qkTap; return s && s.el ? { down: s.down, clicked: s.clicked, stray: s.stray } : null; }).catch(() => null);
        if (!t || !t.down || t.clicked || waited >= clickWaitMs) break;
        await page.waitForTimeout(50);
      }
      const r = await page.evaluate(takeTap).catch(() => null); // null: the page navigated (a link): nothing to judge
      if (r && r.down && !r.clicked && !r.taken) report(`${LOST_TAP} (${sig}; the control was ${r.connected ? 'still in the page' : 'detached'}; the click ${r.stray ? 'went to ' + r.stray : 'never came'})`);
    }
    return true;
  };
  // pass 1: every control once, depth-first (what a click reveals is pressed before moving on)
  const stack = (await tagControls(page, false)).reverse();
  while (stack.length && clicks < maxClicks && !over()) {
    const c = stack.pop();
    if (done.has(c.sig)) continue;
    done.add(c.sig);
    if (await press(c, c.sig)) {
      await back();
      const fresh = (await tagControls(page, false).catch(() => [])).filter((x) => !done.has(x.sig));
      stack.push(...fresh.reverse());
    }
  }
  // pass 2: seeded random clicks, keys and typing over what is on screen now
  for (let i = 0; i < random && !over(); i++) {
    const r = rnd();
    if (r < 0.15) { const k = ['Escape', 'Tab', 'Enter', 'ArrowDown', 'ArrowUp', 'Space'][Math.floor(rnd() * 6)]; setAt(`key ${k}`); await page.keyboard.press(k).catch(() => {}); await page.waitForTimeout(settleMs); }
    else if (r < 0.25) { setAt('type'); await page.keyboard.type(['a', 'hello', 'x y', '"><b>', '😀'][Math.floor(rnd() * 5)]).catch(() => {}); }
    else {
      const all = await tagControls(page, true).catch(() => []);
      if (!all.length) continue;
      const c = all[Math.floor(rnd() * all.length)];
      await press(c, c.sig);
    }
    await back();
  }
  setAt('after fuzz');
  return { input, clicks, skipped, signatures: done.size, lost };
}

// ---- page error watch -----------------------------------------------------------------------------------------------------------------

const NOISE = /^Failed to load resource/; // a 4xx answer is a normal reply (401 before sign-in); a 5xx is caught on the response

/** Record every page error of `page` into `sink` (array of { kind, text, at }); `at()` names the action the fuzz just did. */
export function watchPage(page, sink, at = () => 'load') {
  // the first stack frame rides along, so a red fuzz names the line it broke on, not just the message
  const where = (e) => { const f = String(e?.stack || '').split('\n').slice(1).find((l) => /\S/.test(l)); return f ? ` @ ${f.trim().replace(/^at /, '').replace(/https?:\/\/[^/]+/, '').slice(0, 160)}` : ''; };
  page.on('pageerror', (e) => sink.push({ kind: 'pageerror', text: `${String(e?.message || e).slice(0, 400)}${where(e)}`, at: at() }));
  page.on('console', (m) => { if (m.type() === 'error' && !NOISE.test(m.text())) sink.push({ kind: 'console.error', text: m.text().slice(0, 400), at: at() }); });
  page.on('response', (r) => { if (r.status() >= 500) sink.push({ kind: 'http', text: `${r.status()} ${r.request().method()} ${r.url().replace(/^https?:\/\/[^/]+/, '').slice(0, 120)}`, at: at() }); });
}

// ---- standalone runner ------------------------------------------------------------------------------------------------------------------

/**
 * Open `url` in a fresh browser once per input mode, watch it for page errors and fuzz it with the lost-tap oracle.
 * Options: modes (['mouse','touch']), seed, random, maxClicks, budgetMs, ready (async page => void, after load), launch (Playwright launch
 * options; default headless Chromium), browser (an already launched one), playwrightFrom (dir with node_modules/playwright), ignore (RegExp
 * of error texts to drop), log.
 * Returns { ok, url, runs: [{ input, clicks, skipped, signatures, lost, errors }], failures: [string] }.
 */
export async function fuzzUrl(url, { modes = ['mouse', 'touch'], seed = 7, random = 20, maxClicks = 60, budgetMs = 90_000, ready, launch = { headless: true }, browser = null, playwrightFrom, ignore = null, log = () => {}, fuzz = {} } = {}) {
  const own = !browser;
  if (own) browser = await loadPlaywright(playwrightFrom).chromium.launch(launch);
  const out = { ok: true, url, runs: [], failures: [] };
  try {
    for (const input of modes) {
      const ctx = await browser.newContext({ ...(input === 'touch' ? TOUCH_CONTEXT : MOUSE_CONTEXT), serviceWorkers: 'block' });
      const page = await ctx.newPage();
      const errors = []; let at = 'load';
      watchPage(page, errors, () => `${input}: ${at}`);
      const run = { input, clicks: 0, skipped: 0, signatures: 0, lost: 0, errors };
      out.runs.push(run);
      try {
        await page.goto(url, { waitUntil: 'load' });
        if (ready) await ready(page);
        await page.waitForTimeout(300);
        Object.assign(run, await clickFuzz(page, { input, seed, random, maxClicks, budgetMs, ready, sink: errors, setAt: (s) => { at = s; }, ...fuzz }), { errors });
      } catch (e) {
        if (e.trim) run.trimmed = e.message;
        else errors.push({ kind: 'harness', text: String(e?.message || e).split('\n')[0].slice(0, 300), at: `${input}: ${at}` });
      } finally { await ctx.close().catch(() => {}); }
      if (ignore) run.errors = errors.filter((e) => !ignore.test(e.text));
      if (run.errors.length) { out.ok = false; out.failures.push(`${input}: ${run.errors.length} error(s); first: [${run.errors[0].kind}] ${run.errors[0].text} (during ${run.errors[0].at})`); }
      log(`tap-fuzz: ${input}: ${run.clicks} presses over ${run.signatures} controls, ${run.lost} lost taps, ${run.errors.length} errors`);
    }
  } finally { if (own) await browser.close().catch(() => {}); }
  return out;
}
