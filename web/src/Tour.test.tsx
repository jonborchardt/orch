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

import rolesSource from '../../src/core/roles.ts?raw';
import { App } from './App.tsx';
import { STAGES } from './format.ts';
import resultsSource from './Results.tsx?raw';
import tourSource from './Tour.tsx?raw';
import iconsSource from './tourIcons.tsx?raw';
import { theme } from './theme.ts';
import { REFERENCE } from './tour/reference.ts';
import { GROUPS, REGISTRY, SLIDES } from './tour/slides.ts';

configure({ asyncUtilTimeout: 10_000 });

/** The eleven slides carried over from ticket 0348, by provisional id, in their order. */
const CARRIED: [id: string, title: string][] = [
  ['problem', 'The problem'],
  ['orch-is', 'Unattended, not unchecked: what orch is'],
  ['stage-flow', 'How a ticket becomes a merged change'],
  ['roles', 'The roles and their models'],
  ['records', 'What orch records, and why'],
  ['gates', 'The gates and the evidence'],
  ['differs', 'How it differs from other AI coding tools'],
  ['day-to-day', 'Day to day'],
  ['results', 'Results so far'],
  ['non-goals', 'What it deliberately does not do'],
  ['next', 'What is next'],
];
const IDS = CARRIED.map(([id]) => id);
const TITLES = CARRIED.map(([, title]) => title);
const titleOf = (id: string) => CARRIED.find(([i]) => i === id)?.[1] ?? '';
const N = String(CARRIED.length);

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
    const main = await mount('#/tour/stage-flow');
    expect(shown(main)).toEqual({
      title: titleOf('stage-flow'),
      position: `3 of ${N}: ${titleOf('stage-flow')}`,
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

  it('gives every slide a unique kebab-case id that no registry slide has (AC2, AC16)', () => {
    expect(SLIDES.map((s) => s.id)).toEqual(IDS);
    expect(SLIDES.map((s) => s.title)).toEqual(TITLES);
    expect(new Set(IDS).size).toBe(IDS.length);
    for (const id of IDS) expect(id).toMatch(/^[a-z]+(?:-[a-z]+)*$/);
    expect(REGISTRY).toHaveLength(12);
    const registry = new Set(REGISTRY.map((r) => r.id));
    for (const id of IDS) expect(registry.has(id)).toBe(false);
    // The four groups, in the registry's order, each holding its carried-over slides.
    const groups = ['Why', 'How', 'Landscape', 'Boundaries and use'];
    expect(GROUPS.map((g) => g.name)).toEqual(groups);
    expect([...new Set(REGISTRY.map((r) => r.group))]).toEqual(groups);
    expect(GROUPS.map((g) => g.slides.map((s) => s.id))).toEqual([
      ['problem', 'orch-is'],
      ['stage-flow', 'roles', 'records', 'gates'],
      ['differs'],
      ['day-to-day', 'results', 'non-goals', 'next'],
    ]);
  });

  it('moves one slide at a time with Next and Previous, each a history entry, disabled at the ends (AC15)', async () => {
    const main = await mount();
    expect(previous()).toBeDisabled();
    const length = window.history.length;
    for (const [i, [id, title]] of CARRIED.entries()) {
      if (i > 0) {
        fireEvent.click(next());
        await showing(main, id);
        expect(window.location.hash).toBe(`#/tour/${id}`);
      }
      expect(shown(main)).toEqual({ title, position: `${String(i + 1)} of ${N}: ${title}` });
    }
    expect(window.history.length).toBe(length + CARRIED.length - 1);
    expect(next()).toBeDisabled();
    // Next became disabled under the focus: focus moved to the heading, never the body.
    expect(document.activeElement).toBe(within(main).getByRole('heading', { level: 2 }));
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
    await showing(main, 'non-goals');
    // The new slide's title and position are announced politely.
    expect(within(main).getAllByRole('status')[0]).toHaveTextContent(
      `10 of ${N}: ${titleOf('non-goals')}`,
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
    expect(shown(main).position).toMatch(new RegExp(`^10 of ${N}`));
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
    await showing(main, 'orch-is');
  });

  it('has a grouped navigator beside the slide on a wide screen, marking the current slide (AC4)', async () => {
    wide();
    const main = await mount('#/tour/roles');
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
    expect(current[0]).toHaveTextContent(`4. ${titleOf('roles')}`);
    const progress = within(nav).getByRole('progressbar', { name: 'Tour progress' });
    expect(Number(progress.getAttribute('aria-valuenow'))).toBeCloseTo((4 / CARRIED.length) * 100);
    // Beside the slide: the navigator and the slide share a row, the navigator first.
    const heading = within(main).getByRole('heading', { level: 2 });
    expect(nav.parentElement?.parentElement?.contains(heading)).toBe(true);
    fireEvent.click(within(nav).getByRole('link', { name: `9. ${titleOf('results')}` }));
    await showing(main, 'results');
    expect(window.location.hash).toBe('#/tour/results');
    expect(previous()).toBeEnabled();
    expect(next()).toBeEnabled();
  });

  it('collapses the navigator into an always-visible numbered strip above the slide on a narrow screen (AC4)', async () => {
    const main = await mount('#/tour/roles'); // jsdom matches no media query: narrow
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
    expect(current[0]).toHaveAccessibleName(`4. ${titleOf('roles')}`);
    // The current slide's full title is in the status line.
    expect(shown(main).position).toBe(`4 of ${N}: ${titleOf('roles')}`);
    expect(within(nav).getByRole('progressbar', { name: 'Tour progress' })).toBeInTheDocument();
    // In the page flow above the slide, not beside or over it.
    const heading = within(main).getByRole('heading', { level: 2 });
    expect(nav.contains(heading)).toBe(false);
    expect(nav.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(previous()).toBeEnabled();
    expect(next()).toBeEnabled();
    const target = within(nav).getByRole('link', { name: `9. ${titleOf('results')}` });
    target.focus();
    expect(document.activeElement).toBe(target); // a link: Enter follows it
    fireEvent.click(target);
    await showing(main, 'results');
    expect(window.location.hash).toBe('#/tour/results');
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
    await showing(main, 'orch-is');
    key('ArrowRight');
    await showing(main, 'stage-flow');
    expect(within(nav).getByRole('link', { name: `9. ${titleOf('results')}` })).toHaveAttribute(
      'href',
      '#/tour/results',
    );
    window.location.hash = '#/tour/results';
    await showing(main, 'results');
    expect(screen.queryByRole('banner')).toBeNull();
    // Escape leaves the mode.
    key('Escape');
    await waitFor(() => {
      expect(screen.getByRole('banner')).toBeInTheDocument();
    });
    expect(shown(main).title).toBe(titleOf('results'));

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
    expect(window.location.hash).toBe('#/tour/results');
    window.location.hash = '#/runs';
    await waitFor(() => {
      expect(screen.getByRole('banner')).toBeInTheDocument();
    });
    window.location.hash = '#/tour/results';
    await showing(main, 'results');
    expect(screen.getByRole('banner')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Present' })).toBeInTheDocument();
  });

  it('is entered from Home', async () => {
    await mount('#/');
    expect(await screen.findByRole('link', { name: /^Tour/ })).toHaveAttribute('href', '#/tour');
  });
});

describe('Tour: carried-over slides (ticket 0348, kept by ticket 0390)', () => {
  it('has one named, described diagram on every slide but the results (ticket 0360 AC3)', async () => {
    const main = await mount();
    const diagrams: { labels: string[]; desc: string }[] = [];
    for (const id of IDS) {
      await go(main, id);
      expect(within(main).queryAllByRole('img')).toHaveLength(id === 'results' ? 0 : 1);
      for (const d of within(main).queryAllByRole('img')) {
        expect(d.tagName.toLowerCase()).toBe('svg');
        expect(d.getAttribute('aria-labelledby')).toBeTruthy();
        expect(d).toHaveAccessibleName(/\S/);
        expect(d).toHaveAccessibleDescription(/\S/);
        // The description says what the drawing shows: every label drawn is in it.
        const desc = d.querySelector('desc')?.textContent ?? '';
        const labels = [...d.querySelectorAll('text')].map((t) => t.textContent);
        expect(labels.length).toBeGreaterThan(2);
        for (const label of labels) expect(desc.replace(/\s+/g, ' ')).toContain(label);
        diagrams.push({ labels, desc });
      }
    }
    expect(diagrams).toHaveLength(10);
    const [, architecture, stages, roles] = diagrams;
    for (const part of [
      'CLI',
      'Controller',
      'SQLite',
      'Git',
      'GitHub',
      'Claude Code',
      'Dashboard',
    ]) {
      expect(architecture?.labels).toContain(part);
    }
    // The seven stages in workflow order, by Help's labels, then merged.
    const order = [STAGES.spec, STAGES.build, STAGES.simplify, STAGES.review, STAGES.approve];
    order.push(STAGES.pr, STAGES.ci, 'Merged');
    expect(stages?.labels.filter((l) => order.includes(l))).toEqual(order);
    expect(stages?.desc).toMatch(
      /^Spec \(gate: .+\), then Build \(gate: .+\), then Simplify .+, then Review .+, then Approve .+, then PR .+, then CI \(gate: .+\), then Merged\. Needs human.+ A person clicks Merge/,
    );
    // Every role of ROLES in src/core/roles.ts, each under a stage.
    const names = [...rolesSource.matchAll(/^\s+(?:\{ )?name: '([^']+)'/gm)].map((m) => m[1] ?? '');
    expect(names).toHaveLength(12);
    for (const name of names) {
      expect(roles?.labels.some((l) => l === name || l.startsWith(`${name} (`))).toBe(true);
      expect(roles?.desc).toContain(name);
    }
  });

  it('states all six non-goals with the measured overlap, and what is in place and next (ticket 0389 AC4, AC5)', async () => {
    const main = await mount('#/tour/non-goals');
    const boundary = main.querySelector('section')?.textContent ?? '';
    for (const nonGoal of [
      /uncoordinated parallelism/i,
      /live steering/i,
      /cloud or daemon/i,
      /team sync/i,
      /more AI-judged reviewers/i,
      /gate-skipping flags/i,
    ]) {
      expect(boundary).toMatch(nonGoal);
    }
    expect(boundary).not.toMatch(/more is added only in measured steps/);
    expect(boundary).toMatch(
      /Overlap, a second ticket starting while the first waits for CI, was measured and is kept opt-in and off by default because quality fell \(provisional, small samples\), and two builders at once was rejected\./,
    );
    expect(IDS.at(-1)).toBe('next');
    await go(main, 'next');
    const coming = main.querySelector('section')?.textContent ?? '';
    // Measured parallelism is in place, not next (ticket 0360 AC8), and so is its measurement.
    expect(coming).not.toMatch(/Measured parallelism: more than one ticket/);
    expect(coming).not.toMatch(/Next: measure that overlap|Next: judge observed behaviour/);
    for (const stated of [
      /In place: CI overlap, a second ticket starting while the first waits for CI, was measured on real work\. It stays off by default because quality fell, a provisional result on small samples\./,
      /tickets per active hour 0\.50 one at a time, 0\.74 with overlap/,
      /Counted in jobs, 27 one at a time and 25 or 26 with overlap/,
      /corrective tickets, fixes to work already merged, 0 of 27 one at a time, 3 of 25 with overlap/,
      /unattended completion fell from 25 of 27 one at a time to 22 of 26 with overlap/,
      /jobs with a blocking finding 4 of 27 one at a time, 7 of 25 with overlap/,
      /Two builders at once was rejected\./,
      /In place: a written definition of finished with eight dimensions, and the first review against it\./,
      /Next: orch learns from its own interventions\. Attributing each stop for a person to a cause has started; filing corrective work for recurring, preventable stops comes next\./,
      /Next: measure queue liveness and recovery cost\./,
      /Next: onboard a second repository using only the documentation\./,
      // The fit test, word for word.
      /The test for new work: it is taken on only when it does at least one of these\./,
      /Proves more: more of what a merge rests on is executed or checked by code\./,
      /Interrupts less: a person is needed for fewer decisions, or less often\./,
      /Shows the receipt: the evidence behind a step or a merge is easier to see\./,
      /Lowers intake friction: getting work into the queue is easier\./,
      /Delivers more: more verified work per hour, measured, and never by running a gate less\./,
    ]) {
      expect(coming).toMatch(stated);
    }
  });

  it('says how orch differs from other AI coding tools, after the gates and before day to day (ticket 0389 AC1-AC3)', async () => {
    const at = IDS.indexOf('differs');
    expect(IDS[at - 1]).toBe('gates');
    expect(IDS[at + 1]).toBe('day-to-day');
    const main = await mount('#/tour/differs');
    expect(shown(main).position).toBe(`7 of ${N}: ${titleOf('differs')}`);
    const diagrams = within(main).getAllByRole('img');
    expect(diagrams).toHaveLength(1);
    expect(diagrams[0]).toHaveAccessibleName('What stops a wrong merge, by kind of tool');
    const desc = diagrams[0]?.querySelector('desc')?.textContent ?? '';
    for (const row of [
      'Cloud agents: branch protection, and a person reviewing the pull request',
      "Claude Code's own features: human review",
      'Worktree GUIs: human review',
      'Spec frameworks: human review',
      'Review bots: nothing by themselves: a person acts on their comments',
      'Merge queues: the queue tests the merged result, but writes no code',
      'orch: enforced in code: it runs the checks itself, pins them to one commit, and merges only that commit',
    ]) {
      expect(desc).toContain(row);
    }
    // One box per kind of tool.
    expect(diagrams[0]?.querySelectorAll('rect')).toHaveLength(7);
    const prose = main.querySelector('section ul')?.textContent ?? '';
    for (const stated of [
      /other tools buy autonomy by leaving assurance to branch protection and human review\. orch enforces it in code\./,
      /What orch gives up for that: one person, one machine, about one ticket at a time, Claude Code and GitHub only\./,
      /Source: survey of about 45 tools, 2026-11-24; claimed, not verified, for other tools\./,
      /Cloud agents, for example Copilot coding agent, Devin and Cursor,/,
    ]) {
      expect(prose).toMatch(stated);
    }
    // No ranking or score of a product.
    expect(main.querySelector('section')?.textContent).not.toMatch(
      /\b(?:best|better|worse|worst|rank\w*|scor\w*)\b/i,
    );
  });

  it('says a stop comes with a brief and answers, and evidence can be asked for, in day to day (ticket 0389 AC6)', async () => {
    const main = await mount('#/tour/day-to-day');
    const prose = main.querySelector('section ul')?.textContent ?? '';
    expect(prose).toMatch(/A stop comes with a brief and one-click answers\./);
    expect(prose).toMatch(
      /A ticket can also ask a person to accept evidence before it merges: a screenshot, video, document or question\./,
    );
    expect(prose).toMatch(/Everything else proceeds without you\./);
    const desc = within(main).getByRole('img').querySelector('desc')?.textContent ?? '';
    expect(desc).toContain(
      'Needs you a stop: a brief, one-click answers; evidence to accept before it merges',
    );
    expect(desc).toContain('Everything else proceeds without you');
  });

  it('says "a person", and defines CI and commit once, before their first use (ticket 0389 AC9)', async () => {
    const main = await mount();
    // The leads and list items of each slide, without the drawings or the results.
    const prose: string[] = [];
    for (const id of IDS) {
      await go(main, id);
      prose.push(
        id === 'results'
          ? ''
          : [...main.querySelectorAll('section > p, section li')]
              .map((e) => e.textContent)
              .join(' '),
      );
    }
    const all = prose.join(' ');
    expect(all).not.toMatch(/\bthe user\b/i);
    const DEFINED = {
      CI: /CI, the automated checks on GitHub,/g,
      commit: /A commit is one exact version of the code/g,
    };
    for (const [word, definition] of Object.entries(DEFINED)) {
      expect(all.match(definition), word).toHaveLength(1);
      const defined = prose.findIndex((p) => definition.test(p));
      definition.lastIndex = 0;
      const used = prose.findIndex((p) => new RegExp(`\\b${word}`).test(p));
      expect(used, word).toBe(defined);
      // Within the defining slide, nothing before the definition uses the word.
      const slide = prose[defined] ?? '';
      expect(slide.slice(0, slide.search(definition)), word).not.toMatch(new RegExp(`\\b${word}`));
    }
  });

  it('says what orch records, why, and where to read it, in text and in the diagram (ticket 0360 AC2)', async () => {
    expect(IDS.indexOf('records')).toBe(4);
    const main = await mount('#/tour/records');
    const prose = main.querySelector('section ul')?.textContent ?? '';
    for (const stated of [
      /Every accepted change appends an event to the job's history, in the same transaction/,
      /stage events/,
      /registered artifacts with their hash and commit/,
      /verification runs with their logs/,
      /review verdicts/,
      /CI results per commit/,
      /merge evidence/,
      /what the controller did/,
      /ticket history/,
      /Each gate decision is recomputed from that record, never from an agent's claim/,
      /one local SQLite file, and nothing is sent anywhere/,
      /a job's Events and Artifacts tabs/,
      /orch job events/,
      /orch metrics/,
    ]) {
      expect(prose).toMatch(stated);
    }
    const drawn = within(main).getByRole('img').querySelector('desc')?.textContent ?? '';
    for (const stated of [
      /An accepted change .+, then One event appended in the same transaction, then One local SQLite file nothing is sent anywhere/,
      /Stage events, Registered artifacts, Verification runs, Review verdicts, CI results, Merge evidence, Controller actions, Ticket history/,
      /Each gate decision is recomputed from this record, never from an agent's claim/,
    ]) {
      expect(drawn).toMatch(stated);
    }
  });

  it('gives every list item, diagram box, and chart title one decorative icon, never one icon for two things (ticket 0360 AC4, AC5)', async () => {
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
    const stageLabels = [...Object.values(STAGES), 'Merged'];
    const stageIcon = new Map<string, string>();
    const counted = { items: 0, boxes: 0, titles: 0 };
    for (const id of IDS) {
      await go(main, id);
      const results = id === 'results';
      if (results) await within(main).findAllByRole('heading', { level: 4 });
      const lists = [...main.querySelectorAll('section ul')];
      for (const list of lists) {
        const items = [...list.children];
        expect(items.every((li) => li.tagName === 'LI')).toBe(true);
        distinct(items.map((li) => [li.textContent, iconOf(li, 'svg')]));
        counted.items += items.length;
      }
      expect(main.querySelectorAll('section li')).toHaveLength(
        lists.reduce((n, list) => n + list.children.length, 0),
      );
      const diagrams = [...main.querySelectorAll('section svg[role="img"]')];
      expect(diagrams).toHaveLength(results ? 0 : 1);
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
      // Chart titles; a metric tile's label is a heading of the same level without an icon.
      for (const h of main.querySelectorAll('h4:not([data-metric] h4)')) {
        iconOf(h, 'svg');
        counted.titles += 1;
      }
    }
    expect(counted.titles).toBe(5);
    expect(counted.items).toBeGreaterThanOrEqual(31);
    expect(counted.boxes).toBeGreaterThan(60);
    // The seven stages and Merged, each drawn at least once, each with its own icon.
    expect([...stageIcon.keys()].sort()).toEqual(
      stageLabels.filter((label) => label !== STAGES.done).sort(),
    );
    expect(new Set(stageIcon.values()).size).toBe(stageIcon.size);
  });

  it('links only into the dashboard, reads only its three aggregate read models with GET and no body, and shows no live header (AC14)', async () => {
    const main = await mount();
    const full = await walk(main);
    expect(full).toHaveLength(CARRIED.length);
    for (const s of full) {
      // A link out of a slide is a hash link into this dashboard, so Back returns to the slide.
      for (const href of s.hrefs) expect(href).toMatch(/^#\/[a-z]/);
    }
    // The shared header's two elements are not on the tour, whatever the runner would say.
    await new Promise((r) => setTimeout(r, 200)); // several refresh intervals
    expect(screen.queryByRole('region', { name: 'Factory status' })).toBeNull();
    expect(document.body.textContent).not.toContain(REBUILD);
    for (const value of NAMED) expect(document.body.textContent).not.toContain(value);
    expect(fetched.mock.calls.length).toBeGreaterThan(0);
    for (const call of fetched.mock.calls) {
      const [input, init] = call as [unknown, RequestInit | undefined];
      expect(String(input)).toMatch(/^\/api\/(metrics|runs|agents)(\?|$)/);
      expect(init?.method ?? 'GET').toBe('GET');
      expect(init?.body).toBeUndefined();
    }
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

  it('reads no API outside Results.tsx, never polls, and sets no colour, size, weight, or pixel spacing of its own', () => {
    expect(Object.keys(tour).length).toBeGreaterThanOrEqual(11);
    for (const [path, source] of [
      ['Tour.tsx', tourSource],
      ['tourIcons.tsx', iconsSource],
      ...Object.entries(tour),
    ] as [string, string][]) {
      expect(source, path).not.toMatch(/api\.ts|\bfetch\w*\(|usePolled|setInterval/);
    }
    expect(resultsSource).not.toMatch(/usePolled|setInterval/);
    for (const [path, source] of [
      ['Tour.tsx', tourSource],
      ['Results.tsx', resultsSource],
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
      ['Results.tsx', resultsSource],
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

  it('shows no figure of this machine on every installation (AC11)', () => {
    expect(Object.keys(web).length).toBeGreaterThan(40);
    for (const [path, source] of Object.entries(web)) {
      for (const gone of ['89 of 89', '70 of those 89', 'Scorecard', 'prevented 27']) {
        expect(source, path).not.toContain(gone);
      }
    }
  });
});

describe('Tour: Results so far (tickets 0349, 0390)', () => {
  const NOW = Date.parse('2026-12-03T12:00:00.000Z'); // a Thursday: its week began on 30 November
  const MINUTE = 60_000;
  const CHARTS = [
    'Merged with no person involved',
    'Time from ticket start to merge',
    'Where the time goes',
    'Review: objections and confirmed catches',
    'Verification: runs, failures, flaky runs',
  ];
  const dayOf = (iso: string) =>
    new Date(iso).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    });
  const WEEKLY = `UTC weeks starting ${dayOf('2026-10-12')} to ${dayOf('2026-11-30')}`;

  const dist = (n: number, of: number) => ({ medianMs: null, p90Ms: null, n, of });
  const week = (n: number, of: number, failed: number, runs: number, flaky: number) => ({
    unattended: { n, of, rate: of === 0 ? null : n / of, interventions: {} },
    verification: { runs, failed, flaky: { byRule: flaky ? { rerun: flaky } : {} } },
    stages: [],
  });
  /** A seeded store as the three read models describe it, identifying values included. */
  function seeded(path: string, query: URLSearchParams): unknown {
    if (path === '/api/metrics') {
      const since = query.get('since');
      if (since === '2026-11-30T00:00:00.000Z') return week(3, 6, 2, 10, 1);
      if (since === '2026-11-23T00:00:00.000Z') return week(1, 2, 1, 3, 0); // too few for a rate
      if (since !== null) return week(0, 0, 0, 0, 0);
      return {
        ...week(4, 9, 3, 13, 1),
        stages: [
          { stage: 'spec', totalMs: 60 * MINUTE, perVisit: dist(3, 3) },
          { stage: 'build', totalMs: 180 * MINUTE, perVisit: dist(4, 5) },
        ],
        sessions: { rows: [{ scope: REPO, session: SESSION }] },
        delivered: { tickets: 12, covered: 12, activeHours: 20, perActiveHour: 0.6 },
      };
    }
    if (path === '/api/runs') {
      return {
        tickets: [20, 45, 90, 90, 180, 300, 1800, null].map((minutes) => ({
          ticketKey: TICKET_KEY,
          title: TICKET_TITLE,
          jobId: JOB,
          elapsedMs: minutes === null ? null : minutes * MINUTE,
        })),
      };
    }
    const reviewer = { role: 'security', model: 'model-a', fellBack: false };
    return {
      byModel: {
        reviewers: [
          { ...reviewer, sameAsAuthor: false, reviews: 4, objections: 2, realCatches: 1 },
          { ...reviewer, sameAsAuthor: true, reviews: 2, objections: 1, realCatches: 1 },
          { role: 'correctness', model: null, reviews: 3, objections: 1, realCatches: 1 },
        ],
      },
    };
  }
  /** An empty store: every count 0, every value null. */
  function emptyStore(path: string): unknown {
    if (path === '/api/metrics') {
      return {
        ...week(0, 0, 0, 0, 0),
        stages: [{ stage: 'spec', totalMs: null, perVisit: dist(0, 0) }],
        delivered: { tickets: 0, covered: 0, activeHours: null, perActiveHour: null },
      };
    }
    return path === '/api/runs' ? { tickets: [] } : { byModel: { reviewers: [] } };
  }

  function serve(answer: (path: string, query: URLSearchParams) => unknown, status = 200) {
    // The dashboard's fetch wrappers always pass a path.
    fetched = vi.fn((input: string) => {
      const url = new URL(input, 'http://localhost');
      return Promise.resolve(
        new Response(JSON.stringify(answer(url.pathname, url.searchParams)), {
          status,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });
    vi.stubGlobal('fetch', fetched);
  }
  async function open() {
    const main = await mount();
    expect(fetched).not.toHaveBeenCalled(); // nothing is read on page open
    await go(main, 'results');
    return main;
  }
  const live = () => screen.getByRole('region', { name: 'This installation' });
  const reference = () => screen.getByRole('region', { name: 'Reference installation' });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('draws five described charts with period, sample size, median and P90 on a seeded store', async () => {
    serve(seeded);
    const main = await open();
    const charts = await within(live()).findAllByRole('img');
    expect(charts.map((c) => c.querySelector('title')?.textContent)).toEqual(CHARTS);
    for (const c of charts) {
      expect(c.tagName.toLowerCase()).toBe('svg');
      expect(c).toHaveAccessibleName(/\S/);
      expect(c).toHaveAccessibleDescription(/\S/);
    }
    expect(
      within(live())
        .getAllByRole('heading', { level: 4 })
        .map((h) => h.textContent),
    ).toEqual([...CHARTS, 'Tickets delivered by a verified merge']);
    const text = live().textContent;
    for (const stated of [
      `${WEEKLY}. 4 of 8 jobs.`,
      'All merged tickets. 7 tickets.',
      'Median 1h 30m, P90 30h 0m',
      'All recorded jobs. 7 of 8 stage visits.',
      'All recorded reviews. 9 reviews.',
      'confirmed by a fix. All 2 reviewer role and model pairs',
      `${WEEKLY}. 3 of 13 runs failed, 1 flagged flaky.`,
    ]) {
      expect(text).toContain(stated);
    }
    // The live count: verified merges of delivered tickets, never completed jobs (AC13).
    const tile = live().querySelector('[data-metric="Tickets delivered by a verified merge"]');
    expect(tile).toHaveTextContent('12');
    expect(tile).toHaveTextContent("Window: This installation's whole record");
    expect(tile).toHaveTextContent(/merged at the exact commit it verified/);
    expect(tile?.querySelector('h4')?.textContent).not.toMatch(/\bjobs?\b/);
    expect(tile).toHaveTextContent(/a completed job is not a merge/);
    const [merged, time, stages, review, verification] = charts.map((c) => ({
      desc: c.querySelector('desc')?.textContent ?? '',
      labels: [...c.querySelectorAll('text')].map((t) => t.textContent),
    }));
    // A week under the minimum is a labelled gap: its counts, and no rate (AC13).
    expect(merged?.desc).toContain(`${dayOf('2026-11-30')}: 50% (3 of 6 jobs)`);
    expect(merged?.desc).toContain(`${dayOf('2026-11-23')}: too few to show a rate (1 of 2 jobs)`);
    expect(merged?.labels.filter((l) => l.includes('%'))).toEqual(['50%']);
    expect(merged?.labels.filter((l) => l === 'too few')).toHaveLength(7);
    expect(verification?.desc).toContain(
      `${dayOf('2026-11-30')}: 20% (2 of 10 runs failed, 1 flaky)`,
    );
    expect(verification?.labels.filter((l) => l.includes('%'))).toEqual(['20%']);
    expect(time?.desc).toBe('<30m: 1; 30m-1h: 1; 1-2h: 2; 2-4h: 1; 4-8h: 1; 8-24h: 0; 1d+: 1');
    expect(stages?.desc).toBe('Spec: 25%; Build: 75%');
    // The same role and model, summed across the same-as-author split.
    expect(review?.desc).toBe(
      'security, model-a: 3 objections in 6 reviews, 2 confirmed catches; ' +
        'correctness, model not recorded: 1 objection in 3 reviews, 1 confirmed catch',
    );

    // Only aggregates the server computed: nothing from the fixtures that names a job, ticket,
    // repository, or session, and the one link goes to the dashboard's Runs section.
    for (const value of NAMED) expect(main.innerHTML).not.toContain(value);
    expect([...live().querySelectorAll('[href]')].map((a) => a.getAttribute('href'))).toEqual([
      '#/runs',
    ]);

    // One read: the whole history, eight UTC weeks, runs, and agents; no poll, no second read.
    const urls = fetched.mock.calls.map(([input]) => String(input));
    expect(urls).toHaveLength(11);
    expect(urls.filter((u) => u === '/api/metrics')).toHaveLength(1);
    const windows = urls.filter((u) => u.startsWith('/api/metrics?'));
    expect(windows).toHaveLength(8);
    expect(windows[0]).toBe(
      `/api/metrics?since=${encodeURIComponent('2026-10-12T00:00:00.000Z')}&until=${encodeURIComponent('2026-10-19T00:00:00.000Z')}`,
    );
    expect(windows[7]).toContain(`until=${encodeURIComponent('2026-12-07T00:00:00.000Z')}`);
    await new Promise((r) => setTimeout(r, 200));
    fireEvent.click(previous());
    await showing(main, 'day-to-day');
    // The slide before has its own diagram (ticket 0360) and none of the charts.
    const before = within(main).queryAllByRole('img');
    expect(before).toHaveLength(1);
    expect(CHARTS).not.toContain(before[0]?.querySelector('title')?.textContent);
    fireEvent.click(next());
    await showing(main, 'results');
    expect(within(live()).getAllByRole('img')).toHaveLength(5);
    expect(fetched).toHaveBeenCalledTimes(11);
  });

  it('labels this installation and the reference installation apart, on an empty store (AC11, AC12)', async () => {
    serve(emptyStore);
    await open();
    // Two regions, each named by its own heading.
    expect(within(live()).getByRole('heading', { level: 3, name: 'This installation' })).toBe(
      live().querySelector('h3'),
    );
    expect(
      within(reference()).getByRole('heading', { level: 3, name: 'Reference installation' }),
    ).toBe(reference().querySelector('h3'));
    expect(live().contains(reference())).toBe(false);
    expect(reference().contains(live())).toBe(false);
    // This installation: its empty states and its windows.
    expect(await within(live()).findAllByText('Not enough data yet (0 of 5 needed)')).toHaveLength(
      6,
    );
    expect(live().textContent).toContain(`${WEEKLY}. 0 of 0 jobs.`);
    expect(live().textContent).toContain("Window: This installation's whole record");
    expect(live().textContent).not.toContain(REFERENCE.takenAt);
    // The reference: its date and source, and each figure with its population, window, and one
    // definition.
    const text = reference().textContent;
    expect(text).toContain(`taken ${REFERENCE.takenAt}`);
    expect(text).toContain(REFERENCE.source);
    // Set apart from the live block by a rule and a labelled treatment, not only a heading.
    expect(text).toMatch(/^Reference installationDated snapshot, not liveNot this installation/);
    expect(reference().querySelector('hr')).not.toBeNull();
    const tiles = reference().querySelectorAll('[data-metric]');
    expect(tiles).toHaveLength(REFERENCE.figures.length);
    REFERENCE.figures.forEach((f, i) => {
      const tile = tiles[i] as HTMLElement;
      expect(tile).toHaveTextContent(f.label);
      expect(tile).toHaveTextContent(`Population: ${f.population}`);
      expect(tile).toHaveTextContent(`Window: ${f.window}`);
      // One visible definition line, nothing to open.
      const definitions = [...tile.querySelectorAll('p')].filter((p) =>
        p.textContent.startsWith('Definition: '),
      );
      expect(definitions.map((p) => p.textContent)).toEqual([`Definition: ${f.definition}`]);
      expect(within(tile).queryByRole('button')).toBeNull();
      expect(tile).toHaveTextContent(f.value.toLocaleString());
    });
    // The five figures, each with its denominator where it has one.
    expect(REFERENCE.figures.map((f) => f.label)).toEqual([
      'Verified tickets delivered',
      'Unattended completion',
      'Exact-head merges',
      'Merged-tree matches since tree comparison began',
      'orch PRs merged from factory jobs',
    ]);
    for (const f of REFERENCE.figures.slice(1, 4)) expect(f.denominator).toBeGreaterThan(0);
    // The snapshot's commands and source, on the slide as text: no control in the region.
    const excerpt = reference().querySelector('blockquote');
    for (const f of REFERENCE.figures) expect(excerpt).toHaveTextContent(f.command);
    expect(reference()).toHaveTextContent('Source: docs/tour.md');
    expect(within(reference()).queryByRole('button')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    ['an empty store', emptyStore, 'Not enough data yet (0 of 5 needed)'],
    ['a reply with nothing in it', () => [], 'Not recorded'],
  ])(
    'says "Not enough data yet" for every chart on %s, without an error (AC13)',
    async (_, answer, tile) => {
      serve(answer);
      const main = await open();
      expect(
        await within(live()).findAllByText('Not enough data yet (0 of 5 needed)'),
      ).toHaveLength(tile === 'Not recorded' ? 5 : 6);
      expect(
        live().querySelector('[data-metric="Tickets delivered by a verified merge"]'),
      ).toHaveTextContent(tile);
      expect(
        within(live())
          .getAllByRole('heading', { level: 4 })
          .map((h) => h.textContent),
      ).toEqual([...CHARTS, 'Tickets delivered by a verified merge']);
      expect(within(live()).queryAllByRole('img')).toHaveLength(0);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(main.textContent).toContain(`${WEEKLY}. 0 of 0 jobs.`);
      expect(main.textContent).toContain('All merged tickets. 0 tickets.');
      expect(main.textContent).toContain('All recorded reviews. 0 reviews.');
      expect(main.textContent).not.toContain('All 0');
      expect(main.textContent).not.toMatch(/NaN|undefined|null/);
    },
  );

  it('shows a chart under the minimum as text, never a figure (AC13)', async () => {
    serve((path, query) => (path === '/api/runs' ? seeded(path, query) : emptyStore(path)));
    await open();
    expect(await within(live()).findAllByRole('img')).toHaveLength(1);
    expect(within(live()).getAllByText('Not enough data yet (0 of 5 needed)')).toHaveLength(5);
  });

  it('prints no median or P90 under the minimum, and one stage visit as singular (AC13)', async () => {
    serve((path) => {
      if (path === '/api/runs')
        return { tickets: [20, 45, 90].map((m) => ({ elapsedMs: m * MINUTE })) };
      if (path !== '/api/metrics') return emptyStore(path);
      return {
        ...week(0, 0, 0, 0, 0),
        stages: [{ stage: 'spec', totalMs: MINUTE, perVisit: dist(1, 1) }],
        delivered: { tickets: 3, covered: 3, activeHours: 1, perActiveHour: 3 },
      };
    });
    const main = await open();
    expect(await within(live()).findAllByText('Not enough data yet (3 of 5 needed)')).toHaveLength(
      2,
    );
    expect(within(live()).queryAllByRole('img')).toHaveLength(0);
    expect(main.textContent).toContain('All merged tickets. 3 tickets.');
    expect(main.textContent).not.toMatch(/Median|P90/);
    expect(main.textContent).toContain('All recorded jobs. 1 of 1 stage visit.');
  });

  it('says so when the read fails, and still shows the reference', async () => {
    serve(() => ({ error: { type: 'HttpError', message: 'no answer' } }), 500);
    await open();
    expect(await screen.findByRole('alert')).toHaveTextContent('no answer');
    expect(live()).toContainElement(screen.getByRole('alert'));
    expect(reference()).toHaveTextContent(REFERENCE.takenAt);
  });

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
    ['a seeded store, wide', seeded, 'wide'],
    ['a seeded store, narrow', seeded, 'narrow'],
    ['a seeded store, presenting', seeded, 'presenting'],
    ['an empty store, wide', emptyStore, 'wide'],
    ['an empty store, narrow', emptyStore, 'narrow'],
    ['an empty store, presenting', emptyStore, 'presenting'],
  ] as const)(
    'has no expandable element and no title attribute on any slide, on %s (AC9)',
    async (_, answer, mode) => {
      serve(answer);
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
        if (id === 'results') {
          await within(live()).findByRole('heading', {
            level: 4,
            name: 'Tickets delivered by a verified merge',
          });
        }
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

  it('passes every metric tile a one-sentence definition of at most 140 characters (AC10)', async () => {
    serve(seeded);
    await open();
    await within(live()).findByRole('heading', {
      level: 4,
      name: 'Tickets delivered by a verified merge',
    });
    const definitions = [...document.querySelectorAll('[data-metric] p')]
      .map((p) => p.textContent)
      .filter((t) => t.startsWith('Definition: '))
      .map((t) => t.slice('Definition: '.length));
    expect(definitions).toHaveLength(REFERENCE.figures.length + 1);
    for (const d of definitions) {
      expect(d.length, d).toBeLessThanOrEqual(140);
      expect(d, d).not.toMatch(/\n/);
      expect(d, d).toMatch(/\.$/);
      expect(d.slice(0, -1), d).not.toMatch(/[.!?]\s/);
    }
  });
});
