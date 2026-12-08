/**
 * The status mail carries the acceptance items it asks a person to accept (ticket 0399): each
 * unaccepted item's line and its text evidence, through `reportJobMail` and the fake SMTP server.
 * Rows and files are written directly, as in tests/acceptance-surfaces.test.ts.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';

import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { jobArtifactDir } from '../src/core/paths.ts';
import { now } from '../src/core/workflow.ts';
import { acceptanceView } from '../src/ops/acceptance.ts';
import { reportJobMail } from '../src/ops/mail.ts';
import { addTicket } from '../src/ops/tickets.ts';
import { upsertArtifact } from '../src/storage/artifacts.ts';
import { appendEvent, maxEventId } from '../src/storage/events.ts';
import { createJob, getJob } from '../src/storage/jobs.ts';
import { jobs } from '../src/storage/schema.ts';
import { commitFile, makeRepoWithOrigin, type TempStore, tempStore } from './helpers.ts';
import { CERT, type FakeSmtp, fakeSmtp } from './mail-server.ts';

const BODY = [
  '## Acceptance items',
  '',
  '- question: Should export be the default?',
  '- document README.md: Is this wording right?',
  '- document src/x.ts: The helper',
  '- document page.html: The page',
  '- document bad.md: Not UTF-8',
  '- document nul.md: Holds a NUL',
  '- video: The export flow',
  '- artifact report.html: The generated report',
  '- artifact data.bin: The raw data',
  '- screenshot: Accept the empty state',
  '- document gone.md: Deleted on disk',
  '- document changed.md: Changed on disk',
  '- artifact notes.txt: Already accepted',
  '- artifact later.md: Not produced',
  '',
].join('\n');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

let store: TempStore;
let smtp: FakeSmtp;
const dirs: string[] = [];
let id = '';
let head = '';
let body = '';

function put(rel: string, bytes: Buffer | string): void {
  const abs = join(jobArtifactDir(id, store.paths), ...rel.split('/'));
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, bytes);
  upsertArtifact(store.db, {
    jobId: id,
    stage: 'pr',
    round: null,
    path: rel,
    bytes: Buffer.byteLength(bytes),
    sha256: createHash('sha256').update(bytes).digest('hex'),
    marker: null,
    head,
    specSha256: null,
    createdAt: now(),
  });
}

beforeAll(async () => {
  smtp = await fakeSmtp();
  setDefaultCACertificates([...getCACertificates('default'), CERT]);
  store = tempStore();
  const repo = makeRepoWithOrigin();
  dirs.push(repo.clone, repo.bare);
  head = commitFile(repo.clone, 'README.md', '# Export\n');
  const ticketId = addTicket(store, { title: 'Export', repo: repo.clone, body: BODY }).id;
  id = createJob(store, {
    title: 'Ticket: Export',
    description: 'export',
    repo: 'github.com/acme/alpha',
    repoPath: repo.clone,
    baseBranch: 'main',
    ticketId,
  }).id;
  store.db
    .update(jobs)
    .set({
      stage: 'completed',
      status: 'completed',
      branch: 'factory/job',
      prUrl: 'https://github.com/acme/alpha/pull/1',
      prState: 'ready',
      ciStatus: 'passing',
      ciHead: head,
      completedAt: now(),
    })
    .where(eq(jobs.id, id))
    .run();
  appendEvent(store.db, id, 'job.completed', { head, prUrl: 'x' }, null, now());
  put(
    'acceptance/a1/answer.md',
    '## Proposed answer\n\nYes, by default.\n\n## Evidence\n\nUsers asked.\n',
  );
  put('acceptance/a2/README.md', '# Export\n\nNew wording.\n');
  put('acceptance/a3/x.ts', 'export const helper = 42;\n');
  put('acceptance/a4/page.html', '<p>Page text</p>\n');
  put('acceptance/a5/bad.md', Buffer.from([0x41, 0xff, 0xfe, 0x42]));
  put('acceptance/a6/nul.md', Buffer.from('visible\u0000hidden', 'utf8'));
  put('acceptance/a7/run.webm', Buffer.from('WEBMBYTES'));
  put('acceptance/a7/transcript.md', 'The export runs start to finish.\n');
  put('acceptance/a8/report.html', '<script>alert(1)</script>');
  put('acceptance/a9/data.bin', Buffer.from('BINBYTES'));
  put('acceptance/a10/light.png', PNG);
  put('acceptance/a11/gone.md', 'gone content\n');
  put('acceptance/a12/changed.md', 'original content\n');
  put('acceptance/a13/notes.txt', 'accepted notes\n');
  const dir = jobArtifactDir(id, store.paths);
  rmSync(join(dir, 'acceptance', 'a11', 'gone.md'));
  writeFileSync(join(dir, 'acceptance', 'a12', 'changed.md'), 'tampered content\n');
  const digest = acceptanceView(store, getJob(store.db, id))?.items[12]?.digest;
  appendEvent(
    store.db,
    id,
    'acceptance.decided',
    { item: 'a13', kind: 'artifact', decision: 'accept', digest, head, by: 'me' },
    'me',
    now(),
  );
  const mark = maxEventId(store.db);
  appendEvent(
    store.db,
    id,
    'runner.stopped',
    { outcome: 'needs-human', code: 'awaiting-acceptance', reason: 'x', next: 'y' },
    null,
    now(),
  );
  const out = await reportJobMail(store, mark, smtp.env());
  expect(out).toEqual([expect.objectContaining({ jobId: id, error: null })]);
  body = smtp.messages.at(-1)?.body.replace(/\r\n/g, '\n') ?? '';
}, 120_000);
afterAll(async () => {
  await smtp.close();
  store.cleanup();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** Item `item`'s line and the evidence lines indented under it. */
function block(item: string): string[] {
  const lines = body.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`  ${item} `));
  if (start < 0) return [];
  const end = lines.findIndex((l, i) => i > start && !l.startsWith('    '));
  return lines.slice(start, end < 0 ? undefined : end);
}

describe('the status mail lists the acceptance items', () => {
  it('one line per unaccepted item directly after the Acceptance line, in item order', () => {
    const lines = body.split('\n');
    const at = lines.findIndex((l) => l.startsWith('Acceptance: '));
    expect(lines.filter((l) => l.startsWith('Acceptance: '))).toHaveLength(1);
    expect(lines[at]).toContain('13 items await acceptance');
    expect(lines[at + 1]).toBe('  a1 pending: question: Should export be the default?');
    expect(lines[at + 2]).toBe('      answer.md:');
    const items = lines.slice(at + 1).filter((l) => /^ {2}a\d+ /.test(l));
    expect(items.map((l) => l.trim().split(' ')[0])).toEqual([
      'a1',
      'a2',
      'a3',
      'a4',
      'a5',
      'a6',
      'a7',
      'a8',
      'a9',
      'a10',
      'a11',
      'a12',
      'a14',
    ]);
    expect(items[1]).toBe('  a2 pending: document README.md: Is this wording right?');
  });

  it('shows text evidence under its item: answer, document copies of any extension, transcript', () => {
    expect(block('a1')).toContain('        Yes, by default.');
    expect(block('a2')).toEqual([
      '  a2 pending: document README.md: Is this wording right?',
      '      README.md:',
      '        # Export',
      '        ',
      '        New wording.',
    ]);
    expect(block('a3')).toContain('        export const helper = 42;');
    expect(block('a4')).toContain('        <p>Page text</p>');
    expect(block('a7')).toEqual([
      '  a7 pending: video: The export flow',
      '      transcript.md:',
      '        The export runs start to finish.',
    ]);
  });

  it('a document copy that is not UTF-8 or holds a NUL is one line, never its content', () => {
    expect(block('a5')).toEqual([
      '  a5 pending: document bad.md: Not UTF-8',
      '      bad.md: not text; see it in the acceptance panel',
    ]);
    expect(block('a6')).toEqual([
      '  a6 pending: document nul.md: Holds a NUL',
      '      nul.md: not text; see it in the acceptance panel',
    ]);
    expect(body).not.toContain('hidden');
  });

  it('never shows files the panel does not show as text for the other kinds', () => {
    expect(block('a8')).toEqual(['  a8 pending: artifact report.html: The generated report']);
    expect(block('a9')).toEqual(['  a9 pending: artifact data.bin: The raw data']);
    expect(block('a10')).toEqual(['  a10 pending: screenshot: Accept the empty state']);
    expect(body).not.toContain('<script>');
    expect(body).not.toContain('WEBMBYTES');
    expect(body).not.toContain('BINBYTES');
  });

  it('a file missing or changed on disk is one line; accepted and missing items show no evidence', () => {
    expect(block('a11')).toHaveLength(2);
    expect(block('a11')[1]).toMatch(/^ {6}gone\.md: could not be read \(.*missing on disk/);
    expect(block('a12')).toHaveLength(2);
    expect(block('a12')[1]).toMatch(/^ {6}changed\.md: could not be read \(.*changed on disk/);
    expect(body).not.toContain('tampered content');
    expect(block('a13')).toEqual([]);
    expect(body).not.toContain('accepted notes');
    expect(block('a14')).toEqual(['  a14 missing: artifact later.md: Not produced']);
  });
});
