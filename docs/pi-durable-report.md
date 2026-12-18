# pi-durable: should orch or the factory use it?

2026-12-17 · A one-time reading, not a living page. It answers three questions about
[`@earendil-works/pi-durable`](https://github.com/earendil-works/pi/tree/main/packages/durable):
should `orch` use it, should the 2027 factory ([factory-plan.md](factory-plan.md), decision 2) use
it, and what is worth copying either way.

## Short answers

| question                                   | answer                                                                                                                                                                                    |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Should `orch` use it?                      | No. It solves a problem `orch` does not have, and its storage model conflicts with `orch`'s.                                                                                              |
| Should the factory use it?                 | Not the starting choice. The case for and against, and what would justify a fuller evaluation, are in the plan's [appendix](factory-plan.md#light-evaluation-pi-durable-as-the-backbone). |
| Is anything worth copying for `orch`?      | Little: the two designs already agree on most rules. One measurement and one possible ticket.                                                                                             |
| Is anything worth copying for the factory? | Yes. The rules taken are listed in the appendix and written into the plan where they apply.                                                                                               |

This was a light evaluation: documentation read, nothing run.

## What was read, and what was not

Read at commit `fab8065` (2026-12-17) of `earendil-works/pi`: the package's README in full, its
manifest, the opening of the design book `docs/suspendable/book.md` and of `docs/group-commit.md`,
`test/examples/12-recovery.ts`, and `src/storage/sqlite/node.ts`. The labels are those of
[landscape.md](landscape.md#how-to-read-the-claims): almost every claim here is **documented**
(the README says so), not **demonstrated**. The 440 KB normative `docs/spec.md` and the scheduler
source were not read. Nothing was installed or run.

## What it is

A durable agent harness (documented). It runs the model loop itself: conversations, model turns,
tool calls, and the host's own state are committed to storage before anything is shown, and a
process that dies mid-turn continues from the last commit when the storage is reopened.

- **Tasks.** A task is a state machine with named phases and a checkpoint per step. A phase reruns
  from its top after a restart, so effects are guarded by a memo written first.
- **Parked work holds no process.** A task, a tool call, or a gate before a tool can sleep until a
  time, a typed signal delivered from outside (a webhook, a person's answer), or its child tasks.
  A signal that arrives early is kept; a second value for the same key is refused as a duplicate.
- **Gates.** A `beforeTool` hook can block a call, rewrite its arguments, or park it until a
  signal. Every wake asks every gate again.
- **Ownership.** Tasks own child tasks and subagent conversations; abort runs bottom-up.
- **Crash loops end.** A task cut off `restartLimit` times (default 5) without committing new state
  ends with a report instead of running again.
- **Storage.** Memory, SQLite (`node:sqlite`), JSONL, IndexedDB, and Cloudflare Durable Object
  SQLite, with an exported conformance suite for custom backends. **One process writes a storage
  at a time; there is no cross-process locking.**
- **Models.** Through `pi-ai`, which has provider modules for Anthropic, OpenAI, Google, Bedrock,
  and about thirty others (demonstrated: the directory listing at `fab8065`).
- **Its own tools.** `read`, `write`, `edit`, `bash`, a QuickJS "code mode", and subagents as a
  pattern. It does not run Claude Code, its skills, its plugins, or its subagents.

Maturity (demonstrated from the repository): first commit 2026-09-18, 1.0.0 on 2026-10-01, 1.10.0
on 2026-12-11, 379 commits. The README opens with "Experimental. The API changes without notice
between releases." Pi's own `coding-agent` and `agent-core` packages do not depend on it at
`fab8065`, so Pi's CLI is not yet running on this harness. It has eight runtime dependencies,
including two image-processing WebAssembly packages. MIT licence.

## Should `orch` use it?

No, for four reasons, in order of weight.

1. **The storage models conflict.** `orch` is many short processes writing one SQLite database:
   every CLI call a Claude child makes, up to one controller per repository, the dashboard's
   actions, and the recovery worker, each in one immediate transaction. pi-durable is one
   long-lived process holding one storage with all commits on one in-memory line. Using it would
   mean either a second store beside `orch`'s (two sources of truth for a job) or a daemon that
   every command talks to (a stated non-goal).
2. **`orch` has nothing in memory to make durable.** Its durability is already "re-read the row":
   a pure `transition`, one transaction, and a one-shot command. A job waiting on CI holds no
   process today. The one place `orch` holds a process while waiting is the controller's bounded
   foreground waits, which were chosen deliberately
   ([2026-11-26-controller-waits-for-limits](decisions/2026-11-26-controller-waits-for-limits.md)).
3. **The agents are Claude Code sessions.** `skills/factory/`, `agents/`, the review skills, and
   the per-role models all run inside Claude Code, launched by `launchClaude`. pi-durable would
   replace that with its own loop and tools: a rewrite of the prose layer and a move from a Claude
   subscription to API billing. Whether `pi-ai` can use a Claude subscription was not checked.
4. **The dependency rule.** `orch` has one runtime dependency and a rule against adding a workflow
   engine. An experimental package with eight dependencies and ten minor releases in ten weeks
   fails that rule on its face.

**What `orch` would actually gain** is narrow: recovery inside a stage. When a session dies
mid-stage today, the next `/factory <job>` resumes from the last registered artifact and redoes
the stage's unfinished work in a new conversation. pi-durable would continue the same conversation
from the last tool call. That is worth knowing the size of before dismissing it: see the
measurement under [ideas for orch](#for-orch).

## Should the factory use it?

That question is answered in one place, the factory plan's appendix:
[Light evaluation: pi-durable as the backbone](factory-plan.md#light-evaluation-pi-durable-as-the-backbone). In short: it would give the factory
stored waits, recovery mid-task, and our code before every tool call, in exchange for owning the
agent loop and the sandbox. It fits best if the factory wants open or mixed models, and less while
Claude is the target.

## Ideas worth taking

### Already shared

Most of pi-durable's rules have a counterpart in `orch`, reached independently. They are listed
so that nobody files a ticket for them.

| pi-durable                                                          | `orch`                                                                                                 |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Record intent before the effect; a rerun finds it                   | `integrateBase` writes a `started` integrations row before Git runs and reconciles it on the next call |
| A merge-like effect counts once re-read                             | A merge counts only once a second read says MERGED                                                     |
| An approval binds to a digest of what was approved                  | Acceptance digests; the `humanReview` answer recorded for the verified head                            |
| `restartLimit`: a crash loop ends, and the count resets on progress | `MAX_IDLE_LAUNCHES`, `RECOVERY_MAX_FAILURES` per head, `CI_MAX_POLLS`                                  |
| Every failure reaches a report with a fixed kind                    | The closed set of intervention causes; `runner.stopped` from one exit                                  |
| Examples run each pattern with a crash                              | `tests/crash-merge.test.ts`, `tests/crash-two.test.ts`, crash steps in `tests/scenario/`               |
| `replay: "safe"` declared per tool                                  | `core/recovery.ts`: only operations that are safe to repeat are recovered                              |
| Usage and cost per conversation                                     | The `token_usage` table                                                                                |

### For orch

1. **Measure what a dead session costs** (a measurement, not a feature). The only gain pi-durable
   offers `orch` is continuing mid-stage. `orch` already records `runner.session` and
   `runner.stopped` events and token usage per session, so the cost of sessions that ended
   without completing their stage can be read from recorded data. If it is small, the question is
   closed with a number. If it is large, the cheap fix is on `orch`'s side: `launchClaude`
   already sets `--session-id`, so a relaunch could try `claude --resume` on the same
   conversation before starting a fresh one. That needs its own decision record; it is noted
   here, not proposed.
2. **Say when to come back.** pi-durable's host contract is one value, `wake()`: whether anything
   can run now, and the earliest stored deadline. `orch`'s controller instead holds its terminal
   for up to 12 hours on a usage limit. A read-only "nothing can run before T" line in the
   existing runner status would let a person, or their own scheduler, close the terminal and run
   `orch resume` at T, with no daemon. Worth a ticket only if the long waits are in practice
   ended by hand; the bounded waits are a recorded decision and this would sit beside them, not
   replace them.

Considered and not recommended for `orch`: typed signals (they need a receiver, which is a
server), a task graph view (the dashboard already derives one from rows), and telemetry spans
(job events are the record).

### For the factory

Listed in the plan's appendix under [What the plan takes from it anyway](factory-plan.md#light-evaluation-pi-durable-as-the-backbone).

## What would reopen this for orch

Recorded data showing that sessions which died mid-stage cost a large share of tokens or hours,
and that `claude --resume` cannot recover them. The factory's triggers are in the plan's appendix.
