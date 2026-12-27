# Every repository gets a short alias that every --repo accepts

**Decision.** Every repository orch records gets a short alias by itself (ticket 0748): the last
`/` segment of its identity, lowercase (`github.com/acme/my-app` is `my-app`, a no-remote
repository named `my-tool` is `my-tool`); when an older repository already has it, the first free
`<name>2`, `<name>3`, ... Case is ignored. The rule is `repoAlias` in `src/core/repo-alias.ts`.
Aliases are rows of `repo_aliases`, one per identity, written only by `assignRepoAlias` in
`src/storage/tickets.ts`, inside every transaction that records an identity (`insertTicket`,
`createJob`, `setRepo`, `setRepoPaused`), and by the merge and base-merge-ci opt-ins on enable.
`backfillRepoAliases` gives one to every known identity that lacks it (tickets, jobs, and pauses,
oldest first; then `mergeRepos` and `baseMergeCiRepos` sorted) before an alias is read, so an
existing store needs no setup step. An alias never changes and nothing removes one; no command,
flag, or route writes one.

`resolveRepoArg` in `src/ops/repo.ts` is the one rule for a `--repo` value. A path (absolute, with
a separator, or a leading dot) passes unchanged. A bare name that is an alias is its repository:
the cwd's checkout when the cwd is in it, else the newest recorded checkout that still exists
(`repoCheckout`), else the checkout stored with the alias while its identity is still that repository, else its
identity (a command that needs a checkout, every one but the read-only filters, refuses it by
naming the alias and identity instead); `orch repo
pause|resume` takes the identity itself. Any other bare name passes unchanged when it is an
existing path relative to the cwd or exactly a known identity, and otherwise exits 3 listing the
aliases. `src/cli/main.ts` resolves the global `--repo` once before dispatch, so every command
gets it; `orch repo list` shows alias, identity, and checkout.

**Why.** `orch start --repo e:/github2/orch` is long to type from another directory, and the last
segment matching `repoFilter` already did was unstable: a second `*/orch` made `--repo orch` an
error. A stored, numbered alias stays the same name for the same repository, which is also why a
pause may now be named by one: decision 2026-12-09-pause-stops-only-new-work refused a last segment
because it could be ambiguous; an alias cannot be.

**Accepted limits.** An unknown bare name now exits 3 where `ticket list --repo x` returned an
empty list, and a bare name that is both an alias and a directory in the cwd means the alias
(write `./name` for the directory). Identities named only in the hand-edited `jobCheckouts` get
no alias. Reading aliases may write the backfill, in one transaction. Echoed filters
(`metrics`, `verify history`) show the resolved checkout or identity, not the alias typed.
