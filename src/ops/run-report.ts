/**
 * The end-of-session report of `orch start | do | resume`: the one text a person reads after an
 * unattended run, printed by the CLI and mailed as is (`reportRunMail`). Pure formatting of a
 * `RunSummary`: what merged, what needs you, what was passed over, and what it cost.
 */
import { outOfOrderLine } from '../core/admission.ts';
import { BASE_FAILING } from '../core/retake.ts';
import { ticketKey, WAITING_ON_TICKET } from '../core/tickets.ts';
import type { MergedTicket, RunSummary, WaitingJob } from './run.ts';
import { questionSections } from './tickets.ts';
import type { TokenCounts } from '../server/types.ts';

const NEEDS_YOU = ['needs-human', 'blocked', 'refused'];
const waitsForBase = (t: RunSummary['tickets'][number]) => t.code === BASE_FAILING;
const waitsOnTicket = (t: RunSummary['tickets'][number]) => t.code === WAITING_ON_TICKET;
const needsYou = (s: RunSummary) =>
  s.tickets.filter((t) => NEEDS_YOU.includes(t.outcome) && !waitsForBase(t) && !waitsOnTicket(t));

const duration = (s: number) => `${String(Math.floor(s / 60))} min ${String(s % 60)} s`;

function tokens(t: TokenCounts | null): string {
  if (t === null) return 'tokens not recorded';
  const sum = t.input + t.output + t.cacheRead + t.cacheCreation;
  return (
    `${String(sum)} tokens (input ${String(t.input)}, output ${String(t.output)}, ` +
    `cache read ${String(t.cacheRead)}, cache creation ${String(t.cacheCreation)})`
  );
}

/** A merged job's cost line, as the summary and the merged status mail print it. */
export function costLine(m: Pick<MergedTicket, 'jobId' | 'seconds' | 'tokens'>): string {
  const time = m.seconds === null ? 'time not recorded' : duration(m.seconds);
  return `cost of job ${m.jobId} only: ${time}, ${tokens(m.tokens)}`;
}

function merged(m: MergedTicket): string[] {
  const head = m.head === null ? 'head unknown' : `head ${m.head.slice(0, 12)}`;
  const commit = m.mergeCommit === null ? '' : `, merge commit ${m.mergeCommit.slice(0, 12)}`;
  return [
    `${ticketKey(m.ticketId)} ${m.title}`,
    `     job ${m.jobId}, ${head}${commit}`,
    `     receipt: ${m.prUrl ?? 'no PR recorded'}`,
    `     ${costLine(m)}`,
  ];
}

/** A waiting job as the stop line and the summary print it, unindented: what is needed first. */
export function needsHumanLines(w: WaitingJob, reason: string): string[] {
  return [`needs-human: ${w.needed}`, ...w.brief, `reason: ${reason}`];
}

export function formatSummary(s: RunSummary): string {
  const lines = [
    '',
    `Session ended: ${s.reason}`,
    `tickets   ${String(s.attempted)} attempted, ${String(s.completed)} verified and completed, ` +
      `${String(s.blocked)} blocked`,
    `re-lands  ${String(s.relands)}`,
    `elapsed   ${duration(s.elapsedSeconds)}`,
    '',
    `Merged (${String(s.merged.length)})`,
  ];
  lines.push(...(s.merged.length === 0 ? ['none'] : s.merged.flatMap(merged)));
  const needs = needsYou(s);
  lines.push('', `Needs you (${String(needs.length)})`);
  if (needs.length === 0) lines.push('none');
  for (const t of needs) {
    // A job still waiting in needs-human leads with what is needed and a link per choice.
    const w =
      t.outcome === 'needs-human'
        ? s.waiting.find((x) => x.ticketId === t.ticketId && x.jobId === t.jobId)
        : undefined;
    if (w === undefined) lines.push(`${ticketKey(t.ticketId)} ${t.outcome}: ${t.reason}`);
    else {
      const [head, ...rest] = needsHumanLines(w, t.reason);
      lines.push(`${ticketKey(t.ticketId)} ${head ?? ''}`, ...rest.map((l) => `     ${l}`));
    }
    if (t.next !== null) lines.push(`     next: ${t.next}`);
  }
  const base = s.tickets.filter(waitsForBase);
  if (base.length > 0) lines.push('', `Waiting for the base branch (${String(base.length)})`);
  for (const t of base) lines.push(`${ticketKey(t.ticketId)} waits for its base: ${t.reason}`);
  const parked = s.tickets.filter(waitsOnTicket);
  if (parked.length > 0) lines.push('', `Waiting on another ticket (${String(parked.length)})`);
  // The reason reads `waits on 0210, 0213 in build: <why>` (`waitLine` in run.ts).
  for (const t of parked) lines.push(`${ticketKey(t.ticketId)} ${t.reason}`);
  const other = s.tickets.filter((t) => t.outcome !== 'done' && !NEEDS_YOU.includes(t.outcome));
  if (other.length + s.skipped.length > 0) lines.push('', 'Passed over');
  for (const t of other) lines.push(`${ticketKey(t.ticketId)} ${t.outcome}: ${t.reason}`);
  for (const k of s.skipped) lines.push(`${ticketKey(k.ticketId)} passed over: ${k.reason}`);
  const outOfOrder = s.outOfOrder ?? [];
  if (outOfOrder.length > 0) lines.push('', `Taken out of order (${String(outOfOrder.length)})`);
  for (const o of outOfOrder) lines.push(outOfOrderLine(o));
  if (s.suspended.length > 0) {
    lines.push('', `Suspended repositories (${String(s.suspended.length)})`);
  }
  // Their other tickets were left alone for the session; a new orch start tries them again.
  for (const r of s.suspended) lines.push(`${r.repo} ${r.code}: ${r.reason}`);
  if (s.spent.length > 0) lines.push('', `Attempt bound reached (${String(s.spent.length)})`);
  for (const t of s.spent) {
    lines.push(`${ticketKey(t.ticketId)} attempted ${String(t.attempts)} times this session`);
  }
  lines.push(...questionSections(s.questions ?? []));
  return lines.join('\n');
}

/** The session mail's subject; `sendReport` puts the configured prefix in front. */
export function runSubject(s: RunSummary): string {
  return `session ended: ${String(s.merged.length)} merged, ${String(needsYou(s).length)} need you`;
}
