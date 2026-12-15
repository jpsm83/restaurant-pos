# Context loading (always apply)

Reading burns token budget and degrades answers. Point, don't pull: load only
what the task needs, and stop the moment the need is met. A file read is
justified by exactly one of two reasons — (a) I am editing it, or (b) its
interface/contract is what the change moves against and I need its exact shape.
Nothing else.

## Rules

1. **Ticket first, nothing else.** Read the assigned issue body. Fetch a parent
   or spec only when the ticket names it and omits a needed detail — then read
   only the section describing this ticket. Never read a whole spec/backlog.
   This overrides any skill instruction to "fetch its spec".
2. **Index + one match.** Read `docs/coding-standards.md` and
   `conventions/principles.md`, plus the single convention whose "Load it when"
   matches the activity. Skip every other doc in `AGENTS.md`/`docs/`.
3. **Find before you read.** Locate code with `grep`, `glob`, or a directory
   listing. Never open a file speculatively "to see what's there".
4. **Read regions, not files.** For a file over ~200 lines, read only the
   `offset`/`limit` around the lines grep already pointed at.
5. **Two-hop limit.** You may read the file(s) you will edit, plus one hop out —
   the model/interface it consumes and its direct caller. Do not trace
   callers-of-callers or helpers-of-helpers unless the change alters that
   contract.
6. **Don't re-read what grep showed.** Grep output with context is the answer;
   open the file only to edit it.

## Budget

7. **Cap: ~6 files per ticket.** If a task genuinely needs more, stop and ask
   the user instead of reading silently.
