// Core conformance vectors: the language-neutral pieces under every component and engine module. Each vector carries
// its inputs AND its outputs, so another implementation (Swift, Python, a Worker) replays it from the JSON alone, with
// no generator: parse, run, write canonical JSON, compare bytes. `node conformance/core-generate.mjs` writes
// conformance/core/*.json; tests/core.conformance.test.js fails if a fresh build differs and replays every file through
// the JS kit from the JSON alone. Contract and file formats: conformance/README.md.
import { canonical } from '../lib/canonical.js'
import { createHlc, compareHlc } from '../lib/engine/hlc.js'
import { stampOf, stampHlc, stampWriter, mergeRow, foldRows, rowVersion } from '../lib/engine/rows.js'
import { declare, step, fold, compareEntries, toStreamEntry, fromStreamEntry } from '../lib/model.js'
import { registry, declareComponent, selection, searchRows, pageRange, splitLayout, sorter, focusReturn, undone, redone, heightIndex, windowFor, anchorAt, scrollTopFor, resolve } from '../lib/components.js'

// Canonical JSON. Inputs are JSON TEXT, so the parser is under test too (a number's double, a key order, an escape).
const CANONICAL_INPUTS = [
  'null', 'true', 'false', '0', '-0', '1', '-1', '1.0', '1.5', '0.1', '100', '1e21', '1e20', '123456789012345680000',
  '1e-7', '0.000001', '1.7976931348623157e308', '5e-324', '0.30000000000000004', '-2.5e-10', '3.14159', '1E3', '2.5e+30',
  '9007199254740993', '0.1e1', '1234.5678e-2',
  '""', '"a"', '"\\u0000\\u001f\\b\\f\\n\\r\\t"', '"\\"\\\\/"', '"\\u00e9\\u4e2d\\ud83d\\ude00"', '"\\u2028\\u2029"', '"\\u007f\\u0080"',
  '[]', '{}', '[1,[2,[3,{}]]]', '{"b":1,"a":2}', '{"B":1,"a":2,"_":3,"A":4}', '{"\\u00e9":1,"z":2,"\\ud83d\\ude00":3,"\\uff21":4}',
  '{"a":{"d":[{"z":1,"y":2}],"c":null}}', ' { "x" : [ 1 , 2 ] , "w" : "s p" } ', '{"k":1,"k2":{"10":1,"9":2,"a":3}}',
]

function canonicalVectors() {
  return { cases: CANONICAL_INPUTS.map((input) => ({ input, canonical: canonical(JSON.parse(input)) })) }
}

// Numbers: what JSON cannot carry (NaN, the infinities, -0) travels as a JS number literal string, read with Number().
// round: Math.round, halves toward +Infinity, with the sign of a zero result (Object.is(r, -0)); canonical: a computed
// value written by canonical() (NaN and the infinities as null, -0 as 0), alone, in an array and as an object member;
// string: String(v), what searchRows and sort keys read.
const NUMBER_LITERALS = ['0', '-0', '0.5', '-0.5', '1.5', '-1.5', '2.5', '-2.5', '3.5', '-3.5', '0.49999999999999994', '-0.49999999999999994',
  '1.4999999999999998', '-1.4999999999999998', '0.4', '-0.4', '-0.6', '-1e-300', '5e-324', '-5e-324', '4503599627370495.5', '-4503599627370495.5',
  '4503599627370497', '-4503599627370497', '9007199254740992', '9007199254740993', '1e21', '-1e21', '1e300', '-1e300', '1.7976931348623157e308',
  '-1.7976931348623157e308', 'NaN', 'Infinity', '-Infinity', '123.456', '-123.456', '2.675', '1e-7', '-2.5e-10']
function numberVectors() {
  return {
    cases: NUMBER_LITERALS.map((lit) => {
      const x = Number(lit), r = Math.round(x)
      return { lit, round: canonical(r), round_neg_zero: Object.is(r, -0), canonical: canonical(x), in_array: canonical([x, -x]), in_object: canonical({ v: x, w: -x }), string: String(x) }
    }),
  }
}

// HLC: a script of wall-clock readings and observed remote times; every output is the clock's answer at that step.
function hlcVectors() {
  const scripts = [
    { name: 'wall moves forward: l resets', last: null, ops: [['tick', 1000], ['tick', 1001], ['tick', 1005]] },
    { name: 'same millisecond: l counts', last: null, ops: [['tick', 1000], ['tick', 1000], ['tick', 1000], ['tick', 1001]] },
    { name: 'wall goes backwards: never re-issue', last: null, ops: [['tick', 5000], ['tick', 4000], ['tick', 4999], ['tick', 5001]] },
    { name: 'observe a time ahead: next tick is later', last: null, ops: [['tick', 1000], ['observe', { ts: 31000, l: 4 }], ['tick', 1001], ['tick', 31000], ['tick', 31001]] },
    { name: 'observe behind or malformed: no change', last: null, ops: [['tick', 2000], ['observe', { ts: 1000, l: 9 }], ['observe', { ts: 2000 }], ['observe', null], ['observe', { l: 3 }], ['tick', 2000]] },
    { name: 'restored from disk', last: { ts: 9000, l: 3 }, ops: [['tick', 100], ['tick', 9000], ['tick', 9001]] },
    { name: 'fractional wall time floors', last: null, ops: [['tick', 1000.9], ['tick', 1000.2], ['tick', 1001.5]] },
  ]
  const cases = scripts.map(({ name, last, ops }) => {
    let wall = 0
    const c = createHlc({ now: () => wall, last })
    const steps = ops.map(([op, arg]) => {
      if (op === 'tick') { wall = arg; return { op, now: arg, out: c.tick(), peek: c.peek() } }
      c.observe(arg); return { op, t: arg, peek: c.peek() }
    })
    return { name, last, steps }
  })
  const pairs = [[{ ts: 1, l: 0 }, { ts: 2, l: 0 }], [{ ts: 2, l: 1 }, { ts: 2, l: 0 }], [{ ts: 2, l: 3 }, { ts: 2, l: 3 }], [{ ts: 5 }, { ts: 5, l: 1 }]]
  return { cases, compare: pairs.map(([a, b]) => ({ a, b, sign: Math.sign(compareHlc(a, b)) })) }
}

// Keyed rows: stamps, the per-field LWW merge every replica and the Worker share, and a Stream fold.
function rowsVectors() {
  const stamps = [[0, 'd1', 0], [1762600000000, 'devA', 0], [1762600000000, 'devA', 1], [1762600000000.7, 'w', 35], [-5, 'x', -1], [1762600000001, 'devB:tab2', 2176782335]]
    .map(([ts, writer, l]) => { const s = stampOf(ts, writer, l); return { ts, writer, l, stamp: s, hlc: stampHlc(s), writer_out: stampWriter(s) } })
  const legacy = ['1762600000000.devA.3', 'garbage'].map((s) => ({ stamp: s, hlc: stampHlc(s), writer_out: stampWriter(s) }))
  const A = (ts, l = 0) => stampOf(ts, 'A', l), B = (ts, l = 0) => stampOf(ts, 'B', l)
  const merges = [
    { name: 'a new row', row: null, patch: { id: 'r1', set: { text: 'hi', ord: 1 }, at: { text: A(10), ord: A(10) } } },
    { name: 'older stamp loses, newer wins, per field', row: { id: 'r1', text: 'hi', ord: 1, _s: { text: A(10), ord: A(10) } }, patch: { id: 'r1', set: { text: 'old', ord: 2 }, at: { text: A(9), ord: B(11) } } },
    { name: 'equal stamp: kept (idempotent redelivery)', row: { id: 'r1', text: 'hi', _s: { text: A(10) } }, patch: { id: 'r1', set: { text: 'x' }, at: { text: A(10) } } },
    { name: 'same ms: writer id breaks the tie', row: { id: 'r1', text: 'a', _s: { text: A(10) } }, patch: { id: 'r1', set: { text: 'b' }, at: { text: B(10) } } },
    { name: 'logical counter orders within a ms', row: { id: 'r1', text: 'a', _s: { text: B(10, 0) } }, patch: { id: 'r1', set: { text: 'b' }, at: { text: A(10, 1) } } },
    { name: 'id and _ fields are never written; unstamped fields skipped', row: { id: 'r1', text: 'a', _s: { text: A(1) } }, patch: { id: 'r1', set: { id: 'evil', _s: {}, _x: 1, text: 'b', untimed: 1 }, at: { id: A(9), _s: A(9), _x: A(9), text: A(2) } } },
    { name: 'a malformed patch changes nothing', row: { id: 'r1', text: 'a', _s: { text: A(1) } }, patch: { id: 7, set: { text: 'b' }, at: { text: A(2) } } },
    { name: 'null value is a value (soft delete)', row: { id: 'r1', text: 'a', del: false, _s: { text: A(1), del: A(1) } }, patch: { id: 'r1', set: { del: true, text: null }, at: { del: B(5), text: B(5) } } },
  ].map((m) => { const out = mergeRow(m.row ?? undefined, m.patch); return { ...m, out: out ?? null, changed: out !== (m.row ?? undefined), version: rowVersion(out) } })
  const entries = [
    { payload: { type: 'rows', payload: { rows: [{ id: 'a', set: { t: 1 }, at: { t: A(1) } }, { id: 'b', set: { t: 2 }, at: { t: A(1) } }] } } },
    { payload: { type: 'other', payload: { rows: [{ id: 'z', set: { t: 9 }, at: { t: A(99) } }] } } },
    { payload: { type: 'rows', payload: { rows: [{ id: 'a', set: { t: 3 }, at: { t: B(1) } }, { id: 'b', set: { t: 4 }, at: { t: A(0) } }] } } },
    { payload: { type: 'rows', payload: { rows: 'not a list' } } },
    { payload: { type: 'rows', payload: { rows: [{ id: 'c', set: { t: 5, u: 6 }, at: { t: A(2), u: A(2) } }, { id: 'a', set: { t: 3 }, at: { t: B(1) } }] } } },
  ]
  const steps = []; const map = new Map()
  for (const e of entries) { const changed = [...foldRows(map, [e])].sort(); steps.push({ entry: e, changed, rows: Object.fromEntries([...map.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) }) }
  return { stamps, legacy, merges, fold: steps }
}

// The model step: action, lifecycle, error names; entry order; the Stream entry envelope.
function modelVectors() {
  const life = { name: 'job', scope: 'ephemeral', initial: { state: 'idle', n: 0 }, states: ['idle', 'running', 'done'], transitions: { idle: ['running'], running: ['done', 'idle'], done: [] }, terminal: ['done'] }
  const spec = { ...life, actions: { start: (s) => ({ ...s, state: 'running' }), finish: (s) => ({ ...s, state: 'done' }), reset: (s) => ({ ...s, state: 'idle' }), bump: (s, p) => ({ ...s, n: s.n + (Number.isInteger(p?.by) ? p.by : 1) }) } }
  const d = declare(spec)
  const script = [['bump', {}], ['finish', {}], ['start', {}], ['bump', { by: 5 }], ['start', {}], ['nope', {}], ['finish', {}], ['reset', {}], ['bump', { by: 'x' }]]
  let s = d.initial; const steps = script.map(([type, payload]) => { const o = step(d, s, type, payload); s = o.state; return { type, payload, state: o.state, error: o.error } })
  const entries = [
    { device: 'b', seq: 1, ts: 100, type: 'bump', payload: { by: 2 } }, { device: 'a', seq: 2, ts: 100, type: 'start', payload: {} },
    { device: 'a', seq: 1, ts: 100, type: 'bump', payload: {} }, { device: 'a', seq: 3, ts: 100, l: 1, type: 'finish', payload: {} },
    { device: 'c', seq: 1, ts: 99, type: 'unknown', payload: {} }, { device: 'a', seq: 4, ts: 101, type: 'reset', payload: {} },
  ]
  const order = [...entries].sort(compareEntries).map((e) => `${e.device}:${e.seq}`)
  const sorted = [...entries].sort(compareEntries)
  const stream = [
    { id: '01K9HJB6G07777777777777777', device: 'devA', seq: 7, ts: 1762600000123, l: 2, type: 'bump', payload: { by: 1 }, actor: 'app:x', caused_by: '01K9HJB6G07777777777777770' },
    { device: 'devB', seq: 1, ts: 0, type: 'start', payload: {} },
  ].map((e) => { const se = toStreamEntry(e); return { entry: e, stream: se, back: fromStreamEntry(se) } })
  return { declaration: life, actions: { start: 'state := running', finish: 'state := done', reset: 'state := idle', bump: 'n := n + payload.by when payload.by is an integer, else n + 1' }, steps, entries, order, folded: fold(d, d.initial, sorted), stream }
}

// Gestures on several components, resolved against a state and replayed through `step`; plus the in-place selection.
function selectionVectors() {
  const comp = selection(); const s = JSON.parse(JSON.stringify(comp.initial))
  const script = [['set', { ids: ['a', 'b', 'a'], picks: ['x', 'y', 'z'] }], ['include', { id: 'c', on: true }], ['include', { id: 'c', on: true }], ['include', { id: 'a', on: false }], ['include', { id: 'q', on: false }], ['set', { ids: [] }], ['clear', {}]]
  return { initial: comp.initial, steps: script.map(([op, p]) => { comp.actions[op](s, p); return { op, payload: p, state: JSON.parse(JSON.stringify(s)) } }) }
}

// Pure derivations UI state is read through (what a view renders), each over a fixed state.
function derivedVectors() {
  const rows = [{ id: 'r1', title: 'Alpha', n: 3 }, { id: 'r2', title: 'beta', n: 12 }, { id: 'r3', title: 'Gamma ray', n: 'x12' }, { id: 'r4', note: 'ALPHABET' }]
  const search = ['', '  alp ', 'BETA', '12', 'zzz'].map((committed) => ({ committed, ids: searchRows(rows, { committed }).map((r) => r.id) }))
  const pages = [[{ page: 1, page_size: 10, total: null }, false], [{ page: 3, page_size: 10, total: 25 }, false], [{ page: 3, page_size: 10, total: 25 }, true], [{ page: 2, page_size: 7, total: 0 }, false]]
    .map(([s, extent]) => ({ state: s, extent, range: pageRange(s, { extent }) }))
  const panes = [
    { options: { panes: ['a', 'b', 'c'], rail_px: 34 }, state: { order: ['a', 'b', 'c'], sizes: { a: 0.5, b: 0.5, c: 0 }, collapsed: ['c'], focused: 'a' }, container_px: 1034 },
    { options: { panes: ['list', 'stage'], unit: 'px', fluid: 'stage', min: 200, rail_px: 0 }, state: { order: ['list', 'stage'], sizes: { list: 280, stage: null }, collapsed: [], focused: 'list' }, container_px: 1200 },
    { options: { panes: ['list', 'stage'], unit: 'px', fluid: 'stage', min: 200, rail_px: 0 }, state: { order: ['list', 'stage'], sizes: { list: 280, stage: null }, collapsed: ['list'], focused: 'stage' }, container_px: 100 },
  ].map((c) => ({ ...c, layout: splitLayout(registry.splitPane(c.options), c.state, c.container_px) }))
  const sortOpts = { keys: { pinned: { type: 'bool', dir: 'desc' }, updated: { type: 'time', from: ['updated_at', 'created_at'], dir: 'desc' }, title: { type: 'string' }, n: { type: 'number' } }, by: [['updated', 'desc']], lead: [['pinned', 'desc']] }
  const sortRows = [{ id: 'a', title: 'b', updated_at: '2026-11-01T00:00:00Z', n: 2 }, { id: 'b', title: 'a', created_at: '2026-11-03T00:00:00Z', n: 1 }, { id: 'c', title: 'C', pinned: true, n: null },
    { id: 'd', title: 'é', updated_at: 'not a time', n: 2 }, { id: 'e', title: 'a', updated_at: 1762000000000, n: 10 }, { id: 'f', title: 'Z', updated_at: '2026-11-01T00:00:00Z', pinned: 0 }]
  const sorts = [[['updated', 'desc']], [['title', 'asc']], [['title', 'desc'], ['n', 'asc']], [['n', 'desc']]].map((by) => {
    const comp = registry.sort(sortOpts); const { keyOf, compare } = sorter(comp, { by })
    return { by, ids: sortRows.map((r) => ({ r, k: keyOf(r) })).sort((x, y) => compare(x.k, y.k)).map((x) => x.r.id) }
  })
  const m = registry.modal()
  const open = (s, id, extra = {}) => m.actions.open(s, { id, return_to: `ret-${id}`, ...extra })
  const s1 = open(open(open(m.initial, 'a'), 'b'), 'c')
  const focus = [['close', { id: 'b' }], ['close', { id: 'zz' }], ['close_all', {}]].map(([op, p]) => ({ before: s1, op, payload: p, return_to: focusReturn(s1, m.actions[op](s1, p)) }))
  const u = registry.undoHistory(); let h = u.initial
  for (const id of ['e1', 'e2', 'e3']) h = u.actions.record(h, { id, actions: [{ id: `row-${id}` }], cursor_before: id, cursor_after: id })
  const seeks = [0, 1, 3, 2].map((position) => { const after = u.actions.seek(h, { position }); return { before: h, position, undone: undone(h, after).map((e) => e.ids), redone: redone(h, after).map((e) => e.ids) } })
  h = u.actions.seek(h, { position: 1 })
  const back = [3, 1, 0].map((position) => { const after = u.actions.seek(h, { position }); return { before: h, position, undone: undone(h, after).map((e) => e.ids), redone: redone(h, after).map((e) => e.ids) } })
  // virtual window: estimates, measurements, then window, anchor and the scroll_top that restores the anchor
  const ix = heightIndex({ estimate: (r) => (r.kind === 'img' ? 200 : 40) })
  const list = Array.from({ length: 50 }, (_, i) => ({ id: `w${i}`, kind: i % 7 === 3 ? 'img' : 'text' }))
  ix.sync(list)
  const measures = [['w0', 55], ['w3', 180], ['w10', 41.5], ['w49', 0], ['nope', 10], ['w11', -1]].map(([id, px]) => ({ id, px, moved: ix.measure(id, px) }))
  const windows = [[0, 600, 600], [1500, 800, 600], [99999, 800, 0], [-50, 300, 100]].map(([scroll_top, viewport_px, overscan_px]) => {
    const w = windowFor(ix, { scroll_top, viewport_px, overscan_px }); const a = anchorAt(ix, Math.max(0, scroll_top), (i) => list[i].id)
    return { scroll_top, viewport_px, overscan_px, window: w, anchor: a, restore: a ? scrollTopFor(ix, a) : null }
  })
  const offsets = [0, 1, 3, 4, 25, 50, 51].map((k) => ({ k, px: ix.offsetOf(k) }))
  return {
    search: { rows, cases: search }, pages, panes, sort: { options: sortOpts, rows: sortRows, cases: sorts }, focus,
    undo: { cases: [...seeks, ...back] },
    window: { rows: list, estimate: { img: 200, other: 40 }, measures, offsets, windows },
  }
}

// Resolve-only probes: gestures that resolve to nothing, and a gesture whose name is an action (its own gesture).
function resolveVectors() {
  const cases = []
  const probe = (kind, args, state, name, payload) => { const comp = registry[kind](...args); cases.push({ kind, args, state, gesture: name, payload, resolved: resolve(comp, state, name, payload) }) }
  probe('pagination', [{ page_size: 10 }], { page: 3, page_size: 10, total: 25 }, 'next', {})
  probe('pagination', [{ page_size: 10 }], { page: 1, page_size: 10, total: null }, 'prev', {})
  probe('listSelect', [], { cursor: null, anchor: 4, suspended: true }, 'move', { delta: 1, row_count: 3 })
  probe('listSelect', [], { cursor: 1, anchor: 1, suspended: false }, 'select', { index: 2 })
  probe('modal', [], { stack: [] }, 'escape', {})
  probe('request', [], { status: 'failed', id: 'X', progress: 0, status_text: null, result: null, error: { code: 'e' }, requested_at: null, deadline_at: null, started_at: null, ended_at: null }, 'retry', { at: 5 })
  probe('connection', [], registry.connection().initial, 'connect', { url: 'wss://x' })
  probe('undoHistory', [], { entries: [], position: 0, batch: null }, 'undo', {})
  return { cases }
}

export function buildCoreVectors() {
  return { numbers: numberVectors(), canonical: canonicalVectors(), hlc: hlcVectors(), rows: rowsVectors(), model: modelVectors(), selection: selectionVectors(), derived: derivedVectors(), resolve: resolveVectors() }
}
export const coreFileText = (v) => canonical(v) + '\n'
