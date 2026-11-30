# Pangea kit conformance vectors: the cross-language contract

The kit (JS, `lib/`) is canonical for the state core (PANGEA3-DESIGN.md: "Canonical per layer"). Every other
implementation (Swift `../swift`, the Python reference, a Worker) is held to it by these vectors: parse the JSON, run it,
write canonical JSON, compare bytes. A vector carries its inputs and its outputs, so no generator is needed to replay it.

    node conformance/parity.mjs            # JS replay + Swift + Python differential, one table
    cd swift && swift run pangea-conformance   # Swift alone
    npx vitest run tests/core.conformance.test.js tests/conformance.test.js tests/engine.conformance.test.js

Regenerate after a deliberate behaviour change (the tests fail until you do, so the change is a visible diff):
`node conformance/generate.mjs`, `node conformance/engine-generate.mjs`, `node conformance/core-generate.mjs`.

## Families

| Dir | What | Replay |
|---|---|---|
| `components/<kind>.json` | the 13 registry components (`lib/components.js`): `{kind, args, cases: [{name, steps}]}`. A step is `{op, payload, state, error}` or `{gesture, payload, resolved, state, error}` | build the component from `args`; for a gesture, resolve against the current state, compare `resolved` (`[op, payload]` or null; null leaves the state); then `step`: run the action on an object payload (anything else becomes `{}`), check the lifecycle; compare `state` and `error` (`null`, `UnknownAction`, `InvalidTransition`, `TerminalState`) |
| `engine/<name>.json` | ulid, patch, ledger, lane, outbox_admit (pure); sender, deadline (async runtimes as generated scenarios on a virtual clock, below) | see each file's fields |
| `core/<name>.json` | numbers, canonical, hlc, rows, model, selection, derived, resolve | see `core-vectors.js`; `tests/core.conformance.test.js` is the reference replayer |
| `laws-ui/frames.json` | UI law frames | JS only today |

## Byte rules an implementation must get exactly right

- **Canonical JSON** (`lib/canonical.js`): object keys sorted by UTF-16 code units (not code points: `"\uff21"` sorts
  before `"😀"`), no whitespace, a member whose value is undefined is dropped, strings escaped as `JSON.stringify`
  does (`\" \\ \b \f \n \r \t`, other controls `\u00xx` lowercase, everything else raw, `/` raw).
- **Numbers** are IEEE doubles written as `Number.prototype.toString`: shortest round-trip digits, `1e+21` and above and
  below `1e-6` in exponent form (`1e-7`, `1.7976931348623157e+308`), integers without `.0`. **`-0` is written `0`.**
  **NaN and the infinities are written `null`** (alone, in arrays and as object members). `String(v)` (search and sort
  keys) writes `NaN`, `Infinity`, `-Infinity` and `0` for -0.
- **`Math.round`** rounds halves toward +Infinity: `-2.5 -> -2`, `2.5 -> 3`, `-0.5 -> -0`, `0.49999999999999994 -> 0`,
  `-4503599627370495.5 -> -4503599627370495`. `floor(x + 0.5)` is wrong (the addition rounds); C `round` and Swift's
  `.rounded()` round halves away from zero and are wrong for negative halves. `core/numbers.json` covers each case,
  with the sign of a zero result in `round_neg_zero`. Values JSON cannot hold travel as literal strings (`"NaN"`,
  `"Infinity"`, `"-Infinity"`, `"-0"`), read with `Number()`.
- **String order** is UTF-16 code unit order (JS `<`): ULID supersession in `request`, row stamps in `mergeRow`, sort keys,
  the ledger.
- **Missing is not null**: `listSelect.select` with `row_count: null` is a no-op, without `row_count` it selects; JS
  destructuring defaults (`capture = true`) apply only to a missing member.
- **Object key order** (where a JS function iterates an object): array-index keys ascending first, then insertion order.
- **Floats** follow the JS expression order (splitPane sizes, the Fenwick sums in heightIndex), so results match to the bit.
- **Dates**: `toISOString` is `YYYY-MM-DDTHH:mm:ss.sssZ`; the sort key `time` is `Date.parse` (date-only and offset
  forms; an unparseable value is missing and sorts last).

## Runtime vectors (engine/sender, engine/deadline)

Async code is replayed on a virtual clock (`sim.js`; Swift `VirtualClock`): events run in (time, insertion) order, and
after each event every continuation it caused runs before the next event. Timer ids are handed out in `setTimer` call
order. Each scenario lists its inputs (enqueues or calls with their times, scripted responses with their latency, retry
schedule, limits, deadlines) and the full event log with times: `enqueue {id, outcome}`, `send {id, attempt}`,
`response {id, attempt, status | throw}`, `delivered`, `refused`, `timer {id, ms}`, `fire {id}`, `clear {id}`,
`call {call}`, `result {call, outcome}`; plus final stats. Ordering rules an implementation must reproduce: a deadline
timer is armed before the work starts, so work answering exactly at the deadline loses; a superseded call's result is
logged after the superseding call has armed its own timer (it is a promise reaction); the sender's retry timer is armed
at the end of a flush pass, before the again pass that a kick during the flush asked for; a timer firing during a flush
only asks for an again pass. `OUTBOX_LIMITS` travels in the sender vector, so no implementation restates it.

## Status (2026-11-21)

JS: every family replays (vitest), runtime scenarios too from their JSON inputs. Swift: all 28 suites, 12,056 checks,
0 failing, none skipped. Python (`diff-python.mjs`, translated vocabulary, learn-from reference): 11 components with a
Python namesake, 300 seeded cases each, 0 divergences; modes and request have no Python namesake, and the Python-only
components (MultiSelect, Draft, Prompt, Disclosure, Checkbox, TextInput/TextArea, StickyProjection, GroupBy,
Availability) have no kit counterpart. Browser-bound kit parts (editor, rows store over IndexedDB, outbox over IndexedDB,
SharedWorker host, DOM adapters) have no neutral vectors.

Gate: the deploy pipeline (`lib/deploy/pipeline.mjs`, step `parity`) runs `runParity` over the exported kit and refuses
on any failure; a host without Swift prints a banner and records `skipped: ['swift']` (`PANGEA_PARITY_REQUIRE_SWIFT=1`
refuses instead); Python not runnable is reported NOT RUN.
