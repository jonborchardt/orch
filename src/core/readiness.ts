/**
 * Repository readiness grade: how much of a safe unattended merge the repository itself enforces,
 * from four facts orch can read. Advice only: nothing decides, gates, or exits on it (decision
 * 2026-11-25-readiness-grade-is-advice).
 */
import { displayPath } from './paths.ts';

/**
 * Each fact is true, false, or null when orch could not find out (GitHub not asked or no answer,
 * or no check name shows whether tests run). Null is never credit.
 */
export interface ReadinessFacts {
  /** Local test execution (`localTests`): a required check of the ready trusted policy runs tests. */
  policyTest: boolean | null;
  /** GitHub requires at least one status check on the base branch. */
  requiredChecks: boolean | null;
  /** GitHub requires branches to be up to date before merging (an existing merge queue rule also counts). */
  upToDate: boolean | null;
  /** The base branch is protected, or a ruleset applies to it. */
  protection: boolean | null;
}

export type ReadinessFact = keyof ReadinessFacts;

export type FactState = 'yes' | 'no' | 'unknown';

/** One fact as a reader sees it; every surface prints these and repeats no rule. */
export interface FactReport {
  fact: ReadinessFact;
  label: string;
  state: FactState;
}

export interface ReadinessGrade {
  letter: 'A' | 'B' | 'C' | 'D';
  /** Facts that are true, out of four. */
  met: number;
  facts: ReadinessFacts;
  /** One entry per fact, in a fixed order: local tests, required checks, up to date, protection. */
  report: FactReport[];
  /** One line per fact that is not met, then one for uncovered executables. */
  advice: string[];
  /** Check executables the repository's agent sessions may not run; non-empty caps the grade at B. */
  uncovered: string[];
}

/**
 * Check executables agents may not run (`uncoveredExecutables`), with what to add where: the
 * repository identity the rule is keyed by and the user's config file.
 */
export interface PermissionGap {
  uncovered: string[];
  repo: string;
  file: string;
}

const ADVICE: Record<ReadinessFact, string> = {
  policyTest:
    'Commit a factory.json with a required check named or invoking "test" (orch init --command "test=npm test").',
  requiredChecks:
    'Require at least one status check on the base branch (branch protection or a ruleset).',
  upToDate: 'Require branches to be up to date before merging on the base branch.',
  protection: 'Protect the base branch with branch protection or a ruleset.',
};

const LABEL: Record<ReadinessFact, string> = {
  policyTest: 'local tests',
  requiredChecks: 'required checks',
  upToDate: 'up to date',
  protection: 'protection',
};

/** Why a fact is unknown: only the GitHub facts are GitHub's to answer. */
const unknown = (f: ReadinessFact): string =>
  f === 'policyTest'
    ? 'unknown: no required check name shows whether tests run'
    : 'unknown: GitHub did not say';

const FACTS = Object.keys(ADVICE) as ReadinessFact[];

export function gapAdvice(gap: PermissionGap): string {
  const setting = JSON.stringify({
    repoAllowedTools: { [gap.repo]: gap.uncovered.map((e) => `Bash(${e} *)`) },
  });
  return `Agent sessions may not run ${gap.uncovered.join(', ')}, which the checks run: add ${setting} to ${displayPath(gap.file)} (or the rules to "extraAllowedTools" for every repository).`;
}

/**
 * A = all four facts true, B = three, C = two, D = one or none. A permission gap (check
 * executables agents may not run) caps A at B and adds one advice line; `met` is unchanged.
 */
export function gradeReadiness(facts: ReadinessFacts, gap?: PermissionGap): ReadinessGrade {
  const met = FACTS.filter((f) => facts[f] === true).length;
  const uncovered = gap?.uncovered ?? [];
  const advice = FACTS.filter((f) => facts[f] !== true).map((f) =>
    facts[f] === null ? `${ADVICE[f]} (${unknown(f)})` : ADVICE[f],
  );
  const state = (v: boolean | null): FactState => (v === null ? 'unknown' : v ? 'yes' : 'no');
  if (gap && uncovered.length > 0) advice.push(gapAdvice(gap));
  return {
    letter: met === 4 && uncovered.length === 0 ? 'A' : met >= 3 ? 'B' : met === 2 ? 'C' : 'D',
    met,
    facts,
    report: FACTS.map((f) => ({ fact: f, label: LABEL[f], state: state(facts[f]) })),
    advice,
    uncovered,
  };
}

/** Whether a check's name shows it runs tests: its id or an argument has the token "test" or "tests". */
function runsTests(check: { id: string; args: readonly string[] }): boolean {
  return [check.id, ...check.args].some((s) =>
    s.split(/[^a-z0-9]+/i).some((t) => /^tests?$/i.test(t)),
  );
}

/**
 * The local-tests fact from the ready trusted policy's commands (none when it is not ready). A
 * name can show that a check runs tests, never that it does not: true when a required check
 * matches, null (unknown) when there are required checks and none does, false with none
 * (decision 2026-12-05-readiness-reports-three-facts).
 */
export function localTests(
  commands: readonly { id: string; args: readonly string[]; required: boolean }[],
): boolean | null {
  const required = commands.filter((c) => c.required);
  if (required.length === 0) return false;
  return required.some(runsTests) ? true : null;
}

/**
 * What to run when the checkout's policy differs from `origin/<branch>`, from how many commits
 * local `<branch>` is ahead of and behind it (null when Git gave no answer, such as no local
 * branch). Equal or unknown counts mean another branch is checked out. Behind only throws: there
 * the checkout is on `<branch>` already, so no hint here fits, and `checkReadiness` calls it
 * ready without asking (decision 2026-12-21-behind-origin-checkout-is-ready).
 */
export function syncHint(branch: string, counts: { ahead: number; behind: number } | null): string {
  const { ahead, behind } = counts ?? { ahead: 0, behind: 0 };
  if (ahead > 0 && behind > 0) {
    return `Local ${branch} and origin/${branch} have diverged (${String(ahead)} local, ${String(behind)} on origin): rebase or merge ${branch} onto origin/${branch}, then run the check again.`;
  }
  if (ahead > 0) return `git push origin ${branch}`;
  if (behind > 0) {
    throw new Error(
      `syncHint: ${branch} is only behind origin/${branch} (${String(behind)}), which is ready and has no sync hint`,
    );
  }
  return `git switch ${branch}, then run the check again.`;
}
