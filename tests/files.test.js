// @vitest-environment node
// Files in a document, the pure part (lib/files.js; PANGEA3-DESIGN §15 "Files: paste, drop and pick"; the owner 2026-11-21 16:51 PST: "pasting in rich
// things ... images, videos, files ... word docs and stuff it should show idk"). The chip grammar is the doc embed's (a window is |h=<px>), what a
// file is comes from its name, which clipboard payload is a file (a paste that carries text keeps the text), and what a Word, Excel or PowerPoint
// file shows without Office: its saved thumbnail, else its first words or rows, read from the zip of XML.
import { describe, expect, it } from 'vitest'
import { deflateRawSync } from 'node:zlib'
import { fileChip, fileEmbedOf, cleanFileLabel, fileKind, typeTag, humanSize, nameFor, filesOf, dragHasFiles, defaultHeight, newFileId, FILE_ID, parseEmbedLabel, zipIndex, zipRead, officePreview } from '../lib/files.js'

describe('the chip', () => {
  it('is [[file:<id>|name]], a window adds |h=, and a row that is only that is an embed', () => {
    const id = newFileId()
    expect(id).toMatch(FILE_ID); expect(id.startsWith('f')).toBe(true); expect(newFileId()).not.toBe(id)
    expect(fileChip(id, 'IMG 1.png')).toBe(`[[file:${id}|IMG 1.png]]`)
    expect(fileChip(id, 'plan.pdf', 460)).toBe(`[[file:${id}|plan.pdf|h=460]]`)
    expect(fileEmbedOf(`  ${fileChip(id, 'plan.pdf', 460)} `)).toEqual({ id, label: 'plan.pdf|h=460' })
    expect(parseEmbedLabel('plan.pdf|h=460')).toMatchObject({ title: 'plan.pdf', h: 460, mode: 'window' })
    expect(fileEmbedOf(`see ${fileChip(id, 'a.png')}`)).toBeNull()            // in a sentence it is the small pill, not an embed
    expect(fileEmbedOf('[[doc:abcdefghijklmnop|x]]')).toBeNull()
  })
  it('a name cannot break the chip, and a long one keeps its extension', () => {
    expect(cleanFileLabel('a]b|c\n[d].png')).toBe('a b c d .png')
    const long = `${'x'.repeat(300)}.docx`, t = cleanFileLabel(long)
    expect(t.length).toBeLessThanOrEqual(100); expect(t.endsWith('….docx')).toBe(true)
    expect(cleanFileLabel('')).toBe('file')
  })
})

describe('what a file is', () => {
  it('by extension, then by MIME', () => {
    expect(['a.PNG', 'b.mov', 'c.m4a', 'd.pdf', 'e.docx', 'f.xlsx', 'g.pptx', 'h.csv', 'i.py', 'j.zip', 'k.xyz'].map((n) => fileKind(n))).toEqual(['image', 'video', 'audio', 'pdf', 'word', 'sheet', 'slides', 'sheet', 'text', 'archive', 'other'])
    expect(fileKind('noext', 'image/png')).toBe('image'); expect(fileKind('noext', 'application/pdf')).toBe('pdf'); expect(fileKind('noext', 'text/plain')).toBe('text'); expect(fileKind('noext', '')).toBe('other')
    expect(typeTag('report.docx')).toBe('DOCX'); expect(typeTag('Makefile')).toBe('FILE'); expect(typeTag('a.markdown')).toBe('MARK')
    expect(defaultHeight('pdf')).toBe(460); expect(defaultHeight('image')).toBeNull()
  })
  it('sizes read plainly', () => {
    expect([0, 999, 1000, 3400, 18_000_000, 1_234_000_000].map(humanSize)).toEqual(['0 B', '999 B', '1 KB', '3.4 KB', '18 MB', '1.2 GB'])
    expect(humanSize(-1)).toBe(''); expect(humanSize(NaN)).toBe('')
  })
  it('a pasted blob without a name gets one from its type', () => {
    expect(nameFor({ name: 'x.png', type: 'image/png' })).toBe('x.png'); expect(nameFor({ name: '', type: 'image/png' })).toBe('image.png')
    expect(nameFor({ name: '', type: 'image/jpeg' }, 1)).toBe('image-2.jpg'); expect(nameFor({ name: '', type: '' })).toBe('file.bin')
  })
})

describe('which clipboard or drag is a file', () => {
  const dt = ({ files = [], text = '', types = null } = {}) => ({ files, items: files.map((f) => ({ kind: 'file', getAsFile: () => f })), getData: (t) => (t === 'text/plain' ? text : ''), types: types ?? [...(files.length ? ['Files'] : []), ...(text ? ['text/plain'] : [])] })
  const png = { name: 'image.png', type: 'image/png' }
  it('a screenshot, a copied file and a picture copied from a page are files', () => {
    expect(filesOf(dt({ files: [png] }))).toEqual([png])
    expect(filesOf(dt({ files: [{ name: 'a.pdf' }], text: 'a.pdf' }))).toHaveLength(1)              // Finder puts the file's own name beside the file
    expect(filesOf({ files: [], items: [{ kind: 'file', getAsFile: () => png }], getData: () => '' })).toEqual([png])
  })
  it('a paste that also carries its own text keeps the text (Excel puts a picture of the cells beside the cells)', () => {
    expect(filesOf(dt({ files: [png], text: 'A1\tB1\n1\t2' }))).toEqual([])
    expect(filesOf(dt({ text: 'just words' }))).toEqual([]); expect(filesOf(null)).toEqual([])
  })
  it('a drop is always the files; a drag is files by its types', () => {
    expect(filesOf(dt({ files: [png], text: 'x' }), { drop: true })).toEqual([png])
    expect(dragHasFiles(dt({ files: [png] }))).toBe(true); expect(dragHasFiles(dt({ text: 'x' }))).toBe(false); expect(dragHasFiles(null)).toBe(false)
  })
})

// a minimal zip writer for the tests: stored or deflated entries, central directory, end record
function zip(entries) {
  const parts = [], cds = []; let off = 0
  const u16 = (n) => Buffer.from([n & 255, (n >> 8) & 255]), u32 = (n) => Buffer.from([n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255])
  for (const [name, data, method = 8] of entries) {
    const raw = Buffer.from(data), body = method === 8 ? deflateRawSync(raw) : raw, nm = Buffer.from(name)
    const local = Buffer.concat([u32(0x04034b50), u16(20), u16(0), u16(method), u16(0), u16(0), u32(0), u32(body.length), u32(raw.length), u16(nm.length), u16(0), nm, body])
    cds.push(Buffer.concat([u32(0x02014b50), u16(20), u16(20), u16(0), u16(method), u16(0), u16(0), u32(0), u32(body.length), u32(raw.length), u16(nm.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(off), nm]))
    parts.push(local); off += local.length
  }
  const cd = Buffer.concat(cds)
  return new Uint8Array(Buffer.concat([...parts, cd, u32(0x06054b50), u16(0), u16(0), u16(entries.length), u16(entries.length), u32(cd.length), u32(off), u16(0)]))
}
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4])

describe('an office file without Office', () => {
  it('reads a zip: stored and deflated entries, and not a zip at all', async () => {
    const z = zip([['a.txt', 'hello hello hello hello', 8], ['b.txt', 'stored', 0]]), idx = zipIndex(z)
    expect([...idx.keys()]).toEqual(['a.txt', 'b.txt'])
    expect(new TextDecoder().decode(await zipRead(z, idx.get('a.txt')))).toBe('hello hello hello hello'); expect(new TextDecoder().decode(await zipRead(z, idx.get('b.txt')))).toBe('stored')
    expect(zipIndex(new Uint8Array([1, 2, 3])).size).toBe(0); expect(await zipRead(z, null)).toBeNull()
  })
  it('a Word file: its saved thumbnail and its first paragraphs, entities decoded', async () => {
    const xml = '<w:document><w:body><w:p><w:r><w:t>Trip &amp; plan</w:t></w:r></w:p><w:p></w:p><w:p><w:r><w:t xml:space="preserve">Day one: </w:t></w:r><w:r><w:t>land at SFO</w:t></w:r></w:p></w:body></w:document>'
    const p = await officePreview(zip([['word/document.xml', xml], ['docProps/thumbnail.jpeg', PNG, 0]]), 'word')
    expect(p.lines).toEqual(['Trip & plan', 'Day one: land at SFO']); expect(p.thumb.mime).toBe('image/jpeg'); expect([...p.thumb.bytes]).toEqual([...PNG]); expect(p.grid).toBeNull()
    expect((await officePreview(zip([['word/document.xml', xml]]), 'word')).thumb).toBeNull()
  })
  it('an Excel file: the first rows of the first sheet, shared strings and numbers, at most 8 rows and 6 columns', async () => {
    const shared = '<sst><si><t>name</t></si><si><t>score</t></si><si><t>Ada</t></si><si><r><t>Gr</t></r><r><t>ace</t></r></si></sst>'
    const sheet = '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>9.5</v></c><c r="H2"><v>nope</v></c></row><row r="3"><c r="A3" t="s"><v>3</v></c><c r="C3" t="inlineStr"><is><t>x</t></is></c></row></sheetData></worksheet>'
    const p = await officePreview(zip([['xl/sharedStrings.xml', shared], ['xl/worksheets/sheet1.xml', sheet]]), 'sheet')
    expect(p.grid).toEqual([['name', 'score'], ['Ada', '9.5'], ['Grace', '', 'x']]); expect(p.lines).toEqual([])
  })
  it('a PowerPoint file: the first slide\'s text in order', async () => {
    const s1 = '<p:sld><a:t>Quarterly review</a:t><a:t>Revenue up</a:t></p:sld>', s2 = '<p:sld><a:t>SECOND</a:t></p:sld>'
    const p = await officePreview(zip([['ppt/slides/slide2.xml', s2], ['ppt/slides/slide10.xml', '<a:t>TENTH</a:t>'], ['ppt/slides/slide1.xml', s1]]), 'slides')
    expect(p.lines).toEqual(['Quarterly review', 'Revenue up'])
  })
  it('never throws: not a zip, an empty zip and a mislabelled file show nothing', async () => {
    expect(await officePreview(new Uint8Array(100), 'word')).toEqual({ thumb: null, lines: [], grid: null })
    expect(await officePreview(zip([]), 'sheet')).toEqual({ thumb: null, lines: [], grid: null })
    expect((await officePreview(zip([['x.txt', 'hi']]), 'slides')).lines).toEqual([])
  })
})
