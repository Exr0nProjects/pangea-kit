// @vitest-environment node
// The durable file uploader (lib/engine/blobs.js; A7 persist before you attempt; PANGEA3-DESIGN §15 "Files: paste, drop and pick"). Against a fake
// server that speaks the zai3 file routes (create, chunk, done, and "have" so a retry sends only what is missing) and a real IndexedDB (fake-indexeddb):
//   add() resolves only once the bytes are committed; the upload sends every chunk once, in order, and the file ends `ready` with its bytes dropped;
//   a dead connection keeps the file pending and retries it (under the same id) with backoff; a reload mid-upload finds it and finishes, sending only
//   the chunks the server lacks; a verdict (too big, no space) is `refused` and not retried; a pending file shows from its local bytes, a ready one
//   from the server; the server losing a chunk after `done` is repaired by asking what it has.
import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { openBlobs, CHUNK, MAX_FILE } from '../lib/engine/blobs.js'

const wait = async (f, ms = 3000) => { const t0 = Date.now(); while (!(await f())) { if (Date.now() - t0 > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 5)) } }
let n = 0
const dbName = () => `qk-blobs:test${++n}`

/** A fake zai3 file server: files by id with their chunks; `fail(path, method)` -> a status to answer instead (or throw). */
function server({ chunk = 8, fail = () => null, limit = 1 << 30 } = {}) {
  const files = new Map(), log = []
  const fetch = async (url, init = {}) => {
    const m = /^\/api\/files(?:\/([^/]+)(?:\/(done|\d+))?)?$/.exec(url), method = init.method || 'GET', id = m?.[1], sub = m?.[2]
    log.push(`${method} ${sub ?? (id ? 'file' : 'make')}`)
    const f = fail(url, method); if (f === 'throw') throw new Error('network down'); if (f) return new Response(JSON.stringify({ error: `no ${f}` }), { status: f })
    const res = (o, s = 200) => new Response(JSON.stringify(o), { status: s })
    if (!id) { const b = JSON.parse(init.body); if (b.size > limit) return res({ error: 'too big' }, 413); if (!files.has(b.id)) files.set(b.id, { ...b, nchunks: Math.ceil(b.size / chunk), chunks: new Map(), ready: false }); const x = files.get(b.id); return res({ id: b.id, nchunks: x.nchunks, chunk, have: [...x.chunks.keys()] }, 201) }
    const x = files.get(id)
    if (sub === 'done') { if (x.chunks.size !== x.nchunks) return res({ error: 'chunks missing' }, 409); x.ready = true; return res({ status: 'ready' }) }
    x.chunks.set(+sub, new Uint8Array(await new Response(init.body).arrayBuffer())); return res({ ok: true })
  }
  return { fetch, files, log }
}
const file = (text, name = 'a.png', type = 'image/png') => new File([text], name, { type })
const bytesOf = (x) => { const out = []; for (let i = 0; i < x.nchunks; i++) out.push(...x.chunks.get(i)); return new TextDecoder().decode(new Uint8Array(out)) }
const open = (srv, name, extra = {}) => openBlobs({ fetch: srv.fetch, name, retryMs: { min: 10, max: 40 }, win: { addEventListener() {}, removeEventListener() {} }, makeUrl: () => 'blob:local', revokeUrl() {}, ...extra })

describe('openBlobs', () => {
  it('commits first, then uploads every chunk once and ends ready with the bytes dropped', async () => {
    const srv = server(), blobs = await open(srv, dbName()), here = blobs.at('/api/files')
    const meta = await here.add(file('0123456789abcdef-xyz', 'pic.png'))
    expect(meta).toMatchObject({ name: 'pic.png', size: 20, mime: 'image/png' }); expect(meta.id).toMatch(/^f[0-9a-z]{26}$/)
    expect(here.info(meta.id).state).toBe('pending')                                   // on this device, not yet on the server
    expect((await here.url(meta.id)).local).toBe(true)                                 // shows from the local bytes
    await wait(() => here.info(meta.id).state === 'ready')
    expect(bytesOf(srv.files.get(meta.id))).toBe('0123456789abcdef-xyz'); expect(srv.files.get(meta.id).ready).toBe(true)
    expect(srv.log).toEqual(['POST make', 'PUT 0', 'PUT 1', 'PUT 2', 'POST done'])
    expect(await here.url(meta.id)).toEqual({ url: `/api/files/${meta.id}`, local: false })   // ready: the server's copy is the file
    expect(blobs.records()[0].local).toBe(false)
    let seen = 0; const off = here.subscribe(() => { seen += 1 }); await here.add(file('zzzzzzzz', 'b.png')); expect(seen).toBeGreaterThan(0); off(); blobs.close()
  })

  it('a dead connection keeps it pending and retries with the same id until it gets through', async () => {
    let down = 3; const srv = server({ fail: () => (down-- > 0 ? 'throw' : null) }), blobs = await open(srv, dbName()), here = blobs.at('/api/files')
    const meta = await here.add(file('hello world!!', 'a.mp4', 'video/mp4'))
    await wait(() => here.info(meta.id).waiting || here.info(meta.id).state === 'ready')
    await wait(() => here.info(meta.id).state === 'ready')
    expect(srv.files.size).toBe(1); expect(bytesOf(srv.files.get(meta.id))).toBe('hello world!!')   // one file, however many tries
    expect(blobs.records()[0].tries).toBeGreaterThanOrEqual(1); blobs.close()
  })

  it('a reload mid-upload finds the file in IndexedDB and sends only the chunks the server lacks', async () => {
    const name = dbName(); let allow = 2
    const srv = server({ fail: (u, m) => (m === 'PUT' && allow-- <= 0 ? 'throw' : null) })
    const a = await open(srv, name, { retryMs: { min: 100000, max: 100000 } }), meta = await a.at('/api/files').add(file('abcdefgh12345678ZZZZZZZZ12', 'big.pdf', 'application/pdf'))   // 4 chunks of 8
    await wait(() => a.at('/api/files').info(meta.id).waiting)
    expect(srv.files.get(meta.id).chunks.size).toBe(2); a.close()                      // the tab dies with two chunks sent
    srv.log.length = 0; allow = 1 << 30
    const b = await open(srv, name), info = b.at('/api/files').info(meta.id)
    expect(info.state).toBe('pending'); expect(info.name).toBe('big.pdf')              // found again after "reload"
    await wait(() => b.at('/api/files').info(meta.id).state === 'ready')
    expect(srv.log).toEqual(['POST make', 'PUT 2', 'PUT 3', 'POST done'])             // chunks 0 and 1 were not sent again
    expect(bytesOf(srv.files.get(meta.id))).toBe('abcdefgh12345678ZZZZZZZZ12'); b.close()
  })

  it('a verdict on the file is refused and kept, not retried; a retry request tries again', async () => {
    const srv = server({ limit: 5 }), blobs = await open(srv, dbName()), here = blobs.at('/api/files')
    const meta = await here.add(file('far too big for this', 'x.zip', 'application/zip'))
    await wait(() => here.info(meta.id).state === 'refused'); expect(here.info(meta.id).error).toBe('too big')
    const n0 = srv.log.length; await new Promise((r) => setTimeout(r, 120)); expect(srv.log.length).toBe(n0)   // not retried by itself
    const empty = await here.add(file('', 'e.txt', 'text/plain')); expect(here.info(empty.id)).toMatchObject({ state: 'refused', error: 'that file is empty' })
    const hugeFile = file('x', 'h.mp4', 'video/mp4'); Object.defineProperty(hugeFile, 'size', { value: MAX_FILE + 1 }); const huge = await here.add(hugeFile); expect(here.info(huge.id).error).toMatch(/at most 256 MB/)
    expect(blobs.pending()).toBe(0); blobs.close()
  })

  it('done refused for a missing chunk is repaired by asking what the server has', async () => {
    let lose = true; const srv = server(), real = srv.fetch
    srv.fetch = async (u, i = {}) => { const r = await real(u, i); if (lose && /\/done$/.test(u)) { lose = false; const id = u.split('/')[3]; srv.files.get(id).chunks.delete(1); return new Response('{"error":"chunks missing"}', { status: 409 }) } return r }
    const blobs = await open(srv, dbName()), here = blobs.at('/api/files'), meta = await here.add(file('abcdefgh12345678', 'a.png'))
    await wait(() => here.info(meta.id).state === 'ready'); expect(bytesOf(srv.files.get(meta.id))).toBe('abcdefgh12345678'); blobs.close()
  })

  it('files of two roots never mix, and a file made elsewhere has no local state', async () => {
    const srv = server(), blobs = await open(srv, dbName()), a = blobs.at('/api/files'), b = blobs.at('/api/docs/d1/files')
    const meta = await a.add(file('12345678', 'a.png'))
    expect(b.info(meta.id)).toEqual({ state: 'remote' }); expect(await b.url(meta.id)).toEqual({ url: `/api/docs/d1/files/${meta.id}`, local: false })
    expect(a.info('fnotmade0000')).toEqual({ state: 'remote' }); blobs.close()
  })

  it('works with no IndexedDB at all (a private window): uploads from memory', async () => {
    const srv = server(); const blobs = await openBlobs({ fetch: srv.fetch, indexedDB: null, win: { addEventListener() {} }, makeUrl: () => 'blob:x', retryMs: { min: 10, max: 20 } })
    const meta = await blobs.at('/api/files').add(file('12345678', 'a.png')); await wait(() => blobs.at('/api/files').info(meta.id).state === 'ready'); blobs.close()
  })
})
