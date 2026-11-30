// Files in a document (The owner 2026-11-21 16:51 PST, zai: "can u make pasting in rich things a thing ? images, videos, files . drag and drop
// should insert. it should be a little transclusion / resizable thing kinda like the docs . not actually transclusion, necessarily, can
// render files as blobs but like word docs and stuff it should show idk"; 16:51: "but make it fit the vibe . chips and such").
// PANGEA3-DESIGN §15 "Files: paste, drop and pick". Pure and DOM-free: what a file IS in the text, what kind it is, how big it reads, which
// clipboard or drag payload is a file, and what a Word, Excel or PowerPoint file holds that can be shown without Office (a zip of XML).
//
// In the text a file is the kit's reference chip with kind `file`: `[[file:<id>|name]]`, `[[file:<id>|name|h=<px>]]` (a window of that
// height) or `|h=<px>|fit` (full, keeping the window height): the same label grammar as a doc embed (embed.js parseEmbedLabel), so a file is
// resized, folded and fullscreened by the same gestures. A chip that is the whole line is drawn as a thin rectangle with the file inside
// (an image, a video, a PDF's pages, an office file's preview); typed inside a sentence it stays the small pill.
import { parseEmbedLabel, withHeight } from './editor/embed.js';
import { ulid } from './engine/ulid.js';

/** The file id minted once where the file is added (the chip's key and the upload's id: a retry is the same file). */
export const newFileId = () => `f${ulid().toLowerCase()}`;
export const FILE_ID = /^[A-Za-z0-9_-]{8,64}$/;
/** A row that is exactly one file chip (what the app draws as an embedded file): `[[file:<id>|label]]`, nothing else on the line. */
export const FILE_CHIP_RE = /^\s*\[\[file:([A-Za-z0-9_-]{8,64})\|([^\]\n]{0,120})\]\]\s*$/;
export const fileEmbedOf = (text) => { const m = FILE_CHIP_RE.exec(text || ''); return m ? { id: m[1], label: m[2] } : null; };
/** A chip label: one line, no brackets or bars (they end a chip), at most 100 characters (the extension stays: it says what the file is). */
export const cleanFileLabel = (name) => {
  const t = String(name ?? '').replace(/[[\]|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim() || 'file';
  if (t.length <= 100) return t;
  const dot = t.lastIndexOf('.'), ext = dot > 0 && t.length - dot <= 10 ? t.slice(dot) : '';
  return `${t.slice(0, 100 - ext.length - 1).trimEnd()}…${ext}`;
};
export const fileChip = (id, name, h = null) => `[[file:${id}|${withHeight(cleanFileLabel(name), h)}]]`;
export { parseEmbedLabel };

export const extOf = (name) => { const m = /\.([A-Za-z0-9]{1,8})$/.exec(String(name ?? '')); return m ? m[1].toLowerCase() : ''; };
const BY_EXT = {
  image: 'png jpg jpeg gif webp avif bmp svg ico heic heif', video: 'mp4 webm mov m4v ogv mpeg mpg', audio: 'mp3 m4a aac wav flac ogg oga opus weba',
  pdf: 'pdf', word: 'doc docx odt rtf pages', sheet: 'xls xlsx ods csv tsv numbers', slides: 'ppt pptx odp key',
  text: 'txt md markdown json yaml yml toml log js mjs ts tsx jsx py rb go rs c h cpp java sh css html xml sql ini tex bib srt vtt',
  archive: 'zip tar gz tgz 7z rar bz2 xz dmg',
};
const KIND_OF = Object.fromEntries(Object.entries(BY_EXT).flatMap(([k, v]) => v.split(' ').map((e) => [e, k])));
/** What a file is for drawing it: 'image' | 'video' | 'audio' | 'pdf' | 'word' | 'sheet' | 'slides' | 'text' | 'archive' | 'other'. The name's
 *  extension decides; a name without a known one falls back on the MIME type the browser reported. */
export function fileKind(name, mime = '') {
  const k = KIND_OF[extOf(name)];
  if (k) return k;
  const m = String(mime).toLowerCase();
  if (m.startsWith('image/')) return 'image'; if (m.startsWith('video/')) return 'video'; if (m.startsWith('audio/')) return 'audio';
  if (m === 'application/pdf') return 'pdf'; if (m.startsWith('text/')) return 'text';
  return 'other';
}
/** The height a new file's chip starts with: a PDF is a window (its pages scroll inside), everything else is drawn at its own size (null). */
export const defaultHeight = (kind) => (kind === 'pdf' ? 460 : null);
/** The little type tag on a file's chip: its extension in capitals ("DOCX"), at most 4 characters, "FILE" when it has none. */
export const typeTag = (name) => (extOf(name) || 'file').slice(0, 4).toUpperCase();
/** "12 B", "3.4 KB", "18 MB", "1.2 GB" (powers of 1000, one decimal under 10). */
export function humanSize(n) {
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 1000) return `${n} B`;
  const u = ['KB', 'MB', 'GB', 'TB']; let v = n / 1000, i = 0;
  while (v >= 1000 && i < u.length - 1) { v /= 1000; i += 1; }
  return `${v < 10 ? v.toFixed(1).replace(/\.0$/, '') : Math.round(v)} ${u[i]}`;
}
/** The name a pasted blob without one gets: "image.png" from image/png. */
export const nameFor = (file, i = 0) => {
  if (file.name) return file.name;
  const sub = String(file.type || '').split('/')[1]?.split(/[;+]/)[0] || 'bin';
  return `${String(file.type || '').split('/')[0] || 'file'}${i ? `-${i + 1}` : ''}.${sub === 'jpeg' ? 'jpg' : sub}`;
};

/** The files in a clipboard or drag payload that should become embeds, or []. A copied file (Finder), a screenshot and a picture copied from
 *  a page are files; a paste that also carries text keeps its text (Excel puts a picture of the cells beside the cells, a page's selection
 *  puts its images beside its words) unless that text is only the file's own name. `dt` is a DataTransfer (paste: clipboardData). */
export function filesOf(dt, { drop = false } = {}) {
  if (!dt) return [];
  const list = [];
  for (const f of Array.from(dt.files || [])) list.push(f);
  if (!list.length && dt.items) for (const it of Array.from(dt.items)) if (it.kind === 'file') { const f = it.getAsFile?.(); if (f) list.push(f); }
  if (!list.length) return [];
  if (drop) return list;
  let text = ''; try { text = (dt.getData?.('text/plain') || '').trim(); } catch { /* a protected payload */ }
  if (text && !list.some((f) => f.name && (text === f.name || text.split(/\r?\n/).includes(f.name)))) return [];
  return list;
}
/** Does a drag in progress carry files (dragover cannot read them, only the types)? */
export const dragHasFiles = (dt) => Array.from(dt?.types || []).includes('Files');

// ------------------------------------------------------------------ office files without Office
// .docx .xlsx .pptx (and OpenDocument) are zips of XML. What is cheap and honest to show: the thumbnail the application saved inside
// (docProps/thumbnail.jpeg, Thumbnails/thumbnail.png) and the first words (Word: paragraphs; Excel: the first rows of the first sheet;
// PowerPoint: the first slide's text). Nothing is executed; entries over 16 MB are not opened.
const u16 = (b, o) => b[o] | (b[o + 1] << 8), u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const utf8 = (b) => new TextDecoder('utf-8').decode(b);
const MAX_ENTRY = 16 * 1024 * 1024;
/** The central directory of a zip: Map name -> { method, csize, usize, off }. Empty for anything that is not one. */
export function zipIndex(b) {
  const out = new Map();
  let e = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) if (u32(b, i) === 0x06054b50) { e = i; break; }
  if (e < 0) return out;
  let n = u16(b, e + 10), p = u32(b, e + 16);
  while (n-- > 0 && p + 46 <= b.length && u32(b, p) === 0x02014b50) {
    const nl = u16(b, p + 28), xl = u16(b, p + 30), cl = u16(b, p + 32);
    out.set(utf8(b.subarray(p + 46, p + 46 + nl)), { method: u16(b, p + 10), csize: u32(b, p + 20), usize: u32(b, p + 24), off: u32(b, p + 42) });
    p += 46 + nl + xl + cl;
  }
  return out;
}
/** One entry's bytes (stored or deflated), or null (too big, encrypted, truncated). */
export async function zipRead(b, ent) {
  if (!ent || ent.usize > MAX_ENTRY || ent.off + 30 > b.length || u32(b, ent.off) !== 0x04034b50) return null;
  const start = ent.off + 30 + u16(b, ent.off + 26) + u16(b, ent.off + 28), raw = b.subarray(start, start + ent.csize);
  if (raw.length !== ent.csize) return null;
  if (ent.method === 0) return raw;
  if (ent.method !== 8 || typeof DecompressionStream !== 'function') return null;
  try {
    const src = new ReadableStream({ start(c) { c.enqueue(raw); c.close(); } });
    return new Uint8Array(await new Response(src.pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
  } catch { return null; }
}
const XML_ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unxml = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_m, e) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)) : XML_ENT[e.toLowerCase()]));
const textRuns = (xml, tag) => { const re = new RegExp(`<${tag}(?: [^>]*)?>([^<]*)</${tag}>`, 'g'); const out = []; for (let m; (m = re.exec(xml));) out.push(unxml(m[1])); return out; };
const colIndex = (ref) => { let n = 0; for (const c of /^[A-Z]+/.exec(ref)?.[0] || 'A') n = n * 26 + c.charCodeAt(0) - 64; return n - 1; };

/** What a zip-based office file shows: { thumb: { bytes, mime } | null, lines: string[] (Word, PowerPoint), grid: string[][] | null (Excel) }.
 *  kind: 'word' | 'sheet' | 'slides' (fileKind). Never throws: a file that is not what its name says shows nothing. */
export async function officePreview(bytes, kind, { maxLines = 12, maxRows = 8, maxCols = 6 } = {}) {
  const out = { thumb: null, lines: [], grid: null };
  try {
    const idx = zipIndex(bytes);
    if (!idx.size) return out;
    const th = ['docProps/thumbnail.jpeg', 'docProps/thumbnail.jpg', 'docProps/thumbnail.png', 'Thumbnails/thumbnail.png'].find((n) => idx.has(n));
    if (th) { const t = await zipRead(bytes, idx.get(th)); if (t?.length) out.thumb = { bytes: t, mime: th.endsWith('png') ? 'image/png' : 'image/jpeg' }; }
    const text = async (n) => { const e = idx.get(n); const r = e && (await zipRead(bytes, e)); return r ? utf8(r) : ''; };
    if (kind === 'word') {
      const xml = await text('word/document.xml') || await text('content.xml');
      const paras = xml.match(/<(?:w:p|text:p|text:h)[ >][\s\S]*?<\/(?:w:p|text:p|text:h)>/g) || [];
      for (const p of paras) { const t = (textRuns(p, 'w:t').join('') || unxml(p.replace(/<[^>]+>/g, ''))).replace(/\s+/g, ' ').trim(); if (t) out.lines.push(t.slice(0, 160)); if (out.lines.length >= maxLines) break; }
    } else if (kind === 'slides') {
      const names = [...idx.keys()].filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => parseInt(a.match(/\d+/)[0], 10) - parseInt(b.match(/\d+/)[0], 10));
      const xml = names.length ? await text(names[0]) : await text('content.xml');
      out.lines = (textRuns(xml, 'a:t').length ? textRuns(xml, 'a:t') : textRuns(xml, 'text:p')).map((t) => t.replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, maxLines).map((t) => t.slice(0, 160));
    } else if (kind === 'sheet') {
      const sis = ((await text('xl/sharedStrings.xml')).match(/<si[ >][\s\S]*?<\/si>/g) || []).map((si) => textRuns(si.replace(/<rPh[\s\S]*?<\/rPh>/g, ''), 't').join(''));
      const sheet = await text('xl/worksheets/sheet1.xml');
      const grid = [];
      for (const rowM of (sheet.match(/<row[ >][\s\S]*?<\/row>/g) || []).slice(0, maxRows)) {
        const row = [];
        for (const c of rowM.match(/<c [^>]*?(?:\/>|>[\s\S]*?<\/c>)/g) || []) {
          const ref = /r="([A-Z]+\d+)"/.exec(c)?.[1]; if (!ref) continue;
          const col = colIndex(ref); if (col >= maxCols) continue;
          const t = /t="(\w+)"/.exec(c)?.[1], v = /<v>([^<]*)<\/v>/.exec(c)?.[1], inl = /<is>([\s\S]*?)<\/is>/.exec(c);
          row[col] = String(t === 's' ? sis[+v] ?? '' : inl ? textRuns(inl[1], 't').join('') : v !== undefined ? unxml(v) : '').slice(0, 40);
        }
        grid.push(Array.from(row, (x) => x ?? ''));
      }
      if (grid.some((r) => r.some(Boolean))) out.grid = grid;
      else { const ods = await text('content.xml'); const rows = (ods.match(/<table:table-row[ >][\s\S]*?<\/table:table-row>/g) || []).slice(0, maxRows).map((r) => (r.match(/<table:table-cell[ >][\s\S]*?<\/table:table-cell>/g) || []).slice(0, maxCols).map((c) => unxml(c.replace(/<[^>]+>/g, '')).slice(0, 40))); if (rows.some((r) => r.some(Boolean))) out.grid = rows; }
    }
  } catch { /* a malformed file shows what it can */ }
  return out;
}
