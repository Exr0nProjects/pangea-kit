// Run with node --expose-gc: soak-child.mjs <bounded|leaky>; prints the heapFlat result as JSON.
import { arena } from '../../../addons/bounded-memory/index.js'
import { heapFlat } from '../../../addons/bounded-memory/soak.js'
const mode = process.argv[2]
const mem = arena('soak', { budgetBytes: 64 << 20 })
const frames = mem.ring('frames', { capacity: 4096, width: 8, type: 'f32' })
const pool = mem.slabPool('slabs', { capacity: 8, slabBytes: 64 << 10 })
const cache = mem.lru('cache', { capacity: 256, estimatedEntryBytes: 64 })
mem.seal()
const leak = []
const row = new Float32Array(8)
const step = (i) => {
  row[0] = i; frames.push(row)
  const s = pool.acquire(); if (s >= 0) { pool.slab(s)[0] = i & 255; pool.release(s) }
  cache.set(i & 1023, i)
  if (mode === 'leaky') leak.push({ i, pad: new Array(16).fill(i) })
}
console.log(JSON.stringify(heapFlat({ step, warmup: 5000, iterations: 40000, samples: 16 })))
