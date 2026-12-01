/**
 * What `findDuplicates` would have matched over an exported list of tickets (ticket 0285):
 * `node scripts/duplicate-report.ts <snapshot.json>`, the file a JSON array of the `.ticket` of
 * `orch ticket show <id> --json`. Each ticket is matched against every earlier ticket of its
 * repository whatever its status (historical status is unknown, so an upper bound). A match is a
 * recorded duplicate when the two are linked by `duplicateOf`, directly or to the same target.
 * Reads only the file; never opens the store.
 */
import { readFileSync } from 'node:fs';

import { findDuplicates } from '../src/core/ticket-duplicates.ts';
import { ticketKey } from '../src/core/tickets.ts';

interface Row {
  id: number;
  repo: string;
  title: string;
  body: string | null;
  duplicateOf: number | null;
}

const file = process.argv[2];
if (!file) {
  console.error('Usage: node scripts/duplicate-report.ts <snapshot.json>');
  process.exit(2);
}
const rows = (JSON.parse(readFileSync(file, 'utf8')) as Row[]).sort((a, b) => a.id - b.id);
const target = (r: Row): number => r.duplicateOf ?? r.id;
const linked = (a: Row, b: Row): boolean =>
  a.duplicateOf === b.id ||
  b.duplicateOf === a.id ||
  (a.duplicateOf !== null && target(a) === target(b));
const pair = (a: Row, b: Row) => `${ticketKey(a.id)} -> ${ticketKey(b.id)}`;

const byId = new Map(rows.map((r) => [r.id, r]));
const matched: string[] = [];
const falsePositives: string[] = [];
const matchedPairs = new Set<string>();
let linkedMatches = 0;
rows.forEach((t, i) => {
  const earlier = rows.slice(0, i).filter((e) => e.repo === t.repo);
  for (const m of findDuplicates(t, earlier)) {
    const e = byId.get(m.id);
    if (!e) continue;
    const line = `${pair(t, e)} (${m.key}): "${t.title}" / "${e.title}"`;
    matched.push(line);
    matchedPairs.add(pair(t, e));
    if (linked(t, e)) linkedMatches += 1;
    else falsePositives.push(line);
  }
});
const recorded = rows.flatMap((r) => {
  const of = r.duplicateOf === null ? undefined : byId.get(r.duplicateOf);
  return of ? [r.id > of.id ? pair(r, of) : pair(of, r)] : [];
});
const missed = recorded.filter((p) => !matchedPairs.has(p));

console.log(
  `Snapshot: ${String(rows.length)} tickets, ${String(recorded.length)} recorded duplicates`,
);
console.log(`Matched pairs: ${String(matched.length)}`);
console.log(`Matched pairs linked by duplicateOf: ${String(linkedMatches)}`);
console.log(`Recorded duplicates caught: ${String(recorded.length - missed.length)}`);
console.log(`False positives: ${String(falsePositives.length)}`);
for (const l of falsePositives) console.log(`  ${l}`);
console.log(`Recorded duplicates missed: ${String(missed.length)}`);
for (const p of missed) console.log(`  ${p}`);
