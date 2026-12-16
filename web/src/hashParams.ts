/**
 * A listing page's filters, kept in its URL hash (`#/jobs?show=…`, ticket 0007; `#/tickets`,
 * `#/runs`, `#/usage`, ticket 0516). The filters are App session state: a fresh load reads the
 * URL, a `hashchange` to the page with parameters overwrites them, and one to the bare page keeps
 * them and replaces the URL with them. The page's own changes replace the URL (no history entry,
 * no hashchange), only while the route is that page. A value the parse drops is dropped from the
 * URL too.
 */
import { useEffect, useRef, useState } from 'react';

export interface HashPage<T extends object> {
  /** The list route without a query, for example `#/jobs`. */
  path: string;
  /** The query keys the page owns; a URL with none of them is the bare page. */
  keys: readonly string[];
  defaults: T;
  /** Absent or unknown values take their defaults. */
  parse: (p: URLSearchParams) => T;
  /** The query for these values, defaults left out. */
  query: (v: T) => URLSearchParams;
}

const PAGE = /^(#\/[a-z]+)\/?(?:\?(.*))?$/;

/** The page's list route, with or without a query (not a page under it, like `#/jobs/<id>`). */
export function onPage<T extends object>(page: HashPage<T>, hash: string): boolean {
  return PAGE.exec(hash)?.[1] === page.path;
}

/** The page's parameters in this hash, or null when it carries none of them (the bare page). */
export function pageParams<T extends object>(
  page: HashPage<T>,
  hash: string,
): URLSearchParams | null {
  const m = PAGE.exec(hash);
  if (m?.[1] !== page.path) return null;
  const p = new URLSearchParams(m[2] ?? '');
  return page.keys.some((k) => p.has(k)) ? p : null;
}

/** The page URL for these values, defaults left out: exactly `path` when all are defaults. */
export function pageHash<T extends object>(page: HashPage<T>, v: T): string {
  const query = page.query(v).toString();
  return query ? `${page.path}?${query}` : page.path;
}

/** Whether the URL holds a parameter the parse dropped or changed (a bad or default value). */
function dropped<T extends object>(page: HashPage<T>, p: URLSearchParams, v: T): boolean {
  const kept = page.query(v);
  return page.keys.some((k) => p.get(k) !== kept.get(k));
}

const replace = (hash: string) => {
  window.history.replaceState(window.history.state, '', hash);
};

/** A text field's URL write waits this long after the last keystroke. */
export const TEXT_WRITE_MS = 400;

/** The page's filters and their URL; `page` is a module constant. */
export function useHashParams<T extends object>(page: HashPage<T>) {
  const [value, setValue] = useState<T>(() => {
    const p = pageParams(page, window.location.hash);
    return p ? page.parse(p) : page.defaults;
  });
  const current = useRef(value);
  const pending = useRef<number | undefined>(undefined);

  const cancel = () => {
    window.clearTimeout(pending.current);
    pending.current = undefined;
  };
  const write = () => {
    cancel();
    if (onPage(page, window.location.hash)) replace(pageHash(page, current.current));
  };
  useEffect(() => {
    const opened = pageParams(page, window.location.hash);
    if (opened && dropped(page, opened, current.current)) write();
    const on = () => {
      cancel(); // A pending text write never rewrites the new route's URL.
      const hash = window.location.hash;
      if (!onPage(page, hash)) return;
      const p = pageParams(page, hash);
      if (p) {
        current.current = page.parse(p);
        setValue(current.current);
        if (dropped(page, p, current.current)) write();
      } else if (pageHash(page, current.current) !== page.path) {
        write();
      }
    };
    window.addEventListener('hashchange', on);
    return () => {
      window.removeEventListener('hashchange', on);
      cancel();
    };
  }, [page]); // `write` and `cancel` read only refs

  /** Apply a change; a text field (`debounce`) writes the URL later, the rest at once. */
  const change = (patch: Partial<T>, debounce = false) => {
    current.current = { ...current.current, ...patch };
    setValue(current.current);
    if (!debounce) {
      write();
      return;
    }
    cancel();
    pending.current = window.setTimeout(write, TEXT_WRITE_MS);
  };
  /** Land a pending text write now (blur, and before a row opens its page). */
  const flush = () => {
    if (pending.current !== undefined) write();
  };
  return { value, change, flush, href: pageHash(page, value) };
}
