// @vitest-environment node
// Kit addons (addons/README.md, lib/addons.js): the registry and enabled.json fail loudly on anything unknown, addons are
// off by default, and the shipped config is valid with bounded-memory on for pangea-screen-memory only.
import { describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { loadAddons, loadRegistry, checkManifest, checkEnabled, AddonError } from '../lib/addons.js'

const manifest = (o = {}) => ({ name: 'demo', title: 't', status: 'experiment', hypothesis: 'h', owner: 'o', default: false, metric: 'm', review: '2026-12-05', settings: { n: { type: 'number', default: 1 }, req: { type: 'string', required: true } }, ...o })
const code = (fn) => { try { fn(); } catch (e) { expect(e).toBeInstanceOf(AddonError); return e.code } return 'no-throw' }
function tree(enabled, m = manifest()) {
  const d = mkdtempSync(join(tmpdir(), 'addons-')); mkdirSync(join(d, m.name))
  writeFileSync(join(d, m.name, 'addon.json'), JSON.stringify(m)); writeFileSync(join(d, 'enabled.json'), JSON.stringify(enabled)); return d
}

describe('addon manifests', () => {
  it('accepts a complete manifest', () => { expect(checkManifest(manifest()).name).toBe('demo') })
  it('refuses an unknown key, a missing key, default on, a bad date', () => {
    expect(code(() => checkManifest(manifest({ colour: 1 })))).toBe('unknown_key')
    const { metric, ...noMetric } = manifest(); expect(code(() => checkManifest(noMetric))).toBe('missing_key')
    expect(code(() => checkManifest(manifest({ default: true })))).toBe('default_on')
    expect(code(() => checkManifest(manifest({ review: 'next week' })))).toBe('bad_date')
  })
  it('folder name must match manifest name', () => {
    const d = mkdtempSync(join(tmpdir(), 'addons-')); mkdirSync(join(d, 'other'))
    writeFileSync(join(d, 'other', 'addon.json'), JSON.stringify(manifest()))
    expect(code(() => loadRegistry(d))).toBe('name_mismatch')
  })
})

describe('enabled.json', () => {
  const reg = { demo: checkManifest(manifest()) }
  it('turns an addon on per app with defaults filled', () => {
    const a = loadAddons(tree({ apps: { app1: { demo: { req: 'x' } } } }))
    expect(a.isOn('app1', 'demo')).toBe(true); expect(a.isOn('app2', 'demo')).toBe(false)
    expect(a.settings('app1', 'demo')).toEqual({ n: 1, req: 'x' })
  })
  it('fails loudly on an unknown addon, setting, type, missing required, on-and-control', () => {
    expect(code(() => checkEnabled({ apps: { a: { nope: {} } } }, reg))).toBe('unknown_addon')
    expect(code(() => checkEnabled({ apps: { a: { demo: { req: 'x', zz: 1 } } } }, reg))).toBe('unknown_setting')
    expect(code(() => checkEnabled({ apps: { a: { demo: { req: 'x', n: 'one' } } } }, reg))).toBe('bad_setting')
    expect(code(() => checkEnabled({ apps: { a: { demo: {} } } }, reg))).toBe('missing_setting')
    expect(code(() => checkEnabled({ apps: { a: { demo: { req: 'x' } } }, controls: { demo: { a: { req: 'x' } } } }, reg))).toBe('on_and_control')
    expect(code(() => checkEnabled({ appz: {} }, reg))).toBe('unknown_key')
  })
  it('asking about an addon that does not exist throws', () => {
    const a = loadAddons(tree({ apps: {} })); expect(code(() => a.isOn('x', 'nope'))).toBe('unknown_addon')
  })
})

describe('the shipped addons/ tree', () => {
  it('loads, and bounded-memory is on for pangea-screen-memory only, with controls measured', () => {
    const a = loadAddons()
    expect(Object.keys(a.registry)).toContain('bounded-memory')
    const apps = Object.entries(a.on).filter(([, o]) => o['bounded-memory']).map(([k]) => k)
    expect(apps).toEqual(['pangea-screen-memory'])
    expect(a.settings('pangea-screen-memory', 'bounded-memory').budgetMB).toBeGreaterThan(0)
    expect(Object.keys(a.controls['bounded-memory'] ?? {}).length).toBeGreaterThan(0)
  })
})
