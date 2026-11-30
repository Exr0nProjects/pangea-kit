// Cross-language parity in one table: the JS kit replaying every vector (vitest), the Swift package (swift run
// pangea-conformance --json) and the Python differential (diff-python.mjs). The deploy pipeline (lib/deploy/pipeline.mjs,
// step `parity`) runs it over the exported kit and refuses a deploy when it is not ok.
//   ok is false when an implementation that ran fails. A host without a Swift toolchain SKIPS Swift with a loud banner
//   (stderr and the report's `skipped`), never a silent pass; PANGEA_PARITY_REQUIRE_SWIFT=1 turns that skip into a refusal.
//   Python is a learn-from reference (PANGEA3 "Canonical per layer"): it reports, and a missing checkout or uv is NOT RUN.
//   node conformance/parity.mjs [python-cases=300] [--json]
import { execFileSync, spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const KIT = join(dirname(fileURLToPath(import.meta.url)), '..')
export const SWIFT_SKIPPED_BANNER = 'PARITY: SWIFT NOT CHECKED. No Swift toolchain on this host, so the Swift implementation (swift/PangeaKit) is UNVERIFIED for this run.'

/** { ok, rows: [[impl, status, detail]], skipped: [impl], swift: 'pass'|'fail'|'skipped' } */
export function runParity({ kit = KIT, pythonCases = 300, impls = ['js', 'swift', 'python'], swiftCmd = 'swift', requireSwift = process.env.PANGEA_PARITY_REQUIRE_SWIFT === '1', log = (m) => process.stderr.write(`${m}\n`) } = {}) {
  const rows = [], skipped = []
  let ok = true, swift = null

  if (impls.includes('js')) {
    const js = spawnSync('npx', ['vitest', 'run', 'tests/core.conformance.test.js', 'tests/conformance.test.js', 'tests/engine.conformance.test.js'], { cwd: kit, encoding: 'utf8' })
    const n = /Tests\s+(\d+) passed/.exec(js.stdout)?.[1]
    rows.push(['js', js.status === 0 ? 'PASS' : 'FAIL', `${n ?? '?'} vitest tests (core, components, engine)`])
    if (js.status !== 0) ok = false
  }

  if (impls.includes('swift')) {
    const probe = spawnSync(swiftCmd, ['--version'], { encoding: 'utf8' })
    if (probe.error || probe.status !== 0) {
      swift = 'skipped'; skipped.push('swift')
      rows.push(['swift', requireSwift ? 'FAIL' : 'SKIPPED', `${swiftCmd}: ${probe.error?.code || `exit ${probe.status}`}`])
      log(`\n${'!'.repeat(100)}\n${SWIFT_SKIPPED_BANNER}${requireSwift ? ' PANGEA_PARITY_REQUIRE_SWIFT=1: refusing.' : ''}\n${'!'.repeat(100)}\n`)
      if (requireSwift) ok = false
    } else {
      const sw = spawnSync(swiftCmd, ['run', '-q', 'pangea-conformance', '--json'], { cwd: join(kit, 'swift'), encoding: 'utf8', maxBuffer: 1 << 26 })
      try {
        const r = JSON.parse(sw.stdout.slice(sw.stdout.indexOf('[')))
        const failing = r.filter((x) => !x.skipped && (x.failures > 0 || x.checks === 0)), skips = r.filter((x) => x.skipped)
        rows.push(['swift', failing.length || skips.length ? 'FAIL' : 'PASS', `${r.length - skips.length} suites, ${r.reduce((a, x) => a + x.checks, 0)} checks, ${failing.length} failing, ${skips.length} skipped`])
        for (const f of failing) rows.push(['', 'FAIL', `${f.suite}: ${f.first.join('; ')}`])
        for (const s of skips) rows.push(['', 'FAIL', `${s.suite} skipped: ${s.skipped}`]) // every suite is ported; a skip is a regression
        swift = failing.length || skips.length ? 'fail' : 'pass'
      } catch { rows.push(['swift', 'FAIL', `exit ${sw.status}: ${(sw.stderr || sw.stdout).slice(-600)}`]); swift = 'fail' }
      if (swift === 'fail') ok = false
    }
  }

  if (impls.includes('python')) {
    try {
      const out = execFileSync('node', ['conformance/diff-python.mjs', String(pythonCases)], { cwd: kit, encoding: 'utf8', maxBuffer: 1 << 24, stdio: ['ignore', 'pipe', 'pipe'] })
      const r = JSON.parse(out.slice(out.indexOf('{')))
      const unexplained = Object.entries(r).filter(([, v]) => v.unexplained > 0)
      rows.push(['python', unexplained.length ? 'FAIL' : 'PASS', `${Object.keys(r).length} components x ${Object.values(r)[0]?.cases} cases, ${Object.values(r).reduce((a, v) => a + v.diverged, 0)} diverged (${unexplained.length} unexplained)`])
      if (unexplained.length) ok = false
    } catch (e) { rows.push(['python', 'NOT RUN', String(e.message).split('\n')[0]]); skipped.push('python') }
  }
  return { ok, rows, skipped, swift }
}

export const formatParity = (r) => r.rows.map(([impl, status, detail]) => `${impl.padEnd(7)} ${status.padEnd(8)} ${detail}`).join('\n')

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const args = process.argv.slice(2)
  const r = runParity({ pythonCases: Number(args.find((a) => /^\d+$/.test(a)) || 300) })
  console.log(args.includes('--json') ? JSON.stringify(r) : formatParity(r))
  process.exit(r.ok ? 0 : 1)
}
