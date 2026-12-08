// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { ThemeProvider } from '@mui/material';
import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import tourDoc from '../../docs/tour.md?raw';
import { App } from './App.tsx';
import { STAGES } from './format.ts';
import { jobHref } from './tabs.ts';
import tourSource from './Tour.tsx?raw';
import iconsSource from './tourIcons.tsx?raw';
import readsSource from './tourReads.tsx?raw';
import { theme } from './theme.ts';
import { MODELS, REFERENCE } from './tour/reference.ts';
import { GROUPS, REGISTRY, SLIDES } from './tour/slides.ts';

configure({ asyncUtilTimeout: 10_000 });

/**
 * The thirteen slides in order: the six of ticket 0392, the three of the Landscape group (ticket
 * 0394), then the four of Boundaries and use (ticket 0395). The headlines are read from `SLIDES`,
 * never pinned here.
 */
const OPENING = [
  'beyond-coding',
  'what-orch-is',
  'already-operating',
  'how-it-works',
  'more-than-a-prompt',
  'what-it-records',
];
const LANDSCAPE = ['landscape', 'alternatives', 'assurance-alternatives'];
/** The Boundaries and use group (ticket 0395). */
const BOUNDARY_IDS = ['guarantees-end', 'using-orch', 'delivery-data', 'what-changes'];
/**
 * The carried-over slides tickets 0392, 0394 and 0395 removed: each address now opens the first
 * slide.
 */
const REMOVED = [
  'problem',
  'orch-is',
  'stage-flow',
  'roles',
  'records',
  'gates',
  'differs',
  'day-to-day',
  'results',
  'non-goals',
  'next',
];
const titled = (id: string): [string, string] => [id, SLIDES.find((s) => s.id === id)?.title ?? ''];
const CARRIED: [id: string, title: string][] = [...OPENING, ...LANDSCAPE, ...BOUNDARY_IDS].map(
  titled,
);
const IDS = CARRIED.map(([id]) => id);
const TITLES = CARRIED.map(([, title]) => title);
const titleOf = (id: string) => CARRIED.find(([i]) => i === id)?.[1] ?? '';
const N = String(CARRIED.length);
/** The one job, and the other ids, behind the "example" links of what-it-records. */
const EXAMPLE_JOB = 'job-16793858';
const PR = 'https://github.com/jonborchardt/orch/pull/281';
/** The two links out of what-changes (ticket 0395). */
const REPO_URL = 'https://github.com/jonborchardt/orch';
const LANDSCAPE_URL = 'https://github.com/jonborchardt/orch/blob/main/docs/landscape.md';

// A populated database as the API would describe it: a controller working a ticket of a named
// repository, a job, a ticket, and a needs-you item.
const REPO = 'github.com/acme/alpha';
const JOB = 'job-0000000a';
const TICKET_KEY = '0007';
const JOB_TITLE = 'Choose a way';
const TICKET_TITLE = 'Merged with boxes left';
const SESSION = 'claude-session-one';
const REBUILD = 'built from aaaaaaa, main is at bbbbbbb';
const NAMED = [REPO, JOB, JOB_TITLE, TICKET_TITLE, SESSION];
const POPULATED: Record<string, unknown> = {
  '/api/runner': {
    controllers: [
      {
        key: 'k1',
        scope: REPO,
        state: 'running',
        pid: 42,
        mode: 'queue',
        repo: null,
        startedAt: '2026-11-28T09:00:00.000Z',
        stop: { next: false, now: false },
        current: {
          ticket: TICKET_KEY,
          pick: 'ready',
          job: JOB,
          repo: REPO,
          stage: 'build',
          status: 'running',
          waiting: 'agent',
          childPid: null,
          childAlive: false,
        },
        inFlight: [],
        wait: null,
        next: 'Run the job through the factory, then take the next ready ticket.',
      },
    ],
    last: null,
    build: { builtFrom: 'a', head: 'b', upstream: null, stale: true, message: REBUILD },
    waiting: [],
    parked: [],
    questions: [],
  },
  '/api/home': {
    needs: [
      {
        kind: 'needs-human',
        repo: REPO,
        ref: JOB,
        title: JOB_TITLE,
        href: `#/jobs/${JOB}`,
        text: 'The job needs a decision from a person.',
        choices: [],
        finish: [],
      },
    ],
    dashboardStale: false,
  },
  '/api/jobs': [{ id: JOB, title: JOB_TITLE, repo: REPO, owner: { session: SESSION } }],
  '/api/tickets': [{ key: TICKET_KEY, title: TICKET_TITLE, repo: REPO }],
  '/api/repos': [REPO],
};

let fetched: ReturnType<typeof vi.fn>;
beforeEach(() => {
  window.location.hash = '#/tour';
  fetched = vi.fn((input: RequestInfo | URL) => {
    const url = (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
      .replace(/^https?:\/\/[^/]+/, '')
      .replace(/\?.*$/, '');
    return Promise.resolve(
      new Response(JSON.stringify(POPULATED[url] ?? []), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  });
  vi.stubGlobal('fetch', fetched);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Renders the App at `hash`; on the Tour, waits for its lazy chunk. */
async function mount(hash = '#/tour') {
  window.location.hash = hash;
  render(
    <ThemeProvider theme={theme} defaultMode="light">
      <App refreshMs={50} />
    </ThemeProvider>,
  );
  const main = screen.getByRole('main');
  if (hash.startsWith('#/tour')) {
    await within(main).findByRole('heading', { level: 1, name: 'Tour' });
  }
  return main;
}
const next = () => screen.getByRole('button', { name: 'Next' });
const previous = () => screen.getByRole('button', { name: 'Previous' });
/** The one slide heading shown, and the position text beside the buttons. */
function shown(main: HTMLElement) {
  // By selector: `main` is hidden from role queries while a dialog is open.
  const headings = main.querySelectorAll('h2');
  expect(headings).toHaveLength(1);
  return {
    title: headings[0]?.textContent,
    position: main.querySelector('[role="status"]')?.textContent,
  };
}
/** Waits until slide `id` is shown. */
async function showing(main: HTMLElement, id: string) {
  await waitFor(() => {
    expect(shown(main).title).toBe(titleOf(id));
  });
}
/** Opens slide `id` by its address, as a deep link or the navigator does. */
async function go(main: HTMLElement, id: string) {
  window.location.hash = `#/tour/${id}`;
  await showing(main, id);
}
/** Each slide's text and hrefs, opening every slide by its address. */
async function walk(main: HTMLElement) {
  const out: { text: string; hrefs: string[] }[] = [];
  for (const id of IDS) {
    await go(main, id);
    out.push({
      text: main.querySelector('section')?.textContent ?? '',
      hrefs: [...main.querySelectorAll('section [href]')].map((a) => a.getAttribute('href') ?? ''),
    });
  }
  return out;
}
/** A wide screen: every `min-width` media query matches (jsdom matches none by default). */
const wide = () => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('min-width'),
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  }));
};
const key = (k: string, init: KeyboardEventInit = {}, target: Element = document.body) =>
  fireEvent.keyDown(target, { key: k, ...init });

describe('Tour shell (tickets 0348, 0390)', () => {
  it('opens on slide 1 inside the app shell, with no current Sections tab', async () => {
    const main = await mount();
    expect(within(main).getByRole('heading', { level: 1, name: 'Tour' })).toBeInTheDocument();
    expect(shown(main)).toEqual({ title: TITLES[0], position: `1 of ${N}: ${TITLES[0] ?? ''}` });
    const nav = screen.getByRole('navigation', { name: 'Sections' });
    expect(within(nav).getAllByRole('link')).toHaveLength(7);
    expect(nav.querySelector('[aria-current]')).toBeNull();
    expect(within(nav).queryByText(/tour/i)).toBeNull();
    expect(document.title).toBe('Tour · orch');
    // Help stays on the tour.
    expect(screen.getByRole('button', { name: 'Help' })).toBeInTheDocument();
  });

  it('opens a slide by its address; #/tour and an unknown id open the first (AC2)', async () => {
    const main = await mount('#/tour/already-operating');
    expect(shown(main)).toEqual({
      title: titleOf('already-operating'),
      position: `3 of ${N}: ${titleOf('already-operating')}`,
    });
    cleanup();
    const first = await mount('#/tour');
    expect(shown(first).title).toBe(TITLES[0]);
    cleanup();
    const unknown = await mount('#/tour/no-such-slide');
    expect(shown(unknown).title).toBe(TITLES[0]);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(window.location.hash).toBe('#/tour/no-such-slide');
  });

  it('has the six opening slides, the Landscape group, then Boundaries and use, and a registry of 13 (ticket 0392 AC1, ticket 0394 AC1, ticket 0395 AC1)', async () => {
    expect(IDS).toHaveLength(13);
    expect(SLIDES.map((s) => s.id)).toEqual(IDS);
    expect(SLIDES.map((s) => s.title)).toEqual(TITLES);
    expect(new Set(IDS).size).toBe(IDS.length);
    for (const id of IDS) expect(id).toMatch(/^[a-z]+(?:-[a-z]+)*$/);
    for (const title of TITLES) expect(title).not.toBe('');
    const groups = ['Why', 'How', 'Landscape', 'Boundaries and use'];
    expect(GROUPS.map((g) => g.name)).toEqual(groups);
    expect(GROUPS.map((g) => g.slides.map((s) => s.id))).toEqual([
      OPENING.slice(0, 3),
      OPENING.slice(3),
      LANDSCAPE,
      BOUNDARY_IDS,
    ]);
    // Boundaries and use holds exactly its registry slides, in registry order.
    expect(REGISTRY.slice(-4).map((r) => [r.group, r.id])).toEqual(
      BOUNDARY_IDS.map((id) => ['Boundaries and use', id]),
    );
    // The registry: the opening slides lead it, in their groups, what-it-records after
    // more-than-a-prompt, then the Landscape group with its questions; no carried-over slide is
    // left, so the slides are the registry's.
    expect(REGISTRY).toHaveLength(13);
    expect(REGISTRY.map((r) => r.id)).toEqual(IDS);
    expect([...new Set(REGISTRY.map((r) => r.group))]).toEqual(groups);
    expect(REGISTRY.slice(0, 6).map((r) => [r.group, r.id])).toEqual(
      OPENING.map((id, i) => [i < 3 ? 'Why' : 'How', id]),
    );
    expect(REGISTRY.filter((r) => r.group === 'Landscape')).toEqual([
      { group: 'Landscape', id: 'landscape', question: 'What category of system is orch?' },
      {
        group: 'Landscape',
        id: 'alternatives',
        question: 'How does orch differ from orchestrators I already know?',
      },
      {
        group: 'Landscape',
        id: 'assurance-alternatives',
        question: 'How does it compare with coding agents and merge automation?',
      },
    ]);
    const registry = new Set(REGISTRY.map((r) => r.id));
    for (const id of REMOVED) expect(registry.has(id)).toBe(false);
    // docs/tour.md's table matches the registry row for row.
    const rows = [
      ...tourDoc.matchAll(/^\| ([A-Z][A-Za-z ]+?) +\| `([a-z-]+)` +\| (.+?) +\|$/gm),
    ].map((m) => ({ group: m[1], id: m[2], question: m[3] }));
    expect(rows).toEqual(REGISTRY);
    // A removed slide's address opens the first slide.
    for (const id of REMOVED) {
      expect(IDS).not.toContain(id);
      const main = await mount(`#/tour/${id}`);
      expect(shown(main).title).toBe(TITLES[0]);
      cleanup();
    }
  });

  it('moves one slide at a time with Next and Previous, each a history entry, disabled at the ends (AC15)', async () => {
    const main = await mount();
    expect(previous()).toBeDisabled();
    const length = window.history.length;
    for (const [i, [id, title]] of CARRIED.entries()) {
      if (i > 0) {
        // With the focus on Next, as from the keyboard: it moves to the new slide's heading.
        next().focus();
        fireEvent.click(next());
        await showing(main, id);
        expect(window.location.hash).toBe(`#/tour/${id}`);
        expect(document.activeElement).toBe(within(main).getByRole('heading', { level: 2 }));
      }
      expect(shown(main)).toEqual({ title, position: `${String(i + 1)} of ${N}: ${title}` });
    }
    expect(window.history.length).toBe(length + CARRIED.length - 1);
    expect(next()).toBeDisabled();
    for (let i = TITLES.length - 2; i >= 0; i--) {
      fireEvent.click(previous());
      await showing(main, IDS[i] ?? '');
    }
    expect(previous()).toBeDisabled();
    expect(next()).toBeEnabled();
  });

  it('moves with the arrow keys, stops at both ends, and keeps focus off the body (AC5)', async () => {
    const main = await mount();
    // Opening the page moves no focus: the first Tab starts from the top of the document.
    expect(document.activeElement).toBe(document.body);
    key('ArrowLeft');
    expect(window.location.hash).toBe('#/tour');
    for (const id of IDS.slice(1)) {
      key('ArrowRight');
      await showing(main, id);
      expect(document.activeElement).toBe(within(main).getByRole('heading', { level: 2 }));
    }
    key('ArrowRight');
    await new Promise((r) => setTimeout(r, 50));
    expect(shown(main).position).toMatch(new RegExp(`^${N} of ${N}`));
    key('ArrowLeft');
    await showing(main, 'delivery-data');
    // The new slide's title and position are announced politely.
    expect(within(main).getAllByRole('status')[0]).toHaveTextContent(
      `12 of ${N}: ${titleOf('delivery-data')}`,
    );
    // A modifier leaves the key to the browser.
    for (const mod of ['altKey', 'ctrlKey', 'metaKey', 'shiftKey']) {
      key('ArrowLeft', { [mod]: true });
      key('ArrowRight', { [mod]: true });
    }
    // So does a text field with the focus.
    const field = document.createElement('input');
    document.body.append(field);
    key('ArrowLeft', {}, field);
    field.remove();
    await new Promise((r) => setTimeout(r, 50));
    expect(shown(main).position).toMatch(new RegExp(`^12 of ${N}`));
  });

  it('ignores the arrow keys while Help is open (AC5)', async () => {
    const main = await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Help' }));
    const help = await screen.findByRole('dialog', { name: 'Help' });
    fireEvent.keyDown(help, { key: 'ArrowRight' });
    key('ArrowRight');
    await new Promise((r) => setTimeout(r, 50));
    expect(shown(main).position).toMatch(new RegExp(`^1 of ${N}`));
    fireEvent.keyDown(help, { key: 'Escape' });
    await waitFor(() => {
      expect(document.querySelector('[role="dialog"]')).toBeNull(); // gone after its fade
    });
    key('ArrowRight');
    await showing(main, 'what-orch-is');
  });

  it('has a grouped navigator beside the slide on a wide screen, marking the current slide (AC4)', async () => {
    wide();
    const main = await mount('#/tour/how-it-works');
    const nav = screen.getByRole('navigation', { name: 'Tour slides' });
    expect(screen.queryByRole('button', { name: 'Slides' })).toBeNull();
    for (const g of ['Why', 'How', 'Landscape', 'Boundaries and use']) {
      expect(within(nav).getByText(g)).toBeInTheDocument();
    }
    const links = within(nav).getAllByRole('link');
    expect(links.map((a) => a.getAttribute('href'))).toEqual(IDS.map((id) => `#/tour/${id}`));
    expect(links.map((a) => a.textContent)).toEqual(
      CARRIED.map(([, title], i) => `${String(i + 1)}. ${title}`),
    );
    // Valid list markup: each link sits in its own list item.
    for (const a of links)
      expect(a.parentElement?.closest('li')?.parentElement?.tagName).toBe('UL');
    const current = nav.querySelectorAll('[aria-current="step"]');
    expect(current).toHaveLength(1);
    expect(current[0]).toHaveTextContent(`4. ${titleOf('how-it-works')}`);
    const progress = within(nav).getByRole('progressbar', { name: 'Tour progress' });
    expect(Number(progress.getAttribute('aria-valuenow'))).toBeCloseTo((4 / CARRIED.length) * 100);
    // Beside the slide: the navigator and the slide share a row, the navigator first.
    const heading = within(main).getByRole('heading', { level: 2 });
    expect(nav.parentElement?.parentElement?.contains(heading)).toBe(true);
    fireEvent.click(within(nav).getByRole('link', { name: `11. ${titleOf('using-orch')}` }));
    await showing(main, 'using-orch');
    expect(window.location.hash).toBe('#/tour/using-orch');
    expect(previous()).toBeEnabled();
    expect(next()).toBeEnabled();
  });

  it('collapses the navigator into an always-visible numbered strip above the slide on a narrow screen (AC4)', async () => {
    const main = await mount('#/tour/how-it-works'); // jsdom matches no media query: narrow
    // Nothing to open: no toggle, and the strip is there.
    expect(screen.queryByRole('button', { name: 'Slides' })).toBeNull();
    const nav = screen.getByRole('navigation', { name: 'Tour slides' });
    for (const g of ['Why', 'How', 'Landscape', 'Boundaries and use']) {
      expect(within(nav).getByText(g)).toBeInTheDocument();
    }
    const links = within(nav).getAllByRole('link');
    expect(links.map((a) => a.getAttribute('href'))).toEqual(IDS.map((id) => `#/tour/${id}`));
    // Each link shows its number, and is named "<n>. <title>", which contains it.
    CARRIED.forEach(([, title], i) => {
      expect(links[i]).toHaveTextContent(new RegExp(`^${String(i + 1)}$`));
      expect(links[i]).toHaveAccessibleName(`${String(i + 1)}. ${title}`);
    });
    const current = nav.querySelectorAll('[aria-current="step"]');
    expect(current).toHaveLength(1);
    expect(current[0]).toHaveAccessibleName(`4. ${titleOf('how-it-works')}`);
    // The current slide's full title is in the status line.
    expect(shown(main).position).toBe(`4 of ${N}: ${titleOf('how-it-works')}`);
    expect(within(nav).getByRole('progressbar', { name: 'Tour progress' })).toBeInTheDocument();
    // In the page flow above the slide, not beside or over it.
    const heading = within(main).getByRole('heading', { level: 2 });
    expect(nav.contains(heading)).toBe(false);
    expect(nav.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(previous()).toBeEnabled();
    expect(next()).toBeEnabled();
    const target = within(nav).getByRole('link', { name: `11. ${titleOf('using-orch')}` });
    target.focus();
    expect(document.activeElement).toBe(target); // a link: Enter follows it
    fireEvent.click(target);
    await showing(main, 'using-orch');
    expect(window.location.hash).toBe('#/tour/using-orch');
    // Still there after the jump.
    expect(screen.getByRole('navigation', { name: 'Tour slides' })).toBeInTheDocument();
  });

  it('presents: hides the app bar, shows the navigator as the strip, keeps Next, the arrows and focus, and Exit or Escape restore it (AC6)', async () => {
    wide();
    const main = await mount();
    expect(screen.getByRole('banner')).toBeInTheDocument();
    const present = screen.getByRole('button', { name: 'Present' });
    present.focus();
    fireEvent.click(present);
    await waitFor(() => {
      expect(screen.queryByRole('banner')).toBeNull();
    });
    // The same button, renamed: the focus stays on it.
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Exit presentation' }));
    expect(screen.queryByRole('navigation', { name: 'Sections' })).toBeNull();
    // The strip, even on a wide screen: numbered links, no list beside the slide.
    const nav = screen.getByRole('navigation', { name: 'Tour slides' });
    expect(
      within(nav)
        .getAllByRole('link')
        .map((a) => a.textContent),
    ).toEqual(IDS.map((_, i) => String(i + 1)));
    expect(nav.querySelector('li')).toBeNull();
    fireEvent.click(next());
    await showing(main, 'what-orch-is');
    key('ArrowRight');
    await showing(main, 'already-operating');
    expect(within(nav).getByRole('link', { name: `11. ${titleOf('using-orch')}` })).toHaveAttribute(
      'href',
      '#/tour/using-orch',
    );
    window.location.hash = '#/tour/using-orch';
    await showing(main, 'using-orch');
    expect(screen.queryByRole('banner')).toBeNull();
    // Escape leaves the mode.
    key('Escape');
    await waitFor(() => {
      expect(screen.getByRole('banner')).toBeInTheDocument();
    });
    expect(shown(main).title).toBe(titleOf('using-orch'));

    // The visible Exit control restores it too, and keeps the focus.
    fireEvent.click(screen.getByRole('button', { name: 'Present' }));
    await waitFor(() => {
      expect(screen.queryByRole('banner')).toBeNull();
    });
    const exit = screen.getByRole('button', { name: 'Exit presentation' });
    exit.focus();
    fireEvent.click(exit);
    await waitFor(() => {
      expect(screen.getByRole('banner')).toBeInTheDocument();
    });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Present' }));

    // Leaving the Tour ends it; it is not in the URL.
    fireEvent.click(screen.getByRole('button', { name: 'Present' }));
    expect(window.location.hash).toBe('#/tour/using-orch');
    window.location.hash = '#/runs';
    await waitFor(() => {
      expect(screen.getByRole('banner')).toBeInTheDocument();
    });
    window.location.hash = '#/tour/using-orch';
    await showing(main, 'using-orch');
    expect(screen.getByRole('banner')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Present' })).toBeInTheDocument();
  });

  it('is entered from Home', async () => {
    await mount('#/');
    expect(await screen.findByRole('link', { name: /^Tour/ })).toHaveAttribute('href', '#/tour');
  });
});

/** The slides with a diagram: the system, the lifecycle, and the failures of using-orch. */
const DIAGRAMS = ['what-orch-is', 'how-it-works', 'using-orch'];
/** Every slide with a named, described drawing: the diagrams, and the delivery-data chart. */
const DRAWN = [...DIAGRAMS, 'delivery-data'];

describe('Tour: every slide (tickets 0348, 0390, 0395)', () => {
  it('has one named, described diagram on each slide that draws one (ticket 0360 AC3)', async () => {
    const main = await mount();
    const drawn: string[] = [];
    for (const id of IDS) {
      await go(main, id);
      const diagrams = within(main).queryAllByRole('img');
      expect(diagrams.length, id).toBe(DRAWN.includes(id) ? 1 : 0);
      for (const d of diagrams) {
        expect(d.tagName.toLowerCase()).toBe('svg');
        expect(d.getAttribute('aria-labelledby')).toBeTruthy();
        expect(d).toHaveAccessibleName(/\S/);
        expect(d).toHaveAccessibleDescription(/\S/);
        // The description says what the drawing shows: every label drawn is in it.
        const desc = d.querySelector('desc')?.textContent ?? '';
        const labels = [...d.querySelectorAll('text')].map((t) => t.textContent.trim());
        expect(labels.length).toBeGreaterThan(2);
        for (const label of labels) expect(desc.replace(/\s+/g, ' ')).toContain(label);
        drawn.push(id);
      }
    }
    expect(drawn).toEqual(DRAWN);
  });

  it('says "a person", never "the user" (ticket 0389 AC9)', async () => {
    const main = await mount();
    for (const { text } of await walk(main)) expect(text).not.toMatch(/\bthe user\b/i);
  });

  it('gives every list item and diagram box one decorative icon, never one icon for two things (ticket 0360 AC4, AC5)', async () => {
    const main = await mount();
    /** The path of the one icon under `el`: an svg hidden from assistive technology. */
    const iconOf = (el: Element, selector: string) => {
      const icons = el.querySelectorAll(selector);
      expect(icons).toHaveLength(1);
      expect(icons[0]).toHaveAttribute('aria-hidden', 'true');
      expect(icons[0]).not.toHaveAttribute('role');
      expect(icons[0]?.querySelector('text, title')).toBeNull();
      const d = icons[0]?.querySelector('path')?.getAttribute('d') ?? '';
      expect(d).not.toBe('');
      return d;
    };
    /** Within one list or one diagram, an icon stands for one label only. */
    const distinct = (pairs: [label: string, d: string][]) => {
      const labelOf = new Map<string, string>();
      for (const [label, d] of pairs) {
        expect(labelOf.get(d) ?? label).toBe(label);
        labelOf.set(d, label);
      }
    };
    const stageLabels = Object.values(STAGES);
    const stageIcon = new Map<string, string>();
    const counted = { items: 0, boxes: 0 };
    for (const id of IDS) {
      await go(main, id);
      const lists = [...main.querySelectorAll('section ul')];
      for (const list of lists) {
        const items = [...list.children];
        expect(items.every((li) => li.tagName === 'LI')).toBe(true);
        distinct(items.map((li) => [li.textContent, iconOf(li, 'svg')]));
        counted.items += items.length;
      }
      // A numbered flow of steps is an ordered list: its numbers, not icons, mark its items.
      expect(main.querySelectorAll('section ul li')).toHaveLength(
        lists.reduce((n, list) => n + list.children.length, 0),
      );
      const diagrams = [...main.querySelectorAll('section svg[role="img"]:not([data-chart])')];
      expect(diagrams).toHaveLength(DIAGRAMS.includes(id) ? 1 : 0);
      for (const diagram of diagrams) {
        const boxes = [...diagram.querySelectorAll('rect')].map((rect) => rect.parentElement);
        expect(boxes.length).toBeGreaterThan(2);
        distinct(
          boxes.map((box) => {
            if (box === null) throw new Error('a rect with no parent');
            const d = iconOf(box, ':scope > svg');
            // A stage has one icon wherever it is drawn.
            const heading = box.querySelector('text')?.textContent ?? '';
            if (stageLabels.includes(heading)) {
              expect(stageIcon.get(heading) ?? d).toBe(d);
              stageIcon.set(heading, d);
            }
            return [box.textContent, d];
          }),
        );
        // No icon outside a box, and none that reads as an image or draws text.
        expect(diagram.querySelectorAll('svg')).toHaveLength(boxes.length);
        counted.boxes += boxes.length;
      }
    }
    expect(counted.items).toBeGreaterThanOrEqual(31);
    // The system, the lifecycle, and the failures (ticket 0395) draw 29.
    expect(counted.boxes).toBeGreaterThanOrEqual(29);
    // The seven stages, each drawn at least once, each with its own icon.
    expect([...stageIcon.keys()].sort()).toEqual(
      stageLabels.filter((label) => label !== STAGES.done).sort(),
    );
    expect(new Set(stageIcon.values()).size).toBe(stageIcon.size);
  });

  it('links only into the dashboard but for the pull request and the two GitHub links, reads only its two read models with GET and no body, and shows no live header (AC14, ticket 0392 AC12, ticket 0395 AC8)', async () => {
    const main = await mount();
    const full = await walk(main);
    expect(full).toHaveLength(CARRIED.length);
    // A link out of a slide is a hash link into this dashboard, so Back returns to the slide; the
    // exceptions are the pull request behind an "example" link and what-changes' two GitHub links.
    const hrefs = full.flatMap((s) => s.hrefs);
    expect(hrefs.filter((href) => !/^#\/[a-z]/.test(href))).toEqual([PR, REPO_URL, LANDSCAPE_URL]);
    // The shared header's two elements are not on the tour, whatever the runner would say.
    await new Promise((r) => setTimeout(r, 200)); // several refresh intervals
    expect(screen.queryByRole('region', { name: 'Factory status' })).toBeNull();
    expect(document.body.textContent).not.toContain(REBUILD);
    for (const value of NAMED) expect(document.body.textContent).not.toContain(value);
    expect(fetched.mock.calls.length).toBeGreaterThan(0);
    for (const call of fetched.mock.calls) {
      const [input, init] = call as [unknown, RequestInit | undefined];
      expect(String(input)).toMatch(/^\/api\/(metrics|jobs\/job-16793858)(\?|$)/);
      expect(init?.method ?? 'GET').toBe('GET');
      expect(init?.body).toBeUndefined();
    }
    // Nothing is read again on a second visit to every slide.
    const reads = fetched.mock.calls.length;
    await walk(main);
    await new Promise((r) => setTimeout(r, 200));
    expect(fetched).toHaveBeenCalledTimes(reads);
  });

  it('shows the Factory status box again on leaving the tour', async () => {
    await mount();
    window.location.hash = '#/';
    const box = await screen.findByRole('region', { name: 'Factory status' });
    await waitFor(() => {
      expect(box).toHaveTextContent(JOB);
    });
    expect(await screen.findByText(REBUILD)).toBeInTheDocument();
  });
});

describe('Tour: the Landscape group (ticket 0394)', () => {
  /** The slide's own text, its source note, and its text outside every table. */
  async function open(id: string) {
    const main = await mount(`#/tour/${id}`);
    await showing(main, id);
    const section = main.querySelector('section');
    if (section === null) throw new Error('no slide');
    const paragraphs = [...section.querySelectorAll('p')].filter((p) => !p.closest('table'));
    const notes = paragraphs.filter((p) => p.textContent.startsWith('Source: '));
    expect(notes, id).toHaveLength(1);
    return { main, section, paragraphs, note: notes[0]?.textContent ?? '' };
  }
  /** A table's header cells, and each body row's cells, by text. */
  function cells(table: HTMLElement) {
    return {
      head: [...table.querySelectorAll('thead th')].map((c) => c.textContent),
      rows: [...table.querySelectorAll('tbody tr')].map((r) =>
        [...r.children].map((c) => c.textContent),
      ),
    };
  }
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  /** `name` in the source note, followed in its own sentence by a basis label. */
  const labelled = (name: string) =>
    new RegExp(`${escape(name)}: [^.]*?\\b(?:demonstrated|documented|claimed|unverified)\\b`);
  /** The ten rows of docs/landscape.md's Matrix, in its order. */
  const TOOLS = [
    'Beads',
    'Gas Town',
    'AO',
    'Gas City',
    'Claude Code',
    'OpenHands software factory',
    'Factory (Droid)',
    'Tessl Factory',
    'Mastra Factory',
    'orch',
  ];
  const AGENTS = ['Claude Code', 'GitHub Copilot coding agent', 'Devin', 'Cursor cloud agents'];

  it('sets nine operating models against four dimensions, ends on the conclusion, and draws no picture (AC2, AC5)', async () => {
    const { main, section, note } = await open('landscape');
    expect(within(main).queryAllByRole('img')).toHaveLength(0);
    const { head, rows } = cells(
      within(section).getByRole('table', { name: 'Operating models compared' }),
    );
    // Four of the eight dimensions of ticket 0394: the ones that say who holds a change to
    // delivery, at a size a room can read (ticket 0396).
    expect(head).toEqual([
      'Operating model',
      'Who coordinates',
      'What enforces progression',
      'What counts as delivery',
      'What stops an inadequately verified change from merging',
    ]);
    const models = [
      'Interactive coding assistants',
      'Autonomous task-to-PR agents',
      'Worktree and agent-session managers',
      'Dependency-aware work trackers',
      'Multi-agent factories and orchestrators',
      'Specification frameworks',
      'Review and attestation systems',
      'Merge and integration automation',
      'orch',
    ];
    expect(rows).toHaveLength(9);
    rows.forEach((row, i) => {
      expect(row).toHaveLength(5);
      expect(row[0]?.startsWith(models[i] ?? '-'), row[0]).toBe(true);
      for (const cell of row) expect(cell.trim()).not.toBe('');
    });
    expect(rows.at(-1)?.[0]).toBe('orch');
    // Where docs/landscape.md is silent, the cell says so: a dash to the eye, "not covered" to a
    // screen reader, and one line under the table says what the dash means.
    const silent = [...section.querySelectorAll('tbody td')].filter((c) =>
      c.textContent.endsWith('not covered'),
    );
    expect(silent).toHaveLength(9);
    for (const cell of silent) {
      expect(cell.querySelector('[aria-hidden="true"]')).toHaveTextContent('—');
      expect(cell.textContent).toBe('—not covered');
    }
    expect(section.textContent.match(/not covered/g)).toHaveLength(10);
    expect(section.querySelector('[data-line="legend"]')).toHaveTextContent(
      '— not covered: docs/landscape.md states nothing here, which says nothing about the tools.',
    );
    // The conclusion is the headline, said once: no paragraph under the table restates it
    // (ticket 0396 AC2).
    const text = section.textContent;
    expect(within(section).getByRole('heading', { level: 2 })).toHaveTextContent(
      "orch didn't invent queues, agents, review or auto-merge. What it adds is integrating them into one code-gated, traceable delivery lifecycle.",
    );
    expect(text.match(/invent/g)).toHaveLength(1);
    expect(text.match(/delivery lifecycle/g)).toHaveLength(1);
    // Every model's row names its example with its label and date; orch's is in the source note.
    expect(note).toContain('docs/landscape.md');
    expect(note).toContain('2026-12-06');
    const basis = (model: string) => rows.find((r) => r[0]?.startsWith(model))?.[0] ?? '';
    for (const model of models.slice(0, -1)) {
      expect(basis(model), model).toMatch(
        /example: .+ \((?:demonstrated|documented|claimed|unverified), 2026-\d\d-\d\d\)$/,
      );
    }
    expect(note).toMatch(labelled('orch'));
    for (const model of [
      'Autonomous task-to-PR agents',
      'Worktree and agent-session managers',
      'Specification frameworks',
      'Review and attestation systems',
    ]) {
      expect(basis(model), model).toMatch(/\(claimed, 2026-11-24\)$/);
    }
    // The two statements read later than their row's example say so.
    expect(note).toMatch(/cloud agents and review bots' approvals: documented, 2026-12-06/);
    expect(note).toMatch(/attestation projects were not re-read on 2026-12-06/);
  });

  it('compares the orchestration systems in one matrix and one item per tool, each with its basis (AC3, AC5)', async () => {
    const { section, paragraphs, note } = await open('alternatives');
    // One table: getByRole fails on two.
    const { head, rows } = cells(within(section).getByRole('table'));
    // The matrix keeps the one column the items above it do not say (ticket 0396): what enforces
    // delivery, and each tool's basis label in place of a sentence of the source note.
    expect(head).toEqual(['Tool', 'What enforces delivery', 'Basis']);
    expect(rows.map((r) => r[0])).toEqual(TOOLS);
    for (const row of rows) expect(row).toHaveLength(3);
    // Qualifiers of docs/landscape.md's Matrix survive the shortening.
    const row = (tool: string) => rows.find((r) => r[0] === tool)?.join(' | ') ?? '';
    expect(row('Gas Town')).toMatch(/agents following written procedures/);
    expect(row('orch')).toMatch(/TypeScript transitions and gates.*mergeDecision/);
    expect(row('AO')).toMatch(/the person for the decision/);
    // One item per tool but orch, opening with its name.
    const item = (tool: string) => {
      const items = paragraphs.filter((p) => p.textContent.startsWith(`${tool} `));
      expect(items, tool).toHaveLength(1);
      return items[0]?.textContent ?? '';
    };
    for (const tool of TOOLS.slice(0, -1)) item(tool);
    expect(paragraphs.filter((p) => p.textContent.startsWith('orch '))).toHaveLength(0);
    // Memorable (ticket 0396 AC3): Beads and Gas Town first, above the matrix, and each item at
    // most two sentences and 260 characters after the tool's name, the second naming orch.
    const items = [...section.querySelectorAll<HTMLElement>('[data-compare]')];
    expect(items.map((p) => p.dataset['compare'])).toEqual(TOOLS.slice(0, -1));
    const table = within(section).getByRole('table');
    for (const p of items) {
      const tool = p.dataset['compare'] ?? '';
      const said = p.textContent.slice(tool.length + 1);
      expect(said.length, tool).toBeLessThanOrEqual(260);
      expect(said.split(/[.!?]\s/).length, tool).toBeLessThanOrEqual(2);
      expect(said, tool).toMatch(/\borch\b/);
      expect(
        p.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING,
        tool,
      ).toBeTruthy();
    }
    const beads = item('Beads');
    expect(beads).toMatch(/took its dependency-aware ticket model from it/);
    expect(beads).toMatch(/Beads is a work-state system; orch is a delivery control plane/);
    const gasTown = item('Gas Town');
    expect(gasTown).toMatch(/daemon/);
    expect(gasTown).toMatch(/an agent decides the merge/);
    expect(gasTown).toMatch(
      /Daemon and concurrency breadth against code-held merge eligibility is a different architectural choice, not a lesser one\./,
    );
    const ao = item('AO');
    expect(ao).toMatch(/exact-head merges a person asks for/);
    expect(ao).toMatch(/orch enforces a lifecycle/);
    expect(note).toContain('docs/landscape.md');
    expect(note).toContain('2026-12-06');
    // One short line: the labels are in the matrix, one per tool.
    expect(note.length).toBeLessThanOrEqual(100);
    for (const r of rows) {
      expect(r[2], r[0]).toMatch(
        /^(?:demonstrated|documented)(?: and (?:demonstrated|documented))?/,
      );
    }
    expect(row('orch')).toMatch(/demonstrated, this repository$/);
  });

  it('gives each coding agent its merge path, the four assurances with who provides them, and the merge queue its due (AC4, AC5)', async () => {
    const { section, note } = await open('assurance-alternatives');
    const merge = (name: string) =>
      section.querySelector(`[data-merge="${name}"]`)?.textContent ?? '';
    for (const name of AGENTS) {
      expect(within(section).getByRole('heading', { level: 3, name })).toBeInTheDocument();
    }
    expect(merge('GitHub Copilot coding agent')).toMatch(
      /Agent Merge .*combined with GitHub auto-merge.*\(documented, \[GH2\]\)/,
    );
    expect(merge('Claude Code')).toMatch(
      /the host merges\. With GitHub auto-merge and a Claude Approvals policy that does not ask for a person, a change can merge without anyone acting \(documented, \[CC6\] \[CC10\]\)/,
    );
    expect(merge('Devin')).toMatch(/a stack merge or GitHub auto-merge.*\(documented, \[DV2\]\)/);
    expect(merge('Cursor cloud agents')).toMatch(/was not found.*\(unverified/);
    // Not found is never stated as absent.
    expect(merge('Cursor cloud agents')).not.toMatch(/does not merge|cannot merge|never merges/);
    const text = section.textContent;
    // The headline says auto-merge is not the differentiator, once (ticket 0396 AC2).
    expect(text.match(/differentiator/g)).toHaveLength(1);
    expect(text).not.toContain('Automatic merging is not');
    // One line leads into Boundaries and use, without restating that group's headline (AC4).
    const bridges = [...section.querySelectorAll('[data-bridge]')].map((b) => b.textContent);
    expect(bridges).toEqual(["Next: exactly where orch's own guarantees end."]);
    expect(text).toContain(
      'A merge queue gives stronger pre-merge integration assurance than orch',
    );
    // The four assurances in the ticket's order, each with who provides it, and nothing more.
    const { head, rows } = cells(
      within(section).getByRole('table', { name: 'The four merge assurances' }),
    );
    expect(head).toEqual(['Merge assurance', 'Who provides it']);
    expect(rows.map((r) => r[0])).toEqual([
      '1. Pinning a delivered head to successful verification',
      '2. Requiring an up-to-date branch',
      '3. Verifying an integration candidate before merging',
      '4. Comparing the resulting tree after merging',
    ]);
    const who = rows.map((r) => r[1] ?? '');
    expect(who[0]).toMatch(/^orch: .*AO and the OpenHands watchdog also pin the head/);
    expect(who[1]).toMatch(/^GitHub's up-to-date rule.*orch's receipt says prevented/);
    expect(who[2]).toMatch(/^A merge queue: /);
    expect(who[3]).toMatch(/^orch's detected: /);
    for (const cell of who) expect(cell).not.toMatch(/\b(?:yes|not needed)\b/i);
    expect(note).toContain('docs/landscape.md');
    expect(note).toContain('2026-12-06');
    for (const name of [
      ...AGENTS,
      "GitHub's up-to-date rule",
      'Merge queue',
      'AO',
      'OpenHands watchdog',
      'Gas City',
      'orch',
    ]) {
      expect(note).toMatch(labelled(name));
    }
  });

  it('shows the nine parts of the combination and the advantages of others, and makes none of the claims never made (AC6, AC7)', async () => {
    const texts: string[] = [];
    for (const id of LANDSCAPE) {
      texts.push((await open(id)).section.textContent);
      cleanup();
    }
    const all = texts.join('\n');
    for (const part of [
      'a persistent dependency-aware backlog',
      'autonomous progression',
      'a code-enforced workflow',
      'explicitly bound evidence',
      'verification orch runs itself',
      'recorded review and approval rationale',
      'exact-head delivery',
      'a confirmed merge outcome',
      'inspectable local history',
      'concurrency',
      'cloud execution',
      'team use',
      'agent choice',
      'zero setup',
      'enterprise governance',
      'pre-merge integration testing',
    ]) {
      expect(all).toContain(part);
    }
    for (const sentence of all.split(/(?<=[.:;])\s+/)) {
      if (/only tool/i.test(sentence)) {
        expect(sentence).toMatch(/nine systems compared on 2026-12-06/);
      }
    }
    for (const never of [
      /\b(?:need|needs|require|requires) a (?:person|human) to merge/i,
      /other tools (?:need|require|leave the merge to) a (?:person|human)/i,
      /branch protection[^.]*\brequir\w* (?:a person's |human |an )?approv/i,
      /stronger than a merge queue/i,
      /branch protection and a person/i,
      /leaving assurance to branch protection and human review/i,
      /\bJules\b/,
      /about 50/,
      // No ranking or score of a product.
      /\b(?:best|better|worse|worst|rank\w*|scor\w*)\b/i,
    ]) {
      expect(all).not.toMatch(never);
    }
  });
});

describe('Tour: the opening slides (ticket 0392)', () => {
  const MINUTE = 60_000;
  /** Serves `routes` by path with 200; any other path is a 404, as for a job this store lacks. */
  function serve(routes: Record<string, unknown>, status = 200) {
    fetched = vi.fn((input: string) => {
      const path = new URL(input, 'http://localhost').pathname;
      const found = path in routes;
      return Promise.resolve(
        new Response(
          JSON.stringify(
            found ? routes[path] : { error: { type: 'NotFoundError', message: 'no such job' } },
          ),
          { status: found ? status : 404, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    });
    vi.stubGlobal('fetch', fetched);
  }
  /** Every request made, as the fetch wrappers make them: a path, and no init but headers. */
  const calls = () => fetched.mock.calls as [unknown, RequestInit | undefined][];
  const section = (main: HTMLElement) => main.querySelector('section')?.textContent ?? '';
  /** A reference figure that is a count out of another, by its label. */
  function counted(label: string) {
    const f = REFERENCE.figures.find((x) => x.label === label);
    if (f === undefined || !('denominator' in f)) throw new Error(`no denominator: ${label}`);
    return f;
  }
  /** A drawing's boxes in document order: each box's title and its group element. */
  function boxes(diagram: HTMLElement) {
    return [...diagram.querySelectorAll('rect')].map((rect) => ({
      title: rect.parentElement?.querySelector('text')?.textContent ?? '',
      group: rect.parentElement,
      rect,
    }));
  }
  const labels = (diagram: HTMLElement) =>
    [...diagram.querySelectorAll('text')].map((t) => t.textContent.trim());
  const live = () => screen.getByRole('region', { name: 'This installation' });
  /** The reference tiles: every tile of the slide outside the live region. */
  const referenceTiles = (main: HTMLElement) =>
    [...main.querySelectorAll<HTMLElement>('[data-metric]')].filter((t) => !live().contains(t));

  it('sets three operating models side by side and says what the Tour will show, with no figure (AC4)', async () => {
    const main = await mount('#/tour/beyond-coding');
    const names = ['AI-assisted coding', 'Autonomous coding agent', 'orch'];
    const models = [...main.querySelectorAll('[data-model]')];
    expect(models.map((m) => m.getAttribute('data-model'))).toEqual(names);
    expect(
      within(main)
        .getAllByRole('heading', { level: 3 })
        .map((h) => h.textContent),
    ).toEqual([...names, 'What this Tour will show']);
    expect(models[2]).toHaveTextContent(/person handles exceptions/);
    // What the Tour will show, as the owner's preview says it (ticket 0396 AC1).
    expect([...main.querySelectorAll('section ul > li')].map((li) => li.textContent)).toEqual([
      'How orch delivers a change.',
      'What it enforces, and what it has already delivered.',
      'How it differs from systems you already know, and where its guarantees end.',
    ]);
    // Conceptual only: no duration, count, or other measured figure.
    expect(section(main)).not.toMatch(/\d/);
    expect(fetched).not.toHaveBeenCalled();
  });

  it('draws the control plane at the centre, the local boundary, labelled arrows, and who decides what (AC5)', async () => {
    const main = await mount('#/tour/what-orch-is');
    const diagram = within(main).getByRole('img');
    const drawn = boxes(diagram);
    expect(drawn.map((b) => b.title).sort()).toEqual(
      [
        'Claude Code execution',
        'Exception handling',
        'Git worktrees',
        'Intent and backlog',
        'Verification and GitHub CI',
        'Verified merge and evidence',
        'orch control plane',
      ].sort(),
    );
    // The control plane is the central box: its middle lies in the middle third both ways.
    const [, , width = 0, height = 0] = (diagram.getAttribute('viewBox') ?? '')
      .split(' ')
      .map(Number);
    const control = drawn.find((b) => b.title === 'orch control plane')?.rect;
    const num = (name: string) => Number(control?.getAttribute(name));
    const [cx, cy] = [num('x') + num('width') / 2, num('y') + num('height') / 2];
    expect(cx).toBeGreaterThan(width / 3);
    expect(cx).toBeLessThan((2 * width) / 3);
    expect(cy).toBeGreaterThan(height / 3);
    expect(cy).toBeLessThan((2 * height) / 3);
    // Labelled arrows, the feedback for rework, and the dashed one to a person.
    const said = labels(diagram);
    for (const label of [
      'every state change is an orch command',
      'read verdict for the exact head; merge that head',
      'rework',
    ]) {
      expect(said).toContain(label);
    }
    expect(diagram.querySelectorAll('polyline[stroke-dasharray]')).toHaveLength(1);
    expect(
      drawn.find((b) => b.title === 'Exception handling')?.group?.getAttribute('data-treatment'),
    ).toBe('humanDecision');
    // The boundary is drawn, and labelled in text on both sides.
    expect(diagram.querySelectorAll(':scope > path[stroke-dasharray]')).toHaveLength(1);
    expect(said.some((l) => l.startsWith('Local'))).toBe(true);
    expect(said.some((l) => l.includes('Anthropic') && l.includes('GitHub'))).toBe(true);
    expect(said).toContain('External: Anthropic');
    expect(said).toContain('External: GitHub');

    const orch = within(main).getByRole('region', { name: 'orch decides' });
    expect(orch.querySelector('[data-treatment="codeGate"]')).toHaveTextContent('orch decides');
    expect(orch.querySelectorAll('li')).toHaveLength(6);
    const agents = within(main).getByRole('region', { name: 'Agents decide' });
    expect(agents.querySelector('[data-treatment="agentJudgment"]')).toHaveTextContent(
      'Agents decide',
    );
    expect(agents.querySelectorAll('li')).toHaveLength(4);

    const line = main.querySelector('[data-line="boundary"]')?.textContent ?? '';
    for (const stated of [
      /record stay on your machine/,
      /Anthropic through Claude Code/,
      /PR to GitHub/,
      /no hosted service/,
      /no telemetry/,
    ]) {
      expect(line).toMatch(stated);
    }
    expect(fetched).not.toHaveBeenCalled();
  });

  it('shows the five reference figures as compact tiles under a first-person headline (AC6)', async () => {
    serve({ '/api/metrics': {} });
    const main = await mount('#/tour/already-operating');
    expect(shown(main).title).toMatch(/^I've been using it .*about a month.* build orch itself/);
    await within(live()).findAllByText('Not recorded');
    const tiles = referenceTiles(main);
    expect(tiles).toHaveLength(5);
    REFERENCE.figures.forEach((f, i) => {
      const tile = tiles[i];
      expect(tile).toHaveTextContent(
        'denominator' in f
          ? `${f.value.toLocaleString()} of ${f.denominator.toLocaleString()}`
          : f.value.toLocaleString(),
      );
      expect(tile).toHaveTextContent(f.short);
      // A period only where the number means nothing without it.
      if ('since' in f) expect(tile).toHaveTextContent(`since ${f.since}`);
      else expect(tile?.textContent).not.toMatch(/since|\d{4}-\d{2}/);
    });
    expect(REFERENCE.figures.map((f) => 'denominator' in f)).toEqual([
      false,
      true,
      true,
      true,
      true,
    ]);
    expect(REFERENCE.figures.map((f) => ('since' in f ? f.since : null))).toEqual([
      null,
      null,
      null,
      '2026-12-01',
      '2026-11-23',
    ]);
    // The pull requests of factory jobs, out of every merged pull request since that day.
    const prs = counted('orch PRs merged from factory jobs');
    expect(prs.denominator).toBeGreaterThan(0);
    expect(prs.denominator).toBeGreaterThanOrEqual(prs.value);
    expect(prs.command).toContain("--jq 'length'");
    // No snapshot caption, date, population, or definition line; one line defines "unattended".
    const text = section(main);
    for (const absent of [
      REFERENCE.takenAt,
      'Reference installation',
      'Population:',
      'Window:',
      'Definition:',
    ]) {
      expect(text).not.toContain(absent);
    }
    expect(text).not.toMatch(/second project|generali[sz]/i);
    const defined = [...main.querySelectorAll('section p')].filter((p) =>
      p.textContent.startsWith('Unattended means'),
    );
    expect(defined).toHaveLength(1);
    for (const stated of [
      /no escalation/,
      /no stop/,
      /no action by anyone/,
      /Writing the tickets is not counted/,
    ]) {
      expect(defined[0]?.textContent).toMatch(stated);
    }
  });

  it('keeps reference.ts and the Reference snapshot of docs/tour.md the same sitting (AC6b)', () => {
    expect(tourDoc).toContain(`**${REFERENCE.takenAt}**`);
    for (const f of REFERENCE.figures) {
      const value =
        'denominator' in f
          ? `${String(f.value)} of ${String(f.denominator)} (${String(Math.floor((f.value / f.denominator) * 100))}%)`
          : String(f.value);
      const row = tourDoc.split('\n').find((l) => l.startsWith(`| ${f.label} `)) ?? '';
      expect(row.split('|')[2]?.trim(), f.label).toBe(value);
      for (const command of f.command.split(' && ')) {
        if (command.startsWith('gh ') || command === 'orch metrics --json') {
          expect(tourDoc, command).toContain(`\n${command}\n`);
        }
      }
    }
    const exact = counted('Exact-head merges');
    const trees = counted('Merged-tree matches since tree comparison began');
    expect(tourDoc).toContain(
      `"merges":${String(exact.denominator)},"exactHead":${String(exact.value)},` +
        `"treeCompared":${String(trees.denominator)},"treeMatches":${String(trees.value)},`,
    );
  });

  it('shows three live values of this installation from one metrics read, never repeated (AC7, AC12)', async () => {
    serve({
      '/api/metrics': {
        delivered: { tickets: 12 },
        unattended: { n: 4, of: 9 },
        timeToMerge: { medianMs: 90 * MINUTE, p90Ms: 1800 * MINUTE, n: 7, of: 9 },
      },
    });
    const main = await mount();
    expect(fetched).not.toHaveBeenCalled(); // nothing before the slide is shown
    await go(main, 'already-operating');
    await within(live()).findByText('12');
    expect(within(live()).getByRole('heading', { level: 3 })).toHaveTextContent(
      'This installation',
    );
    const tiles = [...live().querySelectorAll('[data-metric]')];
    expect(tiles).toHaveLength(3);
    expect(tiles[0]).toHaveTextContent(/^12Tickets delivered/);
    expect(tiles[1]).toHaveTextContent('4 of 9 (44%)');
    expect(tiles[1]).toHaveTextContent(/unattended/);
    // Formatted as the dashboard formats durations; from the job's start, never the ticket's.
    expect(tiles[2]).toHaveTextContent('Median 1h 30m, P90 30h 0m');
    expect(tiles[2]).toHaveTextContent(/job start to merge/);
    expect(live().textContent).not.toMatch(/ticket start/i);
    expect(referenceTiles(main)).toHaveLength(5);
    const reads = () => calls().map(([input, init]) => [String(input), init?.method]);
    expect(reads()).toEqual([['/api/metrics', undefined]]);
    fireEvent.click(next());
    await showing(main, 'how-it-works');
    fireEvent.click(previous());
    await showing(main, 'already-operating');
    expect(within(live()).getByText('12')).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 200));
    expect(reads()).toHaveLength(1);
  });

  it.each([
    ['a reply with no fields', {}, 'Not recorded'],
    [
      'an empty store',
      {
        delivered: { tickets: 0 },
        unattended: { n: 0, of: 0 },
        timeToMerge: { medianMs: null, p90Ms: null, n: 0, of: 0 },
      },
      'Not enough data yet (0 of 5 needed)',
    ],
  ])(
    'shows the unavailable treatment for each live value on %s (AC7)',
    async (_, metrics, text) => {
      serve({ '/api/metrics': metrics });
      const main = await mount('#/tour/already-operating');
      expect(await within(live()).findAllByText(text)).toHaveLength(3);
      expect(live().querySelectorAll('[data-treatment="unavailable"]')).toHaveLength(3);
      // No figure: without the treatment's own text, the live region holds no digit.
      expect(live().textContent.replaceAll(text, '')).not.toMatch(/\d|NaN|undefined|null/);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(referenceTiles(main)).toHaveLength(5);
    },
  );

  it('says so inside the live region when the metrics read fails, and still shows the five tiles (AC7)', async () => {
    serve({ '/api/metrics': { error: { type: 'HttpError', message: 'no answer' } } }, 500);
    const main = await mount('#/tour/already-operating');
    expect(await screen.findByRole('alert')).toHaveTextContent('no answer');
    expect(live()).toContainElement(screen.getByRole('alert'));
    expect(live().querySelectorAll('[data-metric]')).toHaveLength(0);
    expect(referenceTiles(main)).toHaveLength(5);
  });

  it('draws the lifecycle with its kinds of step, four rework arrows and one way out to a person (AC8)', async () => {
    const main = await mount('#/tour/how-it-works');
    const diagram = within(main).getByRole('img');
    const drawn = boxes(diagram);
    expect(drawn.length).toBeLessThanOrEqual(13);
    const path = [
      'Ticket',
      STAGES.spec,
      'Spec challenge',
      STAGES.build,
      'Verify',
      STAGES.simplify,
      STAGES.review,
      STAGES.approve,
      STAGES.pr,
      STAGES.ci,
      'Verified merge',
    ];
    expect(drawn.map((b) => b.title)).toEqual([...path, 'A person decides']);
    // Each kind of step has its treatment and says its kind in words inside the box.
    const kind = (title: string) => {
      const box = drawn.find((b) => b.title === title);
      return [box?.group?.getAttribute('data-treatment'), box?.group?.textContent];
    };
    for (const title of [
      STAGES.spec,
      'Spec challenge',
      STAGES.build,
      STAGES.simplify,
      STAGES.review,
      STAGES.approve,
    ]) {
      expect(kind(title), title).toEqual(['agentJudgment', expect.stringContaining('agent')]);
    }
    for (const title of ['Verify', STAGES.ci]) {
      expect(kind(title), title).toEqual(['executedEvidence', expect.stringContaining('executed')]);
    }
    for (const title of [STAGES.pr, 'Verified merge']) {
      expect(kind(title), title).toEqual(['codeGate', expect.stringContaining('gate')]);
    }
    expect(kind('Ticket')[0]).toBeNull();
    // The one exit to a person: a dashed box and a dashed arrow, with the human-decision treatment.
    const person = drawn.at(-1);
    expect(person?.group?.getAttribute('data-treatment')).toBe('humanDecision');
    expect(person?.rect.getAttribute('stroke-dasharray')).toBeTruthy();
    expect(diagram.querySelectorAll('rect[stroke-dasharray]')).toHaveLength(1);
    expect(diagram.querySelectorAll('polyline[stroke-dasharray]')).toHaveLength(1);
    // Four rework arrows, each marked as rework in text.
    const rework = labels(diagram).filter((l) => l.startsWith('rework'));
    expect(rework).toHaveLength(4);
    for (const [i, about] of [/changes/, /blocking/, /scope/, /CI .*re-run.*repair/].entries()) {
      expect(rework[i]).toMatch(about);
    }
    // The legend names each kind, so none rests on colour alone.
    const legend = [...main.querySelectorAll('.MuiChip-root[data-treatment]')].map((c) => [
      c.getAttribute('data-treatment'),
      c.textContent,
    ]);
    expect(legend).toEqual([
      ['agentJudgment', expect.stringMatching(/^Implementation/)],
      ['executedEvidence', expect.stringMatching(/^Verification/)],
      ['codeGate', expect.stringMatching(/^Integration/)],
      ['blocking', expect.stringMatching(/^Rework/)],
      ['humanDecision', expect.stringMatching(/person/)],
    ]);

    // Per step: what orch requires, with what each is bound to; the diagram says who produces what.
    const table = within(main).getByRole('table');
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((h) => h.textContent),
    ).toEqual(['Step', expect.stringMatching(/requires/)]);
    const rows = within(table).getAllByRole('row').slice(1);
    const steps = rows.map((r) => r.querySelector('th')?.textContent);
    expect(steps).toEqual([
      STAGES.spec,
      STAGES.build,
      STAGES.simplify,
      STAGES.review,
      STAGES.approve,
      STAGES.pr,
      STAGES.ci,
      'Verified merge',
    ]);
    const requires = (stage: string) =>
      rows.find((r) => r.querySelector('th')?.textContent === stage)?.lastElementChild
        ?.textContent ?? '';
    expect(requires(STAGES.spec)).toMatch(/spec's content hash/);
    expect(requires(STAGES.build)).toMatch(/orch executed itself/);
    expect(requires(STAGES.build)).toMatch(/commit, its tree and the policy fingerprint/);
    expect(requires(STAGES.review)).toMatch(/commit.*only clean base merges/);
    expect(requires(STAGES.approve)).toMatch(/commit.*only clean base merges/);
    expect(requires(STAGES.ci)).toMatch(/delivered head/);
    for (const r of rows) expect(r.querySelectorAll('td')).toHaveLength(1);
    // The Step column is kept whole (ticket 0404): its names break between words only, never
    // mid-word as the other cells may on a narrow screen.
    expect(within(table).getByRole('columnheader', { name: 'Step' })).toHaveStyle({
      whiteSpace: 'nowrap',
    });
    for (const r of rows) {
      expect(r.querySelector('th')).toHaveStyle({ overflowWrap: 'break-word' });
      expect(r.querySelector('td')).toHaveStyle({ overflowWrap: 'anywhere' });
    }

    const variants = main.querySelector('[data-line="variants"]')?.textContent ?? '';
    for (const stated of [
      /^Not every ticket takes this path/,
      /CI-authoritative verification \(orch's own repository\) runs pr and ci before review/,
      /fast job runs only build, pr and ci/,
      /UI reviewers join by file pattern/,
      /acceptance items wait for a person/,
    ]) {
      expect(variants).toMatch(stated);
    }
    // A completed job is not a merge, and a ticket is not "Merged"; no roles drawing either.
    expect(labels(diagram)).not.toContain('Merged');
    expect(section(main)).not.toMatch(/\bMerged\b|\bDone\b|roles and their models/);
    expect(within(main).getAllByRole('img')).toHaveLength(1);
    expect(fetched).not.toHaveBeenCalled();
  });

  it('separates agent judgment, orch enforcement and human authority, and names three things an agent cannot do (AC9)', async () => {
    const main = await mount('#/tour/more-than-a-prompt');
    expect(shown(main).title).toBe(
      'Agents make judgments. Code enforces the required evidence and progression rules.',
    );
    expect(
      [...main.querySelectorAll('[data-authority]')].map((e) => e.getAttribute('data-authority')),
    ).toEqual(['Agent judgment', 'orch enforcement', 'Human authority']);
    expect(
      [...main.querySelectorAll('h3 [data-treatment]')].map((e) => [
        e.getAttribute('data-treatment'),
        e.textContent,
      ]),
    ).toEqual([
      ['agentJudgment', 'Agent judgment'],
      ['codeGate', 'orch enforcement'],
      ['humanDecision', 'Human authority'],
    ]);
    const cannot = [...main.querySelectorAll('[data-cannot]')].map((e) => e.textContent);
    expect(cannot).toHaveLength(3);
    cannot.forEach((text, i) => {
      expect(text.startsWith(`${String(i + 1)}. `)).toBe(true);
      // One sentence; no refusal message, job id, or ticket id.
      const sentence = text.slice(3);
      expect(sentence).toMatch(/\.$/);
      expect(sentence.slice(0, -1)).not.toMatch(/[.!?]\s/);
      expect(sentence).not.toMatch(/job-|\d{3,}|No valid|is refused:/);
    });
    for (const [i, terms] of [
      [/passing verification run/, /orch executed itself/, /exact commit/],
      [/tied to the commit/, /invalidates/, /reviewed and approved again/],
      [/read from the merge base/, /factory\.json/, /until a person accepts/],
    ].entries()) {
      for (const term of terms) expect(cannot[i]).toMatch(term);
    }
    const installed = main.querySelector('[data-line="installed"]')?.textContent ?? '';
    expect(installed).toMatch(/installed orch/);
    expect(installed).toMatch(/builds a newer version of itself/);
    const text = section(main);
    expect(text).toMatch(/Code doesn't decide whether the software is correct/);
    expect(text).toMatch(/deleted test is flagged for the reviewers, not refused/);
    expect(text).not.toMatch(/sandbox/i);
    expect(within(main).queryAllByRole('img')).toHaveLength(0);
    expect(fetched).not.toHaveBeenCalled();
  });

  /** The eleven example targets, in row order, on an installation that has the example job. */
  const EXAMPLES = [
    '#/tickets/355',
    '#/tickets',
    `#/jobs/${EXAMPLE_JOB}/events`,
    `#/jobs/${EXAMPLE_JOB}/spec`,
    `#/jobs/${EXAMPLE_JOB}/git`,
    `#/jobs/${EXAMPLE_JOB}/verification`,
    `#/jobs/${EXAMPLE_JOB}/findings`,
    `#/jobs/${EXAMPLE_JOB}/decision`,
    '#/jobs/job-7dbd59f9/events',
    PR,
    '#/tickets/366',
  ];
  const examples = (main: HTMLElement) =>
    [...main.querySelectorAll('section a')].map((a) => [a.textContent, a.getAttribute('href')]);

  it('lists what is recorded for eleven questions, each with an example link, and four evidence classes (AC10, AC11)', async () => {
    serve({ [`/api/jobs/${EXAMPLE_JOB}`]: { job: { id: EXAMPLE_JOB } } });
    const main = await mount();
    expect(fetched).not.toHaveBeenCalled();
    await go(main, 'what-it-records');
    const table = within(main).getByRole('table');
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(11);
    for (const [i, about] of [
      /asked for/,
      /Why this work/,
      /Who worked/,
      /planned.*challenged/,
      /What changed/,
      /actually run/,
      /reviewers object/,
      /approved/,
      /person decide/,
      /merged code the checked code/,
      /afterwards/,
    ].entries()) {
      expect(rows[i]?.querySelector('th')?.textContent, String(i)).toMatch(about);
      expect(rows[i]?.querySelectorAll('td')[0]?.textContent, String(i)).toMatch(/\S/);
    }
    await waitFor(() => {
      expect(examples(main)).toEqual(EXAMPLES.map((href) => ['example', href]));
    });
    // One link per row, in its last cell.
    for (const r of rows) expect(r.lastElementChild?.querySelectorAll('a')).toHaveLength(1);
    // The four classes, each named in text with its own treatment.
    const classes = [...main.querySelectorAll('h3 [data-treatment]')].map((e) => [
      e.textContent,
      e.getAttribute('data-treatment'),
    ]);
    expect(classes.map(([name]) => name)).toEqual([
      'Recorded',
      'Reconstructable',
      'Inferred',
      'Not captured',
    ]);
    expect(new Set(classes.map(([, kind]) => kind)).size).toBe(4);
    expect(main.querySelectorAll('[data-class]')).toHaveLength(4);
    const text = section(main);
    for (const stated of [
      /local/,
      /readable in the dashboard/,
      /cross-checked against Git and GitHub/,
      /not signed or tamper-proof/,
    ]) {
      expect(text).toMatch(stated);
    }
    // What is inferred stays unconfirmed, and what is not captured is named (ticket 0396 AC5).
    const held = (name: string) =>
      [...main.querySelectorAll('[data-class]')].find((e) => e.getAttribute('data-class') === name)
        ?.textContent ?? '';
    expect(held('Inferred')).toMatch(/not confirmed/);
    for (const missing of [
      /the model's private reasoning/,
      /superseded artifact text \(old versions of a rewritten specification: only a fingerprint is kept\)/,
      /which model actually ran/,
    ]) {
      expect(held('Not captured')).toMatch(missing);
    }
    // One line leads into the Landscape group, without restating its headline (AC4).
    const bridges = [...main.querySelectorAll('[data-bridge]')].map((b) => b.textContent);
    expect(bridges).toEqual(['Next: where this sits among the systems you already know.']);
    // No id is written on the slide: the real ones are only behind the links.
    expect(text).not.toMatch(/job-[0-9a-f]{8}|\b0?3(?:55|66)\b|#?281\b/);
    // One read, GET with no body, never repeated.
    const reads = () => calls().map(([input, init]) => [String(input), init?.method]);
    expect(reads()).toEqual([[`/api/jobs/${EXAMPLE_JOB}`, undefined]]);
    for (const [, init] of calls()) expect(init?.body).toBeUndefined();
    fireEvent.click(previous());
    await showing(main, 'more-than-a-prompt');
    fireEvent.click(next());
    await showing(main, 'what-it-records');
    expect(examples(main)).toHaveLength(11);
    await new Promise((r) => setTimeout(r, 200));
    expect(reads()).toHaveLength(1);
  });

  it.each([
    [
      'is not on this installation (404)',
      () => {
        serve({});
      },
    ],
    [
      'cannot be read',
      () => {
        fetched = vi.fn(() => Promise.reject(new Error('offline')));
        vi.stubGlobal('fetch', fetched);
      },
    ],
  ])(
    'shows only the pull request link, and no alert, when the example job %s (AC11)',
    async (_, answer) => {
      answer();
      const main = await mount('#/tour/what-it-records');
      await waitFor(() => {
        expect(fetched).toHaveBeenCalledTimes(1);
      });
      await new Promise((r) => setTimeout(r, 200));
      expect(examples(main)).toEqual([['example', PR]]);
      expect(within(main).getAllByRole('row')).toHaveLength(12);
      expect(screen.queryByRole('alert')).toBeNull();
    },
  );
});

describe('Tour sources (AC10, AC11, AC14)', () => {
  /** Every module under web/src/tour/ but the tests, by path. */
  const tour = import.meta.glob<string>(['./tour/*.ts', './tour/*.tsx', '!./tour/*.test.tsx'], {
    query: '?raw',
    import: 'default',
    eager: true,
  });
  /** Every source file under web/src, this test file excepted: it names what must not appear. */
  const web = import.meta.glob<string>(['./**/*.ts', './**/*.tsx', '!./Tour.test.tsx'], {
    query: '?raw',
    import: 'default',
    eager: true,
  });

  it('reads no API outside tourReads.tsx, never polls, and sets no colour, size, weight, or pixel spacing of its own', () => {
    expect(Object.keys(tour).length).toBeGreaterThanOrEqual(11);
    // The two readers: each names its GET helper, and nothing else in the Tour reads.
    expect(readsSource).toMatch(/fetchMetrics\(\)/);
    expect(readsSource).toMatch(/fetchDetail\(EXAMPLE_JOB\)/);
    expect(readsSource.match(/\bfetch\w*\(/g)).toHaveLength(2);
    for (const [path, source] of [
      ['Tour.tsx', tourSource],
      ['tourIcons.tsx', iconsSource],
      ...Object.entries(tour),
    ] as [string, string][]) {
      expect(source, path).not.toMatch(/api\.ts|\bfetch\w*\(|usePolled|setInterval/);
    }
    expect(readsSource).not.toMatch(/usePolled|setInterval|\bpost\w*\(/);
    for (const [path, source] of [
      ['Tour.tsx', tourSource],
      ['tourReads.tsx', readsSource],
      ['tourIcons.tsx', iconsSource],
      ...Object.entries(tour),
    ] as [string, string][]) {
      expect(source, path).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/);
      expect(source, path).not.toMatch(
        /['"](?:black|white|red|green|blue|gray|grey|orange|yellow|purple)['"]/,
      );
      expect(source, path).not.toMatch(
        /font(?:Size|Weight)|font-(?:size|weight)|\d(?:px|rem|em)\b/,
      );
      // The heading that takes the focus keeps the browser's focus ring.
      expect(source, path).not.toMatch(/outline:/);
    }
  });

  it('imports no component that opens, expands, or hides content (AC9)', () => {
    const component =
      '(?:Accordion\\w*|Drawer|SwipeableDrawer|Dialog\\w*|Collapse|Popover|Popper|Tooltip|Menu\\w*|Select)';
    const sources = [
      ['Tour.tsx', tourSource],
      ['tourReads.tsx', readsSource],
      ...Object.entries(tour),
    ] as [string, string][];
    let imports = 0;
    for (const [path, source] of sources) {
      for (const [, names = '', from = ''] of source.matchAll(
        /import\s+([\s\S]*?)\s+from\s+'([^']+)'/g,
      )) {
        imports += 1;
        for (const name of names.split(/[\s{},]+/).filter(Boolean)) {
          expect(name, path).not.toMatch(new RegExp(`^${component}$`));
        }
        expect(from, path).not.toMatch(new RegExp(`/${component}$`));
      }
    }
    // The check reads real imports: the shell's MUI components among them.
    expect(imports).toBeGreaterThan(sources.length);
    expect(tourSource).toMatch(
      /import\s+\{[\s\S]*\bLinearProgress\b[\s\S]*\}\s+from\s+'@mui\/material'/,
    );
  });

  it('says none of the claims ticket 0392 removed (ticket 0392 AC2)', () => {
    for (const [path, source] of Object.entries(web)) {
      for (const gone of [
        'minutes to write',
        'hours to check',
        'nothing is sent anywhere',
        'no server',
        'the same seven stages',
        'each gate judges one commit',
        'audit-grade',
        'immutable',
        // The discovery audit's other unqualified claims (ticket 0396 AC6; docs/tour.md, Final
        // review, has one row per claim with where the Tour qualifies it).
        'guarantees correctness',
        'code decides whether work is correct',
        'independent reviewers',
        'branch protection requires',
        'cannot auto-merge',
        'every state change is recorded',
        'every refusal is recorded',
        'pinned to the same commit',
        'parallelism caused',
        'every intervention is',
      ]) {
        expect(source.toLowerCase(), path).not.toContain(gone);
      }
    }
  });

  it('says the tagline on at most two slides (ticket 0396 AC2)', () => {
    const slides = ['why', 'how', 'landscape', 'boundaries'].map((m) => tour[`./tour/${m}.tsx`]);
    expect(slides.every((s) => s !== undefined)).toBe(true);
    const said = slides.join('\n').match(/Unattended, not unchecked/g) ?? [];
    expect(said.length).toBeGreaterThanOrEqual(1);
    expect(said.length).toBeLessThanOrEqual(2);
  });

  it('keeps every figure of the reference installation in reference.ts, and no path of a machine (ticket 0396)', () => {
    // A figure in a slide module would outlive the snapshot it came from: slides read REFERENCE.
    const figures = REFERENCE.figures.flatMap((f) =>
      'denominator' in f ? [`${String(f.value)} of ${String(f.denominator)}`] : [],
    );
    expect(figures.length).toBeGreaterThanOrEqual(4);
    for (const [path, source] of Object.entries(tour)) {
      if (path.endsWith('/reference.ts')) continue;
      for (const figure of figures) {
        expect(source, path).not.toContain(figure);
        expect(source, path).not.toContain(figure.replace(' of ', ' / '));
      }
      expect(source, path).not.toMatch(
        /\b[A-Z]:[\\/](?!\/)|\/(?:Users|home)\/|AppData|localhost|127\.0\.0\.1/,
      );
    }
  });

  it('shows no figure of this machine on every installation (AC11)', () => {
    expect(Object.keys(web).length).toBeGreaterThan(40);
    for (const [path, source] of Object.entries(web)) {
      for (const gone of ['89 of 89', '70 of those 89', 'Scorecard', 'prevented 27']) {
        expect(source, path).not.toContain(gone);
      }
    }
  });

  it('gives every reference figure a one-sentence definition of at most 140 characters (AC10)', () => {
    for (const { definition: d } of REFERENCE.figures) {
      expect(d.length, d).toBeLessThanOrEqual(140);
      expect(d, d).not.toMatch(/\n/);
      expect(d, d).toMatch(/\.$/);
      expect(d.slice(0, -1), d).not.toMatch(/[.!?]\s/);
    }
  });
});

describe('Tour: boundaries and use (ticket 0395)', () => {
  /** Serves `routes` by path with 200; any other path is a 404, as for a job this store lacks. */
  function serve(routes: Record<string, unknown>) {
    fetched = vi.fn((input: string) => {
      const path = new URL(input, 'http://localhost').pathname;
      const found = path in routes;
      return Promise.resolve(
        new Response(
          JSON.stringify(
            found ? routes[path] : { error: { type: 'NotFoundError', message: 'no' } },
          ),
          { status: found ? 200 : 404, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    });
    vi.stubGlobal('fetch', fetched);
  }
  const slide = (main: HTMLElement) => {
    const s = main.querySelector('section');
    if (s === null) throw new Error('no slide');
    return s;
  };
  const line = (main: HTMLElement, name: string) =>
    main.querySelector(`[data-line="${name}"]`)?.textContent ?? '';
  const hrefsOf = (main: HTMLElement) =>
    [...slide(main).querySelectorAll('a')].map((a) => a.getAttribute('href'));
  const pct = (n: number, of: number) => `${((n / of) * 100).toFixed(1)}%`;
  const LIMITS =
    "This is evidence, not proof. An objection rate doesn't show which reviewer is right, only " +
    'that Sonnet passed nearly everything. orch never changes its own models: it draws and ' +
    'records, and a person decides.';
  const CLOSE = 'Autonomous delivery does not have to mean unaccountable delivery.';

  it('guarantees-end shows what orch enforces, what depends on the environment, and what is not guaranteed, then the product boundaries (AC2)', async () => {
    const main = await mount('#/tour/guarantees-end');
    expect(shown(main).title).toBe(
      'orch enforces the process. Correctness still rests on your tests and your environment.',
    );
    const groups: [name: string, kind: string, items: string[]][] = [
      [
        'Enforced by orch',
        'codeGate',
        [
          'legal progression',
          'required registered evidence',
          'verification validity',
          'recorded review and approval conditions',
          'delivery eligibility',
          "exact-head merges on orch's merge path",
          'a recorded merge confirmation and tree comparison',
        ],
      ],
      [
        'Depends on the environment',
        'inferred',
        [
          'test-suite quality and coverage',
          'GitHub configuration and required checks',
          'branch protection',
          'external service availability',
          "the local machine's integrity",
          "the repository's verification policy",
        ],
      ],
      [
        'Not guaranteed',
        'blocking',
        [
          'absence of defects',
          'every agent judgment or review being right',
          'full filesystem confinement',
          'cryptographic audit integrity',
          'hidden model reasoning',
          'full preservation of superseded artifacts',
          'preventing actions outside orch, such as a person merging directly on GitHub',
          "preventing every merge race without GitHub's up-to-date rule (detected against prevented)",
        ],
      ],
    ];
    for (const [name, kind, items] of groups) {
      const region = within(main).getByRole('region', { name });
      expect(region.querySelector('[data-treatment]')).toHaveAttribute('data-treatment', kind);
      expect([...region.querySelectorAll('li')].map((li) => li.textContent)).toEqual(items);
    }
    expect(groups.map(([, , items]) => items.length)).toEqual([7, 6, 8]);
    const code = within(main)
      .getByRole('region', { name: 'Not guaranteed' })
      .querySelectorAll('code');
    expect([...code].map((c) => c.textContent)).toEqual(['detected', 'prevented']);
    expect(
      within(main).getByRole('heading', { level: 3, name: 'Deliberate product boundaries' }),
    ).toBeInTheDocument();
    expect(line(main, 'boundaries')).toBe(
      'Local and single-user · Claude Code and GitHub · foreground orchestration · limited ' +
        'concurrency (one ticket, optionally two during CI) · no general agent hosting · no ' +
        'shared team tracker.',
    );
  });

  it('using-orch shows six steps, five panels with their example links, the stops line and the failure diagram (AC3)', async () => {
    serve({ [`/api/jobs/${EXAMPLE_JOB}`]: { job: { id: EXAMPLE_JOB } } });
    const main = await mount('#/tour/using-orch');
    const steps = [...main.querySelectorAll('ol[aria-label="What a person does"] > li')];
    expect(steps.map((li) => li.textContent)).toEqual([
      '1. Define intended work',
      '2. File tickets with acceptance criteria',
      '3. orch start',
      '4. Watch if you like',
      '5. Resolve exceptions',
      '6. Inspect delivered changes and their evidence',
    ]);
    expect(steps[2]?.querySelector('code')).toHaveTextContent('orch start');
    expect(steps[4]?.querySelector('[data-treatment]')).toHaveAttribute(
      'data-treatment',
      'humanDecision',
    );
    expect(main.querySelectorAll('[data-treatment="humanDecision"]').length).toBeGreaterThan(0);
    expect(
      within(main)
        .getAllByRole('heading', { level: 3 })
        .map((h) => h.textContent),
    ).toEqual([
      'Ready backlog',
      'Current job progress',
      'Review / verification artifact',
      'Merge receipt',
      'Escalation brief',
    ]);
    expect(slide(main)).toHaveTextContent(
      'The reason, plus one-click answers that are existing operations',
    );
    expect(line(main, 'stops')).toBe(
      "Not every stop is a real decision. orch still hits preventable operational stops, and most past stops haven't been attributed to a cause yet.",
    );
    const diagram = within(main).getByRole('img');
    expect(diagram).toHaveAccessibleName('What happens when something goes wrong');
    const desc = diagram.querySelector('desc')?.textContent ?? '';
    for (const kind of [
      'Review rejects the round',
      'CI fails',
      'PR conflicts at merge',
      'Claude exits without moving the job',
      'CI pending, GitHub unreadable, merge waiting',
      'Controller interrupted',
      'A decision only a person can make: straight to the stop',
      'recovered within budget, so the factory continues',
      'stops, so a person decides',
    ]) {
      expect(desc).toContain(kind);
    }
    // No budget numbers.
    expect(desc).not.toMatch(/\d/);
    await waitFor(() => {
      expect(hrefsOf(main)).toEqual([
        '#/tickets',
        '#/jobs',
        jobHref(EXAMPLE_JOB, 'Verification'),
        jobHref(EXAMPLE_JOB, 'Findings'),
        '#/tickets/355',
        jobHref('job-7dbd59f9', 'Events'),
      ]);
    });
  });

  it('using-orch shows only the Tickets and Jobs links where the example job is absent (AC3)', async () => {
    serve({});
    const main = await mount('#/tour/using-orch');
    await waitFor(() => {
      expect(fetched).toHaveBeenCalledTimes(1);
    });
    await new Promise((r) => setTimeout(r, 200));
    expect(hrefsOf(main)).toEqual(['#/tickets', '#/jobs']);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('delivery-data draws the reference objection rates, the removal, the builders and the limits (AC4)', async () => {
    serve({});
    const main = await mount('#/tour/delivery-data');
    const chart = within(main).getByRole('img');
    expect(chart).toHaveAccessibleName('Reviewer objection rate, both models in the pool');
    const desc = chart.querySelector('desc')?.textContent ?? '';
    for (const part of [MODELS.window.from, MODELS.window.to, ...MODELS.roles]) {
      expect(desc).toContain(part);
    }
    for (const r of MODELS.reviewers) {
      expect(desc).toContain(
        `${r.model}: ${String(r.objections)} of ${String(r.reviews)} (${pct(r.objections, r.reviews)})`,
      );
    }
    expect(chart.querySelectorAll('[data-bar]')).toHaveLength(2);
    const reference = within(main).getByRole('region', { name: 'Reference installation' });
    expect(reference).toContainElement(chart);
    expect(reference).toHaveTextContent(MODELS.takenAt);
    expect(within(main).queryByRole('region', { name: 'This installation' })).toBeNull();
    const removed = line(main, 'removed');
    expect(removed).toMatch(/^A person removed Sonnet from those four pools \(/);
    expect(removed).toContain('The draws show the change; no ticket records it.');
    expect(removed).toContain(MODELS.removed.lastDraw);
    const { objections, reviews } = MODELS.haikuSince;
    expect(removed).toContain(
      `Haiku alone has objected in ${String(objections)} of ${String(reviews)} reviews (${pct(objections, reviews)})`,
    );
    const builders = line(main, 'builders');
    for (const b of MODELS.builders) {
      expect(builders).toContain(`${pct(b.firstPass, 1)} of ${b.model}'s ${String(b.jobs)}`);
    }
    expect(main.querySelector('[data-line="builders"] strong')).toHaveTextContent(
      'No change made.',
    );
    // The removal and the builders are reference figures too: inside the region.
    for (const name of ['removed', 'builders']) {
      expect(reference).toContainElement(main.querySelector<HTMLElement>(`[data-line="${name}"]`));
    }
    expect([...main.querySelectorAll('p')].filter((p) => p.textContent === LIMITS)).toHaveLength(1);
    expect(line(main, 'compared')).toMatch(
      /objection rates, blocking findings, revisions, finding dispositions, review duration, delivery time, rework, corrective tickets and interventions/,
    );
    // The A/B steps are in docs/tour.md's Walkthrough, not on the slide: one line says the rule.
    expect(main.querySelector('ol')).toBeNull();
    const excerpt = reference.querySelector('blockquote');
    for (const command of MODELS.commands) expect(excerpt).toHaveTextContent(command);
    expect(reference).toHaveTextContent('Source: docs/tour.md');
    // No table of model names.
    expect(within(main).queryByRole('table')).toBeNull();
  });

  it('delivery-data claims a flag on the Agents page only for reviewer objection rates (AC5)', async () => {
    const main = await mount('#/tour/delivery-data');
    const ab = line(main, 'ab');
    expect(ab).toContain(
      'the Agents page flags a difference only in reviewer objection rates (at least 20 reviews each, |z| ≥ 1.96)',
    );
    expect(ab).toContain('builder outcomes are shown side by side');
    for (const sentence of ab.split(/(?<=\.)\s/)) {
      if (sentence.includes('flag')) {
        expect(sentence).toMatch(/objection rates/);
        expect(sentence).not.toMatch(/first-pass|rounds|CI repairs|escalations/);
      }
    }
  });

  it('what-changes shows five implications, where orch is today, the closing line and the explore links (AC6)', async () => {
    const main = await mount('#/tour/what-changes');
    const lists = [...slide(main).querySelectorAll('ul')];
    expect(lists).toHaveLength(2);
    expect([...(lists[0]?.children ?? [])].map((li) => li.textContent)).toEqual([
      'Coding capacity and delivery capacity are different things.',
      'Work done without continuous supervision needs explicit mechanisms for confidence.',
      'Agent judgment is useful without being the sole authority.',
      'Traceability lets you learn which models, workflows and assurance mechanisms help.',
      'Human attention can go to intent, architecture, exceptions and ambiguous trade-offs.',
    ]);
    const today = [...(lists[1]?.children ?? [])].map((li) => li.textContent);
    expect(today).toHaveLength(5);
    const delivered = REFERENCE.figures.find((f) => f.label === 'Verified tickets delivered');
    expect(today[0]).toContain(`${String(delivered?.value)} tickets delivered by a verified merge`);
    expect(today[0]).toContain('reference installation');
    expect(today[0]).toContain(REFERENCE.takenAt);
    expect(today.slice(1)).toEqual([
      'An implemented control plane.',
      'Explicit assurance mechanisms.',
      'Ongoing work to reduce unnecessary interruptions.',
      'Broader repository and developer adoption still to be shown.',
    ]);
    const close = [...main.querySelectorAll('p strong')].filter((s) => s.textContent === CLOSE);
    expect(close).toHaveLength(1);
    expect(hrefsOf(main)).toEqual(['#/jobs', '#/runs', '#/agents', REPO_URL, LANDSCAPE_URL]);
    for (const a of slide(main).querySelectorAll('a')) {
      const out = !a.getAttribute('href')?.startsWith('#');
      expect(a.getAttribute('target')).toBe(out ? '_blank' : null);
      expect(a.getAttribute('rel')).toBe(out ? 'noopener' : null);
    }
    expect(slide(main).textContent).not.toMatch(/\breplac|roadmap|\bNext:|fit test|taken on only/i);
  });

  it('shows no number in a region labelled This installation, and every reference figure with its date, on an empty installation (AC7)', async () => {
    serve({ '/api/metrics': {}, '/api/agents': {} });
    const main = await mount();
    for (const id of BOUNDARY_IDS) {
      await go(main, id);
      await new Promise((r) => setTimeout(r, 50));
      expect(screen.queryByRole('region', { name: 'This installation' }), id).toBeNull();
      expect(screen.queryByRole('alert'), id).toBeNull();
      // Outside the numbered steps, the A/B rule and what is labelled as the reference, no digit.
      const rest = slide(main).cloneNode(true) as HTMLElement;
      for (const el of rest.querySelectorAll('ol, [data-line="ab"], [data-reference], svg')) {
        el.remove();
      }
      for (const li of rest.querySelectorAll('li')) {
        if (li.textContent.includes('reference installation')) {
          expect(li.textContent, id).toContain(REFERENCE.takenAt);
          li.remove();
        }
      }
      expect(rest.textContent, id).not.toMatch(/\d/);
    }
    // The figures of delivery-data are all in its one reference region, with the date.
    await go(main, 'delivery-data');
    const reference = within(main).getByRole('region', { name: 'Reference installation' });
    expect(reference).toHaveTextContent(`snapshot taken ${MODELS.takenAt}`);
    expect(reference).toContainElement(within(main).getByRole('img'));
  });

  it('keeps the model block and docs/tour.md the same sitting (AC9)', () => {
    expect(MODELS.takenAt).toBe(REFERENCE.takenAt);
    expect(tourDoc).toContain(`**${MODELS.takenAt}**`);
    for (const value of [
      MODELS.window.from,
      MODELS.window.to,
      MODELS.removed.lastDraw,
      MODELS.removed.nextDraw,
    ]) {
      expect(tourDoc, value).toContain(value);
    }
    for (const r of MODELS.reviewers) {
      expect(tourDoc).toContain(
        `"${r.model.toLowerCase()}":{"objections":${String(r.objections)},"reviews":${String(r.reviews)}}`,
      );
    }
    const { objections, reviews } = MODELS.haikuSince;
    expect(tourDoc).toContain(
      `"haikuSince":{"objections":${String(objections)},"reviews":${String(reviews)}}`,
    );
    for (const b of MODELS.builders) {
      expect(tourDoc).toContain(
        `"model":"${b.model.toLowerCase()}","sameAsAuthor":null,"fellBack":false,"jobs":${String(b.jobs)},"firstPassRate":${String(b.firstPass)}`,
      );
    }
  });
});

describe('Tour: nothing to open (AC9)', () => {
  /** Every element the owner's rule forbids: anything that opens, expands, or hides content. */
  const EXPANDABLE = [
    'details',
    'summary',
    'dialog',
    '[role="dialog"]',
    '[role="tooltip"]',
    '[aria-expanded]',
    '[aria-haspopup]',
    '.MuiAccordion-root',
    '.MuiDrawer-root',
    '.MuiCollapse-root',
    '.MuiPopover-root',
    '.MuiPopper-root',
    '.MuiTooltip-popper',
    '.MuiMenu-root',
  ].join(', ');

  it.each([
    ['an answering store, wide', true, 'wide'],
    ['an answering store, narrow', true, 'narrow'],
    ['an answering store, presenting', true, 'presenting'],
    ['an empty store, wide', false, 'wide'],
    ['an empty store, narrow', false, 'narrow'],
    ['an empty store, presenting', false, 'presenting'],
  ] as const)(
    'has no expandable element and no title attribute on any slide, on %s',
    async (_, answering, mode) => {
      if (!answering) {
        // Nothing answers: every read is a 404, as for a store without the example job.
        fetched = vi.fn(() =>
          Promise.resolve(
            new Response('{}', { status: 404, headers: { 'Content-Type': 'application/json' } }),
          ),
        );
        vi.stubGlobal('fetch', fetched);
      }
      if (mode !== 'narrow') wide();
      const main = await mount();
      if (mode === 'presenting') {
        fireEvent.click(screen.getByRole('button', { name: 'Present' }));
        await waitFor(() => {
          expect(screen.queryByRole('banner')).toBeNull();
        });
      }
      for (const id of IDS) {
        await go(main, id);
        const found = [...main.querySelectorAll(EXPANDABLE)].map((e) => e.outerHTML.slice(0, 80));
        expect(found, id).toEqual([]);
        // A title attribute is hidden detail; SVG <title> and <desc> elements are text
        // alternatives, and the selector matches only the attribute.
        const titled = [...main.querySelectorAll('[title]')].map((e) => e.outerHTML.slice(0, 80));
        expect(titled, id).toEqual([]);
        // Nothing is open over the Tour either.
        expect(document.querySelector('.MuiModal-root, [role="tooltip"]'), id).toBeNull();
      }
    },
  );
});
