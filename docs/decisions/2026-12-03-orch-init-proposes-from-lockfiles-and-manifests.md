# `orch init` prints a proposal from lockfiles and manifests

Ticket 0293. Refines `046-orch-init-writes-a-policy-it-never-makes-one.md`; it does not reverse it.

**Decision.** `proposePolicy` in `src/core/proposal.ts` (pure: root file names and the
`package.json` text in, checks out) proposes one ecosystem per repository, first match:
`package.json` with a conventional script, run with pnpm (`pnpm-lock.yaml`), yarn (`yarn.lock`),
or npm, with a frozen-lockfile `install` check first for pnpm and yarn; then `Cargo.toml`
(`cargo test`, `cargo build`), `go.mod` (`go test ./...`, `go build ./...`), `pyproject.toml`
(`python -m pytest`). `orch init` without a check prints the proposal in its usage error, marked
as a proposal to review, and writes nothing. `--from-package-json` writes the `package.json`
proposal, as before; a Cargo, Go, or Python proposal is printed as the exact
`orch init --command ...` line and no flag writes it. Executables the user's configuration does
not allow agent sessions to run are named with the `repoAllowedTools` setting that
`orch init --check` prints (`gapAdvice` in `src/core/readiness.ts`).

**Why this does not reverse decision 046.** That decision rejected guessing commands from a
language or lockfile because "an unreviewed guess that happens to pass is exactly the policy the
trust model exists to prevent". What it protects is unchanged: a guess is printed, written only
by the explicit flags that already existed (`--from-package-json`, `--command`), and trusted only
once a person has committed it on the base branch. For a non-`package.json` repository the person
must copy the command line, so every check written was named by them. No accept-all flag (for
example `--from-detected`) was added, for that reason.

**Limits.** Only the repository root is read; no workspace analysis. One ecosystem per proposal,
so a mixed repository (`package.json` plus `Cargo.toml`) gets the first match only. Yarn Berry is
inferred from `.yarnrc.yml` alone. `pyproject.toml` is not read, so a project on uv, poetry, or
tox must change the proposal. Nothing is probed or run: a proposed executable missing from PATH
is reported by `orch init --check` (`missing-tools`) after the policy is committed.
