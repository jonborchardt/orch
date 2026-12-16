/**
 * The public Markdown (`README.md` and `docs/**`) carries no personal absolute path, and every
 * relative link in it resolves: the file exists, and a `#fragment` into a Markdown file names a
 * heading (GitHub's slug rules) or an `<a id>`/`<a name>` anchor in it.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { installRoot } from '../src/core/paths.ts';

const root = installRoot();

/** A home directory with a real name, or a checkout root under a `github` folder. */
const PERSONAL_PATH = [
  /\b[a-z]:[\\/]users[\\/](?!<)[^\\/\s<>`]+/i,
  /\b[a-z]:[\\/]github/i,
  /(^|[\s`'"(])\/[a-z]\/github/i,
  /\/Users\/[A-Za-z]+\//,
];

function personalPaths(text: string): string[] {
  return text.split('\n').filter((line) => PERSONAL_PATH.some((re) => re.test(line)));
}

/** The lines of `text`, with fence lines and fenced code blanked. */
function outsideFences(text: string): string[] {
  let fenced = false;
  return text.split('\n').map((line) => {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      return '';
    }
    return fenced ? '' : line;
  });
}

/** Lines outside fenced code blocks, with inline code spans blanked. */
function prose(text: string): string[] {
  return outsideFences(text).map((line) => line.replace(/(`+)[^`]*?\1/g, ''));
}

/** GitHub's heading anchor: plain text, lower case, punctuation dropped, spaces to hyphens. */
function slug(heading: string): string {
  return heading
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

function anchors(text: string): Set<string> {
  const out = new Set<string>();
  const seen = new Map<string, number>();
  for (const line of outsideFences(text)) {
    const heading = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      const base = slug(heading[1] ?? '');
      const n = seen.get(base) ?? 0;
      seen.set(base, n + 1);
      out.add(n === 0 ? base : `${base}-${String(n)}`);
    }
    for (const m of line.matchAll(/<a\s+(?:id|name)="([^"]+)"/g)) out.add(m[1] ?? '');
  }
  return out;
}

/** Each broken relative link in `file` (absolute path) as `target: why`. */
function brokenLinks(file: string, text: string): string[] {
  const broken: string[] = [];
  for (const line of prose(text)) {
    for (const m of line.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
      const target = m[1] ?? '';
      if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
      const hash = target.indexOf('#');
      let path: string;
      let fragment: string;
      try {
        path = decodeURI(hash < 0 ? target : target.slice(0, hash));
        fragment = hash < 0 ? '' : decodeURIComponent(target.slice(hash + 1));
      } catch {
        broken.push(`${target}: bad URL encoding`);
        continue;
      }
      const dest = path === '' ? file : resolve(dirname(file), path);
      if (!existsSync(dest)) {
        broken.push(`${target}: no such file`);
        continue;
      }
      if (fragment && dest.endsWith('.md')) {
        const targetText = dest === file ? text : readFileSync(dest, 'utf8');
        if (!anchors(targetText).has(fragment)) broken.push(`${target}: no such anchor`);
      }
    }
  }
  return broken;
}

function markdownFiles(): string[] {
  const docs = (readdirSync(join(root, 'docs'), { recursive: true }) as string[])
    .filter((f) => f.endsWith('.md'))
    .map((f) => join(root, 'docs', f));
  return [join(root, 'README.md'), ...docs];
}

describe('personal paths', () => {
  it('flags a home directory or a checkout root, not a placeholder', () => {
    for (const bad of [
      'see C:\\Users\\Someone\\x',
      'built in E:\\github2\\x',
      '`cd /e/github2/x`',
      'F:\\github\\x',
      'c:/users/someone/x',
      'open /Users/Someone/x',
    ]) {
      expect(personalPaths(bad), bad).toEqual([bad]);
    }
    for (const ok of [
      'C:\\Users\\<name>\\x',
      '`<home>\\AppData`',
      'D:\\backups\\orch.tar.gz',
      '`cd /e/<checkout>` hands Node `E:\\<checkout>`',
      '%LOCALAPPDATA%\\orch',
      'github.com/jonborchardt/orch',
    ]) {
      expect(personalPaths(ok), ok).toEqual([]);
    }
  });

  it('none in README.md or docs/', () => {
    const found = markdownFiles().flatMap((f) =>
      personalPaths(readFileSync(f, 'utf8')).map((line) => `${relative(root, f)}: ${line}`),
    );
    expect(found).toEqual([]);
  });
});

describe('relative links', () => {
  it('slugs headings the way GitHub does', () => {
    expect(slug('A real run: ticket 0370 to PR #296')).toBe('a-real-run-ticket-0370-to-pr-296');
    expect(slug('What `orch` automates and enforces')).toBe('what-orch-automates-and-enforces');
    expect(slug('Several Claude sessions on one repository (maxChildren)')).toBe(
      'several-claude-sessions-on-one-repository-maxchildren',
    );
    expect([...anchors('# A\n## A\n```\n# B\n```\n<a id="c"></a>\n')]).toEqual(['a', 'a-1', 'c']);
  });

  it('flags a missing file or a missing anchor, and skips code and URLs', () => {
    const readme = join(root, 'README.md');
    const text = [
      '# Top',
      '[ok](docs/workflow.md) [ok](#top) [ok](docs/landscape.md#named-comparisons)',
      '[gone](docs/no-such-page.md) [gone](#nowhere) [gone](docs/workflow.md#no-such-heading)',
      '[bad](100%.md) [web](https://example.com/x.md#y) `[code](missing.md)`',
      '```',
      '[fenced](missing.md)',
      '```',
    ].join('\n');
    expect(brokenLinks(readme, text)).toEqual([
      'docs/no-such-page.md: no such file',
      '#nowhere: no such anchor',
      'docs/workflow.md#no-such-heading: no such anchor',
      '100%.md: bad URL encoding',
    ]);
  });

  it('none broken in README.md or docs/', () => {
    const found = markdownFiles().flatMap((f) =>
      brokenLinks(f, readFileSync(f, 'utf8')).map((b) => `${relative(root, f)}: ${b}`),
    );
    expect(found).toEqual([]);
  });
});
