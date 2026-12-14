import { describe, expect, it } from 'vitest';

import {
  apiUnreachable,
  claudeLimit,
  claudeSignedOut,
  limitUntil,
} from '../src/core/claude-limit.ts';
import { limitRecord } from '../src/ops/model-limit.ts';

/** `at` as Claude prints a reset in Los Angeles: "Dec 16, 1pm". */
const pacific = (at: number) =>
  new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    hour12: true,
  })
    .format(new Date(at))
    .replace(/\s*([ap]m)$/i, (_, m: string) => m.toLowerCase());

const error = (result: string) => ({ isError: true, result });

describe('claudeLimit', () => {
  it.each([
    ['Claude AI usage limit reached|1764000000', 'usage limit', '1764000000'],
    ['5-hour limit reached ∙ resets 3pm', 'usage limit', '3pm'],
    ["You've hit your limit · resets 3pm (Europe/Berlin)", 'usage limit', '3pm (Europe/Berlin)'],
    ['YOU’VE HIT YOUR LIMIT', 'usage limit', null],
    [
      'API Error: 429 {"type":"error","error":{"type":"rate_limit_error","message":"slow down"}}',
      'rate limit',
      null,
    ],
    ['Error: 429 Too Many Requests', 'rate limit', null],
  ])('finds %j in stderr and in an error result', (text, limit, resetsAt) => {
    expect(claudeLimit(`starting\n${text}\n`, null)).toEqual({ limit, resetsAt, model: null });
    expect(claudeLimit('', error(text))).toEqual({ limit, resetsAt, model: null });
  });

  // Best-known forms: no real fable exhaustion text could be collected (ticket 0179).
  it.each([
    ['Fable limit reached', null],
    ['Fable limit reached|1764000000', '1764000000'],
    ['Fable limit reached ∙ resets 3pm', '3pm'],
    ["You've hit your fable limit", null],
    ['You’ve hit your Fable limit · resets 3pm (Europe/Berlin)', '3pm (Europe/Berlin)'],
  ])('names the model of an own-allowance limit: %j', (text, resetsAt) => {
    const want = { limit: 'usage limit', resetsAt, model: 'fable' };
    expect(claudeLimit(`starting\n${text}\n`, null)).toEqual(want);
    expect(claudeLimit('', error(text))).toEqual(want);
  });

  it('a limit naming a model without its own allowance names none', () => {
    // Not a recognised form today: an ordinary exit, as before.
    expect(claudeLimit('Opus limit reached ∙ now using Sonnet', null)?.model ?? null).toBeNull();
    expect(claudeLimit('Opus weekly limit reached ∙ resets Mon', null)).toEqual({
      limit: 'usage limit',
      resetsAt: 'Mon',
      model: null,
    });
  });

  it('an epoch reset is a known time (ticket 0039 AC4)', () => {
    const now = new Date('2026-03-01T12:00:00Z');
    expect(limitUntil('1764000000', now)).toBe(new Date(1764000000 * 1000).toISOString());
  });

  // Ticket 0039: worded resets, read against an explicit `now` (2026-03-01 12:00 UTC; Los
  // Angeles is on PST, -8, until 2026-03-08 and on PDT, -7, after).
  const NOW = new Date('2026-03-01T12:00:00Z');
  it.each([
    ['7pm', '2026-03-01T19:00:00.000Z'],
    ['7:30pm', '2026-03-01T19:30:00.000Z'],
    ['Nov 11, 7pm', '2026-11-11T19:00:00.000Z'],
    ['nov 11 7PM', '2026-11-11T19:00:00.000Z'],
    ['7pm (UTC)', '2026-03-01T19:00:00.000Z'],
    ['7:30pm (UTC)', '2026-03-01T19:30:00.000Z'],
    ['Nov 11, 7pm (UTC)', '2026-11-11T19:00:00.000Z'],
    ['7pm (America/Los_Angeles)', '2026-03-02T03:00:00.000Z'],
    ['7:30pm (America/Los_Angeles)', '2026-03-02T03:30:00.000Z'],
    ['Nov 11, 7pm (America/Los_Angeles)', '2026-11-12T03:00:00.000Z'],
    ['Mar 7, 7pm (America/Los_Angeles)', '2026-03-08T03:00:00.000Z'],
    ['Mar 9, 7pm (America/Los_Angeles)', '2026-03-10T02:00:00.000Z'],
    ['7pm (Not/AZone)', '2026-03-01T19:00:00.000Z'],
  ])('reads %j as %s (AC1, AC3)', (text, iso) => {
    expect(limitUntil(text, NOW)).toBe(iso);
  });

  it('12am is hour 0, 12pm hour 12; a time not after now is tomorrow (AC2)', () => {
    const morning = new Date('2026-03-01T06:00:00Z');
    expect(limitUntil('12pm', morning)).toBe('2026-03-01T12:00:00.000Z');
    expect(limitUntil('12am', morning)).toBe('2026-03-02T00:00:00.000Z');
    expect(limitUntil('12:15am', morning)).toBe('2026-03-02T00:15:00.000Z');
    // Exactly now is not after now.
    expect(limitUntil('12pm', NOW)).toBe('2026-03-02T12:00:00.000Z');
    expect(limitUntil('11am', NOW)).toBe('2026-03-02T11:00:00.000Z');
    // Today is the zone's date: 02:00 UTC on Mar 2 is still Mar 1, 18:00 in Los Angeles.
    expect(limitUntil('7pm (America/Los_Angeles)', new Date('2026-03-02T02:00:00Z'))).toBe(
      '2026-03-02T03:00:00.000Z',
    );
    // Across the year end.
    expect(limitUntil('1am', new Date('2026-12-31T23:00:00Z'))).toBe('2027-01-01T01:00:00.000Z');
  });

  it('a month and day more than a day back is next year; within the last day, this year (AC2)', () => {
    expect(limitUntil('Feb 27, 7pm', NOW)).toBe('2027-02-27T19:00:00.000Z');
    expect(limitUntil('Feb 28, 7pm', NOW)).toBe('2026-02-28T19:00:00.000Z');
    expect(limitUntil('Feb 29, 7pm', new Date('2027-12-01T00:00:00Z'))).toBe(
      '2028-02-29T19:00:00.000Z',
    );
  });

  it('anything it cannot read is no known time (AC3)', () => {
    for (const t of [
      '13pm',
      '0pm',
      '0am',
      '7:60pm',
      '7pm:30',
      'Feb 30, 7pm',
      'Apr 31, 7pm',
      'Feb 29, 7pm', // 2026 is not a leap year
      'Nov 0, 7pm',
      'November 11, 7pm',
      '19:00',
      '7',
      'Mon',
      'soon',
      '7pm tomorrow',
      'in 3 hours',
      '',
      null,
      undefined,
    ]) {
      expect(limitUntil(t, NOW)).toBeNull();
    }
  });

  it('a models.limit record with a worded reset carries its time (AC6)', () => {
    const r = limitRecord('fable', 'Fable limit reached ∙ resets 7pm (UTC)');
    const until = Date.parse(r.until ?? '');
    expect(until).toBeGreaterThan(Date.now());
    expect(until - Date.now()).toBeLessThanOrEqual(24 * 3600 * 1000);
    expect(new Date(until).getUTCHours()).toBe(19);
    expect(limitRecord('fable', 'Fable limit reached ∙ resets Mon').until).toBeNull();
  });

  // Ticket 0497: the real message ends its sentence with a period after the zone.
  const REAL = "You've hit your Fable limit · resets Dec 16, 1pm (America/Los_Angeles).";
  it('reads the real fable message, trailing period and all (ticket 0497 AC1)', () => {
    const want = {
      limit: 'usage limit',
      resetsAt: 'Dec 16, 1pm (America/Los_Angeles)',
      model: 'fable',
    };
    expect(
      claudeLimit(
        `starting
${REAL}
`,
        null,
      ),
    ).toEqual(want);
    expect(claudeLimit('', error(REAL))).toEqual(want);
    expect(limitUntil(want.resetsAt, new Date('2026-12-13T20:00:00Z'))).toBe(
      '2026-12-16T21:00:00.000Z',
    );
  });

  const real = (reset: string, now: string) =>
    limitUntil(
      claudeLimit(`You've hit your Fable limit · resets ${reset}`, null)?.resetsAt,
      new Date(now),
    );

  it('a models.limit record of the real message carries its time (ticket 0497 AC2)', () => {
    // The next whole hour at least an hour ahead, printed the way Claude prints it.
    const at = Math.ceil((Date.now() + 3_600_000) / 3_600_000) * 3_600_000;
    const text = `You've hit your Fable limit · resets ${pacific(at)} (America/Los_Angeles).`;
    expect(limitRecord('fable', text).until).toBe(new Date(at).toISOString());
  });

  it('a reset just after a DST change takes the new offset (ticket 0497 AC3)', () => {
    // 2026-03-08 02:00 Los Angeles springs to PDT (-7); 2026-11-01 02:00 falls back to PST (-8).
    expect(real('Mar 8, 3am (America/Los_Angeles).', '2026-03-07T20:00:00Z')).toBe(
      '2026-03-08T10:00:00.000Z',
    );
    expect(real('Nov 1, 3am (America/Los_Angeles).', '2026-10-31T20:00:00Z')).toBe(
      '2026-11-01T11:00:00.000Z',
    );
  });

  it('a reset in early January read in late December is next year (ticket 0497 AC4)', () => {
    expect(real('Jan 2, 1pm (America/Los_Angeles).', '2026-12-30T20:00:00Z')).toBe(
      '2027-01-02T21:00:00.000Z',
    );
    // A reset that passed an hour ago across the year end is last year's, not a year away.
    expect(real('Dec 31, 11pm (America/Los_Angeles).', '2027-01-01T08:00:00Z')).toBe(
      '2027-01-01T07:00:00.000Z',
    );
  });

  it('an unreadable variant of the real message is no known time (ticket 0497 AC5)', () => {
    for (const reset of ['Dec 16, 13pm (America/Los_Angeles).', 'Monday 1pm.', 'soon.']) {
      expect(real(reset, '2026-12-13T20:00:00Z')).toBeNull();
    }
  });

  it('never reads a result that is not an error', () => {
    const text = 'I hit the rate limit, resets 3pm. Claude AI usage limit reached|1764000000';
    expect(claudeLimit('', { isError: false, result: text })).toBeNull();
    expect(claudeLimit(undefined, { isError: null, result: text })).toBeNull();
  });

  it('an unreachable API is not a limit', () => {
    expect(claudeLimit("API Error: Can't reach the API server (ENOTFOUND)", null)).toBeNull();
  });

  it('an ordinary failed or idle exit is no limit', () => {
    expect(
      claudeLimit('Error: ENOENT: no such file\n    at line 429', error('tool failed')),
    ).toBeNull();
    expect(claudeLimit('', null)).toBeNull();
    expect(claudeLimit(undefined, undefined)).toBeNull();
  });
});

describe('apiUnreachable (ticket 0180 AC6)', () => {
  it.each([
    'getaddrinfo ENOTFOUND api.anthropic.com',
    'connect ECONNREFUSED 127.0.0.1:443',
    'read ECONNRESET',
    'connect ETIMEDOUT 1.2.3.4:443',
    "API Error: Can't reach the API server (ENOTFOUND)",
    'API Error: 500 {"type":"error","error":{"type":"api_error","message":"Internal server error"}}',
    'Error: 503 Service Unavailable',
    'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
  ])('finds %j in stderr and in an error result', (text) => {
    expect(apiUnreachable(`starting\n${text}\n`, null)).toBe(text);
    expect(apiUnreachable('', error(text))).toBe(text);
  });

  it('never reads a result that is not an error, nor an ordinary exit', () => {
    const text = 'The server said ECONNRESET and was overloaded, API Error: 500';
    expect(apiUnreachable('', { isError: false, result: text })).toBeNull();
    expect(apiUnreachable(undefined, { isError: null, result: text })).toBeNull();
    expect(
      apiUnreachable('Error: ENOENT: no such file\n    at line 500', error('tool failed')),
    ).toBeNull();
    expect(apiUnreachable('5-hour limit reached ∙ resets 3pm', null)).toBeNull();
  });
});

describe('claudeSignedOut (ticket 0037 AC1)', () => {
  const full =
    'Failed to authenticate. API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has expired. ..."}} · Please run /login';
  it.each([
    full,
    'failed to authenticate',
    'Error: OAuth token has been revoked',
    'OAUTH TOKEN EXPIRED',
    '{"type":"Authentication_Error"}',
    'Invalid API key · Fix external API key',
    'PLEASE RUN /LOGIN',
    'API Error: 401 Unauthorized',
    'Unauthorized (HTTP 401)',
  ])('finds %j in stderr and in an error result, case-insensitively', (text) => {
    expect(claudeSignedOut(`starting\n  ${text}  \n`, null)).toBe(text);
    expect(claudeSignedOut('', error(text))).toBe(text);
  });

  it('never reads a result that is not an error, nor a bare 401, nor a limit or an outage', () => {
    for (const text of ['The API returned 401 here', 'Please run /login to continue']) {
      expect(claudeSignedOut('', { isError: false, result: text })).toBeNull();
      expect(claudeSignedOut(undefined, { isError: null, result: text })).toBeNull();
    }
    expect(claudeSignedOut('Error: 401 at line 401', error('tool failed'))).toBeNull();
    expect(
      claudeSignedOut(`401 ${'x'.repeat(60)} unauthorized`, error('an OAuth token was used')),
    ).toBeNull();
    for (const text of [
      '5-hour limit reached ∙ resets 3pm',
      'API Error: 429 Too Many Requests',
      'getaddrinfo ENOTFOUND api.anthropic.com',
      'API Error: 500 {"type":"error","error":{"type":"api_error","message":"Internal server error"}}',
    ]) {
      expect(claudeSignedOut(text, error(text)), text).toBeNull();
    }
    expect(claudeSignedOut('', null)).toBeNull();
    expect(claudeSignedOut(undefined, undefined)).toBeNull();
  });
});
