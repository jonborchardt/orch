/**
 * Ticket operations shared by `orch ticket` and the HTTP API: both hand in loosely typed input
 * (flags, JSON) and get the same parsing, repository resolution, and views. Rules live in
 * core/tickets.ts and are applied by storage/tickets.ts; this layer adds what needs Git or the
 * filesystem: which repository a ticket belongs to and whether it is available here.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';

import {
  CheckoutTimeoutError,
  NotFoundError,
  UsageError,
  ValidationError,
} from '../core/errors.ts';
import {
  FLOW_EVENT_TYPES,
  type FlowEvent,
  type FlowGraph,
  flowGraph,
  type FlowStep,
  readsEvent,
  recordedAuthority,
  stepLabel,
} from '../core/flow.ts';
import { ttlMemo } from '../core/memo.ts';
import {
  displayPath,
  DEFAULT_PORT,
  findProjectRoot,
  jobArtifactDir,
  ticketAssetDir,
} from '../core/paths.ts';
import {
  agentFiling,
  agentWhat,
  type Area,
  type BlockReason,
  blockReasons,
  LIFECYCLE_ACTIONS,
  type LifecycleAction,
  markdownSection,
  postMergeItems,
  mergedBefore,
  type MoveTo,
  namesJob,
  orderTickets,
  parseTicketId,
  filingDepth,
  type Origin,
  pausedRepoOf,
  type Priority,
  PRIORITIES,
  TICKET_ORIGINS,
  TICKET_STATUSES,
  TICKET_TYPES,
  type TicketType,
  ticketKey,
  uncheckedItems,
  validateFields,
  waitsOn,
} from '../core/tickets.ts';
import { briefFields, type QuestionOptionKind, questionState } from '../core/question.ts';
import { type RoleKind, ROLES } from '../core/roles.ts';
import { type Authority, authorityOf } from '../core/verification.ts';
import { findDuplicates } from '../core/ticket-duplicates.ts';
import { parseBoxes, QUESTION_BOX_STATUSES, TERMINAL_STATUSES } from '../core/workflow.ts';
import { awaitingText, unaccepted } from '../core/acceptance.ts';
import { BLOCKER_EVENTS, blockerOf, liveness } from '../server/status.ts';
import type { Brief } from '../server/types.ts';
import { findArtifact, listArtifacts } from '../storage/artifacts.ts';
import { eventsByJob, eventsOfTypes, latestEventsByJob } from '../storage/events.ts';
import type { Store } from '../storage/client.ts';
import { acceptanceEntries, getJob, listJobs } from '../storage/jobs.ts';
import { listRuns } from '../storage/verification.ts';
import type { Event, Job, Ticket, TicketEvent, VerificationRun } from '../storage/schema.ts';
import {
  activeJobsByTicket,
  addArea,
  addTicketCause,
  addTicketNote,
  allTickets,
  type BriefInput,
  createTicket,
  dependentsOf,
  editTicket,
  getLinkedTicket,
  getTicket,
  jobMergedAt,
  type LinkedTicket,
  listAreas,
  listCauses,
  listTicketEvents,
  mergedJobs,
  moveTicket,
  pausedRepos,
  recordTicketEvent,
  setRepoPaused,
  setTicketBrief,
  setTicketCauseStatus,
  setTicketLink,
  splitTicket,
  type TicketCause,
  ticketBrief,
  ticketJobs,
  ticketLifecycle,
  ticketsFiledBy,
  waitingOn as ticketsWaitedOn,
} from '../storage/tickets.ts';
import { baseRef, commonGitDirWithin, refExists, remoteExists, statusLines } from '../git/repo.ts';
import { git, sentencePart, tryGit } from '../git/run.ts';
import {
  commitAll,
  commitsAhead,
  currentBranch,
  operationInProgress,
  pushSeedBranch,
  switchTo,
  switchToNew,
} from '../git/seed.ts';
import { type AcceptanceView, acceptanceView } from './acceptance.ts';
import { buildReceipt, type Receipt, receiptMarkdown, receiptSummary } from './receipt.ts';
// A cycle with factory.ts (which imports this module): `loadConfig` is used only inside a
// function, never while the modules load.
import { loadConfig } from './factory.ts';
import {
  inRepositoryAt,
  jobCheckoutRefusal,
  jobCheckoutRefused,
  jobRepository,
  repositoryAt,
} from './repo.ts';
import { runnerSlots } from './runner-state.ts';
import { policyAt } from './verify.ts';

export interface TicketView extends LinkedTicket {
  /** Zero-padded id, as shown to people (`0085`). */
  key: string;
  /** Open, and nothing in `blockedBy`. */
  ready: boolean;
  /** Why an open ticket cannot be executed now; empty for every other status. */
  blockedBy: BlockReason[];
  /** The unfinished job working on it. */
  activeJob: string | null;
  /**
   * The tickets its active job waits on (core `waitsOn`: its unfinished dependencies while the job
   * is not in needs-human); empty when it does not wait.
   */
  waitingOn: number[];
  /**
   * For an open question: who it waits on, `event` only when its brief names one and no unticked
   * box waits on the person (`questionState`). Null for every other ticket.
   */
  waits: 'person' | 'event' | null;
  /** An open question's brief (its latest `ticket.brief`); null without one, and for other tickets. */
  brief: Brief | null;
  /** An open question nobody wrote a brief for; `briefHint` is the command that writes one. */
  briefMissing: boolean;
  briefHint: string | null;
  /** The ways to resolve an open question, in order, one recommended; empty for other tickets. */
  questionOptions: FinishOption[];
}
/** A list row: the view without the Markdown body. */
export type TicketSummary = Omit<TicketView, 'body'>;

export const TICKET_VIEWS = ['all', 'order', 'ready', 'blocked'] as const;
export type TicketListView = (typeof TICKET_VIEWS)[number];

type Raw = Record<string, unknown>;

/** How a ticket read asks Git for a checkout's common directory (`commonGitDirWithin`). */
export type CheckoutLookup = typeof commonGitDirWithin;

/**
 * What only the dashboard's GET handlers pass to a ticket read (decision
 * 2026-12-13-dashboard-read-caches): without it every read asks Git fresh, as the controller,
 * the CLI, and every mutation do.
 */
export interface TicketReads {
  /** `checkoutLookupCache`: a found checkout is reused for `CHECKOUT_LOOKUP_TTL_MS`. */
  lookup?: CheckoutLookup | undefined;
  /** A ticket page's merge receipt, cached per job row (`readCaches`). */
  receipt?: typeof buildReceipt | undefined;
}

/** How long the dashboard reuses a checkout lookup that found the repository. */
export const CHECKOUT_LOOKUP_TTL_MS = 30_000;
/** Checkouts the dashboard's lookup remembers at once; the oldest is dropped first. */
export const CHECKOUT_LOOKUP_MAX = 256;

/**
 * `lookup` remembering only a found checkout, for `CHECKOUT_LOOKUP_TTL_MS`: a missing or
 * timed-out one is asked again on the next read, so the cache never makes a checkout ready.
 * Created by the dashboard server alone and passed in; no read defaults to it.
 */
export function checkoutLookupCache(
  now: () => number = Date.now,
  lookup: CheckoutLookup = commonGitDirWithin,
): CheckoutLookup {
  const memo = ttlMemo(
    CHECKOUT_LOOKUP_TTL_MS,
    CHECKOUT_LOOKUP_MAX,
    now,
    (v) => typeof v === 'string',
  );
  return (cwd, timeoutMs) => memo.get(cwd, () => lookup(cwd, timeoutMs));
}

function text(raw: Raw, key: string): string | undefined {
  const v = raw[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') throw new ValidationError(`${key} must be a string`);
  return v;
}

function count(raw: Raw, key: string, min: number): number | undefined {
  const v = raw[key];
  if (v === undefined || v === null) return undefined;
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < min) {
    throw new ValidationError(`${key} must be an integer of at least ${String(min)}`);
  }
  return n;
}

function effort(raw: Raw): number | undefined {
  const v = raw['effort'];
  if (v === undefined || v === null) return undefined;
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n !== 'number' || Number.isNaN(n))
    throw new ValidationError('effort must be a number of days');
  return n;
}

/** A finite number; null, `null`, or `none` unranks; absent leaves the rank alone. */
function rank(raw: Raw): number | null | undefined {
  const v = raw['rank'];
  if (v === undefined) return undefined;
  if (v === null || v === 'none' || v === 'null') return null;
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n)) {
    throw new ValidationError(
      `rank must be a number, or none to unrank (got ${JSON.stringify(v)})`,
    );
  }
  return n;
}

/** Exactly one of `up`, `down`, `top` (true), `before` (a ticket id), or `position` (1-based). */
function moveTo(raw: Raw): MoveTo {
  const flags = (['up', 'down', 'top'] as const).filter(
    (k) => raw[k] === true || raw[k] === 'true',
  );
  const before = raw['before'] ?? undefined;
  const position = count(raw, 'position', 1);
  if (flags.length + (before === undefined ? 0 : 1) + (position === undefined ? 0 : 1) !== 1) {
    throw new ValidationError('move takes exactly one of up, down, top, before, or position');
  }
  if (position !== undefined) return { position };
  return before === undefined ? (flags[0] as MoveTo) : { before: parseTicketId(before, 'before') };
}

/** `[62, 74]`, `"62,74"`, `"0062 0074"` -> ids. */
function idList(raw: Raw, key: string): number[] | undefined {
  const v = raw[key];
  if (v === undefined || v === null) return undefined;
  const parts: unknown[] = Array.isArray(v)
    ? v
    : typeof v === 'string'
      ? v.split(/[\s,]+/).filter(Boolean)
      : [v];
  return parts.map((p) => parseTicketId(p, key));
}

const flag = (raw: Raw, key: string): boolean => raw[key] === true || raw[key] === 'true';

/** `[1, 3]`, `"1,3"` -> box numbers; absent means every box. Range is checked against the body. */
function boxList(raw: Raw): number[] | undefined {
  const v = raw['boxes'];
  if (v === undefined || v === null) return undefined;
  const parts: unknown[] = Array.isArray(v)
    ? v
    : typeof v === 'string'
      ? v.split(/[\s,]+/).filter(Boolean)
      : [v];
  return parts.map((p) => {
    const n = typeof p === 'string' ? Number(p) : p;
    if (typeof n !== 'number' || !Number.isInteger(n)) {
      throw new ValidationError(`boxes must be box numbers such as 1,3 (got ${JSON.stringify(p)})`);
    }
    return n;
  });
}

function fields(raw: Raw) {
  return {
    title: text(raw, 'title'),
    type: text(raw, 'type'),
    area: text(raw, 'area'),
    priority: text(raw, 'priority')?.toUpperCase(),
    effort: effort(raw),
    classified: text(raw, 'classified'),
    body: text(raw, 'body'),
  };
}

function write(raw: Raw) {
  return { expectRevision: count(raw, 'revision', 1), actor: text(raw, 'actor') };
}

/** The repository a ticket filed from `path` belongs to: its primary checkout, also from a worktree. */
function ticketRepository(path: string): { repo: string; repoPath: string } {
  const found = repositoryAt(path);
  if (found === undefined) {
    throw new ValidationError(
      `${displayPath(path)} is not inside a Git repository. A ticket belongs to a repository: pass --repo <path>.`,
    );
  }
  return found;
}

/** Total time one ticket read may spend asking Git about recorded checkouts. */
export const REPO_CHECK_BUDGET_MS = 2000;
/**
 * What one dispatch (`ticketJobRequest`) gives the same lookup: it runs once, not on a poll, so it
 * can outwait a disk kept busy by a worktree removal (decision
 * 2026-11-27-controller-waits-for-slow-git).
 */
export const DISPATCH_REPO_CHECK_BUDGET_MS = 30_000;
/** How long a checkout whose Git lookup timed out is reported as timed out without asking again. */
export const REPO_TIMEOUT_TTL_MS = 60_000;
// ponytail: per-process memo of timed-out checkouts only (path -> expiry); not shared between
// processes, and successful or missing results are recomputed on every call.
const timedOutUntil = new Map<string, number>();
const missingCheckout = (p: string): string =>
  `its repository checkout ${displayPath(p)} is not available here (restore it, or orch ticket edit <id> --repo <path>)`;

/** Why a ticket's recorded checkout cannot be used here; `checkout` when it clears by itself. */
export interface RepoProblem {
  detail: string;
  /** The checkout path, for a lookup that timed out or was not checked: no person is needed. */
  checkout?: string;
}

/**
 * Why the checkout a ticket's job would be created from cannot be used; null when it can. That
 * checkout is `path`: the user's `jobCheckouts` entry for `identity` when `identity` is given
 * (refused by `jobCheckoutRefusal`, never replaced by the recorded one), else the ticket's
 * recorded checkout. `found` is the caller's bounded lookup of `path`.
 */
function checkoutProblem(
  path: string,
  identity: string | undefined,
  found: string | undefined,
): string | null {
  if (identity === undefined) return found === undefined ? missingCheckout(path) : null;
  const reason = jobCheckoutRefusal(identity, path, found);
  return reason === null ? null : jobCheckoutRefused(identity, path, reason);
}

/** The user's `jobCheckouts`; none when the file does not load, which dispatch reports (`bad-config`). */
export function jobCheckoutsOf(store: Store): Readonly<Record<string, string>> {
  try {
    return loadConfig(store).jobCheckouts;
  } catch (err) {
    if (err instanceof ValidationError) return {};
    throw err;
  }
}

/**
 * Why the checkout a ticket's job would be created from cannot be used here: the user's
 * `jobCheckouts` entry for the ticket's repository when there is one, else its recorded
 * `repoPath`; memoized per distinct checkout for one call. The call's Git lookups share
 * `REPO_CHECK_BUDGET_MS`, so one hung checkout cannot stall a polled ticket list; a timed-out or
 * unchecked checkout blocks its tickets, never readies them. `lookup` and `now` exist for tests.
 */
export function repoProblemOf(
  lookup: typeof commonGitDirWithin = commonGitDirWithin,
  now: () => number = Date.now,
  jobCheckouts: Readonly<Record<string, string>> = {},
): (t: Pick<Ticket, 'repoPath'> & { repo?: string }) => RepoProblem | null {
  const seen = new Map<string, RepoProblem | null>();
  const start = now();
  const timedOut = (p: string): RepoProblem => ({
    detail: `its repository checkout ${displayPath(p)} did not answer Git in time (checked again ${String(REPO_TIMEOUT_TTL_MS / 1000)} s after the timeout)`,
    checkout: p,
  });
  const check = (p: string, identity: string | undefined): RepoProblem | null => {
    const until = timedOutUntil.get(p);
    if (until !== undefined && now() < until) return timedOut(p);
    timedOutUntil.delete(p);
    const problem = (found: string | undefined): RepoProblem | null => {
      const detail = checkoutProblem(p, identity, found);
      return detail === null ? null : { detail };
    };
    if (!existsSync(p)) return problem(undefined);
    const remaining = REPO_CHECK_BUDGET_MS - (now() - start);
    if (remaining <= 0) {
      return {
        detail: `its repository checkout ${displayPath(p)} was not checked: this read ran out of time on other checkouts`,
        checkout: p,
      };
    }
    const key = lookup(p, remaining);
    if (typeof key === 'object') {
      timedOutUntil.set(p, now() + REPO_TIMEOUT_TTL_MS);
      return timedOut(p);
    }
    return problem(key);
  };
  return (t) => {
    const jobCheckout = t.repo === undefined ? undefined : jobCheckouts[t.repo];
    const p = jobCheckout ?? t.repoPath;
    // A setting is judged against its identity, so it is remembered apart from a recorded path.
    const memo = jobCheckout === undefined ? p : `${t.repo ?? ''} = ${p}`;
    if (!seen.has(memo)) seen.set(memo, check(p, jobCheckout === undefined ? undefined : t.repo));
    return seen.get(memo) ?? null;
  };
}

/**
 * Every ticket as a view, by id. Only the open tickets `checked` selects get the repository check
 * (decision 2026-12-09-scoped-ticket-reads-check-their-own-checkouts): the others are still there
 * for `orderTickets`, but their `ready` is meaningless and a caller never returns them.
 */
function views(
  store: Store,
  checked: (t: LinkedTicket) => boolean,
  all: LinkedTicket[] = allTickets(store.db),
  lookup?: CheckoutLookup,
): TicketView[] {
  const byId = new Map(all.map((t) => [t.id, t]));
  const active = activeJobsByTicket(store.db);
  const repoCheck = repoProblemOf(lookup, undefined, jobCheckoutsOf(store));
  const paused = pausedRepos(store.db);
  return all.map((t) => {
    const activeJob = active.get(t.id) ?? null;
    const asked = t.status === 'open' && t.type === 'question' ? ticketBrief(store.db, t) : null;
    const question = t.status === 'open' && t.type === 'question' ? questionState(t, asked) : null;
    const key = ticketKey(t.id);
    const repoProblem = t.status === 'open' && checked(t) ? repoCheck(t) : null;
    const blockedBy =
      t.status === 'open'
        ? blockReasons(t, {
            question: question?.detail,
            dependencies: t.dependsOn.flatMap((d) => {
              const dep = byId.get(d);
              return dep ? [{ id: d, status: dep.status, duplicateOf: dep.duplicateOf }] : [];
            }),
            activeJob,
            pausedRepo: pausedRepoOf(paused, t),
            repoProblem: repoProblem?.detail ?? null,
            repoCheckout: repoProblem?.checkout,
          })
        : [];
    const deps = t.dependsOn.flatMap((d) => {
      const dep = byId.get(d);
      return dep ? [{ id: d, status: dep.status }] : [];
    });
    // Only a job with an unfinished dependency is read: the job row decides needs-human.
    const waitingOn =
      activeJob !== null && deps.some((d) => d.status !== 'done')
        ? waitsOn(getJob(store.db, activeJob), deps)
        : [];
    return {
      ...t,
      key,
      ready: t.status === 'open' && blockedBy.length === 0,
      blockedBy,
      activeJob,
      waitingOn,
      waits: question?.waits ?? null,
      brief:
        question === null || asked === null
          ? null
          : {
              ticket: key,
              title: t.title,
              boxes: question.boxes,
              reason: null,
              acceptance: [],
              recommended: question.options.findIndex((o) => o.recommended),
              asks: asked.asks,
              needs: asked.needs,
              waitsFor: asked.waitsFor,
              recordedBy: asked.recordedBy,
              type: asked.type,
              of: asked.of,
              why: asked.why ?? null,
            },
      briefMissing: question !== null && asked === null,
      briefHint:
        question !== null && asked === null
          ? `orch ticket brief ${key} --asks <text> --needs <text>`
          : null,
      questionOptions: question?.options ?? [],
    };
  });
}

function viewOf(store: Store, id: number, lookup?: CheckoutLookup): TicketView {
  const found = views(store, (t) => t.id === id, undefined, lookup).find((t) => t.id === id);
  if (!found) throw new NotFoundError(`No ticket ${ticketKey(id)}`);
  return found;
}

/** A bare word is a name even when a directory of that name happens to sit in the cwd. */
const isPathLike = (value: string): boolean =>
  isAbsolute(value) || value.startsWith('.') || /[\\/]/.test(value);

/**
 * `--repo`: a path (absolute, or with a separator or a leading dot) selects that repository
 * (and clones of its remote); anything else is an
 * identity (`github.com/o/r`) or its last segment (`r`), which must name one repository.
 */
export function repoFilter<T extends { repo: string; repoPath: string }>(
  all: readonly T[],
  value: string,
): (t: T) => boolean {
  if (isPathLike(value) && existsSync(value) && findProjectRoot(value) !== undefined) {
    return inRepositoryAt(value);
  }
  const name = value.toLowerCase();
  const matches = new Set(
    all.map((t) => t.repo).filter((r) => r === name || r.endsWith(`/${name}`)),
  );
  if (matches.size > 1) {
    throw new ValidationError(
      `--repo ${value} matches several repositories: ${[...matches].join(', ')}. Name one in full.`,
    );
  }
  return (t) => matches.has(t.repo);
}

/** A repository's pause state after `orch repo pause|resume` or the Repos tab's button. */
export interface RepoPause {
  /** The identity the pause is keyed by: what a ticket carries in `repo`. */
  repo: string;
  paused: boolean;
}

/** One line saying what `r` means, for the CLI and the dashboard; the CLI adds its resume command. */
export function pauseMessage(r: RepoPause): string {
  return r.paused
    ? `${r.repo} is paused: no open ticket of it is started. Jobs already in progress, and a controller's current ticket, continue to their outcome.`
    : `${r.repo} is not paused: its open tickets can be started again.`;
}

/**
 * Pause or resume the repository with exactly the identity `identity`, which must be known: the
 * `repo` of a ticket or a job, an entry of the user's `mergeRepos` (the caller reads it), or a
 * paused one. Idempotent. Stops, cancels, and signals nothing: only the block rule reads the flag
 * (decision 2026-12-09-pause-stops-only-new-work).
 */
export function setRepositoryPaused(
  store: Store,
  identity: string,
  paused: boolean,
  mergeRepos: readonly string[],
): RepoPause {
  const known = new Set([
    ...allTickets(store.db).map((t) => t.repo),
    ...listJobs(store.db).map((j) => j.repo),
    ...mergeRepos,
    ...pausedRepos(store.db),
  ]);
  if (!known.has(identity)) {
    throw new NotFoundError(
      `No repository ${identity} is known here; nothing was changed. Name one in full ` +
        `(${[...known].sort().join(', ') || 'none is known yet'}) or pass a path inside its checkout.`,
    );
  }
  setRepoPaused(store, identity, paused);
  return { repo: identity, paused };
}

/**
 * `orch repo pause|resume [<repo>]`: no `value` is the repository containing `cwd`; a path
 * (`repoFilter`'s test) inside a Git repository is that repository, whether or not a ticket or a
 * job exists for it; anything else is a known identity in full (`setRepositoryPaused`), and only
 * then is the user's `mergeRepos` read.
 */
export function pauseRepositoryAt(
  store: Store,
  value: string | undefined,
  paused: boolean,
  cwd: string,
  mergeRepos: () => readonly string[],
): RepoPause {
  const notInGit = (path: string) =>
    new NotFoundError(
      `${displayPath(path)} does not exist or is not inside a Git repository; nothing was changed. ` +
        'Pass a path inside a checkout or an identity in full.',
    );
  const pauseIdentity = (repo: string): RepoPause => {
    setRepoPaused(store, repo, paused);
    return { repo, paused };
  };
  if (value === undefined) {
    const here = repositoryAt(cwd);
    if (here === undefined) throw notInGit(cwd);
    return pauseIdentity(here.repo);
  }
  const at = isPathLike(value) ? repositoryAt(value) : undefined;
  if (at !== undefined) return pauseIdentity(at.repo);
  try {
    return setRepositoryPaused(store, value, paused, mergeRepos());
  } catch (err) {
    // An identity has separators too, so only an unknown one that is plainly a path says so.
    if (
      err instanceof NotFoundError &&
      isPathLike(value) &&
      (isAbsolute(value) || existsSync(value))
    ) {
      throw notInGit(value);
    }
    throw err;
  }
}

export interface TicketList {
  /** Matches before `limit`/`offset`. */
  total: number;
  tickets: TicketSummary[];
}

/**
 * Tickets across every repository unless `repo` narrows it. `all` is by id; `order` is the
 * proposed order of the open tickets; `ready` and `blocked` are that order split by whether
 * anything stands in the way. Reading never claims or starts anything.
 */
export function listTickets(store: Store, raw: Raw = {}, reads: TicketReads = {}): TicketList {
  const view = (text(raw, 'view') ?? 'all') as TicketListView;
  const check = (key: string, allowed: readonly string[]) => {
    const v = key === 'priority' ? text(raw, key)?.toUpperCase() : text(raw, key);
    if (v !== undefined && !allowed.includes(v)) {
      throw new ValidationError(`${key} must be one of ${allowed.join(', ')}`);
    }
    return v;
  };
  check('view', TICKET_VIEWS);
  const status = check('status', TICKET_STATUSES);
  const priority = check('priority', PRIORITIES);
  const type = check('type', TICKET_TYPES);
  const origin = check('origin', TICKET_ORIGINS);
  const area = text(raw, 'area');
  const repo = text(raw, 'repo');
  const limit = count(raw, 'limit', 1);
  const offset = count(raw, 'offset', 0) ?? 0;

  const tickets = allTickets(store.db);
  const inRepo = repo === undefined ? undefined : repoFilter(tickets, repo);
  const matches = (t: LinkedTicket): boolean =>
    (status === undefined || t.status === status) &&
    (priority === undefined || t.priority === priority) &&
    (type === undefined || t.type === type) &&
    (area === undefined || t.area === area) &&
    // A ticket older than the column has no origin and matches no value.
    (origin === undefined || t.origin === origin) &&
    (inRepo === undefined || inRepo(t));
  // Only the tickets this read returns spend its Git budget.
  const all = views(store, matches, tickets, reads.lookup);
  let rows = view === 'all' ? all : orderTickets(all);
  if (view === 'ready') rows = rows.filter((t) => t.ready);
  if (view === 'blocked') rows = rows.filter((t) => !t.ready);
  rows = rows.filter(matches);
  return {
    total: rows.length,
    tickets: rows.slice(offset, limit === undefined ? undefined : offset + limit).map((t) => {
      const summary: Partial<TicketView> = { ...t };
      delete summary.body;
      return summary as TicketSummary;
    }),
  };
}

export interface TicketJob {
  id: string;
  title: string;
  stage: Job['stage'];
  status: Job['status'];
  prUrl: string | null;
  prState: Job['prState'];
  supersededBy: string | null;
  createdAt: string;
}

export function jobsOfTicket(store: Store, id: unknown): TicketJob[] {
  return ticketJobs(store.db, parseTicketId(id)).map((j) => ({
    id: j.id,
    title: j.title,
    stage: j.stage,
    status: j.status,
    prUrl: j.prUrl,
    prState: j.prState,
    supersededBy: j.supersededBy,
    createdAt: j.createdAt,
  }));
}

/**
 * How a closed ticket ended, from rows already recorded; the ticket page words it. `at` is the
 * merge time for `merged`, else the latest closing event's time (null when none is recorded).
 */
export type TicketOutcome =
  | {
      kind: 'merged';
      at: string | null;
      /** The job the receipt names: the ticket's newest completed job. */
      jobId: string;
      prUrl: string | null;
      mergeCommit: string | null;
      /** Distinct review rounds, the count `receiptSummary` prints. */
      reviewRounds: number;
    }
  | { kind: 'closed'; at: string | null }
  | { kind: 'dropped'; at: string | null; note: string | null }
  | { kind: 'duplicate'; at: string | null; of: number | null };

const CLOSING_EVENTS = ['ticket.completed', 'ticket.dropped', 'ticket.duplicate-marked'];

/** Null for an open or in-progress ticket. A recorded merge wins over who closed a done ticket. */
function outcomeOf(
  store: Store,
  ticket: Pick<TicketView, 'id' | 'status' | 'duplicateOf'>,
  done: Job | undefined,
  receipt: Receipt | null,
): TicketOutcome | null {
  if (ticket.status === 'open' || ticket.status === 'in-progress') return null;
  const closing = listTicketEvents(store.db, ticket.id).findLast((e) =>
    CLOSING_EVENTS.includes(e.type),
  );
  const at = closing?.createdAt ?? null;
  if (ticket.status === 'dropped') {
    const note = closing?.payload['note'];
    return { kind: 'dropped', at, note: typeof note === 'string' && note.trim() ? note : null };
  }
  if (ticket.status === 'duplicate') return { kind: 'duplicate', at, of: ticket.duplicateOf };
  if (!done || !receipt?.merge) return { kind: 'closed', at };
  return {
    kind: 'merged',
    at: jobMergedAt(store.db, done) ?? at,
    jobId: done.id,
    prUrl: done.prUrl,
    mergeCommit: receipt.merge.mergeCommit,
    reviewRounds: new Set(receipt.reviews.map((r) => r.round)).size,
  };
}

export interface TicketDetail {
  ticket: TicketView;
  /** How the ticket ended; null while it is open or in progress. */
  outcome: TicketOutcome | null;
  /** Tickets that depend on this one. */
  dependents: number[];
  jobs: TicketJob[];
  /** Attached files, and the private directory they live in. */
  assets: string[];
  assetDir: string;
  /**
   * Merge receipt of the ticket's newest completed job, with its one-line summary
   * (`receiptSummary`); null until a job completes.
   */
  receipt: { jobId: string; markdown: string; summary: string } | null;
  /** What is left when the ticket's PR merged with boxes unticked; null otherwise. */
  finish: TicketFinish | null;
  /** `finishOptions` for `finish`, in order; empty when there is nothing to finish. */
  finishOptions: FinishOption[];
  /**
   * The acceptance items of the ticket's shown job (its unfinished job, else its newest one);
   * null when that job has none.
   */
  acceptance: AcceptanceView | null;
  /** The jobs this ticket corrects (`orch ticket cause add`). */
  corrects: TicketCause[];
  /** Causes other tickets recorded against this ticket's jobs. */
  correctedBy: TicketCause[];
  /**
   * For an agent's ticket with an origin job and role: the path of that job's registered artifact
   * the role writes, which raised it (`originArtifact`); null otherwise.
   */
  originArtifact: string | null;
}

/** The artifact each role kind writes, its `round-N/` aside; a reviewer's is `review-<role>.md`. */
const KIND_ARTIFACTS: Partial<Record<RoleKind, string>> = {
  simplify: 'simplify-review.md',
  approve: 'decision.md',
  build: 'build.md',
  'fast-build': 'build.md',
  spec: 'spec.md',
};

/**
 * The artifact of an agent ticket's origin job that its role writes: the earliest such row
 * registered at or after the ticket was created (a review lists what it filed), else the latest.
 * Null without an origin job or role, or without a matching registered artifact.
 */
function originArtifact(
  store: Store,
  t: Pick<TicketView, 'origin' | 'originJob' | 'originRole' | 'createdAt'>,
): string | null {
  if (t.origin !== 'agent' || t.originJob === null || t.originRole === null) return null;
  const role = ROLES.find((r) => r.name === t.originRole);
  const file =
    role?.kind === 'review' ? `review-${role.name}.md` : role && KIND_ARTIFACTS[role.kind];
  if (file === undefined) return null;
  const rows = listArtifacts(store.db, t.originJob)
    .filter((a) => a.path.replace(/^round-\d+\//, '') === file)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return (rows.find((a) => a.createdAt >= t.createdAt) ?? rows.at(-1))?.path ?? null;
}

/** A merged ticket that needs a person: its PR is in, boxes are not ticked, and no job is working on it. */
export interface TicketFinish {
  /** The ticket's newest job, whose PR merged. */
  jobId: string;
  prUrl: string | null;
  /** The unticked boxes, numbered 1..n in this order for `split`. */
  remaining: string[];
  /** The `## Known gaps` section of that job's registered build.md; null when there is none. */
  knownGaps: string | null;
  /**
   * Per `remaining` box: the step a person takes after the merge, when that job's registered
   * decision.md or build.md marks the box `post-merge step: <step>` (`postMergeItems`); else null.
   */
  steps: (string | null)[];
}

/**
 * Non-null only for an in-progress ticket whose newest job is finished with a merged PR while
 * unticked boxes remain. A view: the actions it leads to are checked again when they run.
 */
export function ticketFinish(store: Store, id: number): TicketFinish | null {
  const ticket = getTicket(store.db, id);
  const job = ticketJobs(store.db, id).at(-1);
  const remaining = uncheckedItems(ticket.body);
  if (ticket.status !== 'in-progress' || remaining.length === 0) return null;
  if (job?.prState !== 'merged' || !TERMINAL_STATUSES.includes(job.status)) return null;
  // A missing or unreadable artifact marks nothing and has no known gaps; never an error.
  const registered = (path: string): string => {
    try {
      if (!findArtifact(store.db, job.id, path)) return '';
      return readFileSync(join(jobArtifactDir(job.id, store.paths), path), 'utf8');
    } catch {
      return '';
    }
  };
  const build = registered('build.md');
  // A fast job has no approver and its builder does not mark: its boxes keep the generic options.
  const marked =
    job.mode === 'fast'
      ? []
      : [...postMergeItems(registered('decision.md')), ...postMergeItems(build, 'Known gaps')];
  return {
    jobId: job.id,
    prUrl: job.prUrl,
    remaining,
    knownGaps: markdownSection(build, 'Known gaps'),
    steps: remaining.map((item) => marked.find((m) => m.item === item)?.step ?? null),
  };
}

/** `ticketFinish` of the job's ticket when `job` is the merged job it names; else null. */
export function jobFinish(store: Store, job: Pick<Job, 'id' | 'ticketId'>): TicketFinish | null {
  const finish = job.ticketId === null ? null : ticketFinish(store, job.ticketId);
  return finish?.jobId === job.id ? finish : null;
}

/** One way to finish such a ticket, or one thing a person does first (`finish` null). */
export interface FinishOption {
  /**
   * The `?finish=` value of the confirm it opens; null for a step, which has no button. The
   * first three finish a merged ticket; the rest resolve an open question (`QUESTION_OPTIONS`).
   */
  finish: 'split' | 'close' | 'rework' | QuestionOptionKind | null;
  label: string;
  /** The same thing as a command; null for a step. */
  command: string | null;
  /** A step: the text of the box it is for. */
  item: string | null;
  recommended: boolean;
  /** Question options only; see `QuestionOption` in core/question.ts. */
  ticks?: string[];
  leaves?: string[];
  /** What taking it leads to, in one line: on every option with a button, never on a step. */
  outcome?: string;
  /** Split only: what its "hold the follow-up for a person" variant leads to. */
  holdOutcome?: string;
}

/** What each way to finish a merged ticket leads to; `hold` is the split held for a person. */
const FINISH_OUTCOMES = {
  split: 'The unticked boxes move to a new open follow-up ticket, and this one closes.',
  hold: 'The unticked boxes move to a follow-up held as a question for a person, and this one closes.',
  close: 'Every box is ticked and the ticket closes as done.',
  rework: 'The ticket reopens and the controller works it again.',
} as const;

/**
 * The ordered ways to finish ticket `id`, the one list every surface shows. When every remaining
 * box is marked as a step after the merge, the question is one: each step, then "Done" (tick and
 * close, recommended), then split and rework. With any unmarked box, or no `finish`, the generic
 * three. Boxes are numbered as `orch ticket split` numbers them.
 */
export function finishOptions(
  id: number,
  finish: Pick<TicketFinish, 'remaining' | 'steps'> | null = null,
): FinishOption[] {
  const key = ticketKey(id);
  const way = (
    kind: 'split' | 'close' | 'rework',
    label: string,
    recommended = false,
  ): FinishOption => ({
    finish: kind,
    label,
    command: `orch ticket ${{ split: 'split', close: 'done', rework: 'reopen' }[kind]} ${key}${kind === 'close' ? ' --tick-all' : ''}`,
    item: null,
    recommended,
    outcome: FINISH_OUTCOMES[kind],
  });
  const split: FinishOption = {
    ...way('split', 'Move to a follow-up and close'),
    holdOutcome: FINISH_OUTCOMES.hold,
  };
  const rework = way('rework', 'Rework');
  const steps = finish?.steps ?? [];
  if (finish === null || steps.length === 0 || !steps.every((s): s is string => s !== null)) {
    return [split, way('close', 'They are done, close'), rework];
  }
  const numbers = steps.map((_, i) => String(i + 1));
  const boxes = numbers.length === 1 ? `box ${numbers[0] ?? ''}` : `boxes ${numbers.join(', ')}`;
  return [
    ...steps.map((step, i) => ({
      finish: null,
      label: `Do: ${step}, then tick box ${String(i + 1)} and close`,
      command: null,
      item: finish.remaining[i] ?? '',
      recommended: false,
    })),
    way('close', `Done: tick ${boxes} and close`, true),
    split,
    rework,
  ];
}

/**
 * One line per option: a step with the box it is for; a way to finish with what it leads to, its
 * dashboard link, which only opens that option's confirm, and its command.
 */
export function finishLines(
  id: number,
  finish: Pick<TicketFinish, 'remaining' | 'steps'> | null = null,
): string[] {
  return finishOptions(id, finish).map((o) => optionLine(ticketKey(id), o));
}

function optionLine(key: string, o: FinishOption): string {
  return o.finish === null
    ? `${o.label} (box: "${o.item ?? ''}")`
    : `${o.label}${o.recommended ? ' (recommended)' : ''}: ${o.outcome ?? ''} http://127.0.0.1:${String(DEFAULT_PORT)}/#/tickets/${key}?finish=${o.finish} (or ${o.command ?? ''})`;
}

/** The event a question waits for and who records its evidence, as every text surface says it. */
export function eventLine(
  b: { waitsFor?: string | null; recordedBy?: string | null } | null,
): string {
  return `waits for ${b?.waitsFor ?? ''}; evidence recorded by: ${b?.recordedBy ?? 'nobody named'}`;
}

/** How a box status reads in a question's brief. */
const BOX_WORDS: Record<string, string> = {
  person: 'waiting on you',
  event: 'waiting for an event',
};

/**
 * An open question's brief as every text surface prints it (`orch ticket show`, `orch status`,
 * the status mail, the end-of-session mail), in the format of `briefLines`: what it asks, what
 * the person must do or the event it waits for, each box, then one line per option. Empty for
 * any other ticket.
 */
export function questionLines(
  t: Pick<TicketView, 'key' | 'title' | 'waits' | 'brief' | 'briefHint' | 'questionOptions'>,
): string[] {
  if (t.waits === null) return [];
  const b = t.brief;
  const event = b?.waitsFor ?? '';
  const who = b?.recordedBy ?? 'nobody named';
  const needs =
    b === null
      ? [`Brief: missing, so nothing says what you must decide. Write it: ${t.briefHint ?? ''}`]
      : t.waits === 'event'
        ? [
            `Needs: nothing yet: waits for ${event}`,
            `Evidence recorded by: ${who}`,
            ...(b.needs ? [`Then: ${b.needs}`] : []),
          ]
        : [
            `Needs: ${b.needs ?? 'see the boxes waiting on you'}`,
            ...(b.waitsFor ? [`Waits for: ${event}; evidence recorded by: ${who}`] : []),
          ];
  const why = b?.why ? [`Why you're asked: ${b.why}`] : [];
  const boxes = b?.boxes ?? [];
  return [
    `Asked: ticket ${t.key} ${b?.asks ?? t.title}`,
    ...needs,
    ...why,
    ...(boxes.length === 0 ? [] : ['Boxes:']),
    ...boxes.map(
      (x) =>
        `  [${BOX_WORDS[x.status] ?? x.status}] ${x.item}${x.evidence === null ? '' : `: ${x.evidence}`}`,
    ),
    'Options:',
    ...t.questionOptions.map((o) => `  ${optionLine(t.key, o)}`),
  ];
}

/**
 * Every open question, as its ticket row (brief and options included), read from the ticket
 * store: of every repository, or only those `repoFilter` matches for `repo` (a
 * repository-scoped session's).
 */
export function openQuestions(
  store: Store,
  repo?: string | null,
  reads: TicketReads = {},
): TicketSummary[] {
  const scope = repo == null ? {} : { repo };
  return listTickets(store, { status: 'open', type: 'question', ...scope }, reads).tickets.filter(
    (t) => t.waits !== null,
  );
}

/**
 * The two question sections of `orch status` and the end-of-session report: those waiting on
 * the person with their brief and options, then those waiting on an event with the event and
 * who records it. Each only when it has one.
 */
export function questionSections(questions: readonly TicketSummary[]): string[] {
  const person = questions.filter((q) => q.waits === 'person');
  const event = questions.filter((q) => q.waits === 'event');
  const name = (q: TicketSummary) => `${q.key} ${q.title} (${q.repo})`;
  return [
    ...(person.length === 0 ? [] : ['', `Questions waiting on you (${String(person.length)})`]),
    ...person.flatMap((q) => [name(q), ...questionLines(q).map((l) => `     ${l}`)]),
    ...(event.length === 0 ? [] : ['', `Questions waiting on an event (${String(event.length)})`]),
    ...event.map((q) => `${name(q)}: ${eventLine(q.brief)}`),
  ];
}

export function showTicket(store: Store, id: unknown, reads: TicketReads = {}): TicketDetail {
  const n = parseTicketId(id);
  const assetDir = ticketAssetDir(n, store.paths);
  const done = ticketJobs(store.db, n).findLast((j) => j.stage === 'completed');
  const finish = ticketFinish(store, n);
  const all = ticketJobs(store.db, n);
  const shown = all.find((j) => !TERMINAL_STATUSES.includes(j.status)) ?? all.at(-1);
  const receipt = done ? (reads.receipt ?? buildReceipt)(store, done) : null;
  const ticket = viewOf(store, n, reads.lookup);
  return {
    ticket,
    outcome: outcomeOf(store, ticket, done, receipt),
    acceptance: shown === undefined ? null : acceptanceView(store, shown),
    finish,
    finishOptions: finish === null ? [] : finishOptions(n, finish),
    dependents: dependentsOf(store.db, n),
    jobs: jobsOfTicket(store, n),
    assets: existsSync(assetDir) ? readdirSync(assetDir).sort() : [],
    assetDir,
    receipt: receipt && {
      jobId: receipt.jobId,
      markdown: receiptMarkdown(receipt),
      summary: receiptSummary(receipt),
    },
    corrects: listCauses(store.db, { corrects: n }),
    correctedBy: listCauses(store.db, { correctedBy: n }),
    originArtifact: originArtifact(store, ticket),
  };
}

export interface CauseList {
  corrects: TicketCause[];
  correctedBy: TicketCause[];
  /**
   * Jobs the ticket's title or body names (`namesJob`) that merged before it was created and have
   * no cause row for it yet. Proposals only: nothing records them.
   */
  proposed: { job: string; ticket: number | null; prUrl: string | null; mergedAt: string }[];
}

export function causeList(store: Store, id: unknown): CauseList {
  const n = parseTicketId(id);
  const ticket = getTicket(store.db, n);
  const corrects = listCauses(store.db, { corrects: n });
  const recorded = new Set(corrects.map((c) => c.jobId));
  const proposed = mergedJobs(store.db)
    .filter(
      ({ job, mergedAt }) =>
        !recorded.has(job.id) && namesJob(ticket, job) && mergedBefore(mergedAt, ticket.createdAt),
    )
    .map(({ job, mergedAt }) => ({
      job: job.id,
      ticket: job.ticketId,
      prUrl: job.prUrl,
      mergedAt,
    }));
  return { corrects, correctedBy: listCauses(store.db, { correctedBy: n }), proposed };
}

/** `job-…` names a job; a ticket id names that ticket's newest job merged before the corrective ticket. */
function causeJob(raw: Raw): { id: string } | { ticket: number } {
  const v = text(raw, 'job')?.trim();
  if (!v) throw new ValidationError('A cause needs job: a job id or a ticket id.');
  return /^#?\d+$/.test(v) ? { ticket: parseTicketId(v, 'job or ticket') } : { id: v };
}

export function ticketHistory(store: Store, id: unknown, raw: Raw = {}): TicketEvent[] {
  return listTicketEvents(store.db, parseTicketId(id), count(raw, 'limit', 1));
}

/** One `orch verify` run of the job, as the Local verification card lists it. */
export interface FlowRun {
  id: number;
  head: string;
  /** The job's worktree the run checked (`displayPath`); null once the job has none. */
  worktree: string | null;
  /** The run's status at the drawn moment: `running` until its completion event. */
  status: string;
  at: string;
}

/** One `ci.observed` that listed the PR head's checks, as the GitHub CI card lists it. */
export interface FlowCiRead {
  eventId: number;
  at: string;
  head: string | null;
  checks: { name: string; status: string; conclusion: string }[];
}

/**
 * What orch did on the source repository, per card, apart from the agents' passes: read from
 * rows and events already recorded, up to the drawn moment, newest first.
 */
export interface FlowRepository {
  verify: { runs: FlowRun[] };
  ci: { reads: FlowCiRead[]; prUrl: string | null };
  pr: {
    branch: string | null;
    pushes: { eventId: number; at: string; head: string | null }[];
    prUrl: string | null;
  };
  merge: { at: string; head: string | null; mergeCommit: string | null } | null;
}

/** The factory map of one job: its graph at event `at` (default now). */
export interface TicketFlow {
  /** The job drawn; null when the ticket has none. */
  jobId: string | null;
  /** The ticket's jobs, newest first: the job switcher's order (Job 1 is the newest). */
  jobs: string[];
  /** The scrubber's stops, oldest first. */
  steps: FlowStep[];
  /** The event the graph is drawn at; null for now. */
  at: number | null;
  /** Whose verdict gates delivery, which fixes the map's shape (`flowAuthority`). */
  authority: Authority;
  graph: FlowGraph;
  /** What the current card waits on (`flowWaiting`); null when nothing does, at `at`, or once finished. */
  waiting: string | null;
  repository: FlowRepository;
}

/**
 * The job's authority, decided once per request from all its events (never a prefix, so a scrub
 * never swaps the shape): what its events show, else the policy a person authorized, else the
 * policy at its base, else `local`.
 */
function flowAuthority(job: Job, events: readonly FlowEvent[]): Authority {
  const recorded = recordedAuthority(events);
  if (recorded) return recorded;
  if (job.policy) return authorityOf(job.policy);
  try {
    return authorityOf(policyAt(job.repoPath, job.baseBranch));
  } catch {
    // The map is display only: a base it cannot read draws the local shape.
    return 'local';
  }
}

function flowAt(raw: Raw): number | null {
  const v = raw['at'];
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string' || !/^[1-9]\d{0,14}$/.test(v)) {
    throw new UsageError('at must be an event id (a positive integer)');
  }
  return Number(v);
}

const REPOSITORY_EVENTS = [
  'verification.started',
  'verification.completed',
  'ci.observed',
  'branch.pushed',
  'pr.recorded',
  'pr.merged',
] as const;
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

/**
 * The checks a `ci.observed` listed (`[]` for an empty list), or null when it carries no checks
 * list (a `pr status` read).
 */
function checksOf(e: Event): FlowCiRead['checks'] | null {
  const checks = e.payload['checks'];
  if (!Array.isArray(checks)) return null;
  return checks.map((c: Record<string, unknown>) => ({
    name: str(c['name']) ?? '?',
    status: str(c['status']) ?? '',
    conclusion: str(c['conclusion']) ?? '',
  }));
}

/** `FlowRepository` from the job's rows and its events up to the drawn moment (newest first). */
function flowRepository(
  job: Job,
  runRows: readonly VerificationRun[],
  events: readonly Event[],
  at: number | null,
): FlowRepository {
  const started = new Map<number, number>();
  const completed = new Map<number, number>();
  for (const e of events) {
    const run = e.payload['runId'];
    if (typeof run !== 'number') continue;
    if (e.type === 'verification.started') started.set(run, e.id);
    if (e.type === 'verification.completed') completed.set(run, e.id);
  }
  const worktree = job.worktreePath === null ? null : displayPath(job.worktreePath);
  const runs = runRows.flatMap((r): FlowRun[] =>
    at !== null && !started.has(r.id)
      ? []
      : [
          {
            id: r.id,
            head: r.head,
            worktree,
            status: at === null || completed.has(r.id) ? r.status : 'running',
            at: r.startedAt,
          },
        ],
  );
  const of = (type: string) => events.filter((e) => e.type === type);
  const reads = of('ci.observed').flatMap((e): FlowCiRead[] => {
    const checks = checksOf(e);
    return checks === null
      ? []
      : [{ eventId: e.id, at: e.createdAt, head: str(e.payload['head']), checks }];
  });
  const pushes = of('branch.pushed').map((e) => ({
    eventId: e.id,
    at: e.createdAt,
    head: str(e.payload['head']),
  }));
  const recorded = of('pr.recorded')[0];
  const prUrl = recorded ? str(recorded.payload['url']) : at === null ? job.prUrl : null;
  const merged = of('pr.merged').find((e) => e.payload['ok'] === true);
  return {
    verify: { runs },
    ci: { reads, prUrl },
    pr: { branch: pushes.length > 0 || prUrl !== null ? job.branch : null, pushes, prUrl },
    merge: merged
      ? {
          at: merged.createdAt,
          head: str(merged.payload['head']),
          mergeCommit: str(merged.payload['mergeCommit']),
        }
      : null,
  };
}

/** The controller's limit, outage, or checkout wait for this job, from its live slot. */
function controllerWait(store: Store, jobId: string): { reason: string; until: string } | null {
  for (const slot of runnerSlots(store.paths)) {
    const s = slot.session;
    if (slot.pid === null || !s?.wait || s.finished !== null) continue;
    if (s.inFlight.some((e) => e.jobId === jobId)) return s.wait;
  }
  return null;
}

/**
 * What the current card waits on, first match wins: acceptance items a person can decide now,
 * the controller's wait for this job, the tickets it is queued behind, its blocker, and in CI the
 * newest read of the checks at the CI head. Composed from what the server already computes.
 */
function flowWaiting(
  store: Store,
  job: Job,
  runs: readonly VerificationRun[],
  events: readonly Event[],
): string | null {
  // A missing item is the job's to produce, not the person's to decide.
  const decide = unaccepted(acceptanceEntries(store.db, job)).filter((e) => e.state !== 'missing');
  if (decide.length > 0) return `Waiting on you: ${awaitingText(decide)}`;
  const wait = controllerWait(store, job.id);
  if (wait !== null) return `Waiting for ${wait.reason} until ${wait.until}`;
  const on = ticketsWaitedOn(store.db, job);
  if (on.length > 0) return `Queued behind ${on.map(ticketKey).join(', ')}`;
  const latest = latestEventsByJob(store.db, [job.id], BLOCKER_EVENTS).get(job.id);
  const blocker = blockerOf(job, liveness(job), {
    events: latest ?? new Map<string, Event>(),
    artifacts: listArtifacts(store.db, job.id),
    latestRun: runs[0] ?? null,
  });
  if (blocker !== null) return blocker.summary;
  if (job.stage !== 'ci' || job.ciHead === null) return null;
  const read = events.find((e) => e.type === 'ci.observed' && e.payload['head'] === job.ciHead);
  const checks = read ? checksOf(read) : null;
  if (checks === null || checks.length === 0) return null;
  const done = checks.filter((c) => c.status === 'completed').length;
  return `CI: ${String(done)} of ${String(checks.length)} checks`;
}

/** The map of `job` at event `at` (null: now), with the ticket's jobs for the switcher. */
function jobFlowOf(store: Store, job: Job, jobs: string[], at: number | null): TicketFlow {
  // ponytail: every event of the job per poll; read only new ones if large jobs prove slow.
  const read = (eventsByJob(store.db, [job.id], FLOW_EVENT_TYPES).get(job.id) ?? []).filter(
    readsEvent,
  );
  const shown = at === null ? read : read.filter((e) => e.id <= at);
  const authority = flowAuthority(job, read);
  const graph = flowGraph(job.mode, authority, shown, listArtifacts(store.db, job.id));
  // Newest first.
  const activity = eventsOfTypes(store.db, job.id, REPOSITORY_EVENTS).filter(
    (e) => at === null || e.id <= at,
  );
  const runs = listRuns(store.db, job.id);
  const repository = flowRepository(job, runs, activity, at);
  return {
    jobId: job.id,
    jobs,
    steps: read.map((e) => ({ id: e.id, at: e.createdAt, label: stepLabel(e) })),
    at,
    authority,
    graph,
    waiting: at === null && graph.current !== null ? flowWaiting(store, job, runs, activity) : null,
    repository,
  };
}

const NO_REPOSITORY: FlowRepository = {
  verify: { runs: [] },
  ci: { reads: [], prUrl: null },
  pr: { branch: null, pushes: [], prUrl: null },
  merge: null,
};

const newestFirst = (jobs: readonly Job[]) => jobs.map((j) => j.id).reverse();

/** The ticket page's map: its newest job's, or `job` (one of the ticket's jobs), at `at`. */
export function ticketFlow(store: Store, id: unknown, raw: Raw = {}): TicketFlow {
  const at = flowAt(raw);
  const all = ticketJobs(store.db, parseTicketId(id));
  const want = text(raw, 'job');
  const job = want === undefined ? all.at(-1) : all.find((j) => j.id === want);
  if (want !== undefined && !job) {
    throw new UsageError(`job must be one of the ticket's jobs; ${want} is not`);
  }
  if (!job) {
    const graph = flowGraph('full', 'local', [], []);
    return {
      jobId: null,
      jobs: [],
      steps: [],
      at: null,
      authority: 'local',
      graph,
      waiting: null,
      repository: NO_REPOSITORY,
    };
  }
  return jobFlowOf(store, job, newestFirst(all), at);
}

/** The job page's map: the same model as its ticket's map drawn at this job. */
export function jobFlow(store: Store, id: string, raw: Raw = {}): TicketFlow {
  const at = flowAt(raw);
  const job = getJob(store.db, id);
  const jobs = job.ticketId === null ? [job.id] : newestFirst(ticketJobs(store.db, job.ticketId));
  return jobFlowOf(store, job, jobs, at);
}

export function ticketAreas(store: Store): Area[] {
  return listAreas(store.db);
}

export function addTicketArea(store: Store, raw: Raw): Area[] {
  return addArea(store, {
    name: text(raw, 'name') ?? '',
    description: text(raw, 'description') ?? '',
  });
}

/**
 * `fromJob` makes the ticket an agent's: the job must exist (not found otherwise), and its
 * ticket and its worktree's HEAD are recorded with it (no commit when the worktree is gone).
 * Without one a person filed it. Evidence, never authorization.
 */
function originOf(store: Store, raw: Raw): Origin {
  const fromJob = text(raw, 'fromJob')?.trim();
  const role = text(raw, 'role');
  if (role !== undefined && !ROLES.some((r) => r.name === role)) {
    throw new ValidationError(`role must be one of ${ROLES.map((r) => r.name).join(', ')}`);
  }
  if (!fromJob) {
    if (role !== undefined) throw new ValidationError('role needs the job it works on: fromJob');
    return {
      origin: 'person',
      originJob: null,
      originTicket: null,
      originCommit: null,
      originRole: null,
    };
  }
  const job = getJob(store.db, fromJob);
  return {
    origin: 'agent',
    originJob: job.id,
    originTicket: job.ticketId,
    originCommit: job.worktreePath ? (tryGit(job.worktreePath, 'rev-parse', 'HEAD') ?? null) : null,
    originRole: role ?? null,
  };
}

/** An open or in-progress ticket of the same repository that shares a duplicate key. */
interface LikelyDuplicate {
  id: number;
  key: string;
  title: string;
  /** The shared key (`findDuplicates`). */
  matched: string;
}

export interface AddedTicket extends TicketView {
  /** For a person's filing: the tickets it likely duplicates. Always empty for an agent's. */
  likelyDuplicates: LikelyDuplicate[];
  /** For an agent's filing: what the filing rule held or capped and why; null when nothing. */
  filing: string | null;
}

/** The type, priority, and reason the agent-filing rule (`agentFiling`) gives an agent's filing. */
function applyFilingRule(
  store: Store,
  origin: Origin,
  f: { type?: string | undefined; priority?: string | undefined },
): { type: TicketType; priority: Priority; reason: string | null; hold: string | null } {
  validateFields({ type: f.type, priority: f.priority }, []);
  const from = origin.originTicket === null ? null : getTicket(store.db, origin.originTicket);
  return agentFiling({
    type: (f.type ?? 'feature') as TicketType,
    priority: (f.priority ?? 'P3') as Priority,
    originPriority: from?.priority ?? null,
    filed: origin.originJob === null ? 0 : ticketsFiledBy(store.db, origin.originJob).length,
    depth: filingDepth(origin.originTicket, (id) => getTicket(store.db, id)),
  });
}

/**
 * File a ticket for the repository at `raw.repo`, else the one containing `cwd`. `raw.fromJob`
 * (and `raw.role`) record an agent's origin; a caller that cannot vouch for them leaves them out.
 * An agent's filing that shares a duplicate key with an open or in-progress ticket of the same
 * repository is refused unless `raw.notDuplicateOf` names that ticket (which also links it as
 * related); a person's is filed and the matches come back as `likelyDuplicates`.
 */
export function addTicket(store: Store, raw: Raw, cwd?: string): AddedTicket {
  return fileTicket(store, raw, cwd);
}

/** `addTicket`, and for `adoptTicket` alone the pushed `seed` the ticket records. */
function fileTicket(
  store: Store,
  raw: Raw,
  cwd?: string,
  seed?: { branch: string; sha: string },
): AddedTicket {
  const title = text(raw, 'title');
  if (!title?.trim()) throw new ValidationError('A ticket needs a title.');
  const path = text(raw, 'repo') ?? cwd;
  if (path === undefined) {
    throw new ValidationError('A ticket belongs to a repository: pass repo, a path inside it.');
  }
  const f = fields(raw);
  const where = ticketRepository(path);
  const origin = originOf(store, raw);
  const waived = idList(raw, 'notDuplicateOf') ?? [];
  const live = allTickets(store.db).filter(
    (t) => t.repo === where.repo && (t.status === 'open' || t.status === 'in-progress'),
  );
  const likely = findDuplicates({ title, body: f.body ?? null }, live)
    .filter((m) => !waived.includes(m.id))
    .map((m) => ({
      id: m.id,
      key: ticketKey(m.id),
      title: live.find((t) => t.id === m.id)?.title ?? '',
      matched: m.key,
    }));
  if (origin.origin === 'agent' && likely.length > 0) {
    throw new ValidationError(
      [
        'Not filed: an open or in-progress ticket of this repository already covers it.',
        ...likely.map((d) => `  ${d.key} "${d.title}" (matched ${d.matched})`),
        `Add what you found to it with orch ticket note ${likely[0]?.key ?? ''} "<text>". If you read it and`,
        `this is different, file again with --not-duplicate-of ${likely.map((d) => d.key).join(',')}.`,
      ].join('\n'),
    );
  }
  // Not a duplicate, an agent's filing says what was seen, with an example (ticket 0510).
  const what = origin.origin === 'agent' ? agentWhat(f.body) : null;
  const related = [...new Set([...(idList(raw, 'related') ?? []), ...waived])];
  const rule = origin.origin === 'agent' ? applyFilingRule(store, origin, f) : null;
  // A filing the rule holds asks its `## What`; retype it to what was asked for, or drop it.
  const asked = (f.type ?? 'feature') as TicketType;
  const held: BriefInput | undefined =
    rule?.type === 'question' && asked !== 'question'
      ? {
          asks: what ?? title.trim(),
          needs: `Build this as a ${asked}, or drop it?`,
          why: rule.hold,
          waitsFor: null,
          recordedBy: null,
          recommend: 'retype',
          type: asked,
          of: null,
        }
      : undefined;
  const created = createTicket(store, {
    ...f,
    brief: held ?? briefOf(raw, false),
    ...(rule ? { type: rule.type, priority: rule.priority, filing: rule.reason } : {}),
    title,
    ...where,
    dependsOn: idList(raw, 'dependsOn'),
    related: related.length > 0 ? related : undefined,
    actor: text(raw, 'actor'),
    origin,
    seed,
  });
  return { ...viewOf(store, created.id), likelyDuplicates: likely, filing: rule?.reason ?? null };
}

/** What `orch ticket adopt` without `--yes` would do; nothing was changed. */
export interface AdoptPreview {
  dryRun: true;
  /** The branch the checkout is on and returns to. */
  branch: string;
  seedBranch: string;
  /** `git status --porcelain` lines the seed commit would hold (untracked included, ignored not). */
  files: string[];
  /** Commits already ahead of the base that the seed carries as they are. */
  commitsAhead: number;
  next: string;
}

/** `orch/seed/<YYYYMMDD-HHMMSS>-<slug>` (UTC), the slug from the title. */
function seedBranchName(title: string, at: Date): string {
  const stamp = at.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return `orch/seed/${stamp}${slug ? `-${slug}` : ''}`;
}

/**
 * `orch ticket adopt` (decision 2026-12-08-adopt-seeds-a-ticket): hand the changes in the checkout
 * containing `cwd` to orch as a ticket that carries them. Without `raw.yes` it only reports what
 * it would commit. With it: a new seed branch, one commit of everything not ignored (none when
 * the tree is clean and only commits ahead of the base exist), a push to origin, the ticket, and
 * only then the switch back. A refusal changes nothing; a failure after the branch exists leaves
 * the person on it with their work and says how to undo, and files no ticket. A failed switch
 * back, the one step after the filing, leaves the ticket filed and says to run `git switch`.
 */
export function adoptTicket(
  store: Store,
  raw: Raw,
  cwd: string,
  at = new Date(),
): AdoptPreview | AddedTicket {
  const title = text(raw, 'title');
  if (!title?.trim()) throw new ValidationError('A ticket needs a title.');
  // Everything `fileTicket` would refuse is refused here, before Git is touched.
  ticketRepository(cwd);
  validateFields(
    fields(raw),
    listAreas(store.db).map((a) => a.name),
  );
  for (const key of ['dependsOn', 'related'] as const) {
    for (const id of idList(raw, key) ?? []) getTicket(store.db, id);
  }
  const root = findProjectRoot(cwd) ?? cwd;
  if (!remoteExists(root)) {
    throw new ValidationError(
      `${displayPath(root)} has no origin remote: a seed branch is pushed there. Nothing was changed.`,
    );
  }
  // A rebase detaches HEAD, so the operation is named first.
  const busy = operationInProgress(root);
  if (busy !== undefined) {
    throw new ValidationError(
      `A ${busy} is in progress in ${displayPath(root)}: finish or abort it first. Nothing was changed.`,
    );
  }
  const branch = currentBranch(root);
  if (branch === undefined) {
    throw new ValidationError(
      'HEAD is detached: switch to a branch first (git switch <branch>). Nothing was changed.',
    );
  }
  const files = statusLines(root);
  // The base a job for this repository gets (`jobRepository`): origin's default branch.
  const base = baseRef(root, jobRepository(root).base);
  const ahead = base === undefined ? 0 : commitsAhead(root, base);
  if (files.length === 0 && ahead === 0) {
    throw new ValidationError(
      `Nothing to seed: no uncommitted change and no commit ahead of ${base ?? 'the base branch'}. Nothing was changed.`,
    );
  }
  const seedBranch = seedBranchName(title, at);
  if (
    refExists(root, `refs/heads/${seedBranch}`) ||
    refExists(root, `refs/remotes/origin/${seedBranch}`)
  ) {
    throw new ValidationError(
      `Branch ${seedBranch} already exists; run the command again. Nothing was changed.`,
    );
  }
  if (!flag(raw, 'yes')) {
    return {
      dryRun: true,
      branch,
      seedBranch,
      files,
      commitsAhead: ahead,
      next:
        'Nothing was changed. Run the same command with --yes to ' +
        (files.length > 0
          ? 'commit these files to the seed branch, push it, and file the ticket.'
          : `push the ${String(ahead)} commit${ahead === 1 ? '' : 's'} ahead of ${base ?? 'the base branch'} as the seed branch and file the ticket.`),
    };
  }

  switchToNew(root, seedBranch);
  const committed = files.length > 0;
  /**
   * From here the person is on the seed branch; every failure says how to get back. `made`: what
   * exists by then. No command files a ticket for an existing seed, so a retry is the undo and
   * `orch ticket adopt` again; the undo steps are written here once.
   */
  const stuck = (
    what: string,
    made: { commit: boolean; pushed: boolean },
    check = '',
  ): ValidationError => {
    const undo = [
      ...(made.pushed ? [`git push origin --delete ${seedBranch}`] : []),
      ...(made.commit ? ['git reset --soft HEAD~1'] : []),
      `git switch ${branch}`,
      `git branch -d ${seedBranch}`,
    ].join(', then ');
    return new ValidationError(
      `${what} No ticket was filed. You are on ${seedBranch} with your changes` +
        `${made.commit ? '' : ' (no commit was made)'}; nothing was lost. ` +
        `Undo: ${undo}. ` +
        `To retry: fix the cause${check}, ` +
        'run that undo, then run orch ticket adopt again; it makes a new seed branch. ' +
        'To give up instead, run only the undo.',
    );
  };
  const why = (err: unknown): string => sentencePart((err as Error).message);
  let sha: string;
  try {
    sha = committed ? commitAll(root, `Seed: ${title.trim()}`) : git(root, 'rev-parse', 'HEAD');
  } catch (err) {
    throw stuck(`Could not commit on ${seedBranch}: ${why(err)}. Nothing was pushed.`, {
      commit: false,
      pushed: false,
    });
  }
  const pushError = pushSeedBranch(root, seedBranch);
  if (pushError !== null) {
    throw stuck(
      `Could not push ${seedBranch} to origin: ${pushError}.`,
      { commit: committed, pushed: false },
      ` (git push --dry-run origin ${seedBranch}, run here, shows whether the push would work now)`,
    );
  }
  let filed: AddedTicket;
  try {
    // A seeded ticket is this checkout's and a person's: never another repository's or a job's.
    filed = fileTicket(
      store,
      { ...raw, repo: undefined, fromJob: undefined, role: undefined },
      cwd,
      { branch: seedBranch, sha },
    );
  } catch (err) {
    throw stuck(`${seedBranch} was pushed, but the ticket could not be filed: ${why(err)}.`, {
      commit: committed,
      pushed: true,
    });
  }
  // The push succeeded, so the changes are on origin: now it is safe to leave the seed branch.
  try {
    switchTo(root, branch);
  } catch (err) {
    // The ticket exists, so there is nothing to undo: only the switch is left for the person.
    throw new ValidationError(
      `Seed branch ${seedBranch} was pushed and ticket ${filed.key} was filed, but switching ` +
        `back to ${branch} failed: ${why(err)}. The checkout is still on the seed branch. ` +
        `Fix the cause, then run git switch ${branch}.`,
    );
  }
  return filed;
}

/**
 * A brief from loose input, undefined when it names none of a brief's fields. `ownType`: `type`
 * is the brief's (the `brief` action); on `add` it is the ticket's, and the brief has none.
 */
function briefOf(raw: Raw, ownType: boolean): BriefInput | undefined {
  const keys = ['asks', 'needs', 'waitsFor', 'recordedBy', 'box', 'recommend'];
  if (!ownType && keys.every((k) => raw[k] === undefined || raw[k] === null)) return undefined;
  return briefInput(raw, ownType);
}

function briefInput(raw: Raw, ownType: boolean): BriefInput {
  const given: unknown = raw['box'] ?? [];
  if (!Array.isArray(given) || !given.every(isString)) {
    throw new ValidationError('box must be a list of "<n>:<status>=<evidence>" values');
  }
  const box: string[] = given;
  return {
    ...briefFields({
      asks: text(raw, 'asks'),
      needs: text(raw, 'needs'),
      waitsFor: text(raw, 'waitsFor'),
      recordedBy: text(raw, 'recordedBy'),
      recommend: text(raw, 'recommend'),
      type: ownType ? text(raw, 'type') : undefined,
      of: ownType && raw['of'] != null ? parseTicketId(raw['of'], 'of') : undefined,
    }),
    boxes: parseBoxes(box, QUESTION_BOX_STATUSES),
  };
}
const isString = (v: unknown): v is string => typeof v === 'string';

export const TICKET_ACTIONS = [
  'edit',
  'brief',
  'note',
  ...LIFECYCLE_ACTIONS,
  'split',
  'move',
  'dep-add',
  'dep-remove',
  'related-add',
  'related-remove',
  'cause-add',
  'cause-set',
] as const;
export type TicketAction = (typeof TICKET_ACTIONS)[number];

/**
 * One mutation of one ticket. `raw.action` picks it; `raw.revision` guards against a concurrent
 * change; the rest depends on the action: field values for `edit` (`repo` re-associates the
 * ticket with the checkout at that path; `rank` a number or `none`), `text` for `note`, exactly
 * one of `up`, `down`, `top`, `before: <id>` for `move`, `of` for `duplicate`, `target` for
 * the link actions, and an optional `note` on a lifecycle action (`tickAll: true` on `done` ticks
 * every unticked box as it closes). `split` moves `boxes` (numbers, every unticked box when
 * absent) to a follow-up ticket and closes this one; `hold`, `area`, `priority`, and `repo` (a
 * path) shape the follow-up, whose id comes back as `followUp`. `cause-add` records that this
 * ticket corrects `job` (a job id, or a ticket id for its newest job merged before this ticket),
 * with optional `status`, `basis`, and `category`; `cause-set` changes that cause's `status`.
 * `brief` writes an open question's brief: `asks`, then `needs` or `waitsFor` with `recordedBy`,
 * `box` values, `recommend`, `type`, and `of`. `note` on `edit` records why (the answer that
 * retypes a question); `tickMet: true` on `done` and `split` ticks the boxes the brief records met.
 */
export function ticketAction(
  store: Store,
  id: unknown,
  raw: Raw,
): TicketView & { followUp?: number } {
  const n = parseTicketId(id);
  const action = text(raw, 'action') as TicketAction | undefined;
  if (action === undefined || !TICKET_ACTIONS.includes(action)) {
    throw new ValidationError(`action must be one of ${TICKET_ACTIONS.join(', ')}`);
  }
  const w = write(raw);
  const target = () => parseTicketId(raw['target'], 'target ticket');
  switch (action) {
    case 'edit': {
      const repo = text(raw, 'repo');
      editTicket(
        store,
        n,
        {
          ...fields(raw),
          rank: rank(raw),
          note: text(raw, 'note'),
          ...(repo ? ticketRepository(repo) : {}),
        },
        w,
      );
      break;
    }
    case 'brief':
      setTicketBrief(store, n, briefInput(raw, true), w);
      break;
    case 'move':
      moveTicket(store, n, moveTo(raw), w);
      break;
    case 'note':
      addTicketNote(store, n, text(raw, 'text') ?? '', w);
      break;
    case 'dep-add':
    case 'dep-remove':
      setTicketLink(store, n, target(), 'depends_on', action === 'dep-add', w);
      break;
    case 'related-add':
    case 'related-remove':
      setTicketLink(store, n, target(), 'related', action === 'related-add', w);
      break;
    case 'cause-add':
      addTicketCause(store, n, {
        ...w,
        job: causeJob(raw),
        status: text(raw, 'status'),
        basis: text(raw, 'basis'),
        category: text(raw, 'category'),
      });
      break;
    case 'cause-set': {
      const job = text(raw, 'job');
      const status = text(raw, 'status');
      if (!job || status === undefined)
        throw new ValidationError('cause-set needs job and status.');
      setTicketCauseStatus(store, n, job, status, w);
      break;
    }
    case 'split': {
      const repo = text(raw, 'repo');
      const { followUp } = splitTicket(store, n, {
        ...w,
        boxes: boxList(raw),
        hold: flag(raw, 'hold'),
        area: text(raw, 'area'),
        priority: text(raw, 'priority')?.toUpperCase(),
        note: text(raw, 'note'),
        tickMet: flag(raw, 'tickMet'),
        ...(repo ? ticketRepository(repo) : {}),
      });
      return { ...viewOf(store, n), followUp: followUp.id };
    }
    default:
      ticketLifecycle(store, n, action satisfies LifecycleAction, {
        ...w,
        of: raw['of'] === undefined ? undefined : parseTicketId(raw['of'], 'duplicate-of ticket'),
        note: text(raw, 'note'),
        tickAll: flag(raw, 'tickAll'),
        tickMet: flag(raw, 'tickMet'),
      });
  }
  return viewOf(store, n);
}

/** Copy a file into the ticket's private asset directory and record it. Never moves the source. */
export function addTicketAsset(
  store: Store,
  id: unknown,
  file: string,
  raw: Raw = {},
): TicketDetail {
  const n = parseTicketId(id);
  getTicket(store.db, n);
  if (!existsSync(file) || !statSync(file).isFile()) {
    throw new ValidationError(`${displayPath(file)} is not a file.`);
  }
  const name = basename(file).replace(/[^\w.-]+/g, '-');
  const dir = ticketAssetDir(n, store.paths);
  if (existsSync(join(dir, name))) {
    throw new ValidationError(`Ticket ${ticketKey(n)} already has an asset named ${name}.`);
  }
  mkdirSync(dir, { recursive: true });
  copyFileSync(file, join(dir, name));
  recordTicketEvent(store, n, { type: 'ticket.asset-added', payload: { name } }, write(raw));
  return showTicket(store, n);
}

/** Whether `path` is inside the ticket's repository (its checkout, a worktree, a clone of its remote). */
export function ticketIsAt(ticket: Pick<Ticket, 'repo' | 'repoPath'>, path: string): boolean {
  return existsSync(path) && findProjectRoot(path) !== undefined && inRepositoryAt(path)(ticket);
}

export interface TicketJobRequest {
  ticket: LinkedTicket;
  /** Path to resolve the job's repository from. */
  path: string;
  title: string;
  description: string;
}

/**
 * What a job for `ticketId` is created from. `target` is where the caller wants the job (an
 * explicit --repo, or the session's cwd): it must be the ticket's repository. Without one the
 * checkout the user's `jobCheckouts` names for the ticket's repository is used, else the ticket's
 * recorded checkout; a refused setting creates nothing (decision
 * 2026-12-26-job-checkout-setting). The claim itself happens in `createJob`'s transaction.
 * That checkout gets `DISPATCH_REPO_CHECK_BUDGET_MS` and never the list's timeout memo; a
 * timeout is a `CheckoutTimeoutError`. `lookup` exists for tests.
 */
export function ticketJobRequest(
  store: Store,
  ticketId: unknown,
  target: string | undefined,
  lookup: typeof commonGitDirWithin = commonGitDirWithin,
): TicketJobRequest {
  const ticket = getLinkedTicket(store.db, parseTicketId(ticketId));
  const key = ticketKey(ticket.id);
  const jobCheckout =
    target === undefined ? loadConfig(store).jobCheckouts[ticket.repo] : undefined;
  let path = jobCheckout ?? ticket.repoPath;
  if (target !== undefined) {
    // The ticket decides the repository; a caller standing anywhere else is told where to go.
    if (!ticketIsAt(ticket, target)) {
      throw new ValidationError(
        `Ticket ${key} belongs to ${ticket.repo} (${displayPath(ticket.repoPath)}); ${displayPath(target)} is ` +
          `${findProjectRoot(target) === undefined ? 'not inside a Git repository' : 'another repository'}. ` +
          'Run from that repository or pass --repo <path> inside it. Nothing was created.',
      );
    }
    path = target;
  } else {
    const found = existsSync(path) ? lookup(path, DISPATCH_REPO_CHECK_BUDGET_MS) : undefined;
    if (typeof found === 'object') {
      throw new CheckoutTimeoutError(
        `Ticket ${key} cannot be started yet: its repository checkout ${displayPath(path)} did not answer Git ` +
          `within ${String(DISPATCH_REPO_CHECK_BUDGET_MS / 1000)} s. Nothing was created.`,
      );
    }
    const problem = checkoutProblem(
      path,
      jobCheckout === undefined ? undefined : ticket.repo,
      found,
    );
    if (problem !== null) {
      throw new ValidationError(
        `Ticket ${key} cannot be started: ${problem}. Nothing was created.`,
      );
    }
  }
  return {
    ticket,
    path,
    title: `Ticket ${key}: ${ticket.title}`,
    description: `Ticket ${key} (${ticket.title}).${ticket.body ? `\n\n${ticket.body}` : ''}`,
  };
}
