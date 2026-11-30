// A deterministic virtual clock for runtime conformance vectors (engine/sender, engine/deadline). Events run in
// (time, insertion) order; after each event every microtask and promise continuation drains (setImmediate) before the
// next event, so "what happens at time t" is one deterministic step. Timer ids are assigned in setTimer call order.
// Another implementation replays the same scenario on its own virtual clock and must write the same event log.
export function createSim() {
  let now = 0, seq = 0, nextId = 1
  const events = [] // { t, seq, fn, timer? }
  const log = []
  const push = (t, fn, timer = null) => { events.push({ t, seq: seq++, fn, timer }); events.sort((a, b) => a.t - b.t || a.seq - b.seq) }
  const drain = () => new Promise((r) => setImmediate(r))
  return {
    now: () => now,
    log,
    emit: (ev) => log.push({ t: now, ...ev }),
    at: (t, fn) => push(t, fn),
    after: (ms, fn) => push(now + ms, fn),
    setTimer(fn, ms) { const id = nextId++; log.push({ t: now, ev: 'timer', id, ms }); push(now + ms, () => { log.push({ t: now, ev: 'fire', id }); fn() }, id); return id },
    clearTimer(id) {
      if (id == null) return
      log.push({ t: now, ev: 'clear', id })
      const i = events.findIndex((e) => e.timer === id); if (i >= 0) events.splice(i, 1)
    },
    async run(limit = 10_000) {
      await drain()
      for (let n = 0; events.length && n < limit; n++) { const e = events.shift(); now = e.t; e.fn(); await drain() }
      if (events.length) throw new Error('sim: event limit reached')
    },
  }
}
