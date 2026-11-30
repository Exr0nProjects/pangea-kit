// Bundled-page e2e + click fuzz (gate step `bundled`; 2026-11-21, after zai3's share sheet shipped "__name is not defined").
//
// Why it exists: every other browser check serves the Worker's SOURCE (vitest, the in-process world). The Worker that production runs is
// the wrangler/esbuild BUNDLE, which rewrites function text (keepNames adds `__name(...)`), so a page script built with
// `${fn.toString()}` worked in every test and threw in the shipped build. This check bundles the Worker the way the deploy does
// (`wrangler deploy --dry-run --outdir`, the same esbuild settings), serves the app's declared pages FROM THAT BUNDLE into real
// Chromium, and fails on any page error (uncaught exception, console.error, a 5xx answer) while loading each page and while a seeded
// click fuzz presses every button, menu item, tab, checkbox and link on it (menus are descended into: what a click reveals is clicked
// next), then random clicks, keys and typing. Every page is fuzzed twice: with a mouse and with touch (page.tap in a phone context),
// and a pressed control whose click never reached it is a failure ("tap lost", tap-fuzz.mjs; the shop's Lights card, 2026-11-29: a
// card rebuilt after pointerup ate every phone tap while every desktop test passed).
//
// The app declares it in quicklook-ui.config.mjs:
//   bundled: { entry: 'worker/worker.js', config: 'wrangler.jsonc', world: 'test/support/bundled-world.mjs',
//              pageSources: ['worker/pages.js'], seed: 7, random: 60 }
// and the world module's default export is `async start({ workerModule })` -> {
//   person({ context }): Promise<{ page, ctx }>   a fresh browser context + page (the world owns launch options, passkeys, permissions;
//                                      it must spread `context` into newContext: the touch pass passes TOUCH_CONTEXT there)
//   pages: [{ name, covers: ['sharePage', ...], open: async ({ page, ctx }, world) => void, ready?: async (page) => void }]
//   stop() }
// where `workerModule` is the BUNDLED Worker module (default.fetch), and `open` signs in / makes the data and navigates to the page. Every
// `export const xxxPage` / `function xxxPage` in `pageSources` must be named in some page's `covers` (a page nobody opens is a page
// nobody fuzzes). The check is proven by a planted bug: tests/bundled-pages.test.js (a bare `.toString()` injection must go red).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadRegistry, parseJsonc } from '../deploy/registry.mjs';
import { checkInjected, formatInjected } from './injected-helpers.mjs';
import { clickFuzz, watchPage, TOUCH_CONTEXT } from './tap-fuzz.mjs';

const expand = (p) => (typeof p === 'string' ? p.replace(/^~(?=\/)/, homedir()) : p);

/** The wrangler binary: config `bundled.wrangler`, the app's own, QK_WRANGLER, then the deploy registry's tools.wrangler. */
export function findWrangler(appRoot, cfg = {}) {
  const tries = [cfg.wrangler && resolve(appRoot, expand(cfg.wrangler)), process.env.QK_WRANGLER, join(appRoot, 'node_modules/.bin/wrangler')];
  try { tries.push(expand(loadRegistry().tools?.wrangler)); } catch { /* no registry: the other candidates */ }
  const w = tries.filter(Boolean).find((p) => existsSync(p));
  if (!w) throw new Error(`bundled-pages: wrangler not found (tried ${tries.filter(Boolean).join(', ')})`);
  return w;
}

/** Bundle the Worker exactly as the deploy uploads it (wrangler's esbuild, keepNames and all). Returns { file, bytes, helpers } and the dir to remove. */
export function bundleWorker(appRoot, { entry = 'worker/worker.js', config = 'wrangler.jsonc', wrangler } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'qk-bundle-'));
  const base = existsSync(join(appRoot, config)) ? parseJsonc(readFileSync(join(appRoot, config), 'utf8')) : {};
  // a dry run needs a name and a main, and no built assets (the gate runs before the app is built); bindings are kept so the bundle is the real one
  const { assets, ...rest } = base;
  const cfg = { ...rest, name: 'qk-gate-bundle', main: resolve(appRoot, entry), workers_dev: false, routes: undefined, route: undefined };
  const cfgFile = join(dir, 'wrangler.gate.json');
  writeFileSync(cfgFile, JSON.stringify(cfg));
  const out = join(dir, 'out');
  mkdirSync(out);
  execFileSync(findWrangler(appRoot, { wrangler }), ['deploy', '--config', cfgFile, '--dry-run', '--outdir', out], { cwd: appRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 300000, env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' } });
  const file = [entry.split('/').pop(), 'index.js'].map((n) => join(out, n)).find((p) => existsSync(p));
  if (!file) throw new Error(`bundled-pages: wrangler wrote no bundle in ${out}`);
  const text = readFileSync(file, 'utf8');
  return { dir, file, bytes: text.length, helpers: { name: /\bvar __name\b|\bconst __name\b/.test(text) } };
}

// ---- page error watch and the seeded click/tap fuzz live in tap-fuzz.mjs (one copy; also the standalone runner) ----------------------
export { clickFuzz, mulberry32, watchPage, TOUCH_CONTEXT, LOST_TAP } from './tap-fuzz.mjs';

// ---- the gate step -----------------------------------------------------------------------------------------------------------------------

/** `export const fooPage = ` / `export function fooPage` names in the listed sources. */
export function declaredPageFunctions(appRoot, files) {
  const names = new Set();
  for (const f of files) {
    const p = join(appRoot, f);
    if (!existsSync(p)) continue;
    for (const m of readFileSync(p, 'utf8').matchAll(/export\s+(?:const|function)\s+(\w+Page)\b/g)) names.add(m[1]);
  }
  return [...names];
}

/**
 * Gate step: lint for bare injections, bundle the Worker, serve the declared pages from the bundle, watch + fuzz each.
 * Returns { ok, lint, bundle, pages: [{ name, clicks, skipped, signatures, errors }], uncovered, failures: [string] }.
 */
export async function bundledPageGate(appRoot, cfg, { log = () => {} } = {}) {
  const b = cfg.bundled;
  const report = { ok: true, lint: null, bundle: null, pages: [], uncovered: [], failures: [] };
  const fail = (m) => { report.ok = false; report.failures.push(m); log(`bundled: ${m}`); };
  const sources = b.pageSources || [];
  report.lint = checkInjected(appRoot, sources);
  if (!report.lint.ok) fail(`injected functions\n${formatInjected(report.lint)}`);
  const bundle = bundleWorker(appRoot, b);
  report.bundle = { bytes: bundle.bytes, keepNames: bundle.helpers.name };
  let world = null;
  try {
    const mod = await import(pathToFileURL(bundle.file).href);
    const start = (await import(pathToFileURL(resolve(appRoot, b.world)).href)).default;
    world = await start({ workerModule: mod });
    const covered = new Set(world.pages.flatMap((p) => p.covers || []));
    report.uncovered = declaredPageFunctions(appRoot, sources).filter((n) => !covered.has(n));
    if (report.uncovered.length) fail(`pages no declared page covers (add them to the world's pages): ${report.uncovered.join(', ')}`);
    const only = process.env.QK_BUNDLED_PAGES; // development: run the pages whose name contains this
    const modes = b.modes ?? ['mouse', 'touch'];
    for (const decl of world.pages.filter((d) => !only || d.name.includes(only))) for (const input of modes) {
      const p = await world.person(input === 'touch' ? { context: { ...TOUCH_CONTEXT }, touch: true } : {});
      const errors = [];
      let at = 'load';
      watchPage(p.page, errors, () => `${decl.name} (${input}): ${at}`);
      const entry = { name: decl.name, input, clicks: 0, skipped: 0, signatures: 0, errors };
      report.pages.push(entry);
      try {
        await decl.open(p, world);
        await (decl.ready ? decl.ready(p.page) : p.page.waitForLoadState('load'));
        await p.page.waitForTimeout(300);
        const f = await clickFuzz(p.page, { input, sink: errors, seed: b.seed ?? 7, random: b.random ?? 20, ready: decl.ready, reopen: async () => { await decl.open(p, world); }, setAt: (s) => { at = s; }, ...(b.fuzz || {}) });
        Object.assign(entry, f);
      } catch (e) {
        if (e.trim) { entry.trimmed = e.message; log(`bundled: ${decl.name}: fuzz trimmed (${e.message})`); } else {
        const seen = await p.page.evaluate(() => document.body?.innerText.replace(/\s+/g, ' ').slice(0, 200)).catch(() => '');
        errors.push({ kind: 'harness', text: `${String(e?.message || e).slice(0, 300)} (page: ${p.page.url()} "${seen}")`, at: `${decl.name} (${input}): ${at}` });
        }
      }
      finally { await p.ctx.close().catch(() => {}); }
      if (errors.length) fail(`${decl.name} (${input}): ${errors.length} page error(s); first: [${errors[0].kind}] ${errors[0].text} (during ${errors[0].at})`);
      log(`bundled: ${decl.name} (${input}): ${entry.clicks} clicks over ${entry.signatures} controls, ${errors.length} errors`);
    }
  } finally {
    await world?.stop?.().catch(() => {});
    rmSync(bundle.dir, { recursive: true, force: true });
  }
  return report;
}
