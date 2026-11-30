// Paste, drop and pick of files into an editor (PANGEA3-DESIGN §15 "Files: paste, drop and pick"; the owner 2026-11-21 16:51 PST: "can u make
// pasting in rich things a thing ? images, videos, files . drag and drop should insert"). An adapter like linepointer.js: createEditor({ files:
// createFileDrop({ blobs }) }) calls attach(editor) once. `blobs` is a lib/engine/blobs.js view for this document's upload root.
// What it does, as input and never as DOM state:
//   paste  a clipboard that holds files (filesOf: a screenshot, a copied file, a picture copied from a page; NOT a paste that also carries
//          its own text) -> the files are committed to this device (blobs.add resolves once the bytes are in IndexedDB), then ONE `input`
//          (`insertFromPaste`) action puts one file chip per line: `[[file:<id>|name]]`. A chip alone on a line is drawn as the file's
//          rectangle (images and video inline, PDF pages, an office preview card), so the insertion is where the line goes: on the caret's
//          line when that line is empty, else on new lines just after it (a chip does not split a sentence; one typed inside a sentence stays
//          a small pill).
//   drop   the same at the line under the pointer (api.addrAtPoint), not where the caret was; the editor's scroller carries
//          [data-qk-filedrop] while a file is dragged over it (CSS draws the target; the editor's DOM is not touched).
//   pick   insert(files) for a file input the app owns, or pick() which opens the system file chooser.
// A read-only editor, a file inside an embedded editor's body (that editor's own adapter takes it), an empty or oversized file (the uploader
// refuses it: no chip) and more than 20 at once are not inserted. The text edit is the editor's: idempotent by its action id, one undo step.
import { filesOf, dragHasFiles, fileChip, fileKind, defaultHeight } from '../files.js';
import { inEmbedBody } from './embed.js';

export const MAX_AT_ONCE = 20;
export function createFileDrop({ blobs, onRefuse = () => {} }) {
  let api = null, off = [];
  const mine = (e) => api && !api.readOnly && !(e.target?.nodeType && inEmbedBody(api.root, e.target));

  async function insert(files, { at = null } = {}) {
    if (!api || api.readOnly) return false;
    const list = Array.from(files).slice(0, MAX_AT_ONCE);
    if (!list.length) return false;
    let metas; try { metas = await blobs.addAll(list); } catch (e) { onRefuse(String(e?.message || e)); return false; }
    const ok = [], refused = [];
    for (const m of metas) { const i = blobs.info(m.id); (i.state === 'refused' ? refused : ok).push(i.state === 'refused' ? `${m.name}: ${i.error}` : m); }
    if (refused.length) onRefuse(refused.join('; '));
    if (!ok.length) return false;
    const lines = ok.map((m) => fileChip(m.id, m.name, defaultHeight(fileKind(m.name, m.mime))));
    const rows = api.doc.lines();
    let sel = at ? { a: at, f: at } : api.state.sel;
    if (!sel) { const l = rows[rows.length - 1]; if (!l) return false; const t = api.rowText(l.id) ?? ''; sel = { a: { id: l.id, off: t.length }, f: { id: l.id, off: t.length } }; }
    const id = sel.f.id, text = api.rowText(id);
    if (text == null) return false;
    const last = rows[rows.length - 1]?.id === id, blank = !text.trim();
    const into = blank ? { a: { id, off: 0 }, f: { id, off: text.length } } : { a: { id, off: text.length }, f: { id, off: text.length } };
    api.dispatch({ type: 'input', inputType: 'insertFromPaste', text: `${blank ? '' : '\n'}${lines.join('\n')}${last ? '\n' : ''}`, sel: into });
    return true;
  }

  /** The row under the pointer: the editor's own point -> address, else the row element at that point (a point over an embedded file's rectangle
   *  or a gap between rows is the row it follows). Null off the editor. */
  function rowAt(x, y) {
    const a = api.addrAtPoint(x, y); if (a) return a;
    const D = api.root.ownerDocument;
    for (const el of D.elementsFromPoint?.(x, y) || []) {
      const row = el.closest?.('[data-addr]'); if (row && api.root.contains(row)) return { id: row.getAttribute('data-addr'), off: 0 };
      const slot = el.closest?.('[data-qk-embed]');
      if (slot && slot.parentElement === api.root) for (let n = slot.previousElementSibling; n; n = n.previousElementSibling) if (n.hasAttribute('data-addr')) return { id: n.getAttribute('data-addr'), off: 0 };
    }
    return null;
  }
  function attach(editor) {
    api = editor;
    const root = editor.root, scroller = editor.scroller, D = root.ownerDocument;
    const on = (t, type, f, o) => { t.addEventListener(type, f, o); off.push(() => t.removeEventListener(type, f, o)); };
    const mark = (v) => { if (scroller.hasAttribute('data-qk-filedrop') !== v) scroller.toggleAttribute('data-qk-filedrop', v); };
    on(root, 'paste', (e) => {
      if (!mine(e)) return;
      const files = filesOf(e.clipboardData); if (!files.length) return;
      e.preventDefault(); insert(files);
    });
    on(scroller, 'dragover', (e) => { if (!mine(e) || !dragHasFiles(e.dataTransfer)) return; e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'; mark(true); });
    on(scroller, 'dragleave', (e) => { if (!e.relatedTarget || !scroller.contains(e.relatedTarget)) mark(false); });
    on(scroller, 'drop', (e) => {
      mark(false);
      if (!mine(e)) return;
      const files = filesOf(e.dataTransfer, { drop: true }); if (!files.length) return;
      e.preventDefault(); e.stopPropagation();
      insert(files, { at: rowAt(e.clientX, e.clientY) });
    });
    on(D, 'dragend', () => mark(false));
  }
  return {
    attach, insert,
    /** The system file chooser; the chosen files go in at the caret. */
    pick() {
      if (!api || api.readOnly) return;
      const D = api.root.ownerDocument, input = D.createElement('input');
      input.type = 'file'; input.multiple = true; input.hidden = true; input.setAttribute('data-qk-file-input', '');
      input.addEventListener('change', () => { const f = Array.from(input.files || []); input.remove(); if (f.length) insert(f); }, { once: true });
      input.addEventListener('cancel', () => input.remove(), { once: true });
      D.body.append(input); input.click();
    },
    dispose() { for (const f of off) f(); off = []; api = null; },
  };
}
