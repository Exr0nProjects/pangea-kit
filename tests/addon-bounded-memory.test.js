// @vitest-environment node
// bounded-memory addon (addons/bounded-memory): static structures never grow, the arena refuses allocation after seal and
// over budget, the memory budget fires once, the heap stays flat after warmup for arena-only code (and the check catches
// a real leak), its lint rules are red on seeds and green on twins, the watcher plan matches enabled.json, and the Swift
// implementation passes the same checks.
import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { ring, slabPool, lru, arena, memoryBudget, BoundedMemoryError } from '../addons/bounded-memory/index.js'
import { rules, seeds } from '../addons/bounded-memory/lint.js'
import { selfTest } from '../lint/seeds.js'
import { plan, plist } from '../addons/bounded-memory/install-watch.mjs'
import { summarize } from '../addons/bounded-memory/report.mjs'
import { loadAddons } from '../lib/addons.js'

const KIT = join(import.meta.dirname, '..')
const err = (fn) => { try { fn() } catch (e) { expect(e).toBeInstanceOf(BoundedMemoryError); return e.code } return 'no-throw' }

describe('static structures', () => {
  it('ring keeps the newest N in one buffer and refuses when asked', () => {
    const r = ring('r', { capacity: 3, width: 2 })
    for (let i = 0; i < 7; i++) r.push([i, -i])
    expect(r.length).toBe(3); expect([...r.view(0)]).toEqual([4, -4]); expect(r.stats().dropped).toBe(4)
    const q = ring('q', { capacity: 1, policy: 'refuse' }); expect(q.push(1)).toBe(true); expect(q.push(2)).toBe(false)
    expect(r.bytes).toBe(3 * 2 * 8)
  })
  it('slab pool hands out fixed slabs and never more than capacity', () => {
    const p = slabPool('p', { capacity: 2, slabBytes: 16 })
    const a = p.acquire(), b = p.acquire(); expect(p.acquire()).toBe(-1); expect(p.slab(a).byteLength).toBe(16)
    p.release(a); expect(p.free).toBe(1); expect(err(() => p.release(a))).toBe('double_release'); p.release(b)
  })
  it('lru holds at most capacity, evicts least recent, delete keeps it consistent', () => {
    const ev = []; const c = lru('c', { capacity: 3, onEvict: (k) => ev.push(k) })
    c.set('a', 1); c.set('b', 2); c.set('c', 3); c.get('a'); c.set('d', 4)
    expect(ev).toEqual(['b']); expect(c.size).toBe(3); expect(c.get('a')).toBe(1)
    c.delete('c'); c.set('e', 5); c.set('f', 6); expect(c.size).toBe(3); expect(c.has('f')).toBe(true)
    for (let i = 0; i < 1000; i++) c.set(i, i); expect(c.size).toBe(3); expect(c.get(999)).toBe(999)
  })
  it('arena: budget checked at declaration, sealed refuses, duplicate refused', () => {
    const m = arena('m', { budgetBytes: 1024 })
    m.ring('r', { capacity: 16 }); expect(m.declaredBytes).toBe(128)
    expect(err(() => m.slabPool('big', { capacity: 2, slabBytes: 1024 }))).toBe('over_budget')
    expect(err(() => m.ring('r', { capacity: 1 }))).toBe('duplicate')
    m.seal(); expect(err(() => m.ring('late', { capacity: 1 }))).toBe('sealed')
    expect(err(() => arena('x', { budgetBytes: 0 }))).toBe('bad_capacity')
  })
  it('memoryBudget fires once after N strikes, resets on a good read', () => {
    const reads = [10, 200, 200, 50, 200, 200, 200, 200]; let fired = 0, k = 0
    const b = memoryBudget({ name: 't', budgetBytes: 100, strikes: 3, onOver: () => fired++, read: () => reads[k++] })
    const s = reads.map(() => b.check()); expect(fired).toBe(1); expect(s[3].strikes).toBe(0)
  })
})

describe('heap stays flat after warmup (node --expose-gc child)', () => {
  const run = (mode) => JSON.parse(spawnSync(process.execPath, ['--expose-gc', join(KIT, 'tests/fixtures/addons/soak-child.mjs'), mode], { encoding: 'utf8', timeout: 60000 }).stdout)
  it('arena-only steady state is flat', () => { const r = run('bounded'); expect(r.ok, JSON.stringify(r)).toBe(true) })
  it('the check catches a real leak', () => { const r = run('leaky'); expect(r.ok, JSON.stringify(r)).toBe(false); expect(r.growthBytes).toBeGreaterThan(1 << 20) })
})

describe('addon lint rules', () => {
  it('red on seeds, green on twins', () => { expect(selfTest(rules, seeds)).toEqual([]) })
  it('the addon code itself passes its own rules', () => {
    for (const f of ['index.js', 'soak.js']) { const t = readFileSync(join(KIT, 'addons/bounded-memory', f), 'utf8'); for (const r of rules) expect(r.count(t, f), `${r.id} ${f}`).toBe(0) }
  })
})

describe('watcher plan and report', () => {
  it('plans the screen-memory hosts with the app ON and controls measured', () => {
    const p = plan(loadAddons())
    for (const h of ['pinktop', 'sweetpotato3']) {
      expect(p[h].lines.some((l) => l.startsWith('pangea-screen-memory\ton\t'))).toBe(true)
      expect(p[h].lines.some((l) => l.split('\t')[1] === 'control' && l.split('\t')[6] === '')).toBe(true)
    }
    expect(plist('<home>', 60)).toContain('<integer>60</integer>')
  })
  it('watch.sh measures, and restarts only role=on apps over budget', () => {
    const d = mkdtempSync(join(tmpdir(), 'bmw-'))
    // our own vitest process matches "vitest"; budget 1 MB so it is over; strikes 1; restart is a marker file (never a kill
    // of the test runner: role=control for the self-match, role=on for a pattern that matches nothing)
    writeFileSync(join(d, 'w.tsv'), `self\tcontrol\tvitest\t1\t999999\t1\t\nghost\ton\tno-such-process-xyz\t1\t999999\t1\ttouch ${d}/restarted\n`)
    const r = spawnSync('/bin/sh', [join(KIT, 'addons/bounded-memory/watch.sh'), join(d, 'w.tsv')], { env: { ...process.env, PANGEA_ADDONS_STATE: d }, encoding: 'utf8', timeout: 60000 })
    expect(r.status, r.stderr).toBe(0)
    const rows = readFileSync(join(d, 'rss.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    const self = rows.find((x) => x.app === 'self'); expect(self.pids).toBeGreaterThan(0); expect(self.footprint_mb).toBeGreaterThan(1); expect(self.strikes).toBe(1)
    expect(rows.find((x) => x.app === 'ghost').pids).toBe(0)
    expect(() => readFileSync(join(d, 'restarted'))).toThrow()   // no process, no restart
  })
  it('summarize computes slope, max and restarts', () => {
    const rows = [0, 1, 2].map((d) => ({ at: new Date(Date.UTC(2026, 10, 21 + d)).toISOString(), host: 'h', app: 'a', role: 'on', pids: 1, footprint_mb: 100 + 50 * d, budget_mb: 150 }))
    const [s] = summarize(rows, [{ host: 'h', app: 'a', event: 'restart' }])
    expect(s.slope_mb_per_day).toBe(50); expect(s.max_mb).toBe(200); expect(s.over_budget_samples).toBe(1); expect(s.restarts).toBe(1)
  })
})

describe('Swift implementation (parity)', () => {
  it('compiles and passes the same checks', () => {
    const r = spawnSync('/bin/sh', [join(KIT, 'addons/bounded-memory/tests/run-swift.sh')], { encoding: 'utf8', timeout: 180000 })
    expect(r.stdout + r.stderr).toContain('ok swift bounded-memory')
  }, 200000)
})
