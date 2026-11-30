#!/usr/bin/env node
// tap-fuzz URL [--modes mouse,touch] [--seed 7] [--random 20] [--max-clicks 60] [--budget-ms 90000] [--ready-selector CSS]
//              [--playwright-from DIR] [--chrome PATH] [--ignore REGEX] [--json]
// Fuzz any page with a mouse and with touch (a phone context) and fail on page errors and on lost taps (a control whose pointerdown
// it got but whose click never reached it). Exit 0 green, 1 red, 2 could not run. Runs under node or bun. lib/testing/tap-fuzz.mjs.
import { fuzzUrl } from '../lib/testing/tap-fuzz.mjs';

const argv = process.argv.slice(2);
const opt = (name, dflt) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : dflt; };
const url = argv.find((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--') && argv[i - 1] !== '--json'));
if (!url) { console.error('usage: tap-fuzz URL [--modes mouse,touch] [--seed N] [--random N] [--max-clicks N] [--budget-ms N] [--ready-selector CSS] [--playwright-from DIR] [--chrome PATH] [--ignore REGEX] [--json]'); process.exit(2); }
const readySel = opt('ready-selector');
const chrome = opt('chrome');
try {
  const r = await fuzzUrl(url, {
    modes: opt('modes', 'mouse,touch').split(',').map((s) => s.trim()).filter(Boolean),
    seed: Number(opt('seed', 7)), random: Number(opt('random', 20)), maxClicks: Number(opt('max-clicks', 60)), budgetMs: Number(opt('budget-ms', 90000)),
    ready: readySel ? (page) => page.waitForSelector(readySel, { timeout: 30000 }) : undefined,
    launch: { headless: true, ...(chrome ? { executablePath: chrome } : {}) },
    playwrightFrom: opt('playwright-from'),
    ignore: opt('ignore') ? new RegExp(opt('ignore')) : null,
    log: (m) => { if (!argv.includes('--json')) console.log(m); },
  });
  if (argv.includes('--json')) console.log(JSON.stringify(r));
  else for (const f of r.failures) console.log(`FAIL ${f}`);
  if (!argv.includes('--json')) console.log(r.ok ? 'tap-fuzz: green' : 'tap-fuzz: RED');
  process.exit(r.ok ? 0 : 1);
} catch (e) { console.error(`tap-fuzz: could not run: ${e?.message || e}`); process.exit(2); }
