// Paste, drop and pick of files into an editor (lib/editor/filedrop.js; PANGEA3-DESIGN §15 "Files: paste, drop and pick"; the owner 2026-11-21 16:51 PST:
// "pasting in rich things ... images, videos, files . drag and drop should insert"). In jsdom, against a real createEditor: a paste or drop that holds
// files puts one `[[file:<id>|name]]` chip per line through ONE `input` action (on the caret's line when it is empty, else just after it; a drop at the
// line under the pointer); a paste that carries its own text is left to the editor; a read-only editor, a file inside an embedded editor's body, a
// refused (empty or oversized) file and the 21st file are not inserted; the drag marks the scroller, not the editor's DOM; dispose leaves no listener.
import { describe, expect, it, vi } from 'vitest'
import { createEditor, memoryLines } from '../lib/editor/editor.js'
import { createFileDrop, MAX_AT_ONCE } from '../lib/editor/filedrop.js'
import { fileEmbedOf } from '../lib/files.js'

const app = {
  textOf: (r) => r.body, estimate: () => 20,
  items: (doc) => doc.lines().map((r) => ({ ...r, key: r.id, addr: r.id })),
  render: (it) => ({ tag: 'div', addr: it.id, children: it.body ? [it.body] : [{ tag: 'br' }] }),
  // a paste: the selection replaced by the text; more than one line makes new rows after the row
  reduce(state, a, ctx) {
    if (a.type !== 'input' || a.inputType !== 'insertFromPaste' || !a.sel) return null
    const r = ctx.get(a.sel.a.id), [first, ...more] = a.text.split('\n'), head = r.body.slice(0, a.sel.a.off) + first, tail = r.body.slice(a.sel.f.off)
    const puts = [{ id: r.id, set: { body: more.length ? head : head + tail } }]
    more.forEach((t, k) => puts.push({ id: `${r.id}-n${k}`, set: { body: k === more.length - 1 ? t + tail : t, ord: r.ord + (k + 1) / 100, deleted_at: null } }))
    return { puts }
  },
}
let n = 0
function mount({ dev = true, readOnly = false, rows = [{ id: 'r0', body: 'above', ord: 1 }, { id: 'r1', body: '', ord: 2 }, { id: 'r2', body: 'below', ord: 3 }], blobs = null, onRefuse = () => {} } = {}) {
  document.body.innerHTML = '<div id="s" style="height:600px"><div id="d" contenteditable="true"></div></div>'
  const metas = [], store = blobs ?? {
    addAll: async (files) => files.map((f, i) => { const m = { id: `fid${String(++n).padStart(8, '0')}`, name: f.name || `image-${i}.png`, size: f.size, mime: f.type }; metas.push(m); return m }),
    info: (id) => ({ state: 'pending', error: null, id }),
  }
  const drop = createFileDrop({ blobs: store, onRefuse })
  const doc = memoryLines(rows)
  const ed = createEditor({ root: document.getElementById('d'), scroller: document.getElementById('s'), app, doc, contract: { name: 'files-host', actions: [] }, dev, readOnly, files: drop })
  return { ed, doc, drop, metas, root: document.getElementById('d'), scroller: document.getElementById('s') }
}
const png = (name = 'shot.png', size = 100) => ({ name, size, type: 'image/png' })
const evt = (type, props) => { const e = new Event(type, { bubbles: true, cancelable: true }); Object.assign(e, props); return e }
const paste = (target, { files = [], text = '' } = {}) => { const e = evt('paste', { clipboardData: { files, items: files.map((f) => ({ kind: 'file', getAsFile: () => f })), getData: (t) => (t === 'text/plain' ? text : ''), types: [...(files.length ? ['Files'] : []), ...(text ? ['text/plain'] : [])] } }); target.dispatchEvent(e); return e }
const settle = () => new Promise((r) => setTimeout(r, 15))
const bodies = (doc) => doc.lines().map((r) => r.body)

describe('paste', () => {
  it('a screenshot on an empty line becomes that line\'s chip, and a new line is made when it was the last', async () => {
    const { ed, doc, metas, root } = mount()
    ed.dispatch({ type: 'select', sel: { a: { id: 'r1', off: 0 }, f: { id: 'r1', off: 0 } } })
    const e = paste(root, { files: [png()] }); await settle()
    expect(e.defaultPrevented).toBe(true)
    expect(bodies(doc)).toEqual(['above', `[[file:${metas[0].id}|shot.png]]`, 'below'])
    expect(fileEmbedOf(doc.get('r1').body)).toEqual({ id: metas[0].id, label: 'shot.png' })
  })
  it('on a line with words the chips go on the lines just after it (a chip never splits a sentence); several files, one per line, in order', async () => {
    const { ed, doc, metas, root } = mount()
    ed.dispatch({ type: 'select', sel: { a: { id: 'r0', off: 2 }, f: { id: 'r0', off: 2 } } })
    paste(root, { files: [png('a.png'), { name: 'b.pdf', size: 5, type: 'application/pdf' }] }); await settle()
    expect(bodies(doc)).toEqual(['above', `[[file:${metas[0].id}|a.png]]`, `[[file:${metas[1].id}|b.pdf|h=460]]`, '', 'below'])   // a PDF starts as a window
  })
  it('at the last row a blank line follows the chip so typing goes on', async () => {
    const { ed, doc, metas, root } = mount({ rows: [{ id: 'r0', body: 'only', ord: 1 }] })
    ed.dispatch({ type: 'select', sel: { a: { id: 'r0', off: 4 }, f: { id: 'r0', off: 4 } } })
    paste(root, { files: [png()] }); await settle()
    expect(bodies(doc)).toEqual(['only', `[[file:${metas[0].id}|shot.png]]`, ''])
  })
  it('a paste that carries its own text is the editor\'s, untouched (Excel pastes a picture of its cells beside the cells)', async () => {
    const { ed, doc, metas, root } = mount()
    ed.dispatch({ type: 'select', sel: { a: { id: 'r1', off: 0 }, f: { id: 'r1', off: 0 } } })
    const e = paste(root, { files: [png()], text: 'A1\tB1' }); await settle()
    expect(e.defaultPrevented).toBe(false); expect(metas).toHaveLength(0); expect(bodies(doc)).toEqual(['above', '', 'below'])
  })
  it('a read-only editor and a file pasted inside an embedded editor are not inserted', async () => {
    const ro = mount({ readOnly: true }); ro.ed.dispatch({ type: 'select', sel: { a: { id: 'r1', off: 0 }, f: { id: 'r1', off: 0 } } })
    paste(ro.root, { files: [png()] }); await settle(); expect(ro.metas).toHaveLength(0); expect(bodies(ro.doc)).toEqual(['above', '', 'below'])
    const { ed, doc, metas, root } = mount({ dev: false }) // the test adds a slot to the root by hand, which the dev observer would rightly call a stray write
    ed.dispatch({ type: 'select', sel: { a: { id: 'r1', off: 0 }, f: { id: 'r1', off: 0 } } })
    const slot = document.createElement('div'); slot.setAttribute('data-qk-embed-body', ''); root.append(slot); const inner = document.createElement('div'); slot.append(inner)
    const e = paste(inner, { files: [png()] }); await settle(); expect(e.defaultPrevented).toBe(false); expect(metas).toHaveLength(0); expect(bodies(doc)).toEqual(['above', '', 'below'])
  })
  it('a refused file (empty, too big) gets no chip and is reported; the others go in; at most 20 at once', async () => {
    const onRefuse = vi.fn(), store = { addAll: async (fs) => fs.map((f, i) => ({ id: `fid0000000${i}`, name: f.name, size: f.size, mime: f.type })), info: (id) => (id === 'fid00000000' ? { state: 'refused', error: 'that file is empty' } : { state: 'pending' }) }
    const { ed, doc, root } = mount({ blobs: store, onRefuse })
    ed.dispatch({ type: 'select', sel: { a: { id: 'r1', off: 0 }, f: { id: 'r1', off: 0 } } })
    paste(root, { files: [png('empty.png', 0), png('ok.png', 9)] }); await settle()
    expect(onRefuse).toHaveBeenCalledWith('empty.png: that file is empty'); expect(bodies(doc)[1]).toBe('[[file:fid00000001|ok.png]]')
    const many = mount({ blobs: { addAll: async (fs) => fs.map((f, i) => ({ id: `fmany${String(i).padStart(4, '0')}`, name: f.name, size: 1, mime: f.type })), info: () => ({ state: 'pending' }) } })
    many.ed.dispatch({ type: 'select', sel: { a: { id: 'r1', off: 0 }, f: { id: 'r1', off: 0 } } })
    paste(many.root, { files: Array.from({ length: 30 }, (_, i) => png(`p${i}.png`)) }); await settle()
    expect(many.doc.lines().filter((r) => r.body.startsWith('[[file:'))).toHaveLength(MAX_AT_ONCE)
  })
})

describe('drop and pick', () => {
  const drop = (target, files, xy = {}) => { const e = evt('drop', { dataTransfer: { files, items: [], getData: () => '', types: ['Files'] }, clientX: 5, clientY: 5, ...xy }); target.dispatchEvent(e); return e }
  it('a drop lands at the line under the pointer, not where the caret was; the scroller says a file is over it and then does not', async () => {
    const { ed, doc, metas, root, scroller } = mount()
    ed.dispatch({ type: 'select', sel: { a: { id: 'r2', off: 0 }, f: { id: 'r2', off: 0 } } })
    ed.addrAtPoint = () => ({ id: 'r0', off: 1 })
    const over = evt('dragover', { dataTransfer: { types: ['Files'], files: [] } }); root.dispatchEvent(over)
    expect(over.defaultPrevented).toBe(true); expect(scroller.hasAttribute('data-qk-filedrop')).toBe(true); expect(root.hasAttribute('data-qk-filedrop')).toBe(false)
    const e = drop(root, [png('d.png')]); await settle()
    expect(e.defaultPrevented).toBe(true); expect(scroller.hasAttribute('data-qk-filedrop')).toBe(false)
    expect(bodies(doc)).toEqual(['above', `[[file:${metas[0].id}|d.png]]`, '', 'below'])
  })
  it('a drag of text is not a file drag: nothing is marked or prevented', () => {
    const { root, scroller } = mount(); const over = evt('dragover', { dataTransfer: { types: ['text/plain'], files: [] } }); root.dispatchEvent(over)
    expect(over.defaultPrevented).toBe(false); expect(scroller.hasAttribute('data-qk-filedrop')).toBe(false)
  })
  it('insert() (the file chooser) goes in at the caret, and nowhere without one in an empty document it makes no row', async () => {
    const { ed, doc, drop, metas } = mount()
    ed.dispatch({ type: 'select', sel: { a: { id: 'r1', off: 0 }, f: { id: 'r1', off: 0 } } })
    expect(await drop.insert([png('p.png')])).toBe(true); expect(bodies(doc)[1]).toBe(`[[file:${metas[0].id}|p.png]]`)
    const empty = mount({ rows: [] }); expect(await empty.drop.insert([png()])).toBe(false)
  })
  it('dispose removes every listener', async () => {
    const { ed, drop, root, metas } = mount(); ed.dispatch({ type: 'select', sel: { a: { id: 'r1', off: 0 }, f: { id: 'r1', off: 0 } } })
    drop.dispose(); paste(root, { files: [png()] }); await settle(); expect(metas).toHaveLength(0)
  })
})
