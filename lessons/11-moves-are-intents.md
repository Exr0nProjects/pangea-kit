# A move is an intent, not a delete and a create

**What happened.** Someone reorganized folders in a synced tree. The sender saw one event for each renamed directory and never enumerated the files inside, so the log carried deletes for the old paths and nothing for the new ones. The other device applied the deletes at once; the moved files appeared there only when an hourly rescan caught up. The design had declared a `rename` action kind, but nothing ever emitted it.

**Lesson.** Record what the user did. A move goes in the log as one `move {from, to}` action (file or whole directory), detected from identity (inode plus content hash), and the receiver applies it as one local rename with nothing re-downloaded. Never apply the removal half of a move before the new path exists. A declared action kind that nothing emits is a bug, not a feature in waiting.

**Smell.** A rename that shows up downstream as N deletes and N creates; a "rename" case in the reducer with no producer.

Fed: pending (next compaction).
