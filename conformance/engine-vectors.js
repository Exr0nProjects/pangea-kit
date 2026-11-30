// Conformance vectors for the engine modules: deterministic scenarios whose outputs any other implementation (a
// Python or Worker port) must reproduce byte for byte in canonical JSON. `node conformance/engine-generate.mjs`
// writes them to conformance/engine/; tests/engine.conformance.test.js fails if a fresh build differs.
import { createTelemetryLane } from '../lib/engine/lane.js'
import { ledger } from '../lib/engine/jobs.js'
import { createSender, memoryOutbox, refusedForGood, BackpressureError, OUTBOX_LIMITS } from '../lib/engine/outbox.js'
import { diff, apply } from '../lib/engine/patch.js'
import { ulidFactory } from '../lib/engine/ulid.js'
import { createDeadlineFetch } from '../lib/engine/deadline.js'
import { createSim } from './sim.js'


export async function buildEngineVectors() {
  const out = {}

  // lane: drop-oldest under items and bytes bounds
  {
    const steps = []
    const lane = createTelemetryLane({ maxItems: 3, maxBytes: 60, setTimer: () => 0, sizeOf: (r) => r.size })
    for (const [n, size] of [[1, 10], [2, 10], [3, 10], [4, 10], [5, 35], [6, 70], [7, 5]]) {
      const accepted = lane.push({ n, size })
      steps.push({ push: { n, size }, accepted, counts: lane.counts() })
    }
    out.lane = { limits: { maxItems: 3, maxBytes: 60 }, steps }
  }

  // outbox admission: refuse when the next item would pass a bound; nothing already held changes
  {
    const box = memoryOutbox({ limits: { maxItems: 3, maxBytes: 1_000_000 } })
    const steps = []
    for (const id of ['a', 'b', 'a', 'c', 'd']) {
      let outcome
      try { box.admit(1); outcome = (await box.put([{ id, body: { id } }])) ? 'stored' : 'duplicate' } catch (e) { outcome = e instanceof BackpressureError ? 'backpressure' : 'error' }
      steps.push({ id, outcome, held: (await box.all()).map((r) => r.id) })
    }
    out.outbox_admit = { limits: { maxItems: 3 }, steps }
  }

  // sender: per-stream FIFO, same id on every retry, verdict classes, backoff timers; on a virtual clock (sim.js)
  out.sender = { outboxLimits: OUTBOX_LIMITS, refusedForGood: Object.fromEntries([200, 400, 401, 404, 408, 409, 429, 500, 503].map((c) => [c, refusedForGood(c)])), scenarios: [] }
  for (const sc of SENDER_SCENARIOS) out.sender.scenarios.push(await runSender(sc))
  // ledger eviction order: outside the window first, then oldest; ties by id
  {
    const b = ledger()
    const adds = [['x', 5, '2026-10-01'], ['y', 5, '2026-11-07'], ['z', 5, '2026-09-01'], ['w', 5, '2026-11-05'], ['v', 5, '2026-09-01']]
    for (const [id, bytes, last] of adds) b.add(id, bytes, 1, last)
    out.ledger = { adds, keepAfter: '2026-11-01', order: b.evictionOrder({ keepAfter: '2026-11-01' }).map((p) => [p.id, p.inWindow]), total: b.total() }
  }

  // patches: diff then apply reproduces next
  {
    const prev = { rev: 1, a: 1, maps: { x: { v: 1 }, y: { v: 2 } }, list: { l: [{ i: 0 }, { i: 1 }, { i: 2 }] } }
    const keepX = prev.maps.x
    const l = prev.list.l
    const next = { rev: 2, a: 1, maps: { x: keepX, z: { v: 3 } }, list: { l: [l[0], { i: 'mid' }, l[2], { i: 3 }] } }
    const p = diff(prev, next, { maps: ['maps', 'list'] })
    out.patch = { maps: ['maps', 'list'], prev, next, patch: p, applied: apply(JSON.parse(JSON.stringify(prev)), p) }
  }

  // ulid: fixed time and randomness, monotonic within one millisecond
  {
    const u = ulidFactory({ now: () => 1_762_600_000_000, random: (n) => new Uint8Array(n).fill(7) })
    out.ulid = { now: 1_762_600_000_000, random_fill: 7, ids: [u(), u(), u()] }
  }

  // deadline: class deadlines and latest-wins supersede, on a virtual clock (sim.js)
  out.deadline = { scenarios: [] }
  for (const sc of DEADLINE_SCENARIOS) out.deadline.scenarios.push(await runDeadline(sc))
  return out
}

// ---- runtime scenarios (inputs and the full timed event log; conformance/README.md "Runtime vectors") ----
// sender: `responses["<id>:<attempt>"]` = { status } or { throw: true }, answered `after` ms later; unlisted attempts get
// `default`. Log events: enqueue {id, outcome}, send {id, attempt}, response {id, attempt, status | throw}, delivered
// {id}, refused {id}, timer {id, ms}, fire {id}.
export const SENDER_SCENARIOS = [
  { name: 'verdict classes: throw and 503 retry, 400 refused for good, 429 retried, one in flight per stream', retryMs: [100, 200, 400],
    enqueues: [{ at: 0, stream: 's1', id: 'A' }, { at: 0, stream: 's1', id: 'B' }, { at: 0, stream: 's2', id: 'C' }],
    responses: { 'A:1': { throw: true, after: 10 }, 'A:2': { status: 503, after: 10 }, 'A:3': { status: 200, after: 10 }, 'B:1': { status: 400, after: 5 }, 'C:1': { status: 429, after: 20 }, 'C:2': { status: 200, after: 5 } } },
  { name: 'backpressure refuses loudly, a repeated id is the same intent', retryMs: [100], limits: { maxItems: 2 },
    enqueues: [{ at: 0, stream: 's', id: 'a' }, { at: 1, stream: 's', id: 'a' }, { at: 2, stream: 's', id: 'b' }, { at: 3, stream: 's', id: 'c' }, { at: 200, stream: 's', id: 'c' }],
    default: { status: 200, after: 50 } },
  { name: 'enqueue during a flush: same stream follows the head, a new stream waits for the again pass', retryMs: [100],
    enqueues: [{ at: 0, stream: 's1', id: 'x' }, { at: 10, stream: 's2', id: 'y' }, { at: 20, stream: 's1', id: 'z' }],
    responses: { 'x:1': { status: 200, after: 100 } }, default: { status: 200, after: 10 } },
  { name: 'backoff walks the schedule and caps at its last step', retryMs: [400, 900, 2000, 5000, 12000, 30000],
    enqueues: [{ at: 0, stream: 's', id: 'p' }],
    responses: Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((n) => [`p:${n}`, n < 8 ? { status: 503, after: 1 } : { status: 200, after: 1 }])) },
  { name: 'a retry timer fires while a flush runs: the again pass re-sends the failed head at once', retryMs: [100],
    enqueues: [{ at: 0, stream: 's1', id: 'p' }, { at: 0, stream: 's2', id: 'q' }],
    responses: { 'p:1': { status: 500, after: 10 }, 'q:1': { status: 200, after: 300 }, 'p:2': { status: 500, after: 10 }, 'p:3': { status: 200, after: 10 } } },
]
export async function runSender(sc) {
  const sim = createSim()
  const box = memoryOutbox({ limits: sc.limits || {} })
  const reply = (id, n) => sc.responses?.[`${id}:${n}`] || sc.default || { status: 200, after: 10 }
  const sender = createSender({ outbox: box, retryMs: sc.retryMs, setTimer: (fn, ms) => sim.setTimer(fn, ms), clearTimer: (id) => sim.clearTimer(id),
    onDelivered: (row) => sim.emit({ ev: 'delivered', id: row.id }), onRefused: (row) => sim.emit({ ev: 'refused', id: row.id }),
    send: (e) => { sim.emit({ ev: 'send', id: e.id, attempt: e.attempt }); const r = reply(e.id, e.attempt)
      return new Promise((resolve, reject) => sim.after(r.after, () => { if (r.throw) { sim.emit({ ev: 'response', id: e.id, attempt: e.attempt, throw: true }); reject(new Error('net')) } else { sim.emit({ ev: 'response', id: e.id, attempt: e.attempt, status: r.status }); resolve({ ok: r.status >= 200 && r.status < 300, status: r.status }) } })) } })
  for (const q of sc.enqueues) sim.at(q.at, () => {
    const L = { ...OUTBOX_LIMITS, ...(sc.limits || {}) }
    const expect = box.has(q.id) ? 'duplicate' : box.size().items + 1 > L.maxItems ? 'backpressure' : 'stored'
    sim.emit({ ev: 'enqueue', id: q.id, outcome: expect })
    sender.enqueue(q.stream, q.body ?? { id: q.id }, { id: q.id }).then(() => { if (expect === 'backpressure') throw new Error(`sim: ${q.id} expected backpressure`) },
      (e) => { if (!(e instanceof BackpressureError) || expect !== 'backpressure') throw e })
  })
  await sim.run()
  return { ...sc, log: sim.log, left: (await box.all()).map((r) => r.id), stats: sender.stats(), outbox: box.stats() }
}

// deadline: each call starts at `at` with its class and key; its work answers `after` ms later ('ok' with the call name,
// or 'fail'), or never ('hang'). Log events: call {call}, timer {id, ms}, fire {id}, clear {id}, result {call, outcome:
// ok | DeadlineError | SupersededError | failed | TypeError}.
export const DEADLINE_SCENARIOS = [
  { name: 'deadline by class, latest wins by key, a tie goes to the deadline, an unknown class throws', deadlines: { read: 100, send: 50 },
    calls: [
      { call: 'c1', at: 0, klass: 'read', key: 'k', outcome: 'ok', after: 30 },
      { call: 'c2', at: 40, klass: 'read', key: 'k', outcome: 'hang' },
      { call: 'c3', at: 50, klass: 'send', key: 's', outcome: 'ok', after: 50 },
      { call: 'c4', at: 60, klass: 'read', key: 'k2', outcome: 'ok', after: 80 },
      { call: 'c5', at: 70, klass: 'read', key: 'k2', outcome: 'ok', after: 10 },
      { call: 'c6', at: 90, klass: 'read', key: null, outcome: 'fail', after: 5 },
      { call: 'c7', at: 100, klass: 'nope', key: null, outcome: 'ok', after: 1 },
      { call: 'c8', at: 120, klass: 'read', key: 'k', outcome: 'ok', after: 99 },
    ] },
  { name: 'three supersedes in a row, then the survivor answers', deadlines: { pull: 1000 },
    calls: [
      { call: 'p1', at: 0, klass: 'pull', key: 'stream', outcome: 'hang' }, { call: 'p2', at: 5, klass: 'pull', key: 'stream', outcome: 'hang' },
      { call: 'p3', at: 5, klass: 'pull', key: 'stream', outcome: 'ok', after: 400 }, { call: 'p4', at: 10, klass: 'pull', key: 'other', outcome: 'ok', after: 1000 },
    ] },
]
export async function runDeadline(sc) {
  const sim = createSim()
  const net = createDeadlineFetch(null, { deadlines: sc.deadlines, now: sim.now, setTimer: (fn, ms) => sim.setTimer(fn, ms), clearTimer: (id) => sim.clearTimer(id) })
  for (const c of sc.calls) sim.at(c.at, () => {
    sim.emit({ ev: 'call', call: c.call })
    net.within(c.klass, () => new Promise((resolve, reject) => { if (c.outcome !== 'hang') sim.after(c.after, () => (c.outcome === 'ok' ? resolve(c.call) : reject(new Error('boom')))) }), { key: c.key })
      .then(() => sim.emit({ ev: 'result', call: c.call, outcome: 'ok' }), (e) => sim.emit({ ev: 'result', call: c.call, outcome: e.name === 'Error' ? 'failed' : e.name }))
  })
  await sim.run()
  return { ...sc, log: sim.log, stats: net.stats() }
}
