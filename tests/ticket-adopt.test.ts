/**
 * Ticket 0410, `orch ticket adopt` (decision 2026-12-08-adopt-seeds-a-ticket): the refusals, the
 * dry run, the seed branch on origin, the restored checkout, and a failed commit, push, and filing
 * with the undo each names, a failed switch back after the filing (ticket 0414), and the text
 * output. Real temporary
 * repositories with a local bare origin; nothing reaches the network.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ValidationError } from '../src/core/errors.ts';
import { TICKET_HELP } from '../src/cli/ticket.ts';
import {
  addTicket,
  type AdoptPreview,
  adoptTicket,
  listTickets,
  showTicket,
  ticketAction,
} from '../src/ops/tickets.ts';
import {
  cleanupTempDirs,
  commitFile,
  gitIn,
  json,
  makeRepo,
  makeRepoWithOrigin,
  orch,
  tempDir,
  type TempStore,
  tempStore,
} from './helpers.ts';

let store: TempStore;
let clone: string;
let bare: string;
beforeEach(() => {
  store = tempStore();
  ({ clone, bare } = makeRepoWithOrigin());
  commitFile(clone, '.gitignore', 'ignored.log\n');
  commitFile(clone, 'app.txt', 'one\n');
  gitIn(clone, 'push', '-q', 'origin', 'main');
});
afterEach(() => {
  store.cleanup();
});
afterAll(() => {
  cleanupTempDirs();
});

const AT = new Date('2026-12-08T10:15:30Z');
const SEED = 'orch/seed/20261208-101530-finish-the-export';
const input = { title: 'Finish the export', body: '## What\n\n- [ ] export works\n' };
const adopt = (dir = clone, yes = false, extra: Record<string, unknown> = {}) =>
  adoptTicket(store, { ...input, yes, ...extra }, dir, AT);

/** Everything a refusal or a dry run must leave as it was. */
const snapshot = (dir: string) => ({
  refs: gitIn(dir, 'for-each-ref', '--format=%(refname) %(objectname)'),
  head: gitIn(dir, 'rev-parse', 'HEAD'),
  on: gitIn(dir, 'rev-parse', '--abbrev-ref', 'HEAD'),
  status: gitIn(dir, 'status', '--porcelain', '--untracked-files=all'),
  staged: gitIn(dir, 'diff', '--cached', '--name-only'),
  tickets: listTickets(store).total,
});

/** A modified tracked file, an untracked one in a new directory, and an ignored one. */
function dirty(): void {
  writeFileSync(join(clone, 'app.txt'), 'one\ntwo\n');
  commitFile(clone, 'keep.txt', 'k\n'); // a local commit ahead of origin/main, carried as it is
  writeFileSync(join(clone, 'new.txt'), 'untracked\n');
  writeFileSync(join(clone, 'ignored.log'), 'never committed\n');
}

/** A conflicting commit on branch `other`, so merge, rebase, and cherry-pick of it all stop. */
function conflicting(): string {
  gitIn(clone, 'switch', '-q', '-c', 'other');
  const sha = commitFile(clone, 'app.txt', 'theirs\n', 'theirs');
  gitIn(clone, 'switch', '-q', 'main');
  commitFile(clone, 'app.txt', 'ours\n', 'ours');
  return sha;
}

/** What `--yes` in the clone threw: a ValidationError's message, or the test fails. */
function adoptError(dir = clone): string {
  let err: unknown;
  try {
    adopt(dir, true);
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(ValidationError);
  return (err as Error).message;
}

function refused(dir: string, why: RegExp): void {
  const inRepo = dir === clone;
  const before = inRepo ? snapshot(dir) : null;
  expect(adoptError(dir)).toMatch(why);
  if (inRepo) expect(snapshot(dir)).toEqual(before);
  expect(listTickets(store).total).toBe(0);
}

describe('orch ticket adopt refuses and changes nothing', () => {
  it('outside a Git repository', () => {
    refused(tempDir('orch-plain-'), /not inside a Git repository/);
  });

  it('in a checkout without an origin', () => {
    const lone = makeRepo();
    writeFileSync(join(lone, 'a.txt'), 'a\n');
    const before = gitIn(lone, 'for-each-ref');
    expect(() => adopt(lone, true)).toThrow(/no origin remote/);
    expect(gitIn(lone, 'for-each-ref')).toBe(before);
    expect(gitIn(lone, 'status', '--porcelain')).toBe('?? a.txt');
  });

  it('on a detached HEAD', () => {
    dirty();
    gitIn(clone, 'checkout', '-q', '--detach');
    refused(clone, /HEAD is detached/);
  });

  it('while a merge is in progress', () => {
    conflicting();
    expect(() => gitIn(clone, 'merge', 'other')).toThrow();
    refused(clone, /A merge is in progress/);
  });

  it('while a rebase is in progress', () => {
    conflicting();
    expect(() => gitIn(clone, 'rebase', 'other')).toThrow();
    refused(clone, /A rebase is in progress/);
  });

  it('while a cherry-pick is in progress', () => {
    const sha = conflicting();
    expect(() => gitIn(clone, 'cherry-pick', sha)).toThrow();
    refused(clone, /A cherry-pick is in progress/);
  });

  it('with no uncommitted change and no commit ahead of the base', () => {
    writeFileSync(join(clone, 'ignored.log'), 'ignored files are not a change\n');
    refused(clone, /Nothing to seed/);
  });

  it('with a field ticket add would refuse, before Git is touched', () => {
    dirty();
    const before = snapshot(clone);
    expect(() => adopt(clone, true, { priority: 'P9' })).toThrow(ValidationError);
    expect(() => adopt(clone, true, { title: ' ' })).toThrow(/needs a title/);
    expect(snapshot(clone)).toEqual(before);
  });
});

describe('orch ticket adopt', () => {
  it('without --yes lists the files and the seed branch, and changes nothing', () => {
    dirty();
    const before = snapshot(clone);
    const r = adopt() as AdoptPreview;
    expect(r).toMatchObject({ dryRun: true, branch: 'main', seedBranch: SEED, commitsAhead: 1 });
    expect(r.files.sort()).toEqual([' M app.txt', '?? new.txt']);
    expect(snapshot(clone)).toEqual(before);
    expect(gitIn(bare, 'for-each-ref', 'refs/heads/orch')).toBe('');
  });

  it('with --yes pushes the seed, files the ticket, and restores the checkout clean', () => {
    dirty();
    const ahead = gitIn(clone, 'rev-parse', 'HEAD');
    const t = adopt(clone, true, { priority: 'P2', type: 'chore' });
    if ('dryRun' in t) throw new Error('expected a ticket');

    // The seed on origin holds the changes: untracked included, ignored not, one commit on top.
    const sha = gitIn(bare, 'rev-parse', `refs/heads/${SEED}`);
    expect(gitIn(bare, 'rev-parse', `${SEED}~1`)).toBe(ahead);
    expect(gitIn(bare, 'ls-tree', '-r', '--name-only', SEED).split('\n').sort()).toEqual(
      ['.gitignore', 'app.txt', 'factory.json', 'keep.txt', 'new.txt'].sort(),
    );
    expect(gitIn(bare, 'show', `${SEED}:app.txt`)).toBe('one\ntwo');

    // Back where the person was, with a clean tree; the ignored file is still theirs.
    expect(gitIn(clone, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
    expect(gitIn(clone, 'rev-parse', 'HEAD')).toBe(ahead);
    expect(gitIn(clone, 'status', '--porcelain')).toBe('');
    expect(gitIn(clone, 'status', '--porcelain', '--ignored')).toBe('!! ignored.log');

    // The ticket records the seed; show has it; nothing else can write it.
    expect(t).toMatchObject({ seedBranch: SEED, seedSha: sha, priority: 'P2', type: 'chore' });
    expect(showTicket(store, t.id).ticket).toMatchObject({ seedBranch: SEED, seedSha: sha });
    ticketAction(store, String(t.id), {
      action: 'edit',
      seedBranch: 'x',
      seedSha: 'y',
      area: 'cli',
    });
    expect(showTicket(store, t.id).ticket).toMatchObject({ seedBranch: SEED, area: 'cli' });
    const plain = addTicket(store, { title: 'Plain', repo: clone, seedBranch: 'x', seedSha: 'y' });
    expect(plain).toMatchObject({ seedBranch: null, seedSha: null });

    // A dropped or duplicate ticket keeps its seed branch on origin.
    ticketAction(store, String(plain.id), { action: 'duplicate', of: t.id });
    ticketAction(store, String(t.id), { action: 'drop' });
    expect(gitIn(bare, 'rev-parse', `refs/heads/${SEED}`)).toBe(sha);
  });

  it('with only commits ahead of the base makes no commit: the seed is the original HEAD', () => {
    const ahead = commitFile(clone, 'keep.txt', 'k\n');
    // With no file to commit, the dry run does not speak of committing files.
    const dry = adopt(clone, false);
    if (!('dryRun' in dry)) throw new Error('expected a dry run');
    expect(dry.files).toEqual([]);
    expect(dry.next).toContain('push the 1 commit ahead of origin/main as the seed branch');
    const t = adopt(clone, true);
    if ('dryRun' in t) throw new Error('expected a ticket');
    expect(t).toMatchObject({ seedBranch: SEED, seedSha: ahead });
    expect(gitIn(bare, 'rev-parse', `refs/heads/${SEED}`)).toBe(ahead);
    expect(gitIn(clone, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
    expect(gitIn(clone, 'rev-parse', 'HEAD')).toBe(ahead);
  });

  it('a failed push stays on the seed branch, files no ticket, and says how to undo', () => {
    dirty();
    const ahead = gitIn(clone, 'rev-parse', 'HEAD');
    rmSync(bare, { recursive: true, force: true });
    const said = adoptError();
    expect(said).toContain(`Could not push ${SEED} to origin`);
    expect(said).toContain('No ticket was filed');
    // Git's own words sit inside the sentence: one line, no doubled period.
    expect(said).not.toMatch(/[\r\n]|\.\./);
    // The undo is printed once, before the sentences that refer to it.
    expect(said).toContain(
      `Undo: git reset --soft HEAD~1, then git switch main, then git branch -d ${SEED}. ` +
        // The retry never names a step that fails once the undo has run (the seed branch is gone).
        `To retry: fix the cause (git push --dry-run origin ${SEED}, run here, shows whether the push would work now), run that undo, then run orch ticket adopt again; it makes a new seed branch. ` +
        'To give up instead, run only the undo.',
    );
    expect(said).not.toContain('git push -u');
    expect(listTickets(store).total).toBe(0);
    // Never switched back over unpushed work: the commit and the person are on the seed branch.
    expect(gitIn(clone, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(SEED);
    expect(gitIn(clone, 'rev-parse', 'HEAD~1')).toBe(ahead);
    expect(gitIn(clone, 'show', '--name-only', '--format=', 'HEAD').split('\n').sort()).toEqual([
      'app.txt',
      'new.txt',
    ]);
    // The undo it names gives the work back on the original branch.
    gitIn(clone, 'reset', '-q', '--soft', 'HEAD~1');
    gitIn(clone, 'switch', '-q', 'main');
    gitIn(clone, 'branch', '-q', '-d', SEED);
    expect(gitIn(clone, 'status', '--porcelain').split('\n').sort()).toEqual([
      'A  new.txt',
      'M  app.txt',
    ]);
  });

  it('a failed filing after the push says to delete the seed on origin first, and that undo works', () => {
    dirty();
    const ahead = gitIn(clone, 'rev-parse', 'HEAD');
    store.db.run(
      sql.raw(
        "CREATE TRIGGER crash BEFORE INSERT ON tickets BEGIN SELECT RAISE(ABORT, 'crash'); END",
      ),
    );
    const said = adoptError();
    store.db.run(sql.raw('DROP TRIGGER crash'));
    expect(said).toContain(`${SEED} was pushed, but the ticket could not be filed: `);
    expect(said).not.toMatch(/[\r\n]|\.\./);
    expect(said).toContain(
      `No ticket was filed. You are on ${SEED} with your changes; nothing was lost. ` +
        `Undo: git push origin --delete ${SEED}, then git reset --soft HEAD~1, then git switch main, then git branch -d ${SEED}. ` +
        'To retry: fix the cause, run that undo, then run orch ticket adopt again',
    );
    expect(listTickets(store).total).toBe(0);
    expect(gitIn(clone, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(SEED);
    expect(gitIn(bare, 'rev-parse', `refs/heads/${SEED}~1`)).toBe(ahead);
    // The undo it names, in order: origin loses the seed and the work is back on the branch.
    gitIn(clone, 'push', '-q', 'origin', '--delete', SEED);
    gitIn(clone, 'reset', '-q', '--soft', 'HEAD~1');
    gitIn(clone, 'switch', '-q', 'main');
    gitIn(clone, 'branch', '-q', '-d', SEED);
    expect(gitIn(bare, 'for-each-ref', 'refs/heads/orch')).toBe('');
    expect(gitIn(clone, 'rev-parse', 'HEAD')).toBe(ahead);
    expect(gitIn(clone, 'status', '--porcelain').split('\n').sort()).toEqual([
      'A  new.txt',
      'M  app.txt',
    ]);
    // And the retry it names works: adopt again files the ticket.
    expect(adopt(clone, true)).toMatchObject({ seedBranch: SEED });
  });

  it('a failed commit says no commit was made, and its undo has no reset and no remote delete', () => {
    dirty();
    const ahead = gitIn(clone, 'rev-parse', 'HEAD');
    // The person's own hook refuses the commit.
    const hooks = join(clone, '.git', 'hooks');
    mkdirSync(hooks, { recursive: true });
    writeFileSync(join(hooks, 'pre-commit'), '#!/bin/sh\necho "hook says no." >&2\nexit 1\n', {
      mode: 0o755,
    });
    const said = adoptError();
    expect(said).toContain(`Could not commit on ${SEED}: `);
    expect(said).not.toMatch(/[\r\n]|\.\./);
    expect(said).toContain(
      `Nothing was pushed. No ticket was filed. You are on ${SEED} with your changes (no commit was made); nothing was lost. ` +
        `Undo: git switch main, then git branch -d ${SEED}. ` +
        'To retry: fix the cause, run that undo, then run orch ticket adopt again',
    );
    expect(listTickets(store).total).toBe(0);
    expect(gitIn(bare, 'for-each-ref', 'refs/heads/orch')).toBe('');
    expect(gitIn(clone, 'rev-parse', 'HEAD')).toBe(ahead);
    gitIn(clone, 'switch', '-q', 'main');
    gitIn(clone, 'branch', '-q', '-d', SEED);
    expect(gitIn(clone, 'status', '--porcelain').split('\n').sort()).toEqual([
      'A  new.txt',
      'M  app.txt',
    ]);
  });
});

describe('orch ticket adopt after the filing', () => {
  it('a failed switch back says the ticket is filed and names the git switch', () => {
    dirty();
    // A stale index lock appears after the push, so the real `git switch main` fails.
    const hooks = join(clone, '.git', 'hooks');
    mkdirSync(hooks, { recursive: true });
    writeFileSync(join(hooks, 'pre-push'), '#!/bin/sh\n: > .git/index.lock\nexit 0\n', {
      mode: 0o755,
    });
    const said = adoptError();
    rmSync(join(hooks, 'pre-push'));
    const tickets = listTickets(store).tickets;
    expect(tickets).toHaveLength(1);
    const t = tickets[0];
    if (t === undefined) throw new Error('expected a ticket');
    expect(t.key).toMatch(/^\d{4}$/);
    expect(said).toContain(`Seed branch ${SEED} was pushed and ticket ${t.key} was filed`);
    expect(said).toContain('switching back to main failed: ');
    expect(said).toContain('The checkout is still on the seed branch.');
    expect(said).toContain('git switch main');
    expect(said).not.toMatch(/[\r\n]|\.\./);
    for (const not of ['No ticket was filed', 'Undo:', 'orch ticket adopt again']) {
      expect(said).not.toContain(not);
    }
    const sha = gitIn(bare, 'rev-parse', `refs/heads/${SEED}`);
    expect(t).toMatchObject({ seedBranch: SEED, seedSha: sha });
    expect(gitIn(clone, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(SEED);
    // With the cause gone, the named switch works and leaves a clean tree.
    rmSync(join(clone, '.git', 'index.lock'));
    gitIn(clone, 'switch', '-q', 'main');
    expect(gitIn(clone, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
    expect(gitIn(clone, 'status', '--porcelain')).toBe('');
  });
});

describe('orch ticket adopt on the command line', () => {
  it('is in the help with the classification flags, --body-file, and --yes', () => {
    const help = TICKET_HELP.slice(
      TICKET_HELP.indexOf('\n  adopt '),
      TICKET_HELP.indexOf('\n  list '),
    );
    for (const flag of [
      '--type',
      '--area',
      '--priority',
      '--effort',
      '--classified',
      '--depends-on',
      '--related',
      '--body-file <file|->',
      '--yes',
    ]) {
      expect(help, flag).toContain(flag);
    }
  });

  it('exits 2 on a usage mistake, 1 on a refusal, and prints the dry run and the ticket', () => {
    const run = (args: string[], stdin?: string, cwd = clone) =>
      orch(store.home, cwd, ['ticket', 'adopt', ...args], {}, stdin);
    expect(run(['--body', 'b']).code).toBe(2);
    expect(run(['No body']).code).toBe(2);
    expect(run(['T', '--body', 'b', '--repo', '.']).code).toBe(2);
    const nothing = run(['T', '--body', 'b']);
    expect(nothing.code).toBe(1);
    expect(nothing.err).toContain('Nothing to seed');

    writeFileSync(join(clone, 'new.txt'), 'untracked\n');
    // Text: one file per line, never comma-joined.
    writeFileSync(join(clone, 'more.txt'), 'untracked\n');
    const text = run(['Finish the export', '--body-file', '-'], input.body);
    expect(text.code).toBe(0);
    const lines = text.out.split(/\r?\n/);
    expect(lines).toContain('  ?? new.txt');
    expect(lines).toContain('  ?? more.txt');
    expect(lines.filter((l) => l.includes('new.txt') || l.includes('more.txt'))).toHaveLength(2);
    expect(text.out).not.toContain(', ??');
    expect(text.out).toMatch(/seedBranch\s+orch\/seed\/\d{8}-\d{6}-finish-the-export/);
    expect(text.out).toMatch(/branch\s+main/);
    expect(text.out).toMatch(/commitsAhead\s+0/);
    expect(text.out).toContain('Nothing was changed. Run the same command with --yes');
    rmSync(join(clone, 'more.txt'));
    const dry = run(['Finish the export', '--body-file', '-', '--json'], input.body);
    expect(json<AdoptPreview>(dry)).toMatchObject({ dryRun: true, files: ['?? new.txt'] });
    expect(listTickets(store).total).toBe(0);
    expect(gitIn(clone, 'status', '--porcelain')).toBe('?? new.txt');

    const done = run(['Finish the export', '--body-file', '-', '--yes', '--json'], input.body);
    expect(done.code).toBe(0);
    const filed = json<{ id: number; body: string; seedBranch: string; seedSha: string }>(done);
    expect(filed.body).toBe(input.body.trimEnd());
    expect(gitIn(bare, 'rev-parse', `refs/heads/${filed.seedBranch}`)).toBe(filed.seedSha);
    expect(gitIn(clone, 'status', '--porcelain')).toBe('');

    // orch ticket show: text and JSON carry the seed; an unseeded ticket has null.
    const show = (id: number, ...flags: string[]) =>
      orch(store.home, clone, ['ticket', 'show', String(id), ...flags]);
    expect(show(filed.id).out).toContain(filed.seedBranch);
    expect(show(filed.id).out).toContain(filed.seedSha);
    expect(json<{ ticket: unknown }>(show(filed.id, '--json')).ticket).toMatchObject({
      seedBranch: filed.seedBranch,
      seedSha: filed.seedSha,
    });
    const plain = addTicket(store, { title: 'Plain', repo: clone }).id;
    expect(json<{ ticket: unknown }>(show(plain, '--json')).ticket).toMatchObject({
      seedBranch: null,
      seedSha: null,
    });
  });

  it('in text says when there is no file to commit, and ends --yes with one summary line', () => {
    const run = (args: string[]) =>
      orch(store.home, clone, ['ticket', 'adopt', 'Finish the export', '--body', 'b', ...args]);
    commitFile(clone, 'keep.txt', 'k\n');
    const dry = run([]);
    expect(dry.code).toBe(0);
    expect(dry.out).toMatch(/files:\r?\n {2}\(none\)/);
    expect(dry.out).toContain('push the 1 commit ahead of origin/main as the seed branch');

    const done = run(['--yes']);
    expect(done.code).toBe(0);
    const t = listTickets(store).tickets[0];
    if (t === undefined) throw new Error('expected a ticket');
    expect(done.out.trimEnd().split(/\r?\n/).pop()).toBe(
      `Ticket ${t.key} filed with seed branch ${t.seedBranch ?? ''}; the checkout is back on its branch.`,
    );
    expect(t.seedBranch).toMatch(/^orch\/seed\/\d{8}-\d{6}-finish-the-export$/);
  });
});
