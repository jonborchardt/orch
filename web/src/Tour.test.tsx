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
import initSource from '../../src/cli/init.ts?raw';
import mainSource from '../../src/cli/main.ts?raw';
import runSource from '../../src/cli/run.ts?raw';
import uiSource from '../../src/cli/ui.ts?raw';
import actionsSource from './Actions.tsx?raw';
import { App } from './App.tsx';
import reposSource from './Repos.tsx?raw';
import { STAGES } from './format.ts';
import tourSource from './Tour.tsx?raw';
import iconsSource from './tourIcons.tsx?raw';
import readsSource from './tourReads.tsx?raw';
import { theme } from './theme.ts';
import { MODELS } from './tour/reference.ts';
import { GROUPS, REGISTRY, SLIDES } from './tour/slides.ts';

configure({ asyncUtilTimeout: 10_000 });

/**
 * The thirteen slides in presentation order, by group. The headlines are read from `SLIDES`, never
 * pinned here.
 */
const ORDER: [group: string, ids: string[]][] = [
  ['Why', ['beyond-coding', 'what-orch-is']],
  ['How', ['using-orch', 'how-it-works', 'more-than-a-prompt', 'what-it-records']],
  ['In practice', ['already-operating', 'delivery-data']],
  ['Where it fits', ['guarantees-end', 'landscape', 'alternatives']],
  ['Wrap-up', ['what-you-can-do', 'what-changes']],
];
const GROUP_NAMES = ORDER.map(([group]) => group);
/** The slides of the Landscape module (ticket 0394). */
const LANDSCAPE = ['landscape', 'alternatives'];
/** The slides of the Boundaries and use module (ticket 0395). */
const BOUNDARY_IDS = [
  'guarantees-end',
  'using-orch',
  'delivery-data',
  'what-you-can-do',
  'what-changes',
];
/** Removed slides: each address now opens the first slide. */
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
  'assurance-alternatives',
];
const titled = (id: string): [string, string] => [id, SLIDES.find((s) => s.id === id)?.title ?? ''];
const CARRIED: [id: string, title: string][] = ORDER.flatMap(([, ids]) => ids).map(titled);
/** A slide's number in the navigator, from 1. */
const numberOf = (id: string) => String(CARRIED.findIndex(([i]) => i === id) + 1);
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
    notTaken: [],
    questions: [],
    jobCheckouts: [],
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
  '/api/running': {
    controllers: [],
    sessions: [],
    idle: { since: null, source: 'none', last: null },
  },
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
      position: `${numberOf('already-operating')} of ${N}: ${titleOf('already-operating')}`,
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

  it('has the thirteen slides in presentation order, in five groups of consecutive slides, and a registry of 13 (ticket 0392 AC1, ticket 0394 AC1, ticket 0395 AC1, ticket 0424 AC1)', async () => {
    expect(IDS).toHaveLength(13);
    expect(SLIDES.map((s) => s.id)).toEqual(IDS);
    expect(SLIDES.map((s) => s.title)).toEqual(TITLES);
    expect(new Set(IDS).size).toBe(IDS.length);
    for (const id of IDS) expect(id).toMatch(/^[a-z]+(?:-[a-z]+)*$/);
    for (const title of TITLES) expect(title).not.toBe('');
    expect(GROUPS.map((g) => g.name)).toEqual(GROUP_NAMES);
    expect(GROUPS.map((g) => g.slides.map((s) => s.id))).toEqual(ORDER.map(([, ids]) => ids));
    // The registry sets the order and the groups; no carried-over slide is left, so the slides are
    // the registry's.
    expect(REGISTRY).toHaveLength(13);
    expect(REGISTRY.map((r) => r.id)).toEqual(IDS);
    expect(REGISTRY.map((r) => r.group)).toEqual(
      ORDER.flatMap(([group, ids]) => ids.map(() => group)),
    );
    expect(REGISTRY.filter((r) => LANDSCAPE.includes(r.id))).toEqual([
      { group: 'Where it fits', id: 'landscape', question: 'What category of system is orch?' },
      {
        group: 'Where it fits',
        id: 'alternatives',
        question: 'How does orch differ from orchestrators I already know?',
      },
    ]);
    const registry = new Set(REGISTRY.map((r) => r.id));
    for (const id of REMOVED) expect(registry.has(id)).toBe(false);
    // docs/tour.md's table matches the registry row for row.
    const rows = [
      ...tourDoc.matchAll(/^\| ([A-Z][A-Za-z -]+?) +\| `([a-z-]+)` +\| (.+?) +\|$/gm),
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
    await showing(main, 'what-you-can-do');
    // The new slide's title and position are announced politely.
    expect(within(main).getAllByRole('status')[0]).toHaveTextContent(
      `12 of ${N}: ${titleOf('what-you-can-do')}`,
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
    for (const g of GROUP_NAMES) {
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
    fireEvent.click(within(nav).getByRole('link', { name: `3. ${titleOf('using-orch')}` }));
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
    for (const g of GROUP_NAMES) {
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
    const target = within(nav).getByRole('link', { name: `3. ${titleOf('using-orch')}` });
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
    await showing(main, 'using-orch');
    expect(within(nav).getByRole('link', { name: `3. ${titleOf('using-orch')}` })).toHaveAttribute(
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
const DIAGRAMS = ['what-orch-is', 'using-orch', 'how-it-works'];
/** Every named, described drawing by slide: the diagrams, and delivery-data's two charts. */
const DRAWN = [...DIAGRAMS, 'delivery-data', 'delivery-data'];

describe('Tour: every slide (tickets 0348, 0390, 0395)', () => {
  it('has one named, described diagram on each slide that draws one (ticket 0360 AC3)', async () => {
    const main = await mount();
    const drawn: string[] = [];
    for (const id of IDS) {
      await go(main, id);
      // The sparklines of alternatives are named by their label, checked in the Landscape group.
      const diagrams = within(main)
        .queryAllByRole('img')
        .filter((d) => d.getAttribute('data-chart') !== 'sparkline');
      expect(diagrams.length, id).toBe(DRAWN.filter((d) => d === id).length);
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
    expect(counted.items).toBeGreaterThanOrEqual(20);
    // The system, the lifecycle, and the failures (ticket 0395) draw 28.
    expect(counted.boxes).toBeGreaterThanOrEqual(28);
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
    // exceptions are the pull request behind an "example" link, the landscape analysis under both
    // Landscape slides, and what-changes' repository link.
    const hrefs = full.flatMap((s) => s.hrefs);
    expect(hrefs.filter((href) => !/^#\/(?:[a-z]|$)/.test(href))).toEqual([
      PR,
      LANDSCAPE_URL,
      LANDSCAPE_URL,
      REPO_URL,
    ]);
    // The shared header's two elements are not on the tour, whatever the runner would say.
    await new Promise((r) => setTimeout(r, 200)); // several refresh intervals
    expect(screen.queryByRole('region', { name: 'Factory status' })).toBeNull();
    expect(document.body.textContent).not.toContain(REBUILD);
    for (const value of NAMED) expect(document.body.textContent).not.toContain(value);
    expect(fetched.mock.calls.length).toBeGreaterThan(0);
    for (const call of fetched.mock.calls) {
      const [input, init] = call as [unknown, RequestInit | undefined];
      expect(String(input)).toMatch(/^\/api\/jobs\/job-16793858(\?|$)/);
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
  /** The slide's section, and its text outside every table. */
  async function open(id: string) {
    const main = await mount(`#/tour/${id}`);
    await showing(main, id);
    const section = main.querySelector('section');
    if (section === null) throw new Error('no slide');
    const paragraphs = [...section.querySelectorAll('p')].filter((p) => !p.closest('table'));
    return { main, section, paragraphs };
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
  /** The tools of docs/landscape.md's Matrix, in its order, orch last. */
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

  it('sets the tools and operating models against what governs the merge, with the analysis linked (AC2, AC5)', async () => {
    const { main, section } = await open('landscape');
    expect(within(main).queryAllByRole('img')).toHaveLength(0);
    const { head, rows } = cells(
      within(section).getByRole('table', {
        name: 'Where different tools put the delivery decision',
      }),
    );
    expect(head).toEqual(['Tool or operating model', 'What it handles', 'What governs merge']);
    expect(rows.map((r) => r[0])).toEqual([
      'Claude Code',
      'Task-to-PR agents',
      'Beads',
      'Gas Town',
      'GitHub merge queue',
      'orch',
    ]);
    for (const row of rows) {
      expect(row).toHaveLength(3);
      for (const cell of row) expect(cell.trim()).not.toBe('');
    }
    expect(section.querySelector('[data-line="combines"]')).toHaveTextContent(
      /^orch combines a persistent backlog/,
    );
    expect(within(section).getByRole('link', { name: /^Landscape analysis/ })).toHaveAttribute(
      'href',
      LANDSCAPE_URL,
    );
  });

  it('gives each orchestration system its paragraph and a sparkline against orch, one shared key, and the governance table (AC3, AC5)', async () => {
    const { section } = await open('alternatives');
    // One paragraph per tool but orch, opening with its name, in the Matrix's order.
    const items = [...section.querySelectorAll<HTMLElement>('[data-compare]')];
    expect(items.map((p) => p.dataset['compare'])).toEqual(TOOLS.slice(0, -1));
    const table = within(section).getByRole('table', {
      name: 'How other tools coordinate agents and govern delivery',
    });
    for (const p of items) {
      const tool = p.dataset['compare'] ?? '';
      expect(p.textContent.startsWith(`${tool} `)).toBe(true);
      // Its sparkline sits directly under it, in the same panel, and says the comparison in words.
      const line = p.nextElementSibling;
      expect(line?.getAttribute('data-chart'), tool).toBe('sparkline');
      expect(line).toHaveAccessibleName(
        new RegExp(`^${tool.replace(/[()]/g, '\\$&')} against orch`),
      );
      expect(
        p.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING,
        tool,
      ).toBeTruthy();
    }
    // One key for all of them, above the first: an example drawn with its phases named.
    const charts = [...section.querySelectorAll('[data-chart="sparkline"]')];
    expect(charts).toHaveLength(TOOLS.length);
    const example = charts[0];
    expect(example).toHaveAccessibleName(/^How to read a sparkline\./);
    for (const phase of ['track', 'refine', 'build', 'review and', 'verify', 'merge and']) {
      expect(example?.textContent).toContain(phase);
    }
    const { head, rows } = cells(table);
    expect(head).toEqual(['Tool', 'What it coordinates', 'How delivery is governed']);
    expect(rows.map((r) => r[0])).toEqual(TOOLS);
    for (const row of rows) expect(row).toHaveLength(3);
    expect(section.querySelector('[data-line="design-choice"]')).toHaveTextContent(
      /^The design choice in orch:/,
    );
    expect(section.querySelector('[data-line="design-choice"]')).toHaveTextContent(
      /exception is a repository's own review check: .* waits for Merge on the dashboard\./,
    );
  });

  it('makes none of the claims never made (AC6, AC7)', async () => {
    const texts: string[] = [];
    for (const id of LANDSCAPE) {
      texts.push((await open(id)).section.textContent);
      cleanup();
    }
    const all = texts.join('\n');
    for (const sentence of all.split(/(?<=[.:;])\s+/)) {
      if (/only tool/i.test(sentence)) {
        expect(sentence).toMatch(/nine systems compared/);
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

  it('sets three operating models side by side by what you hand off and what you still do, with no figure (AC4)', async () => {
    const main = await mount('#/tour/beyond-coding');
    const names = ['AI-assisted coding', 'Task-to-PR agent', 'orch'];
    const models = [...main.querySelectorAll('[data-model]')];
    expect(models.map((m) => m.getAttribute('data-model'))).toEqual(names);
    expect(
      within(main)
        .getAllByRole('heading', { level: 3 })
        .map((h) => h.textContent),
    ).toEqual(names);
    for (const m of models) expect(m).toHaveTextContent(/^You hand off: /);
    expect(models[2]).toHaveTextContent(/backlog through verified merge/);
    const text = section(main);
    expect(text.match(/You still: /g)).toHaveLength(3);
    expect(text).toMatch(/This tour follows a change through orch/);
    // Conceptual only: no duration, count, or other measured figure.
    expect(text).not.toMatch(/\d/);
    expect(fetched).not.toHaveBeenCalled();
  });

  it('draws the local controller, the worker it calls, the boundary, labelled arrows, and who decides what (AC5)', async () => {
    const main = await mount('#/tour/what-orch-is');
    const diagram = within(main).getByRole('img');
    const drawn = boxes(diagram);
    expect(drawn.map((b) => b.title).sort()).toEqual(
      [
        'Claude Code',
        'GitHub PR, CI, and merge',
        'Human decision',
        'Isolated Git worktree',
        'Local orch controller',
        'Tickets and policy',
      ].sort(),
    );
    const said = labels(diagram);
    for (const label of [
      'one per job',
      'opens the PR, reads CI, merges',
      'launches a session per job and per rework; state changes only through orch commands',
      'works in it',
      'budget spent or a decision needed',
    ]) {
      expect(said).toContain(label);
    }
    // The one dashed arrow goes to a person.
    expect(diagram.querySelectorAll('polyline[stroke-dasharray]')).toHaveLength(1);
    expect(
      drawn.find((b) => b.title === 'Human decision')?.group?.getAttribute('data-treatment'),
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
      /records stay on your machine/,
      /Claude Code sends code to Anthropic/,
      /GitHub handles PRs and CI/,
      /no hosted service or telemetry/,
    ]) {
      expect(line).toMatch(stated);
    }
    expect(fetched).not.toHaveBeenCalled();
  });

  it('says it is not a demo, in plain words with no tiles, and defines unattended (AC6)', async () => {
    const main = await mount('#/tour/already-operating');
    expect(shown(main).title).toBe('Not a demo');
    expect(main.querySelectorAll('[data-metric]')).toHaveLength(0);
    const text = section(main);
    expect(text).toMatch(/Real work on my own repositories, start to finish/);
    for (const stated of [/no escalation/, /no stop/, /no action by anyone/]) {
      expect(text).toMatch(stated);
    }
    expect(text).toMatch(/unattended\.$/);
    expect(within(main).queryAllByRole('img')).toHaveLength(0);
    expect(fetched).not.toHaveBeenCalled();
  });

  it('draws the lifecycle in four sections with its kinds of step, three ways back and one way out to a person (AC8)', async () => {
    const main = await mount('#/tour/how-it-works');
    const diagram = within(main).getByRole('img');
    const drawn = boxes(diagram);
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
    expect(drawn.map((b) => b.title)).toEqual([...path, 'Human decision']);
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
    // The four sections, each named in text.
    const said = labels(diagram);
    for (const name of ['Specify', 'Build and verify', 'Review', 'Deliver']) {
      expect(said).toContain(name);
    }
    // The one exit to a person: a dashed box and a dashed arrow, with the human-decision treatment.
    const person = drawn.at(-1);
    expect(person?.group?.getAttribute('data-treatment')).toBe('humanDecision');
    expect(person?.rect.getAttribute('stroke-dasharray')).toBeTruthy();
    expect(diagram.querySelectorAll('rect[stroke-dasharray]')).toHaveLength(1);
    expect(diagram.querySelectorAll('polyline[stroke-dasharray]')).toHaveLength(1);
    expect(said).toContain('any stage: retry budget spent or a decision is needed');
    // Three ways back, each said in text: the review rework inside, two more around.
    expect(said).toContain('Blocking review finding → builder responds → review again');
    const rework = said.filter((l) => l.startsWith('rework'));
    expect(rework).toHaveLength(2);
    expect(rework[0]).toMatch(/changes requested/);
    expect(rework[1]).toMatch(/CI .*re-run.*repair/);
    // The legend names each kind, so none rests on colour alone.
    const legend = [...main.querySelectorAll('.MuiChip-root[data-treatment]')].map((c) => [
      c.getAttribute('data-treatment'),
      c.textContent,
    ]);
    expect(legend).toEqual([
      ['agentJudgment', 'Agent work'],
      ['executedEvidence', 'Executed check'],
      ['codeGate', 'Code-enforced gate'],
      ['blocking', 'Rework: sent back'],
      ['humanDecision', 'Human decision'],
    ]);
    expect(within(main).queryByRole('table')).toBeNull();
    const variants = main.querySelector('[data-line="variants"]')?.textContent ?? '';
    expect(variants).toMatch(/^A fast job uses Build, PR, and CI\./);
    expect(variants).toMatch(/CI-authoritative verification, the PR and CI run before review/);
    expect(variants).toMatch(
      /With preReviewChecks, only the named fast checks must pass before review and the full suite runs after approval\./,
    );
    // A completed job is not a merge, and a ticket is not "Merged".
    expect(said).not.toContain('Merged');
    expect(section(main)).not.toMatch(/\bMerged\b|\bDone\b/);
    expect(within(main).getAllByRole('img')).toHaveLength(1);
    expect(fetched).not.toHaveBeenCalled();
  });

  it('separates agents, orch and people, and names three rules orch enforces (AC9)', async () => {
    const main = await mount('#/tour/more-than-a-prompt');
    expect(shown(main).title).toBe(
      'Agents make judgments. orch enforces the rules for moving forward.',
    );
    expect(
      [...main.querySelectorAll('[data-authority]')].map((e) => e.getAttribute('data-authority')),
    ).toEqual(['Agents', 'orch', 'People']);
    expect(
      [...main.querySelectorAll('h3 [data-treatment]')].map((e) => [
        e.getAttribute('data-treatment'),
        e.textContent,
      ]),
    ).toEqual([
      ['agentJudgment', 'Agents'],
      ['codeGate', 'orch'],
      ['humanDecision', 'People'],
    ]);
    expect(main.querySelector('[data-authority="People"]')?.textContent).toMatch(
      /merge a change the repository's review check holds for a person/,
    );
    const rules = [...main.querySelectorAll('[data-rule]')].map((e) => e.textContent);
    expect(rules).toHaveLength(3);
    rules.forEach((text, i) => {
      expect(text.startsWith(`${String(i + 1)}. `)).toBe(true);
      expect(text).not.toMatch(/job-|\d{3,}|No valid|is refused:/);
    });
    for (const [i, terms] of [
      [/Verification must run/, /local verification/, /exact commit being verified/],
      [/Review applies to a commit/, /invalidates review and approval/, /clean merge of the base/],
      [/merge base/, /factory\.json/, /until a person accepts/],
    ].entries()) {
      for (const term of terms) expect(rules[i]).toMatch(term);
    }
    const installed = main.querySelector('[data-line="installed"]')?.textContent ?? '';
    expect(installed).toMatch(/installed version of orch/);
    expect(installed).toMatch(/newer version of itself/);
    expect(section(main)).not.toMatch(/sandbox/i);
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

  it('answers eleven questions about a merged change, each with where to look and an example link (AC10, AC11)', async () => {
    serve({ [`/api/jobs/${EXAMPLE_JOB}`]: { job: { id: EXAMPLE_JOB } } });
    const main = await mount();
    expect(fetched).not.toHaveBeenCalled();
    await go(main, 'what-it-records');
    const table = within(main).getByRole('table');
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((c) => c.textContent),
    ).toEqual(['Question', 'Where to look', 'Example']);
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(11);
    // The Example column is kept whole (ticket 0404): its header never breaks and its cells break
    // between words only, never mid-word as the other cells may on a narrow screen.
    expect(within(table).getByRole('columnheader', { name: 'Example' })).toHaveStyle({
      whiteSpace: 'nowrap',
    });
    for (const r of rows) {
      expect(r.querySelector('td:last-child')).toHaveStyle({ overflowWrap: 'break-word' });
      expect(r.querySelector('td')).toHaveStyle({ overflowWrap: 'anywhere' });
    }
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
      expect(rows[i]?.querySelectorAll('td')[0]?.textContent, String(i)).toMatch(/^[A-Z]/);
    }
    await waitFor(() => {
      expect(examples(main)).toEqual(EXAMPLES.map((href) => ['example', href]));
    });
    // One link per row, in its last cell.
    for (const r of rows) expect(r.lastElementChild?.querySelectorAll('a')).toHaveLength(1);
    const record = main.querySelector('[data-line="record"]')?.textContent ?? '';
    for (const stated of [
      /records the model assigned to each role/,
      /no independent confirmation of the model that ran/,
      /cross-check the local record against Git and GitHub/,
      /unsigned/,
    ]) {
      expect(record).toMatch(stated);
    }
    // No id is written on the slide: the real ones are only behind the links.
    expect(section(main)).not.toMatch(/job-[0-9a-f]{8}|\b0?3(?:55|66)\b|#?281\b/);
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
    expect(Object.keys(tour).length).toBeGreaterThanOrEqual(10);
    // The one reader names its GET helper, and nothing else in the Tour reads.
    expect(readsSource).toMatch(/fetchDetail\(EXAMPLE_JOB\)/);
    expect(readsSource.match(/\bfetch\w*\(/g)).toHaveLength(1);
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

  it('keeps no path of a machine in a slide module (ticket 0396)', () => {
    expect(Object.keys(tour).length).toBeGreaterThan(5);
    for (const [path, source] of Object.entries(tour)) {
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
});

describe('Tour: boundaries and use (ticket 0395)', () => {
  /** Every skill's SKILL.md, by path: the skills a slide may name (ticket 0424). */
  const SKILLS = import.meta.glob(['../../skills/*/SKILL.md', '../../.claude/skills/*/SKILL.md']);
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
  const headings = (main: HTMLElement) =>
    within(main)
      .getAllByRole('heading', { level: 3 })
      .map((h) => h.textContent);
  const pct = (n: number, of: number) => `${((n / of) * 100).toFixed(1)}%`;

  it('guarantees-end lists what orch checks before and after merge and what you still own, then the current scope (AC2)', async () => {
    const main = await mount('#/tour/guarantees-end');
    expect(shown(main).title).toBe(
      'orch enforces the delivery process. Correctness still depends on your checks.',
    );
    expect(headings(main)).toEqual([
      'Before merge',
      'After merge',
      'What you still own',
      'Current scope',
    ]);
    const lists = [...slide(main).querySelectorAll('ul')].map((ul) =>
      [...ul.children].map((li) => li.textContent),
    );
    expect(lists.map((l) => l.length)).toEqual([3, 3, 5]);
    expect(lists[0]?.[0]).toMatch(/applies to the PR commit it is about to merge/);
    expect(lists[0]?.[2]).toMatch(/orch merges the change only through Merge on the dashboard/);
    expect(lists[1]).toContain('orch records the merge outcome');
    expect(lists[1]?.[2]).toMatch(/^a merge queue checks integration earlier/);
    expect(lists[2]?.slice(0, 3)).toEqual([
      'test coverage',
      'repository policy',
      'GitHub configuration',
    ]);
    expect(line(main, 'boundaries')).toMatch(/^Local, single-user orchestration/);
    expect(line(main, 'boundaries')).toMatch(
      /by default handles one ticket and one Claude session at a time per repository \(up to four of each, opt-in\)/,
    );
  });

  it('using-orch shows three steps, where each part of a delivered ticket is, the escalation brief and the failure diagram, linking only to pages (AC3)', async () => {
    serve({ [`/api/jobs/${EXAMPLE_JOB}`]: { job: { id: EXAMPLE_JOB } } });
    const main = await mount('#/tour/using-orch');
    expect(headings(main)).toEqual([
      '1. File the ticket.',
      '2. Run orch start.',
      '3. Inspect the result.',
      'Ticket and acceptance criteria',
      'Job verification and review',
      'Merge receipt',
      'When a job stops',
    ]);
    expect(slide(main).querySelector('code')).toHaveTextContent('orch start');
    expect(line(main, 'stops')).toMatch(/^orch shows why it stopped and which actions/);
    expect(
      slide(main).querySelector('.MuiChip-root[data-treatment="humanDecision"]'),
    ).toHaveTextContent('Escalation brief');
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
    // Links go to pages, never to one installation's ticket, job or pull request, whether or not
    // this installation has the example job.
    await new Promise((r) => setTimeout(r, 200));
    expect(hrefsOf(main)).toEqual(['#/tickets', '#/jobs', '#/tickets', '#/']);
    expect(slide(main).textContent).not.toMatch(/job-[0-9a-f]{8}|\b0?3(?:55|66)\b|#?281\b/);
  });

  it('delivery-data draws the reference objection rates, the removal, the builders and the current pools (AC4)', async () => {
    serve({});
    const main = await mount('#/tour/delivery-data');
    const [chart, builderChart] = within(main).getAllByRole('img');
    if (chart === undefined || builderChart === undefined) throw new Error('two charts');
    expect(chart).toHaveAccessibleName('Reviewer objection rate');
    expect(builderChart).toHaveAccessibleName('Builder first-pass verification');
    for (const b of MODELS.builders) {
      expect(b.passed / b.verified).toBe(b.firstPass);
      expect(b.verified).toBeLessThanOrEqual(b.jobs);
      expect(builderChart.querySelector('desc')).toHaveTextContent(
        `${b.model}: ${String(b.passed)} of ${String(b.verified)} (${pct(b.passed, b.verified)})`,
      );
    }
    expect(builderChart.querySelectorAll('[data-bar]')).toHaveLength(2);
    const desc = chart.querySelector('desc')?.textContent ?? '';
    expect(desc).toContain('Code-quality, UI design, UX and accessibility');
    expect(desc).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    for (const r of MODELS.reviewers) {
      expect(desc).toContain(
        `${r.model}: ${String(r.objections)} of ${String(r.reviews)} (${pct(r.objections, r.reviews)})`,
      );
    }
    expect(chart.querySelectorAll('[data-bar]')).toHaveLength(2);
    expect(line(main, 'removed')).toMatch(/remove Sonnet from these reviewer pools/);
    expect(line(main, 'removed')).toMatch(/which findings held up/);
    expect(line(main, 'builders')).toMatch(/about the same rate, so I kept both in the pool/);
    // Every role's pool, then the source with its date and the Agents page.
    for (const [role, pool] of MODELS.pools) {
      expect(slide(main)).toHaveTextContent(`${role}: ${pool}`);
    }
    expect(line(main, 'source')).toContain(MODELS.takenAt);
    expect(hrefsOf(main)).toEqual(['#/agents']);
    expect(within(main).queryByRole('table')).toBeNull();
    expect(within(main).queryByRole('region', { name: 'This installation' })).toBeNull();
  });

  it('what-changes says what changes, where orch is today, asks the team a question, and links the repository (AC6)', async () => {
    const main = await mount('#/tour/what-changes');
    expect(shown(main).title).toBe('What changes when you can hand off delivery?');
    const text = slide(main).textContent;
    for (const stated of [
      /verification, coordination, and integration take up more of the work/,
      /Human attention can go to intent, architecture, exceptions, and ambiguous trade-offs/,
      /still working to reduce unnecessary interruptions/,
      /Broader use across repositories and developers is still to be shown/,
    ]) {
      expect(text).toMatch(stated);
    }
    expect(headings(main)).toEqual(['Where orch is today']);
    expect(slide(main).querySelector('p strong')).toHaveTextContent('For our team:');
    expect(hrefsOf(main)).toEqual([REPO_URL]);
    const link = slide(main).querySelector('a');
    expect(link?.getAttribute('target')).toBe('_blank');
    expect(link?.getAttribute('rel')).toBe('noopener');
    expect(text).not.toMatch(/\breplac|roadmap|\bNext:|fit test|taken on only/i);
    expect(text).not.toMatch(/\d/);
  });

  it('what-you-can-do lists the commands and skills, one line each, with real buttons, and says how /review-local relates to a job (ticket 0424 AC2-AC6)', async () => {
    const main = await mount('#/tour/what-you-can-do');
    expect(shown(main).position).toBe(`12 of 13: ${titleOf('what-you-can-do')}`);
    const items = [...slide(main).querySelectorAll('ul > li')];
    expect(items.length).toBeGreaterThanOrEqual(7);
    expect(items.length).toBeLessThanOrEqual(10);
    const entries = items.map((li) => {
      const code = li.querySelector('code');
      if (code === null) throw new Error(`no code in "${li.textContent}"`);
      const line = (li.textContent.split(code.textContent)[1] ?? '').trim();
      // One sentence beside the entry: a colon, then one sentence ending in its only full stop.
      expect(line, code.textContent).toMatch(/^: [A-Z][^.!?]{15,160}\.$/);
      return code.textContent;
    });
    for (const required of [
      '/adopt',
      '/review-local',
      '/log-todo',
      'orch do <ticket>',
      'orch start',
      'orch ui',
      'orch init --check',
    ]) {
      expect(entries).toContain(required);
    }
    const text = slide(main).textContent;
    // orch ui names dashboard buttons as Actions.tsx and Repos.tsx render them, and no other spelling.
    const ui = items.find((li) => li.querySelector('code')?.textContent === 'orch ui');
    const buttons = ['Merge', 'Request rework', 'Re-trigger CI', 'Cancel job', 'Stop next'];
    for (const button of buttons) {
      expect(ui?.textContent).toContain(button);
      expect(`${actionsSource}\n${reposSource}`).toMatch(
        new RegExp(`'${button}'|\\n\\s*${button}\\{`),
      );
    }
    expect(text).not.toMatch(/\bApprove\b|Retrigger|Stop controller/);
    // The relation of /review-local to a job's reviews.
    const relation = line(main, 'review-local');
    expect(relation).toMatch(/runs the same simplifier and reviewer agents a factory job runs/);
    expect(relation).toMatch(
      /In a job, their verdicts are recorded and gate the job, against the job's spec/,
    );
    expect(relation).toMatch(
      /runs in your session on uncommitted changes, records nothing, gates nothing, and never commits/,
    );
    // No claim beyond the verified commands: no merge promise (the Merge button aside), no number,
    // no link.
    for (const li of items.filter((li) => li !== ui)) expect(li.textContent).not.toMatch(/merg/i);
    expect(relation).not.toMatch(/merg/i);
    expect(text).not.toMatch(/\d/);
    expect(hrefsOf(main)).toEqual([]);
    // Everything named exists: each skill has a SKILL.md, each orch verb is in the top-level help,
    // each flag in its command's help.
    const skills = Object.keys(SKILLS).map((path) => `/${path.split('/').at(-2) ?? ''}`);
    const named = { skills: 0, verbs: 0 };
    for (const skill of text.match(/(?<![\w/])\/[a-z]+(?:-[a-z]+)*/g) ?? []) {
      expect(skills, skill).toContain(skill);
      named.skills += 1;
    }
    const topLevel = mainSource.slice(mainSource.indexOf('const HELP = `'));
    for (const [, verb = ''] of text.matchAll(/\borch ([a-z]+)/g)) {
      expect(topLevel, verb).toMatch(new RegExp(`^  ${verb}\\b`, 'm'));
      named.verbs += 1;
    }
    expect(named.skills).toBeGreaterThanOrEqual(3);
    expect(named.verbs).toBeGreaterThanOrEqual(7);
    const help: Record<string, string> = {
      '--check': initSource,
      '--run': initSource,
      '--fast': runSource,
      '--open': uiSource,
      '--port': uiSource,
    };
    for (const flag of text.match(/--[a-z]+/g) ?? []) {
      const usage = /_HELP = `([^`]*)`/.exec(help[flag] ?? '')?.[1];
      expect(usage, flag).toMatch(new RegExp(`${flag}\\b`));
    }
  });

  it('shows no region labelled This installation and no alert on an empty installation (AC7)', async () => {
    serve({});
    const main = await mount();
    for (const id of BOUNDARY_IDS) {
      await go(main, id);
      await new Promise((r) => setTimeout(r, 50));
      expect(screen.queryByRole('region', { name: 'This installation' }), id).toBeNull();
      expect(screen.queryByRole('alert'), id).toBeNull();
    }
    expect(slide(main).textContent).not.toMatch(/\d/);
  });

  it('keeps the model block and docs/tour.md the same sitting (AC9)', () => {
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
