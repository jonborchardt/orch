import { describe, expect, it } from 'vitest';

import { scrub } from '../src/core/scrub.ts';

// Fixtures are assembled from parts so they are obviously fake and no scanner reads them as keys.
const A = (n: number): string => 'a1B2'.repeat(Math.ceil(n / 4)).slice(0, n);
const PEM = (label: string): string => ['-----BEGIN', label, 'KEY-----'].join(' ');
const PEM_END = (label: string): string => ['-----END', label, 'KEY-----'].join(' ');

function redacts(before: string, secret: string, after: string): void {
  const out = scrub(`${before}${secret}${after}`);
  expect(out).toBe(`${before}[REDACTED]${after}`);
  expect(out).not.toContain(secret);
}

describe('scrub', () => {
  it('redacts a whole PEM private key block and keeps the text around it', () => {
    const block = `${PEM('RSA PRIVATE')}\n${A(64)}\n${A(20)}\n${PEM_END('RSA PRIVATE')}`;
    redacts('key:\n', block, '\ndone');
  });

  it('redacts a PEM private key with no END line to the end of the text', () => {
    redacts('cat id:\n', `${PEM('OPENSSH PRIVATE')}\n${A(70)}\nmore`, '');
  });

  it('redacts prefixed tokens', () => {
    const cases = [
      'AKIA' + 'ABCDEFGH23456789',
      'ASIA' + 'ZYXWVUTS98765432',
      'ghp_' + A(36),
      'ghs_' + A(36),
      'github_pat_' + A(22) + '_' + A(40),
      'sk-' + 'proj-' + A(40),
      'xoxb-' + '1234-5678-' + A(24),
      'AIza' + A(35),
      'sk_' + 'live_' + A(24),
      'sk_' + 'test_' + A(24),
      'rk_' + 'live_' + A(24),
      'eyJ' + A(20) + '.' + 'eyJ' + A(30) + '.' + A(43),
    ];
    for (const secret of cases) redacts('got ', secret, ' ok');
  });

  it('redacts the value after Bearer, Basic, or Token and keeps the keyword', () => {
    expect(scrub(`Authorization: Bearer ${A(30)}.x`)).toBe('Authorization: Bearer [REDACTED]');
    expect(scrub('Authorization: Basic ' + 'dXNlcjpwYXNz=')).toBe(
      'Authorization: Basic [REDACTED]',
    );
    expect(scrub(`header token ${A(40)} sent`)).toBe('header token [REDACTED] sent');
    expect(scrub('Authorization: Basic dXNlcjpwYXNz')).toBe('Authorization: Basic [REDACTED]');
  });

  it('redacts credential-named name=value pairs and keeps the name', () => {
    expect(scrub(`--api_key=${A(20)} next`)).toBe('--api_key=[REDACTED] next');
    expect(scrub(`MY_SECRET=${A(12)}`)).toBe('MY_SECRET=[REDACTED]');
    expect(scrub(`url?access-token=${A(16)}&page=2`)).toBe('url?access-token=[REDACTED]&page=2');
    expect(scrub(`DB_PASSWORD=hunter2hunter2;x=1`)).toBe('DB_PASSWORD=[REDACTED];x=1');
    expect(scrub(`"privateKey=${A(10)}"`)).toBe('"privateKey=[REDACTED]"');
  });

  it('redacts a quoted name=value pair and keeps the quotes', () => {
    expect(scrub(`API_KEY="${A(12)}"`)).toBe('API_KEY="[REDACTED]"');
    expect(scrub(`export SECRET_KEY="${A(12)}" && run`)).toBe(
      'export SECRET_KEY="[REDACTED]" && run',
    );
    expect(scrub(`PASSWORD='hunter2 hunter2'`)).toBe(`PASSWORD='[REDACTED]'`);
    expect(scrub('password="p@ss\\"word123" next')).toBe('password="[REDACTED]" next');
  });

  it('redacts an INI-style name = value pair and keeps the spacing', () => {
    expect(scrub(`aws_secret_access_key = ${A(40)}\nregion = us-east-1`)).toBe(
      'aws_secret_access_key = [REDACTED]\nregion = us-east-1',
    );
  });

  it('stays linear on long runs of name characters', () => {
    const run = 'secret'.repeat(50000);
    for (const text of [run, `"${run}`, `${run}=`, `"${run}": `]) {
      const start = performance.now();
      expect(scrub(text)).toBe(text);
      expect(performance.now() - start).toBeLessThan(500);
    }
  });

  it('stays linear on long runs of each token prefix', () => {
    const prefixes = ['-eyJ', 'eyJ', '-sk-', 'sk-', '-xoxb-', 'xoxb-', '-AIza', 'AIza', 'ghp_'];
    const more = ['Bearer ', 'Basic ', 'Token ', '-----BEGIN PRIVATE KEY-----', '-----BEGIN '];
    for (const prefix of [...prefixes, ...more, 'password="', '"a": "', 'a="\\x']) {
      const text = prefix.repeat(Math.ceil(250000 / prefix.length));
      const start = performance.now();
      scrub(text);
      expect(performance.now() - start, prefix).toBeLessThan(500);
    }
    const start = performance.now();
    scrub('-eyJ'.repeat(50000));
    expect(performance.now() - start).toBeLessThan(500);
  });

  it('redacts credential-named "name": "value" pairs and keeps the name and quotes', () => {
    expect(scrub(`{"client_secret": "${A(24)}", "id": 3}`)).toBe(
      '{"client_secret": "[REDACTED]", "id": 3}',
    );
    expect(scrub(`"Passphrase":"${A(8)}"`)).toBe('"Passphrase":"[REDACTED]"');
  });

  it('keeps JSON valid', () => {
    const json = JSON.stringify({
      user: 'me',
      refresh_token: `${A(10)}\\"${A(10)}`,
      nested: { apiKey: A(32), count: 4 },
    });
    const parsed = JSON.parse(scrub(json)) as {
      user: string;
      refresh_token: string;
      nested: { apiKey: string; count: number };
    };
    expect(parsed).toEqual({
      user: 'me',
      refresh_token: '[REDACTED]',
      nested: { apiKey: '[REDACTED]', count: 4 },
    });
  });

  it('is idempotent', () => {
    const once = scrub(`api_key=ghp_${A(36)} Bearer ${A(20)}= "secret": "${A(9)}"`);
    expect(scrub(once)).toBe(once);
  });

  it('leaves ordinary text unchanged', () => {
    const survivors = [
      'commit 3f786850e387550fdab836ed7e6dc881de23001b',
      'at 3f78685 on main',
      'src/core/scrub.ts:12:3',
      'mode=fast',
      'token count: 12',
      'Basic authentication required',
      'Bearer of bad news',
      'password: required',
      'token=abc',
      'Please enter your password to continue.',
      'the secret is out',
      'risk-assessment task-runner',
      'Tests  12 passed | 1 skipped (13)',
    ];
    for (const s of survivors) expect(scrub(s)).toBe(s);
  });
});
