/**
 * The switching rule of the factory controller's one Claude child slot (docs/ci-overlap.md,
 * ticket 0352): which ticket in flight gets the next session. Pure: the caller reads each fact
 * from the job row and its ticket links.
 */

/** One ticket in flight, in admission order, with what its job row says. */
export interface SlotEntry {
  jobId: string;
  /** The job is finished: completed or cancelled. */
  terminal: boolean;
  /** It waits for a person in needs-human. */
  needsHuman: boolean;
  /** It is parked on another ticket (`waitingOn`). */
  waiting: boolean;
  /** It is in `ci` with a PR: the controller reads the verdict itself. */
  ciWithPr: boolean;
}

/** Whether the job needs a Claude session: none of the four states that need none. */
export const needsChild = (e: SlotEntry): boolean =>
  !e.terminal && !e.needsHuman && !e.waiting && !e.ciWithPr;

/**
 * The entry that gets the child slot, or null when none needs it. `exited` is the job whose child
 * just exited (null when none did): the other job goes first when it needs a session, so a job
 * waits for at most one session of the other each time it needs one. Otherwise the first entry
 * in admission order that needs one. The caller never asks while a child is alive.
 */
export function nextChild<T extends SlotEntry>(
  entries: readonly T[],
  exited: string | null,
): T | null {
  const candidates = entries.filter(needsChild);
  return candidates.find((e) => e.jobId !== exited) ?? candidates[0] ?? null;
}
