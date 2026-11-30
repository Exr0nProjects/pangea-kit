// What a file embed draws inside its rectangle (PANGEA3-DESIGN §15 "Files: paste, drop and pick"). The slot, its title row, the window/full/
// fullscreen buttons and the resize grip are the doc embed's (embed.js embedSlot, the same manager); this fills the BODY. mountFile(body, spec,
// ctx) -> { dispose } is what an app's embed resolver returns as `mount` for a file chip.
//   image   an <img> that fits the box (full: its own size up to the column; window: contained in the height you dragged)
//   video   a <video controls>, audio an <audio controls> on a card
//   pdf     the pages, drawn to canvases as they scroll into view (ctx.pdf() loads pdf.js; the app owns that dependency)
//   word / sheet / slides   the thumbnail the application saved inside the file, else its first words / first rows (lib/files.js officePreview)
//   text    the first lines
//   other   a card
// Every kind but the media has the file CHIP row on top: the type tag in mono, the name, the size, a download link: the same look as the page's
// small pill (1.5px line, 4px radius, raised background). A file that is still on this device only (pending) is shown from its local bytes and
// says so ("uploading 41%", "offline: will upload"); a refused one says why. All output: the state is the editor's and blobs'.
import { fileKind, typeTag, humanSize, officePreview } from '../files.js';

const el = (D, tag, cls, attrs = {}, kids = []) => {
  const e = D.createElement(tag); if (cls) e.className = cls;
  for (const [k, v] of Object.entries(attrs)) if (v != null && v !== false) e.setAttribute(k, v === true ? '' : String(v));
  for (const k of [].concat(kids)) if (k != null) e.append(k);
  return e;
};
const ICON = {
  down: 'M10 3v10M6 9.5 10 13.5 14 9.5M4 16.5h12', open: 'M8 4H4v12h12v-4M11 3h6v6M17 3l-8 8',
};
const svg = (D, d) => { const s = D.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 20 20'); s.setAttribute('aria-hidden', 'true'); const p = D.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', d); s.append(p); return s; };
const MAX_OFFICE = 25 * 1024 * 1024, TEXT_BYTES = 12 * 1024, MAX_PAGES = 60;

/** The text of a pending file's state for the status chip, or '' when there is nothing to say. */
export function statusText(info, online = true) {
  if (!info) return '';
  if (info.state === 'refused') return `not uploaded: ${info.error || 'refused'}`;
  if (info.state !== 'pending') return '';
  if (!online || info.waiting) return 'offline: will upload when it can';
  return info.total > 0 && info.sent > 0 ? `uploading ${Math.min(99, Math.round((100 * info.sent) / info.total))}%` : 'uploading…';
}

export function mountFile(body, spec, ctx) {
  const D = body.ownerDocument, W = D.defaultView, blobs = ctx.blobs, id = spec.id, modal = Boolean(ctx.modal);
  let info = blobs.info(id), disposed = false, pdfDoc = null;
  const name = info.name || spec.name || spec.title || 'file', kind = fileKind(name, info.mime);
  const wrap = el(D, 'div', `qk-file qk-file-${kind}${modal ? ' qk-file-modal' : ''}`, { 'data-qk-file': id, 'data-kind': kind });
  const status = el(D, 'div', 'qk-file-status', { role: 'status', hidden: true });
  body.append(wrap, status);
  const offs = [];
  const paintStatus = () => {
    info = blobs.info(id);
    const t = statusText(info, W.navigator?.onLine !== false);
    status.textContent = t; status.hidden = !t; wrap.setAttribute('data-state', info.state);
  };
  paintStatus();
  offs.push(blobs.subscribe(paintStatus));
  const onNet = () => paintStatus(); W.addEventListener('online', onNet); W.addEventListener('offline', onNet);
  offs.push(() => { W.removeEventListener('online', onNet); W.removeEventListener('offline', onNet); });

  const card = (u, sizeText = null) => {
    const size = info.size ?? spec.size;
    const a = el(D, 'a', 'qk-file-btn qk-file-dl', { href: u.local ? u.url : `${u.url}?dl=1`, download: name, title: 'download', 'aria-label': 'download' }, [svg(D, ICON.down)]);
    const open = el(D, 'a', 'qk-file-btn qk-file-open', { href: u.url, target: '_blank', rel: 'noopener', title: 'open in a new tab', 'aria-label': 'open in a new tab' }, [svg(D, ICON.open)]);
    return el(D, 'div', 'qk-file-card', {}, [
      el(D, 'span', 'qk-file-tag', {}, [typeTag(name)]), el(D, 'span', 'qk-file-name', { title: name }, [name]),
      (sizeText ?? (size != null ? humanSize(size) : null)) != null ? el(D, 'span', 'qk-file-size', {}, [sizeText ?? humanSize(size)]) : null, el(D, 'span', 'qk-file-btns', {}, [a, open]),
    ]);
  };
  const failed = (u, why) => { wrap.replaceChildren(card(u), el(D, 'div', 'qk-file-note', {}, [why])); };
  const bytesOf = async (u, limit) => {
    const r = await W.fetch(u.url, { credentials: 'same-origin', ...(limit && !u.local ? { headers: { range: `bytes=0-${limit - 1}` } } : {}) });
    if (!r.ok) throw new Error(String(r.status));
    return new Uint8Array(await (limit && u.local ? r.blob().then((b) => b.slice(0, limit).arrayBuffer()) : r.arrayBuffer()));
  };

  async function pdfPages(u) {
    const pdfjs = await ctx.pdf?.(); if (!pdfjs) return failed(u, 'no PDF viewer here');
    const task = pdfjs.getDocument({ url: u.url, withCredentials: false });
    pdfDoc = await task.promise;
    if (disposed) { pdfDoc.destroy?.(); return; }
    const n = pdfDoc.numPages, pages = el(D, 'div', 'qk-file-pages');
    wrap.replaceChildren(card(u, `${n} page${n === 1 ? '' : 's'}${info.size != null ? ` · ${humanSize(info.size)}` : ''}`), pages);
    const first = await pdfDoc.getPage(1), v1 = first.getViewport({ scale: 1 }), count = Math.min(n, MAX_PAGES);
    const slots = [];
    for (let i = 1; i <= count; i++) { const c = el(D, 'canvas', 'qk-file-page', { 'data-page': i, 'aria-label': `page ${i} of ${n}` }); c.style.aspectRatio = `${v1.width} / ${v1.height}`; pages.append(c); slots.push(c); }
    if (n > count) pages.append(el(D, 'div', 'qk-file-note', {}, [`${n - count} more pages: open the file`]));
    const drawn = new Set();
    const draw = async (i) => {
      if (drawn.has(i) || disposed) return; drawn.add(i);
      const c = slots[i - 1], page = i === 1 ? first : await pdfDoc.getPage(i), dpr = Math.min(2, W.devicePixelRatio || 1);
      const w = Math.max(200, c.clientWidth || 600), vp0 = page.getViewport({ scale: 1 }), vp = page.getViewport({ scale: (w / vp0.width) * dpr });
      c.width = Math.round(vp.width); c.height = Math.round(vp.height);
      try { await page.render({ canvasContext: c.getContext('2d'), viewport: vp, canvas: c }).promise; c.setAttribute('data-drawn', ''); } catch { drawn.delete(i); }
    };
    const IO = W.IntersectionObserver;
    if (IO) { const io = new IO((es) => { for (const e of es) if (e.isIntersecting) draw(+e.target.getAttribute('data-page')); }, { rootMargin: '300px 0px' }); for (const c of slots) io.observe(c); offs.push(() => io.disconnect()); }
    else for (let i = 1; i <= Math.min(count, 3); i++) draw(i);
  }

  async function office(u) {
    wrap.replaceChildren(card(u));
    if ((info.size ?? spec.size ?? 0) > MAX_OFFICE) return;
    let bytes; try { bytes = await bytesOf(u); } catch { return; }
    if (disposed) return;
    const p = await officePreview(bytes, kind);
    if (disposed) return;
    const prev = el(D, 'div', 'qk-file-preview');
    if (p.thumb) { const url = W.URL.createObjectURL(new Blob([p.thumb.bytes], { type: p.thumb.mime })); offs.push(() => W.URL.revokeObjectURL(url)); prev.append(el(D, 'img', 'qk-file-thumb', { src: url, alt: `first page of ${name}`, draggable: 'false' })); }
    if (p.grid) { const t = el(D, 'table', 'qk-file-grid'); for (const [r, row] of p.grid.entries()) { const tr = el(D, 'tr'); for (let c = 0; c < Math.max(...p.grid.map((x) => x.length)); c++) tr.append(el(D, r === 0 ? 'th' : 'td', '', {}, [row[c] ?? ''])); t.append(tr); } prev.append(t); }
    else if (p.lines.length) prev.append(el(D, 'div', 'qk-file-lines', {}, p.lines.map((l, i) => el(D, 'div', i === 0 && kind === 'slides' ? 'qk-file-line qk-file-title' : 'qk-file-line', {}, [l]))));
    if (prev.childNodes.length) wrap.append(prev);
  }

  async function text(u) {
    wrap.replaceChildren(card(u));
    let b; try { b = await bytesOf(u, TEXT_BYTES); } catch { return; }
    if (disposed) return;
    const lines = new TextDecoder().decode(b).split(/\r?\n/).slice(0, 14);
    wrap.append(el(D, 'pre', 'qk-file-text', {}, [lines.join('\n')]));
  }

  async function start() {
    const u = await blobs.url(id);
    if (disposed) return;
    if (kind === 'image') {
      const img = el(D, 'img', 'qk-file-media', { src: u.url, alt: name, draggable: 'false', decoding: 'async' });
      img.addEventListener('error', () => { if (!disposed) failed(u, info.state === 'pending' ? 'this image is still on its way' : 'could not load this image'); });
      wrap.append(img);
    } else if (kind === 'video') {
      const v = el(D, 'video', 'qk-file-media', { src: u.url, controls: true, preload: 'metadata', playsinline: true });
      v.addEventListener('error', () => { if (!disposed) failed(u, 'this browser could not play this video'); });
      wrap.append(v);
    } else if (kind === 'audio') {
      wrap.append(card(u), el(D, 'audio', 'qk-file-audio', { src: u.url, controls: true, preload: 'metadata' }));
    } else if (kind === 'pdf') {
      wrap.append(card(u));
      try { await pdfPages(u); } catch { if (!disposed) failed(u, info.state === 'pending' ? 'this PDF is still on its way' : 'could not draw this PDF'); }
    } else if (kind === 'word' || kind === 'sheet' || kind === 'slides') await office(u);
    else if (kind === 'text') await text(u);
    else wrap.append(card(u));
  }
  start().catch(() => { if (!disposed) wrap.replaceChildren(el(D, 'div', 'qk-file-note', {}, ['could not open this file'])); });

  return {
    focus: null,
    dispose() { disposed = true; for (const f of offs) { try { f(); } catch { /* gone */ } } try { pdfDoc?.destroy?.(); } catch { /* gone */ } wrap.remove(); status.remove(); },
  };
}
