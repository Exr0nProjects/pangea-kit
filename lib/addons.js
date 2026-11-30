// Pangea kit addons: opt-in, per-app, off by default, each one an experiment with a hypothesis, a metric and a review date
// (addons/README.md). Named "addons" because "extensions" is the kit's plugin system (lib/extension.js), a different thing.
// The owner 2026-11-21 13:59 PST: "Can we add this as an idea / extension to pangea kit. Like a feature flag. And run with it
// for a while and see if it helps sstuff? Add a folder for feat flags maybe."
//
// One source of truth: `addons/<name>/addon.json` declares an addon; `addons/enabled.json` is the ONLY place an app turns one
// on (with its per-app settings). Everything here is pure over those two files and fails loudly: an unknown addon, an
// unknown key, a missing required field or a malformed date throws AddonError with a stable code, never a silent default.

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ADDONS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'addons');

export class AddonError extends Error {
  constructor(code, message) { super(`addon ${code}: ${message}`); this.code = code; }
}
const fail = (code, msg) => { throw new AddonError(code, msg); };

const MANIFEST_KEYS = ['name', 'title', 'status', 'hypothesis', 'owner', 'default', 'metric', 'started', 'review', 'settings', 'languages'];
const REQUIRED = ['name', 'title', 'status', 'hypothesis', 'owner', 'default', 'metric', 'review', 'settings'];
const STATUSES = ['experiment', 'adopted', 'retired'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Check one addon.json object; returns it frozen. `settings` is { key: { type, default?, required?, doc } }. */
export function checkManifest(m, where = 'addon.json') {
  if (!m || typeof m !== 'object') fail('bad_manifest', `${where} is not an object`);
  for (const k of Object.keys(m)) if (!MANIFEST_KEYS.includes(k)) fail('unknown_key', `${where}: unknown key "${k}"`);
  for (const k of REQUIRED) if (m[k] === undefined) fail('missing_key', `${where}: "${k}" is required`);
  if (!/^[a-z][a-z0-9-]*$/.test(m.name)) fail('bad_name', `${where}: name "${m.name}" must be kebab-case`);
  if (!STATUSES.includes(m.status)) fail('bad_status', `${where}: status must be one of ${STATUSES.join(', ')}`);
  if (m.default !== false) fail('default_on', `${where}: addons are off by default (default must be false)`);
  if (!DATE.test(m.review)) fail('bad_date', `${where}: review must be YYYY-MM-DD`);
  if (m.started !== undefined && !DATE.test(m.started)) fail('bad_date', `${where}: started must be YYYY-MM-DD`);
  for (const [k, s] of Object.entries(m.settings)) {
    if (!['number', 'string', 'boolean', 'string[]'].includes(s?.type)) fail('bad_setting', `${where}: setting "${k}" needs type number|string|boolean|string[]`);
  }
  return Object.freeze(m);
}

/** Every addon under `dir` (one folder each, with addon.json whose name matches the folder). */
export function loadRegistry(dir = ADDONS_DIR) {
  const reg = {};
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const p = join(dir, ent.name, 'addon.json');
    if (!existsSync(p)) fail('missing_manifest', `${ent.name}/ has no addon.json`);
    const m = checkManifest(JSON.parse(readFileSync(p, 'utf8')), `${ent.name}/addon.json`);
    if (m.name !== ent.name) fail('name_mismatch', `${ent.name}/addon.json says name "${m.name}"`);
    reg[m.name] = m;
  }
  return reg;
}

const typeOk = (t, v) => (t === 'string[]' ? Array.isArray(v) && v.every((x) => typeof x === 'string') : typeof v === t);

/** Resolve one app's settings for one addon: declared defaults, then the app's values; unknown or mistyped keys throw. */
export function resolveSettings(manifest, given = {}, where = '') {
  const out = {};
  for (const k of Object.keys(given)) if (!(k in manifest.settings)) fail('unknown_setting', `${where}: "${k}" is not a setting of ${manifest.name}`);
  for (const [k, s] of Object.entries(manifest.settings)) {
    const v = k in given ? given[k] : s.default;
    if (v === undefined) { if (s.required) fail('missing_setting', `${where}: ${manifest.name} needs "${k}"`); continue; }
    if (!typeOk(s.type, v)) fail('bad_setting', `${where}: "${k}" must be ${s.type}`);
    out[k] = v;
  }
  return Object.freeze(out);
}

/**
 * Check enabled.json against the registry. Shape:
 *   { "apps": { "<app>": { "<addon>": { ...settings } } }, "controls": { "<addon>": { "<app>": { ...settings } } } }
 * `apps` turns an addon ON for an app. `controls` lists apps that are deliberately OFF but measured, so the metric has a
 * comparison group; a control gets the same settings check (an addon's watcher needs to know what to sample) and is
 * never enforced. An app may not be both on and a control for one addon.
 */
export function checkEnabled(enabled, registry) {
  if (!enabled || typeof enabled !== 'object') fail('bad_enabled', 'enabled.json is not an object');
  for (const k of Object.keys(enabled)) if (!['apps', 'controls', '$comment'].includes(k)) fail('unknown_key', `enabled.json: unknown key "${k}"`);
  const on = {}, controls = {};
  for (const [app, addons] of Object.entries(enabled.apps ?? {})) {
    for (const [name, settings] of Object.entries(addons)) {
      const m = registry[name] ?? fail('unknown_addon', `enabled.json apps.${app}: no addon named "${name}" (have: ${Object.keys(registry).join(', ') || 'none'})`);
      (on[app] ??= {})[name] = resolveSettings(m, settings, `enabled.json apps.${app}.${name}`);
    }
  }
  for (const [name, apps] of Object.entries(enabled.controls ?? {})) {
    const m = registry[name] ?? fail('unknown_addon', `enabled.json controls: no addon named "${name}"`);
    for (const [app, settings] of Object.entries(apps)) {
      if (on[app]?.[name]) fail('on_and_control', `enabled.json: ${app} is both on and a control for ${name}`);
      (controls[name] ??= {})[app] = resolveSettings(m, settings, `enabled.json controls.${name}.${app}`);
    }
  }
  return { on, controls };
}

/** Load registry and enabled.json together (the normal entry point). */
export function loadAddons(dir = ADDONS_DIR) {
  const registry = loadRegistry(dir);
  const p = join(dir, 'enabled.json');
  const enabled = existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : { apps: {} };
  const { on, controls } = checkEnabled(enabled, registry);
  return {
    registry, on, controls,
    /** Settings object when `addon` is on for `app`, else null. Asking about an addon that does not exist throws. */
    settings(app, addon) { if (!registry[addon]) fail('unknown_addon', `no addon named "${addon}"`); return on[app]?.[addon] ?? null; },
    isOn(app, addon) { return this.settings(app, addon) !== null; },
  };
}
