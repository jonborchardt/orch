/**
 * The slot rule of the factory controller's Claude children (docs/parallel-children.md, "The
 * child slot rule", ticket 0483; with one slot, the switching rule of docs/ci-overlap.md, ticket
 * 0352): which tickets in flight get the free slots. Pure: the caller reads each fact from the
 * job row, its ticket links, and what the loop saw.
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
  /** It has a live Claude child: it never gets a second. Absent is false. */
  hasChild?: boolean | undefined;
  /**
   * When a step first found it needing a session since its last one (ms); null or absent when
   * this process did not see the need arise (an entry `orch resume` continues).
   */
  needAt?: number | null | undefined;
}

/** Whether the job needs a Claude session: none of the four states that need none. */
const needsChild = (e: SlotEntry): boolean =>
  !e.terminal && !e.needsHuman && !e.waiting && !e.ciWithPr;

/**
 * The entries that get the `free` slots, first served first: those that need a child and have
 * none, longest-waiting first. A job in `exited` (its child exited since the rule was last asked)
 * goes after every other candidate, so the others never wait behind a need that arose in the
 * same pass as theirs; then an unknown `needAt` first, then the earliest; admission order breaks
 * every tie. With L entries and C slots a job that starts to need a child gets one after at most
 * L - C exits of other sessions.
 */
export function childSlots<T extends SlotEntry>(
  entries: readonly T[],
  exited: readonly string[],
  free: number,
): T[] {
  const rank = (e: T): [number, number] => [
    exited.includes(e.jobId) ? 1 : 0,
    e.needAt ?? Number.NEGATIVE_INFINITY,
  ];
  return entries
    .filter((e) => needsChild(e) && e.hasChild !== true)
    .map((e, at) => ({ e, at, rank: rank(e) }))
    .sort(
      (a, b) =>
        a.rank[0] - b.rank[0] ||
        // Two unknown times are equal: Infinity minus itself is not a number.
        (a.rank[1] === b.rank[1] ? 0 : a.rank[1] - b.rank[1]) ||
        a.at - b.at,
    )
    .slice(0, Math.max(0, free))
    .map((x) => x.e);
}

/**
 * The rule at one slot, asked while no child is alive: the entry that gets it, or null when none
 * needs it. `exited` is the job whose child just exited (null when none did): the other job goes
 * first when it needs a session.
 */
export function nextChild<T extends SlotEntry>(
  entries: readonly T[],
  exited: string | null,
): T | null {
  const waiting = entries.map((e) => ({ ...e, hasChild: false, of: e }));
  return childSlots(waiting, exited === null ? [] : [exited], 1)[0]?.of ?? null;
}
