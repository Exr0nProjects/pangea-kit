# Show the sync: write into a visible .pfs-syncing file, then rename

**What happened.** Incoming files were downloaded into hidden temp names and appeared only when complete, so during a large sync the user saw nothing and could not tell whether anything was happening.

**Lesson.** Within 100 ms of the action arriving, create `<name>.pfs-syncing` where the file will live. Stream the bytes into that same file, fsync it, check its hash against the manifest (a rename is all-or-nothing, not proof the bytes are whole), then atomically rename it to `<name>`. On failure rename it to `<name>.pfs-sync-failed`. The sender ignores both suffixes so a stand-in is never uploaded, and a dirty local target is preserved as a conflict copy before the rename.

**Check.** Start a large transfer and list the target directory within a second: the `.pfs-syncing` name is there and growing.

Fed: pending (next compaction).
