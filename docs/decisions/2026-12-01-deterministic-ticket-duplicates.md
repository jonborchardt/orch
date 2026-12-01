# Duplicate tickets are found by deterministic keys, in `orch ticket add`

Ticket 0285. The log-todo skill compared a new ticket with the list by reading titles; agents
filing during jobs re-filed the same failing test as new tickets.

**Decision.** `addTicket` compares a new ticket with the open and in-progress tickets of its
repository by a normalised title, `path:line` references, and `file > test name` references
(`src/core/ticket-duplicates.ts`, pure). An agent's match is refused with exit 1 naming the
existing ticket; `--not-duplicate-of <ids>` waives the named ones and links them as related. A
person's filing is never refused and returns `likelyDuplicates`, which the skill turns into its
merge question.

**Why.** A refusal must be reproducible and explainable by the key that matched, so no
similarity score, edit distance, or model call. That gives up recall: the recorded duplicates in
orch's own queue are semantic (different words for one request) and share no key; the keys catch
re-filings of the same title or the same test, which is what agents repeat. Only agents are
refused because a person can be asked (question 2) and an agent cannot. The check and the insert
are not one transaction across processes; two agents filing at once can both pass, accepted for a
one-shot CLI.
