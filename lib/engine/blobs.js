// The durable file uploader (PANGEA3-DESIGN §15 "Files: paste, drop and pick"; A7 persist before you attempt; the Blob primitive §3).
// A pasted, dropped or picked file is a BLOB the user made at a moment and must not lose: `add(file)` mints its id once, commits the
// bytes to IndexedDB (database `qk-blobs:<uid>`, its own, so no event append sits in front of it) and only then resolves, so the chip can
// go into the text; the upload follows and is retried under the same id after a dead connection, a closed tab or a restart until the
// server has every chunk. The server's routes are all idempotent (worker/files.js in zai3):
//   POST <root> {id, name, mime, size} -> {nchunks, chunk, have}   PUT <root>/<id>/<n> raw chunk   POST <root>/<id>/done
// a file is cut into `chunk` bytes (4 MiB), chunks the server already has are not sent again, and `done` is refused until all are in.
// Records: { id, root, name, mime, size, blob, state: 'pending' | 'ready' | 'refused', error, tries }. Pending = on this device and not
// yet fully on the server; the bytes stay in IndexedDB until it is (then they are dropped: the server's copy is the file). `refused` is
// the server's verdict on the file itself (too big, out of space, not allowed here): kept, shown, never retried by itself.
// Reading: `url(id)` is an object URL of the local bytes while they exist (a pending file shows in place, offline), else the server's.
// A mount shows `info(id)`: state, progress (bytes sent of total), and whether the next try is waiting on the network.
//
//   const blobs = await openBlobs({ uid })      const here = blobs.at('/api/files')      const meta = await here.add(file)
//   here.url(meta.id) -> Promise<{ url, local }>    here.info(meta.id) -> { state, sent, total, name, size, mime, error, waiting }
//   blobs.subscribe(fn) -> off     (fn() after any change; every root's view has it too)   blobs.pump()   blobs.close()
import { done, req, writerChain } from './idb.js';
import { createDeadlineFetch, DEADLINE_MS } from './deadline.js';
import { newFileId, nameFor } from '../files.js';

export const CHUNK = 4 * 1024 * 1024;
export const MAX_FILE = 256 * 1024 * 1024;
const STORE = 'files';
const NEVER_RETRY = new Set([400, 403, 404, 413]); // a verdict on the file or the place; 401 (signed out), 408, 429, 5xx and 409 are the moment

async function openDb(idb, name) {
  const open = idb.open(name, 1);
  open.onupgradeneeded = () => { const db = open.result; if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' }); };
  return req(open);
}

export async function openBlobs({
  uid = 'anon', indexedDB: idb = globalThis.indexedDB, fetch: fetchImpl, name = `qk-blobs:${uid}`,
  retryMs = { min: 2000, max: 300_000 }, setTimer = (f, ms) => globalThis.setTimeout(f, ms), clearTimer = (t) => globalThis.clearTimeout(t), win = globalThis,
  makeUrl = (b) => globalThis.URL.createObjectURL(b), revokeUrl = (u) => globalThis.URL.revokeObjectURL(u),
} = {}) {
  const net = createDeadlineFetch(fetchImpl, { deadlines: { ...DEADLINE_MS, upload: 120_000, meta: 15_000 } });
  const recs = new Map();        // id -> record (bytes included while pending)
  const live = new Map();        // id -> { sent, total, waiting }: transient progress, never stored
  const urls = new Map();        // id -> object URL of the local bytes (revoked on close)
  const listeners = new Set();
  const chain = writerChain();
  let db = null, closed = false, pumping = null, timer = null, backoff = retryMs.min;

  if (idb) {
    try {
      db = await openDb(idb, name);
      const all = await req(db.transaction(STORE).objectStore(STORE).getAll());
      for (const r of all) recs.set(r.id, r);
    } catch { db = null; } // no storage (a private window): files still upload from memory, they just are not kept across a reload
  }
  const notify = () => { for (const f of [...listeners]) { try { f(); } catch { /* a listener must not stop the others */ } } };
  const save = (rec) => (db ? chain.run(async () => { const tx = db.transaction(STORE, 'readwrite'); tx.objectStore(STORE).put(rec); await done(tx); }) : Promise.resolve());
  const forget = (id) => (db ? chain.run(async () => { const tx = db.transaction(STORE, 'readwrite'); tx.objectStore(STORE).delete(id); await done(tx); }) : Promise.resolve());

  const json = async (r) => { try { return await r.json(); } catch { return {}; } };
  async function send(rec, path, init, klass = 'meta') {
    return net.fetchWithin(klass, `${rec.root}${path}`, { credentials: 'same-origin', ...init }, { key: `blob:${rec.id}:${path}` });
  }
  /** One file to the server: make it, send the chunks it lacks, finish it. Throws { retry: true } for the moment, { refused } for a verdict. */
  async function upload(rec) {
    for (let round = 0; round < 3; round++) {
      const mk = await send(rec, '', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: rec.id, name: rec.name, mime: rec.mime, size: rec.size }) });
      const info = await json(mk);
      if (!mk.ok) throw (NEVER_RETRY.has(mk.status) ? { refused: info.error || `refused (${mk.status})` } : { retry: true });
      const chunk = info.chunk || CHUNK, have = new Set(info.have || []);
      const p = live.get(rec.id) || { sent: 0, total: rec.size, waiting: false };
      p.sent = Math.min(rec.size, have.size * chunk); p.waiting = false; live.set(rec.id, p); notify();
      for (let n = 0; n < info.nchunks; n++) {
        if (have.has(n)) continue;
        const part = rec.blob.slice(n * chunk, Math.min(rec.size, (n + 1) * chunk));
        const r = await send(rec, `/${rec.id}/${n}`, { method: 'PUT', body: part, headers: { 'content-type': 'application/octet-stream' } }, 'upload');
        if (!r.ok) { const j = await json(r); throw (NEVER_RETRY.has(r.status) ? { refused: j.error || `refused (${r.status})` } : { retry: true }); }
        p.sent = Math.min(rec.size, p.sent + (part.size || 0)); notify();
      }
      const fin = await send(rec, `/${rec.id}/done`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      if (fin.ok) return;
      if (fin.status === 409) continue; // the server lacks a chunk it was sent (a different isolate, a lost write): ask what it has and send the rest
      const j = await json(fin); throw (NEVER_RETRY.has(fin.status) ? { refused: j.error || `refused (${fin.status})` } : { retry: true });
    }
    throw { retry: true };
  }

  function schedule(ms) {
    if (closed) return;
    if (timer) clearTimer(timer);
    timer = setTimer(() => { timer = null; pump(); }, ms);
    timer?.unref?.();
  }
  /** Send every pending file, oldest first, one at a time; single-flight (a second call returns the run in progress and asks it to go round again). */
  function pump() {
    if (pumping) { pumping.again = true; return pumping.promise; }
    const run = { again: false, promise: null };
    run.promise = (async () => {
      let failed = false;
      do {
        run.again = false;
        const todo = [...recs.values()].filter((r) => r.state === 'pending' && r.blob).sort((a, b) => (a.at < b.at ? -1 : 1));
        for (const rec of todo) {
          if (closed) return;
          try {
            await upload(rec);
            rec.state = 'ready'; rec.blob = null; rec.error = null; live.delete(rec.id); failed = false; backoff = retryMs.min;
            await save(rec);
          } catch (e) {
            if (e && e.refused) { rec.state = 'refused'; rec.error = String(e.refused); live.delete(rec.id); await save(rec); }
            else { rec.tries = (rec.tries || 0) + 1; failed = true; const p = live.get(rec.id); if (p) p.waiting = true; }
          }
          notify();
          if (failed) break; // the network is the problem: the rest wait with it
        }
      } while (run.again && !failed && !closed);
      if (failed) { schedule(backoff); backoff = Math.min(retryMs.max, backoff * 2); }
    })().finally(() => { pumping = null; notify(); });
    pumping = run;
    return run.promise;
  }
  const kick = () => { backoff = retryMs.min; if (!closed) pump(); };
  win.addEventListener?.('online', kick);

  const view = (root) => ({
    root,
    subscribe(f) { listeners.add(f); return () => listeners.delete(f); },
    /** Commit a file to this device and start sending it. Resolves with { id, name, size, mime } once the bytes are stored (the chip may go in). */
    async add(file, { index = 0 } = {}) {
      if (!file || typeof file.size !== 'number') throw new Error('not a file');
      const id = newFileId(), meta = { id, name: nameFor(file, index), size: file.size, mime: file.type || 'application/octet-stream' };
      const rec = { ...meta, root, blob: file, state: 'pending', error: null, tries: 0, at: new Date().toISOString() };
      if (file.size < 1) { rec.state = 'refused'; rec.error = 'that file is empty'; } else if (file.size > MAX_FILE) { rec.state = 'refused'; rec.error = `files are at most ${MAX_FILE / 1024 / 1024} MB here`; }
      recs.set(id, rec);
      await save(rec);
      notify(); if (rec.state === 'pending') kick();
      return meta;
    },
    addAll(files) { return Promise.all(Array.from(files).map((f, i) => this.add(f, { index: i }))); },
    /** { state: 'pending' | 'ready' | 'refused' | 'remote', sent, total, name, size, mime, error, waiting } — 'remote': not made on this device (nothing local to show). */
    info(id) {
      const r = recs.get(id);
      if (!r || r.root !== root) return { state: 'remote' };
      const p = live.get(id);
      return { state: r.state, sent: p?.sent ?? 0, total: r.size, name: r.name, size: r.size, mime: r.mime, error: r.error, waiting: Boolean(p?.waiting) };
    },
    /** An object URL of the bytes on this device while they are here, else the server's address. */
    async url(id) {
      const r = recs.get(id);
      if (r?.blob && r.root === root) { if (!urls.has(id)) urls.set(id, makeUrl(r.blob)); return { url: urls.get(id), local: true }; }
      return { url: `${root}/${id}`, local: false };
    },
    /** Try a refused file again (the user changed something: made room, signed in as someone who may). */
    retry(id) { const r = recs.get(id); if (r && r.root === root && r.state === 'refused' && r.blob) { r.state = 'pending'; r.error = null; save(r); notify(); kick(); } },
  });

  const api = {
    at: (root) => view(root),
    subscribe(f) { listeners.add(f); return () => listeners.delete(f); },
    pump, kick,
    pending: () => [...recs.values()].filter((r) => r.state === 'pending').length,
    records: () => [...recs.values()].map(({ blob, ...r }) => ({ ...r, local: Boolean(blob) })),
    /** Forget a file's local record (its chip is gone for good): the bytes on the server stay. */
    forget: async (id) => { recs.delete(id); await forget(id); },
    stats: () => net.stats(),
    close() { closed = true; if (timer) clearTimer(timer); win.removeEventListener?.('online', kick); for (const u of urls.values()) { try { revokeUrl(u); } catch { /* gone */ } } urls.clear(); listeners.clear(); try { db?.close(); } catch { /* gone */ } },
  };
  if ([...recs.values()].some((r) => r.state === 'pending' && r.blob)) setTimer(() => pump(), 0); // what was pending when the tab closed goes on
  return api;
}
