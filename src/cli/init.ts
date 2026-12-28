/** `orch init`: write a reviewed factory.json, or report repository readiness with --check. */
import { UsageError } from '../core/errors.ts';
import { displayPath } from '../core/paths.ts';
import { type GradedReadiness, gradedReadiness, initRepo, type InitResult } from '../ops/init.ts';

export interface InitOptions {
  repo?: string;
  command?: string[];
  'from-package-json'?: boolean;
  force?: boolean;
  check?: boolean;
  run?: boolean;
}

export const INIT_HELP = `Usage: orch init [--repo <alias|path>] --command "<id>=<executable> [args...]" [--command ...]
       orch init [--repo <alias|path>] --from-package-json [--command ...]
       orch init [--repo <alias|path>] --check [--run]

  Writes factory.json at the root of the current (or --repo) Git repository with the verification
  checks you name, then tells you how to review and commit it. Nothing is executed or committed;
  only --check --run executes anything.
  --command            One check: an id, "=", an executable on PATH, and its arguments.
  --from-package-json  Use <package manager> run <script> for the conventional scripts
                       package.json defines (check, else test/lint/typecheck, plus build). The
                       package manager is detected from the lockfile at the root: pnpm-lock.yaml,
                       then yarn.lock, else npm. pnpm and yarn get a frozen-lockfile install
                       step first (yarn: --immutable when .yarnrc.yml exists). Suggestions are
                       only written with this flag.
  Without either flag nothing is written and the proposal to review is printed. For Cargo.toml,
  go.mod, or pyproject.toml it is printed as the exact orch init --command line to run; no flag
  writes it for you. An executable agent sessions may not run yet (pnpm, yarn, cargo, go,
  python) is named with the exact repoAllowedTools setting for your <config>/factory.json.
  --force              Replace an existing factory.json (refused otherwise).
  --check              Read-only: is factory.json present, valid, committed on the branch a job
                       would start from (pushed when origin/<branch> exists), and are its
                       executables on PATH? Exit 1 unless ready. Also prints a readiness
                       grade, A to D, counting four facts, each printed on its own line as
                       yes, no, or unknown: "local tests" (yes when a required policy check
                       is named or invokes "test"; unknown when no required check's name
                       shows it), and, when origin is on github.com (read with gh),
                       "required checks", "up to date", and "protection" on the base branch.
                       Unknown never counts toward the grade. The grade is advice: it never
                       changes the exit code.
                       Inside a Git repository it also prints "allowed", the --allowedTools a
                       factory session here gets (runnerClaudeArgs or the defaults, plus
                       extraAllowedTools and this repository's repoAllowedTools from your
                       <config>/factory.json). When the policy is ready and a check's
                       executable is not covered (no Bash, Bash(*), Bash(<exe> *), or
                       Bash(<exe>:*) rule and no permission bypass), the gap is listed with
                       the exact repoAllowedTools setting that closes it, and the grade is
                       capped at B.
                       It also prints three assurance limits: "regression" (on when the
                       trusted policy has a verification.regression command), "assurance"
                       (prevented when the base branch requires up-to-date branches, so
                       GitHub cannot merge an unchecked tree; detected otherwise, when the
                       merged tree is compared after the merge), and "ci-only" (the checks
                       that run only in CI: the full test suite under "authority": "ci").
  --run                With --check, and only when the repository is otherwise ready: run the
                       committed policy once against the base ref in a temporary worktree
                       (removed afterwards; the repository is not written), and print each
                       check's result, duration, and log. A failing required check is
                       BASELINE-FAILED, exit 1. Not recorded, and never evidence for a job.

The factory trusts the factory.json committed at the merge base of a job and its base branch,
never the copy a job edits, so the policy must be committed (and pushed) before the first job.
`;

export function runInit(
  args: string[],
  o: InitOptions,
  cwd = process.cwd(),
): InitResult | GradedReadiness {
  if (args.length > 0) {
    throw new UsageError(`Unexpected argument: ${args[0] ?? ''}\n\n${INIT_HELP}`);
  }
  if (o.run && !o.check)
    throw new UsageError(`--run needs --check

${INIT_HELP}`);
  if (o.check) return gradedReadiness(cwd, o.repo, undefined, o.run);
  return initRepo({
    cwd,
    repo: o.repo,
    commands: o.command,
    fromPackageJson: o['from-package-json'],
    force: o.force,
  });
}

export function formatInit(r: InitResult | GradedReadiness): string {
  if ('status' in r) {
    const lines = [`${r.ready ? 'READY' : r.status.toUpperCase()}  ${r.detail}`];
    if (r.path) lines.push(`policy    ${displayPath(r.path)}`);
    if (r.baseRef) lines.push(`baseline  ${r.baseRef}`);
    if (r.checks.length) lines.push(`checks    ${r.checks.join(', ')}`);
    if (r.next) lines.push(`next      ${r.next}`);
    if (r.allowedTools) lines.push(`allowed   ${r.allowedTools.join(', ')}`);
    for (const c of r.baseline ?? []) {
      const opt = c.required ? '' : ' (optional)';
      lines.push(
        `run       ${c.id}${opt} ${c.status} ${String(c.durationMs)}ms  ${displayPath(c.log)}`,
      );
    }
    if (r.regression) lines.push(`regression ${r.regression}`);
    if (r.assurance) lines.push(`assurance ${r.assurance}`);
    if (r.ciOnly) lines.push(`ci-only   ${r.ciOnly}`);
    if (r.grade) {
      lines.push(`grade     ${r.grade.letter} (${String(r.grade.met)}/4)`);
      lines.push(...r.grade.report.map((f) => `          ${f.label}: ${f.state}`));
      if (r.grade.uncovered.length) lines.push(`uncovered ${r.grade.uncovered.join(', ')}`);
      lines.push(...r.grade.advice.map((a) => `          - ${a}`));
    }
    return lines.join('\n');
  }
  return [
    `${r.replaced ? 'Replaced' : 'Wrote'} ${displayPath(r.path)} for ${r.repo}`,
    ...r.checks.map((c) => `  ${c}`),
    '',
    'Next:',
    ...r.next.map((s, i) => `  ${String(i + 1)}. ${s}`),
  ].join('\n');
}
