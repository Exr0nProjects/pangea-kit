// What a file embed draws in its body (lib/editor/filesdom.js; PANGEA3-DESIGN §15 "Files: paste, drop and pick"), in jsdom with a stub for the uploader's
// view: an image from its local bytes while pending, with a status chip that follows the upload and goes away when it is ready; a refused file says why;
// a PDF draws a card and one canvas per page at the page's own aspect; a Word file shows its first paragraphs; anything else is a card with a download
// link; a failed image falls back to a card with a note; dispose leaves nothing behind.
import { describe, expect, it } from 'vitest'
import { mountFile, statusText } from '../lib/editor/filesdom.js'

const stub = (info, url = { url: 'blob:local', local: true }) => { const subs = new Set(); const b = { info: () => info, url: async () => url, subscribe: (f) => { subs.add(f); return () => subs.delete(f) }, set: (i) => { info = i; for (const f of subs) f() }, subs }; return b }
const body = () => { document.body.innerHTML = '<div id="b"></div>'; return document.getElementById('b') }
const tick = () => new Promise((r) => setTimeout(r, 15))
const spec = (name) => ({ id: 'fabcdefgh12', name })

describe('statusText', () => {
  it('says what a pending or refused file is doing, and nothing for a ready one', () => {
    expect(statusText({ state: 'pending', sent: 0, total: 100 })).toBe('uploading…')
    expect(statusText({ state: 'pending', sent: 41, total: 100 })).toBe('uploading 41%')
    expect(statusText({ state: 'pending', sent: 100, total: 100 })).toBe('uploading 99%')           // never 100 until the server says ready
    expect(statusText({ state: 'pending', sent: 5, total: 100, waiting: true })).toBe('offline: will upload when it can')
    expect(statusText({ state: 'pending', sent: 5, total: 100 }, false)).toBe('offline: will upload when it can')
    expect(statusText({ state: 'refused', error: 'out of file space' })).toBe('not uploaded: out of file space')
    expect(statusText({ state: 'ready' })).toBe(''); expect(statusText({ state: 'remote' })).toBe(''); expect(statusText(null)).toBe('')
  })
})

describe('mountFile', () => {
  it('an image shows from its local bytes while pending, with a status that follows and clears', async () => {
    const b = stub({ state: 'pending', sent: 0, total: 50, name: 'shot.png', size: 50, mime: 'image/png' }), el = body()
    const h = mountFile(el, spec('shot.png'), { blobs: b }); await tick()
    const img = el.querySelector('img.qk-file-media'); expect(img.getAttribute('src')).toBe('blob:local'); expect(img.alt).toBe('shot.png')
    const st = el.querySelector('.qk-file-status'); expect(st.hidden).toBe(false); expect(st.textContent).toBe('uploading…'); expect(el.querySelector('.qk-file').getAttribute('data-state')).toBe('pending')
    b.set({ state: 'pending', sent: 25, total: 50, name: 'shot.png', size: 50 }); expect(st.textContent).toBe('uploading 50%')
    b.set({ state: 'ready', name: 'shot.png', size: 50 }); expect(st.hidden).toBe(true); expect(el.querySelector('.qk-file').getAttribute('data-state')).toBe('ready')
    h.dispose(); expect(el.children).toHaveLength(0); expect(b.subs.size).toBe(0)
  })
  it('a refused file says why', async () => {
    const el = body(); mountFile(el, spec('big.mov'), { blobs: stub({ state: 'refused', error: 'files are at most 256 MB here', name: 'big.mov', size: 9e8 }) }); await tick()
    expect(el.querySelector('.qk-file-status').textContent).toBe('not uploaded: files are at most 256 MB here')
  })
  it('a video and an audio file get controls; audio sits on a card', async () => {
    const v = body(); mountFile(v, spec('a.mp4'), { blobs: stub({ state: 'ready', name: 'a.mp4', size: 9 }, { url: '/api/files/x', local: false }) }); await tick()
    const vid = v.querySelector('video.qk-file-media'); expect(vid.controls).toBe(true); expect(vid.getAttribute('src')).toBe('/api/files/x'); expect(vid.getAttribute('preload')).toBe('metadata')
    const a = body(); mountFile(a, spec('a.mp3'), { blobs: stub({ state: 'ready', name: 'a.mp3', size: 9 }, { url: '/api/files/x', local: false }) }); await tick()
    expect(a.querySelector('audio').controls).toBe(true); expect(a.querySelector('.qk-file-tag').textContent).toBe('MP3')
  })
  it('anything else is a card: the type tag, the name, the size, a download link (the server\'s ?dl=1) and an open link', async () => {
    const el = body(); mountFile(el, spec('data.bin'), { blobs: stub({ state: 'ready', name: 'data.bin', size: 18_000_000 }, { url: '/api/files/x', local: false }) }); await tick()
    expect(el.querySelector('.qk-file-tag').textContent).toBe('BIN'); expect(el.querySelector('.qk-file-name').textContent).toBe('data.bin'); expect(el.querySelector('.qk-file-size').textContent).toBe('18 MB')
    const dl = el.querySelector('.qk-file-dl'); expect(dl.getAttribute('href')).toBe('/api/files/x?dl=1'); expect(dl.getAttribute('download')).toBe('data.bin')
    expect(el.querySelector('.qk-file-open').getAttribute('href')).toBe('/api/files/x')
    const loc = body(); mountFile(loc, spec('data.bin'), { blobs: stub({ state: 'pending', name: 'data.bin', size: 5 }) }); await tick()
    expect(loc.querySelector('.qk-file-dl').getAttribute('href')).toBe('blob:local')               // a local object URL downloads as is
  })
  it('a PDF is a card and one canvas per page at the page\'s own aspect; a missing viewer says so', async () => {
    const page = { getViewport: ({ scale }) => ({ width: 100 * scale, height: 140 * scale }), render: () => ({ promise: Promise.resolve() }) }
    const pdf = async () => ({ getDocument: () => ({ promise: Promise.resolve({ numPages: 3, getPage: async () => page, destroy() {} }) }) })
    const el = body(); mountFile(el, spec('plan.pdf'), { blobs: stub({ state: 'ready', name: 'plan.pdf', size: 2_000_000 }, { url: '/api/files/x', local: false }), pdf }); await tick(); await tick()
    expect(el.querySelector('.qk-file-size').textContent).toBe('3 pages · 2 MB'); expect(el.querySelectorAll('canvas.qk-file-page')).toHaveLength(3)
    expect(el.querySelector('canvas').style.aspectRatio).toBe('100 / 140')
    const none = body(); mountFile(none, spec('plan.pdf'), { blobs: stub({ state: 'ready', name: 'plan.pdf', size: 9 }, { url: '/api/files/x', local: false }) }); await tick(); await tick()
    expect(none.querySelector('.qk-file-note').textContent).toBe('no PDF viewer here')
  })
  it('a Word file shows its first paragraphs under the card', async () => {
    const { deflateRawSync } = await import('node:zlib')
    const xml = Buffer.from('<w:p><w:t>Trip plan</w:t></w:p><w:p><w:t>Day one</w:t></w:p>'), data = deflateRawSync(xml), nm = Buffer.from('word/document.xml')
    const u16 = (n) => Buffer.from([n & 255, n >> 8]), u32 = (n) => Buffer.from([n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255])
    const local = Buffer.concat([u32(0x04034b50), u16(20), u16(0), u16(8), u16(0), u16(0), u32(0), u32(data.length), u32(xml.length), u16(nm.length), u16(0), nm, data])
    const cd = Buffer.concat([u32(0x02014b50), u16(20), u16(20), u16(0), u16(8), u16(0), u16(0), u32(0), u32(data.length), u32(xml.length), u16(nm.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(0), nm])
    const zip = Buffer.concat([local, cd, u32(0x06054b50), u16(0), u16(0), u16(1), u16(1), u32(cd.length), u32(local.length), u16(0)])
    const el = body(), win = el.ownerDocument.defaultView, real = win.fetch
    win.fetch = async () => new Response(zip)
    // wait for the lines, not a fixed 30 ms: the fetch and inflate are async and a loaded machine took longer (the 2026-11-25 deploy gate failed here)
    try { mountFile(el, spec('trip.docx'), { blobs: stub({ state: 'ready', name: 'trip.docx', size: zip.length }, { url: '/api/files/x', local: false }) }); for (let i = 0; i < 300 && el.querySelectorAll('.qk-file-line').length < 2; i++) await tick() } finally { win.fetch = real }
    expect([...el.querySelectorAll('.qk-file-line')].map((x) => x.textContent)).toEqual(['Trip plan', 'Day one']); expect(el.querySelector('.qk-file-tag').textContent).toBe('DOCX')
  })
  it('an image that fails to load falls back to a card with a note (still on its way while pending)', async () => {
    const el = body(); mountFile(el, spec('x.png'), { blobs: stub({ state: 'pending', name: 'x.png', size: 5 }) }); await tick()
    el.querySelector('img').dispatchEvent(new Event('error')); expect(el.querySelector('.qk-file-note').textContent).toBe('this image is still on its way'); expect(el.querySelector('img')).toBeNull()
  })
})
