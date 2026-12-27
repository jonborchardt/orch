/**
 * A repository's short alias (decision 2026-12-27-repository-aliases): the last `/` segment of
 * its identity, lowercase; on a collision the first free `<name>2`, `<name>3`, ... Pure: the
 * caller passes every alias already taken, and stores the result once; it never changes.
 */
export function repoAlias(identity: string, taken: Iterable<string>): string {
  const name = identity.slice(identity.lastIndexOf('/') + 1).toLowerCase();
  const used = new Set([...taken].map((a) => a.toLowerCase()));
  if (!used.has(name)) return name;
  for (let n = 2; ; n++) if (!used.has(`${name}${String(n)}`)) return `${name}${String(n)}`;
}
