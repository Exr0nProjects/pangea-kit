// Lint: a function injected into page text must go through the kit's injectFn (lib/inject.js).
//
// The bug class (zai3, 2026-11-21: "__name is not defined" in the share sheet's Links panel): `${fn.toString()}` (or String(fn),
// fn + '') inside a template or string that becomes page script. In the shipped Worker bundle the function text carries esbuild's
// keepNames helper `__name(...)`, which only the bundle defines, so the page throws on load. A file that injects must either call
// injectFn or define `__name` itself ahead of every injection. Pure text check over the Worker/server sources an app lists
// (config bundled.pageSources); the bundled-page e2e (bundled-pages.mjs) is the behavioural check behind it.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// ${ name.toString() } / ${ obj.name.toString() } / ${ String(name) } inside a template literal
const INJECT = /\$\{\s*(?:[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\.toString\(\s*\)|String\(\s*[A-Za-z_$][\w$.]*\s*\))\s*\}/g;
const DEFINES = /\b(?:const|let|var|function)\s+__name\b/;
const stripComments = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\w\\])\/\/.*$/gm, '$1');

/** Findings for one file's text: [{ line, text }] for each bare injection of a function's source. */
export function injectedFunctions(text) {
  const src = stripComments(text);
  const out = [];
  for (const m of src.matchAll(INJECT)) {
    const before = src.slice(0, m.index);
    // a definition of __name earlier in the same template keeps it safe: look at the 400 chars before the injection
    if (DEFINES.test(src.slice(Math.max(0, m.index - 400), m.index))) continue;
    out.push({ line: before.split('\n').length, text: m[0] });
  }
  return out;
}

/** Check the listed source files (relative to appRoot). */
export function checkInjected(appRoot, files) {
  const violations = [];
  for (const rel of files) {
    const p = join(appRoot, rel);
    if (!existsSync(p)) { violations.push({ file: rel, line: 0, text: 'listed in bundled.pageSources but missing' }); continue; }
    for (const f of injectedFunctions(readFileSync(p, 'utf8'))) violations.push({ file: rel, ...f });
  }
  return { ok: !violations.length, violations };
}

export const formatInjected = (r) => r.violations.map((v) => `${v.file}:${v.line}: ${v.text} injects a function's bundled text into a page; wrap it: \${injectFn(fn)} (pangea-kit lib/inject.js), else the page throws "__name is not defined" in production`).join('\n');
