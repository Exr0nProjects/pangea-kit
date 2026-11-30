// Ship a function into a page as source text, safely (2026-11-21, zai3 share sheet: the Links panel printed "__name is not defined").
//
// A Worker that builds a page's inline <script> with `${fn.toString()}` ships the function AS BUNDLED. wrangler's esbuild runs with
// keepNames, so every named function and arrow inside `fn` is wrapped in a call to `__name(target, "name")`, a helper defined once at the
// top of the Worker bundle and not in the page. Unbundled tests (vitest, the dev server) never emit it, so the page worked everywhere
// except production. injectFn(fn) returns an expression whose scope defines the helper (a no-op returning its first argument), so the
// injected function runs the same bundled or not. Use it for every function whose text goes into a page:
//   `const inlineTitle = ${injectFn(inlineTitle)};`
// The gate enforces this twice: kit lib/testing/injected-helpers.mjs refuses a bare `.toString()` injection, and the bundled-page e2e
// (lib/testing/bundled-pages.mjs) serves the pages from the real bundle and fails on any page error.
export const BUNDLER_HELPERS = 'const __name=(t)=>t;';

/** An expression (source text) that evaluates to `fn`, with the bundler's helpers in scope. `fn` must be self-contained (no outer names). */
export function injectFn(fn) {
  if (typeof fn !== 'function') throw new TypeError('injectFn: a function');
  return `(()=>{${BUNDLER_HELPERS}return (${fn.toString()})})()`;
}
