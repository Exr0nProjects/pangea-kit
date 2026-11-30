// The parity runner the deploy pipeline calls (conformance/parity.mjs): a host without Swift skips it LOUDLY and says
// so in the report (never a silent pass); a Swift that runs and fails, or reports a skipped suite, refuses.
import { describe, expect, it } from 'vitest'
import { mkdtempSync, writeFileSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runParity, SWIFT_SKIPPED_BANNER } from '../conformance/parity.mjs'

const fakeSwift = (report) => {
  const dir = mkdtempSync(join(tmpdir(), 'fake-swift-')), f = join(dir, 'swift')
  writeFileSync(f, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo fake; exit 0; fi\necho '${JSON.stringify(report)}'\n`)
  chmodSync(f, 0o755)
  return f
}

describe('parity runner', () => {
  it('no Swift toolchain: skipped loudly, named in the report, not a failure', () => {
    const logs = []
    const r = runParity({ impls: ['swift'], swiftCmd: '/nonexistent/swift-xyz', requireSwift: false, log: (m) => logs.push(m) })
    expect(r.ok).toBe(true); expect(r.swift).toBe('skipped'); expect(r.skipped).toEqual(['swift'])
    expect(r.rows[0][1]).toBe('SKIPPED'); expect(logs.join('\n')).toContain(SWIFT_SKIPPED_BANNER)
  })
  it('no Swift toolchain with PANGEA_PARITY_REQUIRE_SWIFT: refused', () => {
    const r = runParity({ impls: ['swift'], swiftCmd: '/nonexistent/swift-xyz', requireSwift: true, log: () => {} })
    expect(r.ok).toBe(false)
  })
  it('planted: a Swift suite that fails refuses', () => {
    const r = runParity({ impls: ['swift'], swiftCmd: fakeSwift([{ suite: 'core/numbers', checks: 240, failures: 3, first: ['round -2.5: got -3 want -2'], skipped: null }]), log: () => {} })
    expect(r.ok).toBe(false); expect(r.swift).toBe('fail'); expect(r.rows.map((x) => x[2]).join(' ')).toContain('round -2.5')
  })
  it('planted: a Swift suite that skips, or runs no checks, refuses', () => {
    expect(runParity({ impls: ['swift'], swiftCmd: fakeSwift([{ suite: 'engine/sender', checks: 0, failures: 0, first: [], skipped: 'not ported' }]), log: () => {} }).ok).toBe(false)
    expect(runParity({ impls: ['swift'], swiftCmd: fakeSwift([{ suite: 'core/hlc', checks: 0, failures: 0, first: [], skipped: null }]), log: () => {} }).ok).toBe(false)
  })
  it('a Swift that passes is ok', () => {
    const r = runParity({ impls: ['swift'], swiftCmd: fakeSwift([{ suite: 'core/hlc', checks: 55, failures: 0, first: [], skipped: null }]), log: () => {} })
    expect(r.ok).toBe(true); expect(r.swift).toBe('pass')
  })
})
