# A ticket names evidence a person must accept, and the merge waits for it

**Decision.** A ticket can declare _acceptance items_: evidence only a person can judge (how a
screen looks, a recorded run, the wording of a document, the answer to a question, any named
file). The factory produces each item as registered artifacts bound to the head commit, and
`mergeDecision` refuses the merge with `awaiting-acceptance` while any item is not accepted for
the verified head (ticket 0376). The rules are pure, in `src/core/acceptance.ts`; nothing here is
only prose.

Eight choices the ticket left open:

1. _Declared in the ticket body._ A section `## Acceptance items`, one line per item:
   `- <kind>[ <target>]: <instruction>`, kind one of `screenshot`, `video`, `document`,
   `question`, `artifact`. `target` is required for `document` (a repository-relative path) and
   `artifact` (a file name with an extension) and refused for the others. Not task boxes, so the
   ticket checklist and its rules are untouched; no ticket column. `validateFields` parses the
   section on every `orch ticket add|edit` and refuses a malformed line by number. _Why:_ the
   body is what a person already writes and reads; a field would need a migration, a form, and a
   second place to look.
2. _Snapshot at job creation._ `createJob` copies the ticket's items onto the job in its insert
   transaction (`acceptance.declared`, ids `a1..aN`). Later ticket edits change no existing job,
   so nothing can weaken a gate mid-job; a re-land job snapshots again. A ticket whose stored
   section does not parse gets no job. _Why:_ the gate must be what the job started with, not
   what the ticket says at merge time.
3. _No schema change._ Items and decisions are job events (`acceptance.declared`,
   `acceptance.proposed`, `acceptance.decided`); files are rows of the existing `artifacts`
   table under `acceptance/<id>/`. One pure function, `acceptanceOf`, derives each item's state
   for a head: `missing`, `pending`, `accepted`, `rejected`, or `stale`. _Why:_ the events are
   the evidence already; a table would be a second copy to keep in step.
4. _Files per kind._ All under `acceptance/<id>/`, registered with `orch job artifact add` from a
   clean worktree, so each row carries HEAD: a screenshot is one or more `.png/.jpg/.jpeg/.webp`
   (`light.*` and `dark.*` are shown as a pair); a video is one `.mp4/.webm` plus
   `transcript.md`; a document is one file named as the target's base name whose bytes orch
   checks equal the target at HEAD (`blobAt` against `hashFile`); a question is `answer.md` with
   the headings `Proposed answer` and `Evidence`; an artifact is the one file the item names.
   These are the only non-Markdown artifacts: any type, at most 50 MB, hashed over their bytes.
   An item is _produced_ for head H when its set is complete and every row's head is H.
5. _"Changes" means the item's digest._ The digest is sha256 over the item's sorted
   `path sha256` pairs. A decision records the digest and the head. For head H an item is
   `accepted` only when it is produced for H and its newest decision is an accept of the same
   digest. So every new head must register every item again: identical bytes keep the
   acceptance, other bytes are `stale` (after a rejection, `pending`). _Why not repository
   paths per item:_ which paths affect a screenshot would be an agent's claim; bytes are a fact.
   The cost is that evidence that is not byte-stable (most recordings) asks again on every head.
6. _A missing item stops the job, never silently._ Completing `pr` is refused while any item is
   not produced for the worktree HEAD (every head passes `pr`, in full and fast mode, and after
   a base-move reopen); the refusal names the items and the escalate command, and the brief of
   the escalation lists them. The merge gate fails closed on `missing` as well.
7. _Reject is rework._ A rejection records the decision and returns the job to `build`/`pending`
   in one transaction: an unfinished job by what a human's Request rework does (escalate, then
   resume to build, with their refusals); a job completed on CI by the pure `reopenForRejection`
   (`reopenForBase`'s preconditions, `job.reopened` with `kind: 'rejected'`, which neither
   `baseReopens` nor the overlap's `repeated` counts). The note, or the person's own answer to a
   question, is the rework reason and a notice for the next session. An accept changes nothing
   about the job, so it takes no lease, like a notice.
8. _Proposals are full items._ `orch job acceptance propose` appends an item with the next id
   and `source: agent` (at most 10 per job). It gates `pr` completion and the merge exactly like
   a declared one, and the person confirms it by accepting its evidence. No command, route, or
   action removes or edits an item. _Alternative not taken:_ a proposal that gates only after a
   person confirms it needs a second decision and a second state for no added safety.

**Where the gate sits.** `mergeDecision` checks it after `head-changed` and before
`workflow-changed` and `not-authorized`, fed `unaccepted` for `ciHead` by `mergeJob` alone, so the
controller, `orch job merge`, and the dashboard's Merge are refused alike; a human click is not
an acceptance. `awaiting-acceptance` is a `PERSON_MERGE_STEPS` entry: the controller reports the
ticket `needs-human` with a step naming the panel and `orch job accept`, and the run goes on
(`endsRun` is false). A PR GitHub already merged is still only recorded, as with every other
gate; the receipt then shows the items that were not accepted.

**A session is not the person.** `orch job accept` and `orch job reject` take no token, so
`assertPerson` in `src/ops/acceptance.ts` refuses them (exit 4, nothing recorded) where the
caller is known to be a factory session: `ORCH_JOB` is set (the controller sets it for its
child), or the acting session is the one that holds the job. The dashboard's actions stay behind
its CSRF token. This is the one check orch can make without a person identity; a session that
clears its own environment is outside it, as is any process that can read the dashboard's token.
Without `--session` an accept records `cli:<OS user>`, never an invented name.

**Serving the bytes.** `GET /api/jobs/<id>/artifacts/acceptance/...` reads only a path with an
artifact row, only inside the job's real artifact directory, and only while the file still has
the registered hash. Images, video, Markdown, and plain text are sent inline (Markdown as
`text/plain`; the page renders it); `.html`, `.svg`, and every unknown type are attachments. All
carry `nosniff`, `no-store`, and `Content-Security-Policy: default-src 'none'; sandbox`, behind
the Host guard and the foreign-Origin refusal. No Range support: a large video may not seek.

**Not done here.** The queue does not take a ticket again on its own once its items are
accepted: the step says `orch do <ticket>`, as for the other person-merge refusals. Captions are
not generated; `transcript.md` is the text alternative. Nothing dismisses a proposal.
