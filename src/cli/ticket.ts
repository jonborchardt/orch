/** `orch ticket ...` handlers: map flags to the shared ticket operations in ops/tickets.ts. */
import { readFileSync } from 'node:fs';

import { UsageError } from '../core/errors.ts';
import { displayPath } from '../core/paths.ts';
import { ANSWER_TYPES, QUESTION_OPTIONS } from '../core/question.ts';
import {
  CAUSE_CATEGORIES,
  CAUSE_STATUSES,
  EFFORTS,
  originLine,
  PRIORITIES,
  TICKET_ORIGINS,
  TICKET_STATUSES,
  TICKET_TYPES,
} from '../core/tickets.ts';
import {
  addTicket,
  addTicketArea,
  addTicketAsset,
  type AddedTicket,
  type AdoptPreview,
  adoptTicket,
  causeList,
  eventLine,
  jobsOfTicket,
  listTickets,
  showTicket,
  TICKET_VIEWS,
  ticketAction,
  ticketAreas,
  ticketHistory,
  ticketIsAt,
  type TicketList,
} from '../ops/tickets.ts';
import type { Store } from '../storage/client.ts';
import { need, oneOf } from './args.ts';
import { human } from './output.ts';

export interface TicketOptions {
  title?: string;
  repo?: string;
  type?: string;
  area?: string;
  priority?: string;
  effort?: string;
  classified?: string;
  'depends-on'?: string;
  related?: string;
  'not-duplicate-of'?: string;
  body?: string;
  'body-file'?: string;
  status?: string;
  limit?: string;
  offset?: string;
  revision?: string;
  of?: string;
  note?: string;
  description?: string;
  session?: string;
  by?: string;
  rank?: string;
  up?: boolean;
  down?: boolean;
  top?: boolean;
  before?: string;
  position?: string;
  boxes?: string;
  hold?: boolean;
  'tick-all'?: boolean;
  'tick-met'?: boolean;
  asks?: string;
  needs?: string;
  'waits-for'?: string;
  'recorded-by'?: string;
  box?: string[];
  recommend?: string;
  basis?: string;
  category?: string;
  'from-job'?: string;
  role?: string;
  origin?: string;
  yes?: boolean;
}

export const TICKET_HELP = `Usage: orch ticket <command> [options]

One global queue for every repository. A ticket belongs to a repository; ids, priorities, and
order are global. Ids are numbers (85, 0085, #85 all name the same ticket).

  add <title> [--repo <alias|path>] [--type ${TICKET_TYPES.join('|')}] [--area <a>]
      [--priority ${PRIORITIES.join('|')}] [--effort ${EFFORTS.join('|')}] [--classified auto|user]
      [--depends-on <ids>] [--related <ids>] [--body <md> | --body-file <file|->]
      [--from-job <job> [--role <name>]] [--not-duplicate-of <ids>]
                              File a ticket for the repository containing the cwd (or --repo).
                              --from-job (default $ORCH_JOB) records an agent's origin: the job,
                              its ticket, its worktree's HEAD, and the role; else a person's.
                              An agent's body needs a ## What: what was seen, with an example
                              ("for example, ..."), the change proposed, and why it is needed;
                              without one the filing is refused (exit 1). A held filing asks it.
                              An agent's ticket sharing a title, path:line, or file > test key
                              with an open or in-progress ticket of the repository is refused
                              (exit 1) unless --not-duplicate-of names that ticket, which links
                              it as related; a person's is filed with likelyDuplicates.
                              An agent's feature, sixth ticket per job, or third-deep filing is
                              held as a question; its priority is capped at its job's ticket's
                              and P2 (filing says why). A question takes its brief with it:
                              --asks <t> and the other flags of brief below (but --type and --of,
                              which here are the ticket's); they are refused for another type
  adopt <title> [--type <t>] [--area <a>] [--priority <p>] [--effort <d>] [--classified auto|user]
      [--depends-on <ids>] [--related <ids>] --body-file <file|-> [--yes]
                              Hand the changes in the cwd's checkout to orch as a ticket that
                              carries them. Without --yes it prints the files it would commit
                              and the seed branch name, and changes nothing. With --yes it
                              commits everything not ignored (tracked and untracked) onto a new
                              branch orch/seed/<YYYYMMDD-HHMMSS>-<slug>, pushes it to origin,
                              files the ticket with that seed, and switches back; a job for
                              the ticket starts its branch at the seed. Refused (exit 1,
                              nothing changed) outside a checkout with an origin, on a detached
                              HEAD, during a merge, rebase, or cherry-pick, or with nothing to
                              seed. If the push fails it stays on the seed branch, files no
                              ticket, and says how to undo. If only the switch back fails, the
                              ticket is filed, the checkout stays on the seed branch, and the
                              message names the git switch to run. Never forces; --body works too
  list [filters]              Every ticket, by id
  order [filters]             Proposed order of the open tickets: dependencies first, then
                              ranked tickets by rank (a dependency takes its dependents' rank),
                              then priority, effort, area, id
  ready [filters]             The open tickets nothing stands in the way of, in that order
  blocked [filters]           The open tickets that are not ready, each with its reasons
  next [filters]              The first ready ticket (JSON: {"ticket": null} when there is none)
      filters: [--repo <alias|path|identity>] [--status <s>] [--priority <p>] [--area <a>]
               [--type <t>] [--origin ${TICKET_ORIGINS.join('|')}] [--limit <n>] [--offset <n>]
               status is one of ${TICKET_STATUSES.join(', ')}
  show <id>                   The ticket, its origin, body, dependents, jobs, and assets; an
                              open question leads with its brief (Asked, Needs, Boxes) and its
                              Options, each with its outcome, dashboard link, and command; a
                              merged ticket with boxes left leads with its Finish options
  brief <id> --asks <t> [--needs <t> | --waits-for <t> --recorded-by <t>]
      [--box "<n>:<met|not-met|person|event>=<evidence>"]... [--type ${ANSWER_TYPES.join('|')}]
      [--recommend ${QUESTION_OPTIONS.join('|')}] [--of <id>]
                              Write (or replace) an open question's brief: what it asks, what
                              the person must do or decide (--needs), or the event it waits for
                              and who records its evidence. --box says what is known of unticked
                              box n (numbered as split numbers them); --type is what the retype
                              option makes it, --of the ticket the duplicate option names.
                              --asks carries an example ("for example, ..."), so the question
                              makes sense on its own; without one it is refused (exit 1).
                              Refused (exit 1) unless the ticket is an open question
  history <id> [--limit <n>]  Its append-only history, oldest first
  jobs <id>                   Every job that worked on it
  edit <id> [--title <t>] [--type <t>] [--area <a>] [--priority <p>] [--effort <d>]
      [--classified auto|user] [--body <md> | --body-file <file|->] [--repo <alias|path>]
      [--rank <n|none>] [--note <n>]
                              --body-file - reads the Markdown body from stdin; --rank sets the
                              explicit place in the order (lowest first), none unranks; --note
                              records why in the same write (the answer that retypes a question)
  move <id> --up|--down|--top|--before <other>|--position <n>
                              Move an open ticket in the order by ranking it (and the tickets
                              above it); --position puts it at place n (1 is first) and shifts
                              the tickets in between; refused past one of its dependencies
  note <id> <text>            Append a dated note to the history
  start <id> [--note <n>]     open -> in-progress, without a job (for a job, use
                              orch factory start --ticket <id> or orch factory dispatch --ticket <id>);
                              refused while it has an unfinished dependency or is a question
                              (blocked later, it waits until the reason is gone)
  done <id> [--tick-all | --tick-met] [--note <n>]
                              Close as done (refused while a job is still working on it);
                              --tick-all ticks every unticked box in the same write, --tick-met
                              only those a question's brief records as met (refused with none)
  split <id> [--boxes <n,...>] [--hold] [--tick-met] [--area <a>] [--priority <p>]
      [--repo <alias|path>] [--note <n>]
                              Move unticked boxes (numbered 1..n in body order; all without
                              --boxes) to a new follow-up ticket and close this one as done.
                              --hold files the follow-up as a question, which no controller
                              picks up; area, priority, and repository default to this ticket's.
                              --tick-met also ticks the boxes a question's brief records as met
                              and moves the rest (refused with none met, or a met box in --boxes).
                              A follow-up filed as a question carries a brief (--note is its needs)
  drop <id> [--note <n>]      Close as dropped
  reopen <id> [--note <n>]    Back to open (rework: orch start or orch do gives it a new job)
  duplicate <id> --of <id> [--note <n>]
  dep add|remove <id> <depends-on-id>      <id> waits until <depends-on-id> is done
  related add|remove <id> <other-id>       informational; never affects readiness
  area list | area add <name> --description <d>
  asset add <id> <file>       Copy a screenshot or attachment into the ticket's private directory
  cause add <bug> <job-or-ticket> [--status <s>] [--category <c>] [--basis <text>]
                              Record that <bug> corrects the work of a job that merged before
                              <bug> was created (a ticket id names its newest such job);
                              status defaults to suspected. Evidence only: nothing decides from it
  cause set <bug> <job> --status <s>
                              Change that record's status (rejected keeps it, never deletes it)
  cause list <id>             What <id> corrects, what corrects it, and the merged jobs its text
                              names that have no record yet (proposed)
      status is one of ${CAUSE_STATUSES.join(', ')}
      category is one of ${CAUSE_CATEGORIES.join(', ')}

Every writing command takes --revision <n> to refuse a concurrent change (exit 4), and records
--session ($ORCH_SESSION) as the actor. Add --json for machine output.
Views: ${TICKET_VIEWS.join(', ')}.
`;

/** `--body`, or the file (`-` for stdin) named by `--body-file`. */
function bodyOf(o: TicketOptions): string | undefined {
  if (o.body !== undefined && o['body-file'] !== undefined) {
    throw new UsageError('Pass --body or --body-file, not both.');
  }
  const file = o['body-file'];
  if (file === undefined) return o.body;
  try {
    return readFileSync(file === '-' ? 0 : file, 'utf8')
      .replace(/\r\n/g, '\n')
      .trimEnd();
  } catch (err) {
    throw new UsageError(`Cannot read --body-file ${displayPath(file)}: ${(err as Error).message}`);
  }
}

export function runTicket(
  store: Store,
  args: string[],
  o: TicketOptions,
  env = process.env,
): unknown {
  const [cmd, ...rest] = args;
  const actor = o.session ?? env['ORCH_SESSION'];
  const id = (at = 0) => need(rest[at], '<id>', TICKET_HELP);
  const filters: Record<string, unknown> = { ...o };
  const act = (ticket: string, action: string, extra: Record<string, unknown> = {}) =>
    ticketAction(store, ticket, { action, revision: o.revision, actor, ...extra });
  const fieldFlags = {
    title: o.title,
    type: o.type,
    area: o.area,
    priority: o.priority,
    effort: o.effort,
    classified: o.classified,
    body: bodyOf(o),
  };

  const briefFlags = {
    asks: o.asks,
    needs: o.needs,
    waitsFor: o['waits-for'],
    recordedBy: o['recorded-by'],
    box: o.box,
    recommend: oneOf(o.recommend, QUESTION_OPTIONS, '--recommend'),
  };

  switch (cmd) {
    case 'add':
      if (o.type !== 'question' && Object.values(briefFlags).some((v) => v !== undefined)) {
        throw new UsageError(
          '--asks, --needs, --waits-for, --recorded-by, --box, and --recommend describe a question: add --type question.',
        );
      }
      return addTicket(
        store,
        {
          ...fieldFlags,
          ...briefFlags,
          title: rest.length ? rest.join(' ') : o.title,
          repo: o.repo,
          dependsOn: o['depends-on'],
          related: o.related,
          notDuplicateOf: o['not-duplicate-of'],
          actor,
          fromJob: o['from-job'] ?? env['ORCH_JOB'],
          role: o.role,
        },
        process.cwd(),
      );
    case 'adopt': {
      const title = need(rest.join(' ') || o.title, '<title>', TICKET_HELP);
      if (fieldFlags.body === undefined) {
        throw new UsageError('orch ticket adopt needs the ticket body: --body-file <file|->');
      }
      if (o.repo !== undefined) {
        throw new UsageError(
          'orch ticket adopt works on the checkout containing the cwd: no --repo.',
        );
      }
      return adoptTicket(
        store,
        {
          ...fieldFlags,
          title,
          dependsOn: o['depends-on'],
          related: o.related,
          actor,
          yes: o.yes,
        },
        process.cwd(),
      );
    }
    case 'list':
    case 'order':
    case 'ready':
    case 'blocked':
      return listTickets(store, { ...filters, view: cmd === 'list' ? 'all' : cmd });
    case 'next':
      return {
        ticket: listTickets(store, { ...filters, view: 'ready', limit: 1 }).tickets[0] ?? null,
      };
    case 'show': {
      // `here`: the cwd is inside the ticket's repository, so a job for it can start from here.
      const shown = showTicket(store, id());
      return {
        originLine: originLine(shown.ticket),
        ...shown,
        here: ticketIsAt(shown.ticket, process.cwd()),
      };
    }
    case 'brief':
      return act(id(), 'brief', {
        ...briefFlags,
        asks: need(o.asks, '--asks <text>'),
        type: oneOf(o.type, ANSWER_TYPES, '--type'),
        of: o.of,
      });
    case 'history':
      return ticketHistory(store, id(), { limit: o.limit });
    case 'jobs':
      return jobsOfTicket(store, id());
    case 'edit':
      return act(id(), 'edit', { ...fieldFlags, repo: o.repo, rank: o.rank, note: o.note });
    case 'move': {
      const given = [o.up, o.down, o.top, o.before, o.position].filter(
        (v) => v !== undefined && v !== false,
      );
      if (given.length !== 1) {
        throw new UsageError(
          'Usage: orch ticket move <id> --up|--down|--top|--before <other>|--position <n>',
        );
      }
      return act(id(), 'move', {
        up: o.up,
        down: o.down,
        top: o.top,
        before: o.before,
        position: o.position,
      });
    }
    case 'note':
      return act(id(), 'note', { text: rest.slice(1).join(' ') || o.note });
    case 'done':
      return act(id(), cmd, { note: o.note, tickAll: o['tick-all'], tickMet: o['tick-met'] });
    case 'split':
      if (o.boxes !== undefined && !/^\d+(,\d+)*$/.test(o.boxes)) {
        throw new UsageError('--boxes takes box numbers separated by commas, such as 1,3');
      }
      return act(id(), cmd, {
        boxes: o.boxes,
        hold: o.hold,
        area: o.area,
        priority: o.priority,
        repo: o.repo,
        note: o.note,
        tickMet: o['tick-met'],
      });
    case 'start':
    case 'drop':
    case 'reopen':
      return act(id(), cmd, { note: o.note });
    case 'duplicate':
      return act(id(), 'duplicate', { of: need(o.of, '--of <id>'), note: o.note });
    case 'dep':
    case 'related': {
      const verb = rest[0];
      if (verb !== 'add' && verb !== 'remove') {
        throw new UsageError(`Usage: orch ticket ${cmd} add|remove <id> <other-id>`);
      }
      return act(id(1), `${cmd}-${verb}`, { target: need(rest[2], '<other-id>') });
    }
    case 'area':
      if (rest[0] === 'list' || rest[0] === undefined) return ticketAreas(store);
      if (rest[0] !== 'add')
        throw new UsageError('Usage: orch ticket area list | add <name> --description <d>');
      return addTicketArea(store, {
        name: need(rest[1], '<name>'),
        description: need(o.description, '--description'),
      });
    case 'asset':
      if (rest[0] !== 'add') throw new UsageError('Usage: orch ticket asset add <id> <file>');
      return addTicketAsset(store, id(1), need(rest[2], '<file>'), { revision: o.revision, actor });
    case 'cause': {
      if (rest[0] === 'list') return causeList(store, id(1));
      if (rest[0] === 'add') {
        return act(id(1), 'cause-add', {
          job: need(rest[2], '<job-or-ticket>'),
          status: o.status,
          basis: o.basis,
          category: o.category,
        });
      }
      if (rest[0] === 'set') {
        return act(id(1), 'cause-set', {
          job: need(rest[2], '<job>'),
          status: need(o.status, '--status <s>'),
        });
      }
      throw new UsageError('Usage: orch ticket cause add|set <bug> <job> | list <id>');
    }
    case undefined:
      throw new UsageError(TICKET_HELP);
    default:
      throw new UsageError(`Unknown ticket command: ${cmd}\n\n${TICKET_HELP}`);
  }
}

/**
 * Text for `orch ticket adopt`: the dry run with one file per line, or the filed ticket followed
 * by one line saying where the seed is and that the checkout is back on its branch.
 */
export function formatAdopt(r: AdoptPreview | AddedTicket): string {
  if (!('dryRun' in r)) {
    return `${human(r)}\n\nTicket ${r.key} filed with seed branch ${r.seedBranch ?? ''}; the checkout is back on its branch.`;
  }
  const { files, next, ...head } = r;
  return [human(head), 'files:', human(files, '  '), '', next].join('\n');
}

/**
 * Text for the list commands: one line per ticket, reasons under a blocked one. `groups`
 * (`orch ticket blocked`) ends with the questions among them, those waiting on the person apart
 * from those waiting on an event.
 */
export function formatTicketList(list: TicketList, groups = false): string {
  if (list.tickets.length === 0) return '(none)';
  const rows = list.tickets.map((t) => [
    t.key,
    t.rank === null ? '-' : String(t.rank),
    t.priority,
    String(t.effort),
    t.status,
    t.type,
    t.area,
    t.repo.split('/').pop() ?? t.repo,
    t.title,
  ]);
  const table = [['ID', 'RANK', 'PRI', 'DAYS', 'STATUS', 'TYPE', 'AREA', 'REPO', 'TITLE'], ...rows];
  const widths = table[0]?.map((_, i) => Math.max(...table.map((r) => r[i]?.length ?? 0))) ?? [];
  const lines = table.map((r) =>
    r
      .map((c, i) => (i === r.length - 1 ? c : c.padEnd(widths[i] ?? 0)))
      .join('  ')
      .trimEnd(),
  );
  // lines[0] is the header, so line i belongs to ticket i - 1.
  const out = lines.flatMap((line, i) => {
    const reasons = list.tickets[i - 1]?.blockedBy ?? [];
    return reasons.length
      ? [line, `      blocked: ${reasons.map((b) => b.detail).join('; ')}`]
      : [line];
  });
  const shown = list.tickets.length;
  if (shown < list.total) out.push(`(${String(shown)} of ${String(list.total)})`);
  for (const [waits, title] of [
    ['person', 'Questions waiting on you'],
    ['event', 'Questions waiting on an event'],
  ] as const) {
    const asked = groups ? list.tickets.filter((t) => t.waits === waits) : [];
    if (asked.length > 0) out.push('', `${title} (${String(asked.length)})`);
    for (const t of asked) {
      const what =
        waits === 'event'
          ? eventLine(t.brief)
          : (t.brief?.needs ?? t.briefHint ?? 'see orch ticket show');
      out.push(`${t.key} ${t.title}: ${what}`);
    }
  }
  return out.join('\n');
}
