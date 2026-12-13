# The merged tree is compared with the verified tree after every merge

**Decision.** Once GitHub confirms a merge, `mergeJob` reads the merge commit and the verified
head from GitHub (`git/commits/<sha>`) and compares their trees with the pure `mergedTreeVerdict`
beside `mergeDecision`. A merge is verified only when the merged head is `ciHead` and the trees are
equal; a mismatch or an unreadable commit is recorded unverified (`treeMatches` false or null),
the ticket stays open, and the controller reports the existing `unverified-merge`. `pr.merged`
also records `baseSha` (first parent) and `assurance`: `prevented` when `branchRuleFacts` says the
base requires an up-to-date head (strict checks or a merge queue), else `detected`. The first
evidence for a merge commit is final.

**Why.** `--match-head-commit` pins only the head, so the base can move between the compare and the
merge, and GitHub then merges a tree no check ran on. orch cannot close that window without a
queue, lock, or polling, which are out of bounds; it can prove after the fact whether the merged
tree is the checked one, and say which protection applied, claiming no more than it read. Reading
from GitHub, not the fetched clone, follows 2026-11-24-merge-requires-current-base. When a read
fails transiently, the merge is still recorded, and its tree stays unverified for good, even if
the merge was good. The rejected alternative was an `error` outcome, which would leave a
confirmed merge unrecorded. Mismatches are not repaired automatically; the
person runs the base's checks on the merge commit or reverts it.
