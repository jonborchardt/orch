/** `orch job ...` handlers: parse options, call storage, return data for printing. */

import { userInfo } from 'node:os';

import { ACCEPTANCE_KINDS, MAX_PROPOSALS } from '../core/acceptance.ts';
import { UsageError } from '../core/errors.ts';
import { type Cause, CAUSES } from '../core/intervention.ts';
import { jobArtifactDir } from '../core/paths.ts';
import { type Model, MODELS } from '../core/roles.ts';
import { parseTicketId, ticketKey } from '../core/tickets.ts';
import {
  type Action,
  ACTIONS,
  BOX_STATUSES,
  CHOICE_KINDS,
  describeNext,
  MAX_CHOICES,
  parseBoxes,
  parseChoices,
  type Stage,
  STAGES,
  type Status,
  STATUSES,
  type Verdict,
  VERDICTS,
} from '../core/workflow.ts';
import { SESSION_PROVIDERS, type SessionProvider, validateSessionRef } from '../core/session.ts';
import { acceptanceLines, acceptanceView, acceptItem, rejectItem } from '../ops/acceptance.ts';
import { answerFromCli, briefLines, needsHuman, postNotice, supersede } from '../ops/actions.ts';
import { addArtifact, recordVerdict, resyncArtifact, transitionGuarded } from '../ops/gates.ts';
import { loadConfig } from '../ops/factory.ts';
import { mergeJob, type MergeResult, retryReceipt } from '../ops/merge.ts';
import { receiptFailure } from '../ops/merge-view.ts';
import { reportLimit } from '../ops/model-limit.ts';
import { findJobs, jobRepository } from '../ops/repo.ts';
import { jobUsage } from '../ops/usage.ts';
import { repointRepo } from '../ops/worktree.ts';
import type { Store } from '../storage/client.ts';
import { listEvents } from '../storage/events.ts';
import {
  ackNotice,
  proposeAcceptance,
  attachSession,
  claimJob,
  createJob,
  getJob,
  jobDetail,
  releaseJob,
  resumeJob,
  waitJob,
} from '../storage/jobs.ts';
import type { Job } from '../storage/schema.ts';
import { authFrom, int, need, oneOf } from './args.ts';

export interface JobOptions {
  title?: string;
  description?: string;
  issue?: string;
  repo?: string;
  base?: string;
  'max-rounds'?: string;
  session?: string;
  lease?: string;
  force?: boolean;
  token?: string;
  revision?: string;
  to?: string;
  reason?: string;
  reviewer?: string;
  verdict?: string;
  summary?: string;
  status?: string;
  stage?: string;
  limit?: string;
  replace?: boolean;
  carry?: boolean;
  by?: string;
  provider?: string;
  ref?: string;
  cwd?: string;
  message?: string;
  through?: string;
  model?: string;
  text?: string;
  choice?: string[];
  box?: string[];
  cause?: string;
  note?: string;
  on?: string[];
  kind?: string;
  target?: string;
  instruction?: string;
  answer?: string;
  digest?: string;
}

export const JOB_HELP = `Usage: orch job <command> [options]

  create    --title <t> --description <d> [--issue <ref>] [--repo <alias|path>] [--base <branch>]
            [--max-rounds <n>]              --description is required and non-blank; --issue
                                            only records the reference (never fetched)
  list      [--repo <alias|path|identity>] [--status <s>] [--stage <s>]
  show <id>                                 a job waiting in needs-human also prints its brief:
                                            what was asked, each ticket box with its status, why
                                            it stopped, and every choice
  answer <id> <n> [--note <text>] [--session <name>] [--force]
            answer choice <n> of a job waiting in needs-human (numbered from 0, as show prints
            them) when it decides the job's ticket: close, split, split:hold, drop, or question.
            The job is cancelled and the ticket decided in one write. Any other choice is
            answered on the dashboard. --force takes the job from a session that still holds it
  accept <id> <item> [--note <text>] [--digest <sha256>]
            a person accepts acceptance item <item> (a1, a2, ...; show lists them with their
            state) as its evidence is registered now. Refused for an item that is not produced
            for the job's current head, or when --digest is not its current digest. The merge
            waits until every item is accepted. accept and reject are refused (exit 4) inside
            a factory session ($ORCH_JOB set) and for the session that holds the job
  reject <id> <item> --note <text> [--answer <text>] [--digest <sha256>] [--session <name>] [--force]
            a person rejects the item: the decision is recorded and the job returns to build
            (pending) in one write, with the note as the rework reason and a notice for its next
            session. --answer (a question item only) is your own answer, and may stand in for
            --note. A job completed on CI with an open PR is reopened; a merged, superseded, or
            cancelled job refuses. --force takes the job from a session that still holds it
  acceptance propose <id> --kind <${ACCEPTANCE_KINDS.join('|')}> [--target <t>]
            --instruction <text> --token <t>
            a session of the job adds an acceptance item the ticket did not declare (at most
            ${String(MAX_PROPOSALS)} per job); it gates pr completion and the merge like a declared one, and
            nothing removes or edits an item
  events <id> [--limit <n>]
  usage <id>                                time per stage visit, reviewer run, verification, and CI;
                                            models (after any fallback); token counts are not measured
  claim <id> --session <name> [--lease <minutes>] [--force]
  release <id> --token <t>
  wait <id> --on <ticket> [--on <ticket> ...] --reason <r> --token <t>
            the job cannot pass until those tickets land: its ticket depends on each (open or
            in progress, no cycle), and the job is parked in its stage, released, not
            needs-human; the controller continues it once every dependency is done
  resume <id> --session <name> [--to <stage>] [--force]
  transition <id> <${ACTIONS.join('|')}> --token <t> [--to <stage>] [--reason <r>]
            [--revision <n>] [--choice "<kind>[:<stage>|:<ticket>]=<label>" ...]
            [--box "<n>:<${BOX_STATUSES.join('|')}>=<evidence>" ...] [--cause <code>]
            --choice (escalate only, 1 to ${String(MAX_CHOICES)}): an answer the human can pick in
            the dashboard's Choices block; <kind> is ${CHOICE_KINDS.join(', ')} (resume
            names its stage, e.g. resume:approve=Approve as is; duplicate names the ticket
            that already did the work, e.g. duplicate:0208=Close: fixed by 0208, and closes
            the job's ticket as its duplicate, where cancel returns it to the queue; close,
            split, split:hold, drop, and question take no suffix and decide the job's ticket:
            closed as done, closed with its open boxes moved to a follow-up or to a held
            question, dropped, or turned into a question). A fast job refuses a
            resume to a stage it never visits. Without a choice that continues the job, the
            default ones the reason implies are added: first, or after a recorded ticket
            decision. A job whose ticket is in progress offers the ticket decisions whether or
            not they were recorded
            --box (escalate only, optional): what the session found of unticked box <n> of the
            job's ticket (numbered in body order, as orch ticket split numbers them), with the
            evidence; cannot means the factory cannot do it. Shown in the brief; close ticks
            the boxes recorded as met
            --cause (escalate only, optional): why a person is needed, one of
            ${CAUSES.join(', ')}; kept on job.blocked for intervention attribution
            (docs/metrics.md, Intervention causes). Leave it out when none fits: the cause is
            then unknown
  artifact add <id> <relative-path> --token <t> [--replace]
  artifact resync <id> <relative-path> [--session <name>] [--force]
            a finished job only: record the current content of an already registered artifact
            whose file changed afterwards (same marker, still valid); the previous hash is
            kept on an artifact.resynced event. An unfinished job uses artifact add --replace
  review record <id> --reviewer <name> [--verdict pass|changes] [--summary <s>] --token <t>
            the verdict is read from round-<n>/review-<name>.md, which must agree
  review record <id> --reviewer <name> --carry --token <t>
            record the previous round's PASS as this round's, when the carry rule holds at HEAD
  repo <id> [--repo <alias|path>] --token <t>     confirm the checkout's current remote identity
  supersede <id> --by <new-id> --session <name> [--force]
            record that <new-id> replaced <id> (same repository; both histories are kept)
  merge <id> [--session <name>] [--force]
            merge the completed job's PR as a merge commit at its CI-verified head, confirm it
            with GitHub, record the merge commit, and close the job's ticket when nothing is left
            on it. Needs the repository opted in (orch factory config merge enable); a PR GitHub
            already merged is recorded without that. Safe to repeat. Prints an outcome: merged,
            already_merged, waiting, reland, base-moved (the base moved after CI passed: it is
            merged into the branch and the job reopened in pr), blocked, or error; exit 0 only
            for the first two, and only when the merged head is the CI-verified one and the
            merge commit's tree is its tree (verified: true)
  receipt <id> [--session <name>] [--force]
            write the PR body's merge receipt again after it failed to write (show prints
            receiptFailed with the reason); refused until the merge is recorded. Records
            receipt.written, or receipt.failed and exits 1 while the cause remains
  session attach <id> --provider <${SESSION_PROVIDERS.join('|')}> --ref <link|uuid> [--cwd <dir>] [--token <t>]
            record the execution session driving the job (metadata; the owner's token is
            required while the job is claimed, none while it is unowned)
  notice post <id> --message <m> [--by <name>]
            leave a message for the job's session (no token; --by defaults to human); its
            next orch factory next|status shows it until the owner acknowledges it
  notice ack <id> --through <event-id> --token <t>
            acknowledge every posted notice up to that event id (the plan's noticeAck)
  limit <id> --model <${MODELS.join('|')}> --text "<message>" --token <t>
            record that a subagent hit that model's limit (models.limit); the controller then
            falls back to another pool model or ends the run

--token defaults to $ORCH_TOKEN, --session to $ORCH_SESSION. Add --json for machine output.
`;

/** `orch job merge` text: the outcome and its reason first, then the evidence. */
export function formatMerge(r: MergeResult): string {
  const lines = [
    `${r.outcome.toUpperCase()}${r.code ? ` (${r.code})` : ''}: ${r.reason}`,
    `job           ${r.jobId}`,
    `pr            ${r.prUrl ?? '(none)'} -> ${r.base}`,
    `verified head ${r.verifiedHead ?? '(none)'}`,
  ];
  if (r.prHead !== null) lines.push(`pr head       ${r.prHead}`);
  if (r.mergeCommit !== null) lines.push(`merge commit  ${r.mergeCommit}`);
  if (r.assurance !== null) {
    const tree = r.treeMatches === null ? 'unknown' : r.treeMatches ? 'yes' : 'no';
    lines.push(
      `base sha      ${r.baseSha ?? 'unknown'}`,
      `trees         verified ${r.verifiedTree ?? 'unknown'}, merged ${r.mergedTree ?? 'unknown'}, match: ${tree}`,
      `assurance     ${r.assurance}`,
    );
  }
  if (r.ticket !== null) {
    lines.push(`ticket        ${ticketKey(r.ticket.id)} ${r.ticket.status}`);
  } else if (r.ticketId !== null) lines.push(`ticket        ${ticketKey(r.ticketId)}`);
  if (r.relandJob !== null) lines.push(`re-land job   ${r.relandJob}`);
  return lines.join('\n');
}

/**
 * Exit 0 only when the PR is merged at the CI-verified head and recorded. A merge recorded as
 * unverified is still reconciled, but it is not a successful integration: exit 1.
 */
export function mergeExitCode(r: MergeResult): number {
  return (r.outcome === 'merged' || r.outcome === 'already_merged') && r.verified ? 0 : 1;
}

function summary(job: Job, store: Store, extra: Record<string, unknown> = {}) {
  return {
    jobId: job.id,
    stage: job.stage,
    status: job.status,
    revision: job.revision,
    ...extra,
    next: describeNext(job),
    artifactDir: jobArtifactDir(job.id, store.paths),
    job,
  };
}

export function runJob(store: Store, args: string[], o: JobOptions, env = process.env): unknown {
  const [cmd, ...rest] = args;
  const session = o.session ?? env['ORCH_SESSION'];
  const auth = authFrom(o, env);
  const id = () => need(rest[0], '<id>');

  switch (cmd) {
    case 'create': {
      const title = need(o.title, '--title');
      const { repo, base } = jobRepository(o.repo ?? process.cwd(), o.base);
      const job = createJob(store, {
        title,
        description: o.description,
        issueRef: o.issue,
        repo: repo.identity,
        repoPath: repo.root,
        baseBranch: base,
        maxRounds: int(o['max-rounds'], '--max-rounds', 1),
        models: loadConfig(store).models,
        actor: session,
      });
      return summary(job, store);
    }
    case 'list': {
      // --repo accepts a local path (that repository and clones of its remote) or an identity
      // such as github.com/o/r.
      return findJobs(store, {
        repo: o.repo,
        status: oneOf<Status>(o.status, STATUSES, '--status'),
        stage: oneOf<Stage>(o.stage, STAGES, '--stage'),
      }).map((j) => ({
        id: j.id,
        stage: j.stage,
        status: j.status,
        repo: j.repo,
        title: j.title,
        owner: j.ownerSession,
      }));
    }
    case 'show': {
      const job = getJob(store.db, id());
      const view = needsHuman(store, job);
      const acceptance = acceptanceView(store, job);
      const receiptFailed = receiptFailure(store, job.id);
      return {
        ...jobDetail(store, id()),
        next: describeNext(job),
        // Only for a job waiting in needs-human; `text` is the brief as every text surface prints it.
        ...(view === null ? {} : { needsHuman: { ...view, text: briefLines(job.id, view) } }),
        // Only for a job with acceptance items.
        ...(acceptance === null ? {} : { acceptance }),
        // Only while the PR body's merge receipt failed to write and no retry succeeded.
        ...(receiptFailed === null ? {} : { receiptFailed }),
      };
    }
    case 'accept': {
      const r = acceptItem(store, id(), {
        item: need(rest[1], '<item>'),
        digest: o.digest,
        note: o.note,
        // No person identity in orch: the OS account, never an invented name.
        session: session ?? `cli:${userInfo().username}`,
        source: 'cli',
        factoryJob: env['ORCH_JOB'],
      });
      return { jobId: r.job.id, message: r.message, item: r.item };
    }
    case 'reject': {
      const item = need(rest[1], '<item>');
      if (!o.note?.trim() && !o.answer?.trim()) {
        throw new UsageError(
          'reject needs --note "<why>" (or --answer "<your answer>" for a question)',
        );
      }
      const as = session ?? `orch-reject-${String(process.pid)}`;
      const r = rejectItem(store, id(), {
        item,
        digest: o.digest,
        note: o.note,
        answer: o.answer,
        session: as,
        source: 'cli',
        force: o.force,
        mode: 'session',
        factoryJob: env['ORCH_JOB'],
      });
      return { ...summary(r.job, store), session: as, message: r.message, item: r.item };
    }
    case 'acceptance': {
      if (rest[0] !== 'propose') {
        throw new UsageError(
          'Usage: orch job acceptance propose <id> --kind <k> --instruction <text>',
        );
      }
      const jobId = need(rest[1], '<id>');
      const item = proposeAcceptance(store, jobId, auth, {
        kind: need(oneOf(o.kind, ACCEPTANCE_KINDS, '--kind'), '--kind'),
        target: o.target ?? null,
        instruction: need(o.instruction, '--instruction'),
      });
      const job = getJob(store.db, jobId);
      return summary(job, store, { item, acceptance: acceptanceLines(acceptanceView(store, job)) });
    }
    case 'answer': {
      const n = need(int(rest[1], '<n>', 0), '<n>');
      const as = session ?? `orch-answer-${String(process.pid)}`;
      return {
        session: as,
        ...answerFromCli(store, id(), { choice: n, note: o.note, session: as, force: o.force }),
      };
    }
    case 'events':
      return listEvents(store.db, id(), int(o.limit, '--limit') ?? 100);
    case 'usage':
      return jobUsage(store, id());
    case 'claim': {
      const r = claimJob(store, id(), {
        session: need(session, '--session'),
        leaseMinutes: int(o.lease, '--lease'),
        force: o.force,
      });
      return summary(r.job, store, { token: r.token });
    }
    case 'release':
      return summary(releaseJob(store, id(), auth), store);
    case 'wait': {
      if (o.on === undefined || o.on.length === 0) {
        throw new UsageError('wait needs at least one --on <ticket>');
      }
      if (o.reason === undefined || o.reason.trim() === '') {
        throw new UsageError('wait needs a non-blank --reason "<why the job waits>"');
      }
      const on = o.on.map((t) => parseTicketId(t, '--on'));
      return summary(waitJob(store, id(), auth, { on, reason: o.reason.trim() }), store, { on });
    }
    case 'resume': {
      const r = resumeJob(store, id(), {
        session: need(session, '--session'),
        force: o.force,
        to: oneOf<Stage>(o.to, STAGES, '--to'),
        source: 'cli',
      });
      return { ...summary(r.detail.job, store, { token: r.token }), ...r.detail };
    }
    case 'transition': {
      const action = need(oneOf<Action>(rest[1], ACTIONS, '<action>'), '<action>');
      if (o.choice !== undefined && action !== 'escalate') {
        throw new UsageError('--choice is only for the escalate action.');
      }
      if (o.box !== undefined && action !== 'escalate') {
        throw new UsageError('--box is only for the escalate action.');
      }
      if (o.cause !== undefined && action !== 'escalate') {
        throw new UsageError('--cause is only for the escalate action.');
      }
      const job = transitionGuarded(store, id(), action, {
        ...auth,
        to: oneOf<Stage>(o.to, STAGES, '--to'),
        reason: o.reason,
        choices: parseChoices(o.choice),
        boxes: parseBoxes(o.box),
        cause: oneOf<Cause>(o.cause, CAUSES, '--cause'),
        source: 'cli',
      });
      return summary(job, store);
    }
    case 'artifact': {
      if (rest[0] !== 'add' && rest[0] !== 'resync') {
        throw new UsageError('Usage: orch job artifact add|resync <id> <path>');
      }
      const jobId = need(rest[1], '<id>');
      if (rest[0] === 'resync') {
        const artifact = resyncArtifact(store, jobId, need(rest[2], '<relative-path>'), {
          session: session ?? `orch-resync-${String(process.pid)}`,
          force: o.force,
        });
        return summary(getJob(store.db, jobId), store, { artifact });
      }
      const artifact = addArtifact(store, jobId, need(rest[2], '<relative-path>'), {
        ...auth,
        replace: o.replace,
      });
      return summary(getJob(store.db, jobId), store, { artifact });
    }
    case 'review': {
      if (rest[0] !== 'record') throw new UsageError('Usage: orch job review record <id> ...');
      const jobId = need(rest[1], '<id>');
      if (o.carry && (o.verdict !== undefined || o.summary !== undefined)) {
        throw new UsageError('--carry takes neither --verdict nor --summary.');
      }
      const review = recordVerdict(store, jobId, {
        ...auth,
        reviewer: need(o.reviewer, '--reviewer'),
        verdict: oneOf<Verdict>(o.verdict, VERDICTS, '--verdict'),
        summary: o.summary,
        carry: o.carry,
      });
      return summary(getJob(store.db, jobId), store, { review });
    }
    case 'repo':
      return summary(repointRepo(store, id(), auth, o.repo), store);
    case 'supersede':
      return summary(
        supersede(store, id(), {
          by: need(o.by, '--by <new-id>'),
          session: need(session, '--session'),
          force: o.force,
        }),
        store,
      );
    case 'merge':
      // A name of its own per process, so two merges of one job never share a lease.
      return mergeJob(store, id(), {
        session: session ?? `orch-merge-${String(process.pid)}`,
        force: o.force,
      });
    case 'receipt':
      return retryReceipt(store, id(), {
        session: session ?? `orch-receipt-${String(process.pid)}`,
        force: o.force,
      });
    case 'session': {
      if (rest[0] !== 'attach') throw new UsageError('Usage: orch job session attach <id> ...');
      const jobId = need(rest[1], '<id>');
      const provider = need(
        oneOf<SessionProvider>(o.provider, SESSION_PROVIDERS, '--provider'),
        '--provider',
      );
      const r = attachSession(store, jobId, {
        session: validateSessionRef(provider, need(o.ref, '--ref'), o.cwd),
        token: auth.token,
        actor: session,
      });
      return summary(r.job, store, { changed: r.changed });
    }
    case 'notice': {
      if (rest[0] !== 'post' && rest[0] !== 'ack') {
        throw new UsageError('Usage: orch job notice post|ack <id> ...');
      }
      const jobId = need(rest[1], '<id>');
      if (rest[0] === 'post') {
        if (o.message === undefined || o.message.trim() === '') {
          throw new UsageError('notice post needs a non-blank --message "<text>"');
        }
        return postNotice(store, jobId, { text: o.message, actor: o.by ?? 'human' });
      }
      const through = need(int(o.through, '--through', 1), '--through <event-id>');
      return summary(ackNotice(store, jobId, auth, through), store, { through });
    }
    case 'limit': {
      const model = need(oneOf<Model>(o.model, MODELS, '--model'), '--model');
      if (o.text === undefined || o.text.trim() === '') {
        throw new UsageError('limit needs a non-blank --text "<the limit message>"');
      }
      return summary(reportLimit(store, id(), auth, { model, text: o.text }), store);
    }
    case undefined:
      throw new UsageError(JOB_HELP);
    default:
      throw new UsageError(`Unknown job command: ${cmd}\n\n${JOB_HELP}`);
  }
}
