# The controller reads a usage limit's reset when Claude prints it in words

Ticket 0039. Supersedes the "Text resets ... are not parsed" sentence of
[2026-11-26-controller-waits-for-limits](2026-11-26-controller-waits-for-limits.md).

**Decision.** `limitUntil` in `src/core/claude-limit.ts` reads, besides the epoch form
(`limit reached|<epoch>`), the worded resets `7pm`, `7:30pm`, and `Nov 11, 7pm`, each optionally
followed by a zone in parentheses (`(UTC)`, `(America/Los_Angeles)`), and returns the UTC instant.
The rules: a 12-hour clock with am/pm (12am is hour 0, 12pm hour 12), minutes optional; no zone,
or one `Intl.DateTimeFormat` rejects, is UTC; a time of day with no date that is not after `now`
is the same time tomorrow in that zone; a month and day more than a day before `now` is next year;
an impossible hour, minute, or date is no known time. Month names are English three-letter
abbreviations. The whole text must match; anything else stays `null` and the existing
`LIMIT_WAITS` probes apply unchanged. The function is pure: its callers (`limitRecord` and the
controller's limit wait) pass the current time.

**Why.** A worded reset used to cost a probe every 30 minutes and up to 30 minutes after the
limit lifted. Reading it waits exactly as for an epoch reset, with the same 12-hour bound.

**Limits.** It is an English pattern against a provider's wording, which is still unconfirmed; a
misread time of day is at most a day off, the 12-hour bound and the resumable stop contain it, and
unreadable text keeps the probe fallback. Weekday, relative, 24-hour, and full-month forms are
not read; add them when Claude is seen printing them.
