# The reset in Claude's real Fable limit message is read

Ticket 0497. Amends [2026-11-26-per-model-limit-falls-back](2026-11-26-per-model-limit-falls-back.md)
and [2026-12-07-worded-limit-resets](2026-12-07-worded-limit-resets.md).

**Decision.** Claude prints a spent Fable allowance as "You've hit your Fable limit · resets Dec 16,
1pm (America/Los_Angeles)." — a worded reset with a zone, closing the sentence with a period.
`claudeLimit` drops closing `.` and `!` (and spaces) from what follows "resets", so `limitUntil`
reads the real form and the `models.limit` and `models.fallback` events carry its `until`. The
whole-text match of `limitUntil` is unchanged, so nothing that was unreadable before becomes
readable except through that punctuation.

A month and day is now its first occurrence no more than a day before the event time: the year of
`now`, the next year when that is more than a day back, and the previous year when that is still
within the last day (so "Dec 31, 11pm" read at 1am on Jan 1 is an hour ago, not a year ahead). The
one-day grace stays: a reset that passed less than a day ago reads as past, never as next year,
so a skewed clock at the reset cannot mark Fable spent for a year.

**Superseded.** In 2026-11-26-per-model-limit-falls-back, the part of the "Exhausted set" bullet
from "A limit with no known reset" to "no parsing of '3pm'" no longer describes the real Fable
limit: its reset is read, and every controller process honours it until it passes, so a later
process falls back before its first launch instead of paying one failed launch. The memory for a
limit with no known reset remains for a message that names none. Its Limits paragraph ("No real
`fable` exhaustion message could be collected") is closed: the real message is the one above, and
`tests/claude-limit.test.ts` holds it verbatim.

**Why.** A Fable limit lasts days. With `until: null` every new controller process launched one
Fable child that failed before falling back, and Fable was never drawn again by a process that saw
the limit even after it lifted.
