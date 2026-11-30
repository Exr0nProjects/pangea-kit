// The engine's conformance vectors (conformance/engine/*.json) must be what a fresh build produces, byte for byte.
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { canonical } from '../lib/canonical.js'
import { buildEngineVectors, runSender, runDeadline } from '../conformance/engine-vectors.js'

describe('engine conformance vectors', () => {
  it('a fresh build matches every stored vector', async () => {
    const dir = join(process.cwd(), 'conformance', 'engine')
    const fresh = await buildEngineVectors()
    const files = readdirSync(dir).filter((f) => f.endsWith('.json'))
    expect(files.map((f) => f.replace('.json', '')).sort()).toEqual(Object.keys(fresh).sort())
    for (const f of files) expect(canonical(fresh[f.replace('.json', '')]) + '\n', f).toBe(readFileSync(join(dir, f), 'utf8'))
  })
  it('the sender vector shows one id per intent, one in flight per stream, and the backoff cap', async () => {
    const { sender } = await buildEngineVectors()
    const first = sender.scenarios[0].log.filter((e) => e.ev === 'send').map((e) => `${e.id}:${e.attempt}`)
    // A heads s1, so B waits behind it until A is delivered; C (s2) runs beside A; every retry of A is "A".
    expect(first).toEqual(['A:1', 'A:2', 'C:1', 'A:3', 'C:2', 'B:1'])
    expect(sender.scenarios.every((s) => s.left.length === 0)).toBe(true)
    expect(sender.scenarios[3].log.filter((e) => e.ev === 'timer').map((e) => e.ms)).toEqual([400, 900, 2000, 5000, 12000, 30000, 30000])
  })
  it('runtime scenarios replay from the JSON inputs alone (what Swift does)', async () => {
    const dir = join(process.cwd(), 'conformance', 'engine')
    const strip = (sc, keys) => Object.fromEntries(Object.entries(sc).filter(([k]) => !keys.includes(k)))
    const sv = JSON.parse(readFileSync(join(dir, 'sender.json'), 'utf8')), dv = JSON.parse(readFileSync(join(dir, 'deadline.json'), 'utf8'))
    for (const sc of sv.scenarios) expect(canonical(await runSender(strip(sc, ['log', 'left', 'stats', 'outbox']))), sc.name).toBe(canonical(sc))
    for (const sc of dv.scenarios) expect(canonical(await runDeadline(strip(sc, ['log', 'stats']))), sc.name).toBe(canonical(sc))
    expect(sv.scenarios.length + dv.scenarios.length).toBe(7)
  })
})
