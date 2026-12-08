/**
 * Likely flaky verification failures (decision 2026-11-18-flag-likely-flaky-verification-failures).
 * Pure: read failing tests (Vitest `FAIL` lines, Playwright list-reporter failure lines) from a
 * check log, decide whether a failed run looks like a flake, and the view shown for the newest flag. A flag is a label for a human, never a verdict: it never
 * changes a run's status, its validity, or a gate.
 */
import { stripVTControlCharacters } from 'node:util';

import type { Event, Job } from '../storage/schema.ts';
import { TERMINAL_STATUSES } from './workflow.ts';

export const FLAKY_EVENT = 'verification.flaky';

export type FlakeRule = 'passed-on-rerun' | 'unchanged-file';

/** A failing test, or a whole file (`name: null`), as Vitest or Playwright printed it. */
export interface FailedTest {
  file: string;
  name: string | null;
  /** Playwright only: the test's line. Not part of its identity (it shifts between branches). */
  line?: number;
}

export interface Flake {
  runId: number;
  head: string;
  check: string;
  tests: FailedTest[];
  rule: FlakeRule;
  reason: string;
  at: string;
  /** Other unfinished jobs whose shown flag names the same first test: one machine-wide cause. */
  sharedWith: string[];
}

// Escape sequences (`stripVTControlCharacters`), then every other control character except tab
// and newline, so a test name never carries terminal control into status output or mail.
/* eslint-disable no-control-regex */
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;
const ANY_CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
/* eslint-enable no-control-regex */

/** One line of untrusted text: escape sequences removed, other control characters (CR, LF, tab) as spaces. */
export function stripControl(s: string): string {
  return stripVTControlCharacters(s).replace(ANY_CONTROL, ' ');
}

/**
 * A Playwright list-reporter failure: the numbered header `N) [project] › <path>:<line>:<col> ›
 * <title>` or the same entry without the number in the end-of-run summary; `[project] › ` is
 * optional. Anchored at the trimmed line's start, so a progress line (`ok  1 [p] › ...`, `x`, `✓`,
 * `✘`, `-`) is never read: its status mark is followed by a space, not a location. Linear on long
 * space runs: one anchor, no nested quantifier, and nothing before the title crosses a space run.
 */
// ponytail: a path containing whitespace is not read (it is what separates a progress line's
// status mark from its path); accept one when a real log needs it.
const PLAYWRIGHT_FAILURE = /^(?:\d{1,9}\) )?(?:\[[^\]]*\] › )?(\S+):(\d{1,9}):\d{1,9} › (.*)$/s;

function playwrightFailure(t: string): FailedTest | null {
  const m = PLAYWRIGHT_FAILURE.exec(t);
  const name = m?.[3]?.trim();
  if (!m || !name) return null;
  return { file: (m[1] ?? '').replace(/\\/g, '/'), line: Number(m[2]), name };
}

/**
 * Vitest ` FAIL  <file> > <suite> > <test>` and ` FAIL  <file>` lines and Playwright list failure
 * lines, de-duplicated by file and name, in log order.
 */
export function parseFailures(log: string): FailedTest[] {
  const out: FailedTest[] = [];
  const seen = new Set<string>();
  const add = (test: FailedTest): void => {
    const key = `${test.file}\0${test.name ?? ''}`;
    if (test.file === '' || seen.has(key)) return;
    seen.add(key);
    out.push(test);
  };
  const clean = stripVTControlCharacters(log.replace(/\r\n/g, '\n')).replace(CONTROL, '');
  for (const line of clean.split('\n')) {
    // trim/startsWith, not a regex: a long run of spaces must not backtrack quadratically.
    const t = line.trim();
    if (!t.startsWith('FAIL') || !/^\s/.test(t.slice(4))) {
      const pw = playwrightFailure(t);
      if (pw) add(pw);
      continue;
    }
    let body = t.slice(4).trim();
    // A suite that failed to load prints ` FAIL  <file> [ <file> ]`.
    const open = body.endsWith(']') ? body.indexOf(' [') : -1;
    if (open > 0) body = body.slice(0, open).trimEnd();
    const [file = '', ...rest] = body.split(' > ');
    add({ file, name: rest.length > 0 ? rest.join(' > ') : null });
  }
  return out;
}

export interface TestCounts {
  passed: number;
  failed: number;
  skipped: number;
}

const VITEST_LABEL = /^(Test Files|Errors|Type Errors|Start at)\s/;
const PW_COUNT = /^(\d+) (passed|failed|flaky|skipped|did not run|interrupted)(?: \(.*\))?$/;
const PW_OWNERS = new Set(['failed', 'flaky', 'interrupted']);

function vitestCounts(lines: readonly string[]): TestCounts | null {
  for (let i = lines.length - 2; i >= 0; i--) {
    const t = (lines[i] ?? '').trim();
    if (VITEST_LABEL.test(t)) continue;
    const m = /^Tests\s+(.*?)\s*\(\d+\)$/.exec(t);
    if (!m) return null;
    const c = { passed: 0, failed: 0, skipped: 0 };
    for (const part of (m[1] ?? '').split('|')) {
      const p = /^(\d+) (passed|failed|skipped|todo)$/.exec(part.trim());
      if (!p) return null;
      const kind = p[2] === 'todo' ? 'skipped' : (p[2] as keyof TestCounts);
      c[kind] += Number(p[1]);
    }
    return c;
  }
  return null;
}

function playwrightCounts(lines: readonly string[]): TestCounts | null {
  const c = { passed: 0, failed: 0, skipped: 0 };
  let found = 0;
  let entries = 0; // indented test entries below the count line being looked for
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i] ?? '';
    const t = line.trim();
    const m = PW_COUNT.exec(t);
    if (m) {
      const kind = m[2] ?? '';
      if (entries > 0 && !PW_OWNERS.has(kind)) return null;
      entries = 0;
      found += 1;
      const n = Number(m[1]);
      if (kind === 'passed' || kind === 'flaky') c.passed += n;
      else if (kind === 'failed') c.failed += n;
      else c.skipped += n;
    } else if (/^\s/.test(line) && playwrightFailure(t)) entries += 1;
    else break;
  }
  return found > 0 ? c : null;
}

/**
 * Tests passed, failed, and skipped, when `log` ends with a Vitest or Playwright list/line
 * summary (decision 2026-12-03-test-counts-per-check); null otherwise. Only trailing blank lines
 * and Playwright's HTML report hint may follow the summary: any other line after it (a later
 * script step, a second runner, an `npm error` trailer) gives null.
 */
export function parseTestSummary(log: string): TestCounts | null {
  const lines = stripVTControlCharacters(log.replace(/\r\n/g, '\n'))
    .replace(CONTROL, '')
    .split('\n');
  while (lines.length > 0) {
    const t = (lines.at(-1) ?? '').trim();
    const hint =
      t.startsWith('To open last HTML report run:') || /^npx playwright show-report(\s|$)/.test(t);
    if (t !== '' && !hint) break;
    lines.pop();
  }
  if (lines.length === 0) return null;
  return /^Duration\s/.test((lines.at(-1) ?? '').trim())
    ? vitestCounts(lines)
    : playwrightCounts(lines);
}

/**
 * How many lines of `log` match `pattern` (a policy's `successPattern` or `skipPattern`, already
 * validated), after the same cleaning `parseTestSummary` does. Each line is matched on its own.
 */
// ponytail: Node's regex engine backtracks, so a catastrophic pattern can stall orch itself; the
// ceiling is the pattern length cap, per-line matching, the output cap, and the trust already given
// to the policy's commands. Use a linear engine if an untrusted policy ever reaches here.
export function countMatchingLines(log: string, pattern: string): number {
  const re = new RegExp(pattern, 'u');
  return stripVTControlCharacters(log.replace(/\r\n/g, '\n'))
    .replace(CONTROL, '')
    .split('\n')
    .filter((line) => re.test(line)).length;
}

/**
 * `file` under `cwd`, as a worktree-root-relative POSIX path; null when it is absolute or leaves
 * the worktree, which the caller must treat as "changed" (when unsure, no flag).
 */
export function normalisePath(cwd: string, file: string): string | null {
  const c = cwd.replace(/\\/g, '/');
  const f = file.replace(/\\/g, '/');
  if (/^([A-Za-z]:)?\//.test(c) || /^([A-Za-z]:)?\//.test(f)) return null;
  const parts: string[] = [];
  for (const seg of `${c}/${f}`.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') return null;
    parts.push(seg);
  }
  return parts.join('/');
}

/** Rule (b): at least one parsed test, and every test file is outside the job's changed files. */
export function unchangedFile(
  tests: readonly FailedTest[],
  cwd: string,
  changed: readonly string[],
): boolean {
  if (tests.length === 0) return false;
  const changedSet = new Set(changed.map((p) => normalisePath('.', p)));
  return tests.every((t) => {
    const p = normalisePath(cwd, t.file);
    return p !== null && !changedSet.has(p);
  });
}

interface RunRef {
  id: number;
  tree: string;
  status: string;
  configFingerprint: string;
}

/**
 * Rule (a): a failed run followed by a passing run at the same tree. Under another policy (a human
 * accepted the worktree's factory.json in between) the pass proves nothing about the failure.
 */
export function passedOnRerun(failed: RunRef, passed: RunRef): boolean {
  return (
    failed.status === 'failed' &&
    passed.status === 'passed' &&
    failed.id < passed.id &&
    failed.tree === passed.tree &&
    failed.configFingerprint === passed.configFingerprint
  );
}

/** One line naming the first test (or the check), the run, and the short head. */
export function flakeReason(
  run: { id: number; head: string },
  check: string,
  tests: readonly FailedTest[],
  why: string,
): string {
  const t = tests[0];
  const what = t ? (t.name ? `${t.file} > ${t.name}` : t.file) : `check ${check}`;
  const more = tests.length > 1 ? ` (and ${String(tests.length - 1)} more)` : '';
  return `${what}${more} failed in run ${String(run.id)} at ${run.head.slice(0, 7)}; ${why}`;
}

/**
 * The flag to show: the newest `verification.flaky` event, while the job is not finished and no
 * run newer than the flagged one passed (`passedRunId`, the job's newest passed run).
 */
export function flakeView(
  job: Pick<Job, 'status'>,
  e: Event | undefined,
  passedRunId: number | null = null,
): Flake | null {
  if (!e || TERMINAL_STATUSES.includes(job.status)) return null;
  const p = e.payload;
  const runId = Number(p['runId']);
  if (passedRunId !== null && passedRunId > runId) return null;
  const str = (k: string): string => (typeof p[k] === 'string' ? p[k] : '');
  return {
    runId,
    head: str('head'),
    check: str('check'),
    // Capped: the views render only `reason`, which already counts the rest.
    tests: Array.isArray(p['tests']) ? (p['tests'] as FailedTest[]).slice(0, 5) : [],
    rule: p['rule'] === 'passed-on-rerun' ? 'passed-on-rerun' : 'unchanged-file',
    reason: str('reason'),
    at: e.createdAt,
    sharedWith: [],
  };
}

/** The first test a flag names, as a comparable key; null when it names none. */
export function flakeKey(f: Pick<Flake, 'tests'>): string | null {
  const t = f.tests[0];
  return t ? `${t.file}\0${t.name ?? ''}` : null;
}

/** Fill each flag's `sharedWith` with the other jobs whose flag names the same first test. */
export function shareFlakes(flakes: Map<string, Flake>): Map<string, Flake> {
  const byKey = new Map<string, string[]>();
  for (const [id, f] of flakes) {
    const k = flakeKey(f);
    if (k !== null) byKey.set(k, [...(byKey.get(k) ?? []), id]);
  }
  for (const [id, f] of flakes) {
    const k = flakeKey(f);
    f.sharedWith = k === null ? [] : (byKey.get(k) ?? []).filter((x) => x !== id);
  }
  return flakes;
}

/**
 * Integrate base before anything else: the latest run failed at HEAD only in files the job did
 * not change (its flag is rule (b) on that run) and the base branch has moved since the merge base.
 */
export function integrateFirst(
  flake: Flake | null,
  latest: { id: number; status: string; head: string } | null | undefined,
  head: string | null,
  behind: number | null,
): boolean {
  return (
    flake?.rule === 'unchanged-file' &&
    latest?.id === flake.runId &&
    latest.status === 'failed' &&
    latest.head === head &&
    (behind ?? 0) > 0
  );
}

/** The advice shared by the plan and the `orch verify` hint. */
export function integrateFirstAdvice(id: string, behind: number): string {
  return (
    `The latest verify run failed only in files the job did not change and the base branch moved ` +
    `${String(behind)} commit(s) since the merge base: integrate base (orch worktree integrate ${id}), ` +
    `then verify again; do not rework someone else's test.`
  );
}

/** The label line: today's wording, or one machine-wide cause naming the other jobs. */
export function flakeLabel(f: Pick<Flake, 'reason' | 'sharedWith'>): string {
  return f.sharedWith.length > 0
    ? `likely machine-wide flaky test (also failing in ${f.sharedWith.join(', ')}): ${f.reason}`
    : `likely flaky test: ${f.reason}`;
}
