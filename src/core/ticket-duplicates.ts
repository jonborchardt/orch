/**
 * Deterministic duplicate keys for tickets (decision 2026-12-01-deterministic-ticket-duplicates):
 * a normalised title, `path:line` references, and `file > test name` references. Pure: no I/O,
 * no similarity score, no model call. Any one shared key is a match.
 */

export interface DuplicateCandidate {
  title: string;
  body: string | null;
}

export interface DuplicateMatch {
  /** The existing ticket's id. */
  id: number;
  /** The key both share, as shown to people: `title`, `path:line a/b.ts:21`, `test a.ts > x`. */
  key: string;
}

/**
 * Lower case; ticket numbers (`0205`, `#205`, `ticket 205`), run numbers (`run 3`, `attempt 2`,
 * `round 2`) and job ids (`job-<hex>`) removed; punctuation removed; whitespace collapsed.
 */
export function normaliseTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/\bjob-[0-9a-f]+\b/g, ' ')
    .replace(/\b(?:ticket|run|attempt|round)\s*#?\d+\b/g, ' ')
    .replace(/#\d+\b/g, ' ')
    .replace(/\b\d{4}\b/g, ' ')
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** `\` read as `/`, case folded, a leading `./` or `/` dropped; null unless it names a file. */
function filePath(raw: string): string | null {
  const p = raw
    .replace(/\\/g, '/')
    .toLowerCase()
    .replace(/^(?:\.\/|\/)+/, '');
  return /(?:^|\/)[^/]*[^/.]\.[a-z][a-z0-9]*$/.test(p) ? p : null;
}

/** Equal, or one is a `/`-boundary suffix of the other (`a.spec.ts` and `e2e/a.spec.ts`). */
export function samePath(a: string, b: string): boolean {
  return a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
}

const PATH = String.raw`[\w.\-\\/]+`;

/** Every `path:line` in the text, as `path:line` strings. */
export function pathLines(text: string): { path: string; line: number }[] {
  const out: { path: string; line: number }[] = [];
  for (const m of text.matchAll(new RegExp(`(${PATH}):(\\d+)`, 'g'))) {
    const path = filePath(m[1] ?? '');
    if (path) out.push({ path, line: Number(m[2]) });
  }
  return out;
}

/** Every `file > test > name` (or Playwright's `›`) reference; a `:line:col` after the file is ignored. */
export function testRefs(text: string): { path: string; test: string }[] {
  const out: { path: string; test: string }[] = [];
  for (const m of text.matchAll(new RegExp(`(${PATH})(?::\\d+)*[ \\t]*[>›]([^\\n\`]+)`, 'g'))) {
    const path = filePath(m[1] ?? '');
    const test = (m[2] ?? '')
      .split(/[>›]/)
      .map((s) => s.replace(/\s+/g, ' ').trim().toLowerCase())
      .filter(Boolean)
      .join(' > ');
    if (path && test) out.push({ path, test });
  }
  return out;
}

function keys(t: DuplicateCandidate) {
  const text = `${t.title}\n${t.body ?? ''}`;
  return { title: normaliseTitle(t.title), lines: pathLines(text), tests: testRefs(text) };
}

/** The key `a` and `b` share, or null. Title first, then `path:line`, then test references. */
function shared(a: ReturnType<typeof keys>, b: ReturnType<typeof keys>): string | null {
  if (a.title !== '' && a.title === b.title) return 'title';
  for (const x of a.lines) {
    const y = b.lines.find((r) => r.line === x.line && samePath(x.path, r.path));
    if (y) return `path:line ${y.path}:${String(y.line)}`;
  }
  for (const x of a.tests) {
    const y = b.tests.find((r) => r.test === x.test && samePath(x.path, r.path));
    if (y) return `test ${y.path} > ${y.test}`;
  }
  return null;
}

/** The existing tickets `candidate` shares a key with, in the order given, one match each. */
export function findDuplicates(
  candidate: DuplicateCandidate,
  existing: readonly (DuplicateCandidate & { id: number })[],
): DuplicateMatch[] {
  const mine = keys(candidate);
  return existing.flatMap((t) => {
    const key = shared(mine, keys(t));
    return key === null ? [] : [{ id: t.id, key }];
  });
}
