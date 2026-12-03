import { describe, expect, it } from 'vitest';

import { type OverlapFacts, overlapRecord, sharedFiles } from '../src/core/overlap.ts';

const at = (min: number) => new Date(Date.UTC(2026, 11, 3, 10, min)).toISOString();
const other = (jobId: string, min: number) => ({
  jobId,
  ticketId: 7,
  mergeCommit: `${jobId}-merge`,
  at: at(min),
});
const facts = (over: Partial<OverlapFacts> = {}): OverlapFacts => ({
  job: { id: 'job-b', createdAt: at(10) },
  merges: [other('job-a', 20)],
  integrations: [],
  events: [],
  ...over,
});
const merged = (min: number, material: string[] = []) => ({
  startedAt: at(min),
  status: 'merged',
  material,
});

describe('overlap record (ticket 0290)', () => {
  it('no other merge in the window: no record', () => {
    // Its own merge, and one recorded before the job was created.
    const merges = [other('job-b', 20), other('job-a', 5)];
    expect(overlapRecord(facts({ merges }), ['a.ts'], [])).toBeNull();
    expect(overlapRecord(facts({ merges: [] }), ['a.ts'], [])).toBeNull();
  });

  it('a clean integration after the merge, with the shared files', () => {
    const f = facts({
      merges: [other('job-c', 30), other('job-a', 20)],
      // The one before the first merge under it does not count.
      integrations: [merged(15, ['x.ts']), merged(25)],
    });
    expect(overlapRecord(f, ['b.ts', 'a.ts', 'mine.ts'], [['a.ts'], ['b.ts', 'c.ts']])).toEqual({
      merges: [
        { jobId: 'job-a', ticketId: 7, mergeCommit: 'job-a-merge' },
        { jobId: 'job-c', ticketId: 7, mergeCommit: 'job-c-merge' },
      ],
      files: ['a.ts', 'b.ts'],
      integration: 'clean',
      repeated: false,
    });
  });

  it('no integration after the merge: none', () => {
    const up = { startedAt: at(25), status: 'up-to-date', material: null };
    expect(overlapRecord(facts({ integrations: [up] }), [], [[]])).toMatchObject({
      files: [],
      integration: 'none',
      repeated: false,
    });
  });

  it('a material integration that reworked: repeated', () => {
    const f = facts({
      integrations: [merged(25), merged(26, ['a.ts'])],
      events: [
        { type: 'job.reworked', createdAt: at(15), payload: { integration: true } }, // before
        { type: 'job.reworked', createdAt: at(27), payload: { integration: true } },
      ],
    });
    expect(overlapRecord(f, ['a.ts'], [['a.ts']])).toMatchObject({
      integration: 'material',
      repeated: true,
    });
    // A CI rework is not a repeat caused by the base; a reopen for a moved base is.
    const ci = [{ type: 'job.reworked', createdAt: at(27), payload: {} }];
    expect(overlapRecord(facts({ events: ci }), [], [[]])?.repeated).toBe(false);
    const reopened = [{ type: 'job.reopened', createdAt: at(27), payload: {} }];
    expect(overlapRecord(facts({ events: reopened }), [], [[]])?.repeated).toBe(true);
  });

  it('a conflict is the worst outcome', () => {
    const conflict = { startedAt: at(25), status: 'conflict', material: null };
    const f = facts({ integrations: [merged(24, ['a.ts']), conflict, merged(26)] });
    expect(overlapRecord(f, ['a.ts'], [['a.ts']])?.integration).toBe('conflict');
  });

  it('Git unreadable: files is null and the record is still written', () => {
    expect(overlapRecord(facts(), null, [['a.ts']])).toMatchObject({ files: null });
    expect(overlapRecord(facts(), ['a.ts'], [null])).toEqual({
      merges: [{ jobId: 'job-a', ticketId: 7, mergeCommit: 'job-a-merge' }],
      files: null,
      integration: 'none',
      repeated: false,
    });
    expect(sharedFiles(['a.ts'], [['b.ts'], null])).toBeNull();
  });
});
