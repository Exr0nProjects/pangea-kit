// Core conformance (conformance/core/*.json): every committed file equals a fresh build, and the JS kit replays each one
// from the JSON alone (the same contract the Swift package and any other implementation meet; conformance/README.md).
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { canonical } from '../lib/canonical.js'
import { createHlc, compareHlc } from '../lib/engine/hlc.js'
import { stampOf, stampHlc, stampWriter, mergeRow, foldRows, rowVersion } from '../lib/engine/rows.js'
import { declare, step, fold, compareEntries, toStreamEntry, fromStreamEntry } from '../lib/model.js'
import { registry, selection, searchRows, pageRange, splitLayout, sorter, focusReturn, undone, redone, heightIndex, windowFor, anchorAt, scrollTopFor, resolve } from '../lib/components.js'
import { buildCoreVectors, coreFileText } from '../conformance/core-vectors.js'

const dir = join(process.cwd(), 'conformance', 'core')
const load = (n) => JSON.parse(readFileSync(join(dir, `${n}.json`), 'utf8'))
const C = (v) => canonical(v)

describe('core conformance vectors', () => {
  it('committed files equal a fresh build', () => {
    const fresh = buildCoreVectors()
    const files = readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.replace('.json', '')).sort()
    expect(files).toEqual(Object.keys(fresh).sort())
    for (const f of files) expect(readFileSync(join(dir, `${f}.json`), 'utf8'), f).toBe(coreFileText(fresh[f]))
  })

  it('canonical: parse the input text, write canonical bytes', () => {
    const v = load('canonical'); for (const c of v.cases) expect(canonical(JSON.parse(c.input)), c.input).toBe(c.canonical)
    expect(v.cases.length).toBeGreaterThan(40)
  })

  it('numbers: Math.round, canonical and String of every literal replay', () => {
    const v = load('numbers')
    for (const c of v.cases) {
      const x = Number(c.lit), r = Math.round(x)
      expect(canonical(r), c.lit).toBe(c.round); expect(Object.is(r, -0), c.lit).toBe(c.round_neg_zero)
      expect(canonical(x)).toBe(c.canonical); expect(canonical([x, -x])).toBe(c.in_array); expect(canonical({ v: x, w: -x })).toBe(c.in_object); expect(String(x)).toBe(c.string)
    }
    expect(v.cases.length).toBeGreaterThan(35)
  })

  it('hlc: every script replays', () => {
    const v = load('hlc'); let n = 0
    for (const c of v.cases) {
      let wall = 0; const h = createHlc({ now: () => wall, last: c.last })
      for (const s of c.steps) { if (s.op === 'tick') { wall = s.now; expect(C(h.tick()), c.name).toBe(C(s.out)) } else h.observe(s.t); expect(C(h.peek()), c.name).toBe(C(s.peek)); n++ }
    }
    for (const p of v.compare) expect(Math.sign(compareHlc(p.a, p.b))).toBe(p.sign)
    expect(n).toBeGreaterThan(20)
  })

  it('rows: stamps, merges and the fold replay', () => {
    const v = load('rows')
    for (const s of v.stamps) { const st = stampOf(s.ts, s.writer, s.l); expect(st).toBe(s.stamp); expect(C(stampHlc(st))).toBe(C(s.hlc)); expect(stampWriter(st)).toBe(s.writer_out) }
    for (const s of v.legacy) { expect(C(stampHlc(s.stamp))).toBe(C(s.hlc)); expect(stampWriter(s.stamp)).toBe(s.writer_out) }
    for (const m of v.merges) { const row = m.row ?? undefined; const out = mergeRow(row, m.patch); expect(C(out ?? null), m.name).toBe(C(m.out)); expect(out !== row, m.name).toBe(m.changed); expect(rowVersion(out)).toBe(m.version) }
    const map = new Map()
    for (const s of v.fold) { expect([...foldRows(map, [s.entry])].sort()).toEqual(s.changed); expect(C(Object.fromEntries(map))).toBe(C(s.rows)) }
  })

  it('model: step, order, fold and the stream envelope replay', () => {
    const v = load('model')
    const d = declare({ ...v.declaration, name: 'job-replay', actions: { start: (s) => ({ ...s, state: 'running' }), finish: (s) => ({ ...s, state: 'done' }), reset: (s) => ({ ...s, state: 'idle' }), bump: (s, p) => ({ ...s, n: s.n + (Number.isInteger(p?.by) ? p.by : 1) }) } })
    let s = d.initial
    for (const st of v.steps) { const o = step(d, s, st.type, st.payload); s = o.state; expect(C(o.state)).toBe(C(st.state)); expect(o.error).toBe(st.error) }
    const sorted = [...v.entries].sort(compareEntries)
    expect(sorted.map((e) => `${e.device}:${e.seq}`)).toEqual(v.order)
    expect(C(fold(d, d.initial, sorted))).toBe(C(v.folded))
    for (const x of v.stream) { expect(C(toStreamEntry(x.entry))).toBe(C(x.stream)); expect(C(fromStreamEntry(x.stream))).toBe(C(x.back)) }
  })

  it('selection: the in-place steps replay', () => {
    const v = load('selection'); const comp = selection(); const s = JSON.parse(JSON.stringify(v.initial))
    for (const st of v.steps) { comp.actions[st.op](s, st.payload); expect(C(s)).toBe(C(st.state)) }
  })

  it('derived: search, pages, panes, sort, focus, undo and the virtual window replay', () => {
    const v = load('derived')
    for (const c of v.search.cases) expect(searchRows(v.search.rows, { committed: c.committed }).map((r) => r.id)).toEqual(c.ids)
    for (const c of v.pages) expect(C(pageRange(c.state, { extent: c.extent }))).toBe(C(c.range))
    for (const c of v.panes) expect(C(splitLayout(registry.splitPane(c.options), c.state, c.container_px))).toBe(C(c.layout))
    for (const c of v.sort.cases) { const { keyOf, compare } = sorter(registry.sort(v.sort.options), { by: c.by }); expect(v.sort.rows.map((r) => ({ r, k: keyOf(r) })).sort((x, y) => compare(x.k, y.k)).map((x) => x.r.id)).toEqual(c.ids) }
    const m = registry.modal()
    for (const c of v.focus) expect(focusReturn(c.before, m.actions[c.op](c.before, c.payload))).toBe(c.return_to)
    const u = registry.undoHistory()
    for (const c of v.undo.cases) { const after = u.actions.seek(c.before, { position: c.position }); expect(undone(c.before, after).map((e) => e.ids)).toEqual(c.undone); expect(redone(c.before, after).map((e) => e.ids)).toEqual(c.redone) }
    const w = v.window; const ix = heightIndex({ estimate: (r) => (r.kind === 'img' ? w.estimate.img : w.estimate.other) }); ix.sync(w.rows)
    for (const c of w.measures) expect(ix.measure(c.id, c.px)).toBe(c.moved)
    for (const c of w.offsets) expect(ix.offsetOf(c.k)).toBe(c.px)
    for (const c of w.windows) {
      expect(C(windowFor(ix, c))).toBe(C(c.window)); const a = anchorAt(ix, Math.max(0, c.scroll_top), (i) => w.rows[i].id)
      expect(C(a)).toBe(C(c.anchor)); expect(a ? scrollTopFor(ix, a) : null).toBe(c.restore)
    }
  })

  it('resolve: gesture probes replay', () => {
    for (const c of load('resolve').cases) expect(C(resolve(registry[c.kind](...c.args), c.state, c.gesture, c.payload)), `${c.kind} ${c.gesture}`).toBe(C(c.resolved))
  })
})
