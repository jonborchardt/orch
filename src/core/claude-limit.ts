/**
 * Whether a Claude child ended because its account hit a usage or rate limit, read from what it
 * left (decision 2026-11-24-usage-limit-ends-run-resumably). Pure; the forms are the ones Claude
 * Code is known to print, and a form missed here falls back to an ordinary idle exit.
 */

import { type Model, OWN_ALLOWANCE_MODELS } from './roles.ts';

export interface ClaudeLimit {
  /** A short label: "usage limit" or "rate limit". */
  limit: string;
  /** The reset time as printed, less a closing `.` or `!`, or null when none was given. */
  resetsAt: string | null;
  /**
   * The model whose own allowance ran out, when the text names one of `OWN_ALLOWANCE_MODELS`
   * (decision 2026-11-26-per-model-limit-falls-back); null for an account-wide limit.
   */
  model: Model | null;
}

const OWN = OWN_ALLOWANCE_MODELS.join('|');
/** "Fable limit reached", "You've hit your fable limit". */
const MODEL_FORM = new RegExp(
  `\\b(${OWN}) limit reached|you(?:'|’)?ve hit your (${OWN}) limit`,
  'i',
);

const FORMS: readonly { limit: string; re: RegExp }[] = [
  { limit: 'usage limit', re: MODEL_FORM },
  {
    limit: 'usage limit',
    re: /usage limit reached|\b\d+-hour limit reached|weekly limit reached|you(?:'|’)?ve hit your (?:usage )?limit/i,
  },
  {
    limit: 'rate limit',
    re: /rate_limit_error|\b429 too many requests|api error:? 429\b|status(?: code)?:? 429\b/i,
  },
];

/**
 * `|<epoch>` right after the limit text, or what follows "resets" on the line, without the
 * sentence's closing punctuation ("resets Dec 16, 1pm (America/Los_Angeles)."; decision
 * 2026-12-13-real-fable-limit-reset).
 */
const RESET = /limit reached\|(\d+)|\bresets\s+(.+?)[\s.!]*$/i;

function find(text: string): ClaudeLimit | null {
  for (const line of text.split(/\r?\n/)) {
    const form = FORMS.find((f) => f.re.test(line));
    if (form === undefined) continue;
    const m = RESET.exec(line);
    const reset = (m?.[1] ?? m?.[2])?.trim();
    const named = MODEL_FORM.exec(line);
    const model = (named?.[1] ?? named?.[2])?.toLowerCase() as Model | undefined;
    return {
      limit: form.limit,
      resetsAt: reset === undefined || reset === '' ? null : reset,
      model: model ?? null,
    };
  }
  return null;
}

/**
 * The limit a child hit, or null. `stderrTail` is always read; `result.result` only when the
 * result says it is an error, so a session that merely talks about a limit is never one.
 */
export function claudeLimit(
  stderrTail: string | null | undefined,
  result: { isError: boolean | null; result: string | null } | null | undefined,
): ClaudeLimit | null {
  return (
    find(stderrTail ?? '') ??
    (result?.isError === true && result.result !== null ? find(result.result) : null)
  );
}

/** A network failure, "Can't reach the API server", an API 5xx, or an overloaded API. */
const UNREACHABLE =
  /\b(?:ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT)\b|can(?:'|’)?t reach the api server|\bapi error:? 5\d\d\b|\bstatus(?: code)?:? 5\d\d\b|\b5\d\d (?:internal server error|bad gateway|service unavailable|gateway timeout)\b|overloaded/i;

const unreachableLine = (text: string): string | null =>
  text
    .split(/\r?\n/)
    .find((l) => UNREACHABLE.test(l))
    ?.trim() ?? null;

/**
 * The line saying a child could not reach the Claude API (decision
 * 2026-11-26-controller-waits-for-limits), or null. Read like `claudeLimit`: `stderrTail` always,
 * `result.result` only when the result is an error.
 */
export function apiUnreachable(
  stderrTail: string | null | undefined,
  result: { isError: boolean | null; result: string | null } | null | undefined,
): string | null {
  return (
    unreachableLine(stderrTail ?? '') ??
    (result?.isError === true && result.result !== null ? unreachableLine(result.result) : null)
  );
}

/**
 * A signed-out, revoked, or expired credential: "Failed to authenticate", "OAuth token ...
 * revoked|expired", `authentication_error`, "Invalid API key", "Please run /login", or "401"
 * within 40 characters of "unauthorized" (either order). "401" alone never matches.
 */
const SIGNED_OUT =
  /failed to authenticate|oauth token.*\b(?:revoked|expired)\b|authentication_error|invalid api key|please run \/login|\b401\b.{0,40}unauthori[sz]ed|unauthori[sz]ed.{0,40}\b401\b/i;

const signedOutLine = (text: string): string | null =>
  text
    .split(/\r?\n/)
    .find((l) => SIGNED_OUT.test(l))
    ?.trim() ?? null;

/**
 * The line saying a child's Claude credential is signed out, revoked, or expired (decision
 * 2026-12-07-signed-out-claude-ends-the-run), or null. Read like `claudeLimit`: `stderrTail`
 * always, `result.result` only when the result is an error, never the transcript.
 */
export function claudeSignedOut(
  stderrTail: string | null | undefined,
  result: { isError: boolean | null; result: string | null } | null | undefined,
): string | null {
  return (
    signedOutLine(stderrTail ?? '') ??
    (result?.isError === true && result.result !== null ? signedOutLine(result.result) : null)
  );
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** "7pm", "7:30pm", "Nov 11, 7pm", each with an optional "(Zone)". */
const WORDED = new RegExp(
  `^(?:(${MONTHS.join('|')})\\s+(\\d{1,2}),?\\s+)?(\\d{1,2})(?::(\\d{2}))?\\s*(am|pm)(?:\\s*\\(([^)]+)\\))?$`,
  'i',
);
const DAY = 86_400_000;

/** The zone as `Intl` knows it, or UTC for none or one it rejects. */
function zoneOf(name: string | undefined): string {
  if (name === undefined) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: name.trim() });
    return name.trim();
  } catch {
    return 'UTC';
  }
}

/** The wall clock in `zone` at `ms`, as if it were UTC (milliseconds). */
function wall(zone: string, ms: number): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(new Date(ms));
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'));
}

/** The instant whose wall clock in `zone` reads `local` (wall-clock milliseconds). */
function fromWall(zone: string, local: number): number {
  const first = local - (wall(zone, local) - local);
  return local - (wall(zone, first) - first);
}

/**
 * The ISO time a limit lifts, or null when it cannot be read: the epoch form
 * (`limit reached|<epoch>`), or a worded reset ("7pm", "7:30pm", "Nov 11, 7pm", optionally with a
 * zone in parentheses; none or an unknown one is UTC). A time of day not after `now` is tomorrow; a
 * month and day is its first occurrence no more than a day before `now`, so "Dec 31, 11pm" read
 * on Jan 1 is last year's (decisions 2026-12-07-worded-limit-resets,
 * 2026-12-13-real-fable-limit-reset). Pure: time comes only from `now`.
 */
export function limitUntil(resetsAt: string | null | undefined, now: Date): string | null {
  if (resetsAt == null) return null;
  if (/^\d{9,11}$/.test(resetsAt)) return new Date(Number(resetsAt) * 1000).toISOString();
  const m = WORDED.exec(resetsAt.trim());
  if (m === null) return null;
  const [, mon, day, hh, mm, ampm, zoneName] = m;
  const hour12 = Number(hh);
  const minute = Number(mm ?? 0);
  if (hour12 < 1 || hour12 > 12 || minute > 59) return null;
  const hour = (hour12 % 12) + (ampm?.toLowerCase() === 'pm' ? 12 : 0);
  const zone = zoneOf(zoneName);
  const today = new Date(wall(zone, now.getTime()));
  const at = (y: number, mo: number, d: number) => fromWall(zone, Date.UTC(y, mo, d, hour, minute));
  let y = today.getUTCFullYear();
  let mo = today.getUTCMonth();
  let d = today.getUTCDate();
  if (mon === undefined) {
    if (at(y, mo, d) <= now.getTime()) {
      const next = new Date(Date.UTC(y, mo, d + 1));
      [y, mo, d] = [next.getUTCFullYear(), next.getUTCMonth(), next.getUTCDate()];
    }
  } else {
    mo = MONTHS.indexOf(mon.toLowerCase());
    d = Number(day);
    // Last year first: a reset just past (Dec 31 read on Jan 1) must not jump a year ahead.
    if (at(y - 1, mo, d) >= now.getTime() - DAY) y -= 1;
    else if (at(y, mo, d) < now.getTime() - DAY) y += 1;
    const check = new Date(Date.UTC(y, mo, d));
    if (check.getUTCMonth() !== mo || check.getUTCDate() !== d) return null;
  }
  return new Date(at(y, mo, d)).toISOString();
}
