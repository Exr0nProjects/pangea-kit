# Fix invariants in the state store, not with a watchdog

**What happened.** A sync engine had a written invariant: a path the server holds must not sit as "absent" on a device. It was checked by an invariant checker, and the only thing that repaired a violation was a periodic full rescan. When a transition left paths absent, files were missing for up to an hour while every health check said "no problems".

**Lesson.** Make the broken state unreachable. Each reducer transition that could violate an invariant emits the repair effect itself (here: queue the download in the same step). Invariants become model-check assertions run over every transition in tests. Rescans and watchdogs stay as safety nets, and anything they find is logged as a model bug to fix, never as routine work.

**Smell.** "The backstop will catch it"; a health check that counts violations instead of a test that proves there are none.

Fed: pending (next compaction).
