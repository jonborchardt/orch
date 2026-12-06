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

configure({ asyncUtilTimeout: 10_000 });

const TITLES = [
  'The problem',
  'Unattended, not unchecked: what orch is',
  'How a ticket becomes a merged change',
  'The roles and their models',
  'What orch records, and why',
  'The gates and the evidence',
  'How it differs from other AI coding tools',
  'Day to day',
  'Results so far',
  'What it deliberately does not do',
  'What is next',
];

// A populated database as the API would describe it: a controller working a ticket of a named
// repository, a job, a ticket, and a needs-you item. Every identifying value is in NAMED.
const REPO = 'github.com/acme/alpha';
const JOB = 'job-0000000a';
const TICKET_KEY = '0007';
const JOB_TITLE = 'Choose a way';
const TICKET_TITLE = 'Merged with boxes left';
const BRANCH = 'factory/job-0000000a-choose-a-way';
const PR_URL = 'https://github.com/acme/alpha/pull/12';
const SESSION = 'claude-session-one';
const REBUILD = 'built from aaaaaaa, main is at bbbbbbb';
const NAMED = [
  REPO,
  'acme/alpha',
  JOB,
  TICKET_KEY,
  JOB_TITLE,
  TICKET_TITLE,
  BRANCH,
  PR_URL,
  SESSION,
];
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
  '/api/jobs': [
    {
      id: JOB,
      title: JOB_TITLE,
      repo: REPO,
      branch: BRANCH,
      owner: { session: SESSION },
      pr: { url: PR_URL },
    },
  ],
  '/api/tickets': [{ key: TICKET_KEY, title: TICKET_TITLE, repo: REPO }],
  '/api/repos': [REPO],
};

let populated: boolean;
let fetched: ReturnType<typeof vi.fn>;
beforeEach(() => {
  populated = true;
  window.location.hash = '#/tour';
  fetched = vi.fn((input: RequestInfo | URL) => {
    const url = (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
      .replace(/^https?:\/\/[^/]+/, '')
      .replace(/\?.*$/, '');
    const empty = url === '/api/runner' || url === '/api/home' ? { needs: [] } : [];
    return Promise.resolve(
      new Response(JSON.stringify(populated ? (POPULATED[url] ?? []) : empty), {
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

/** Renders the App; on the Tour, waits for its lazy chunk. */
async function mount() {
  render(
    <ThemeProvider theme={theme} defaultMode="light">
      <App refreshMs={50} />
    </ThemeProvider>,
  );
  const main = screen.getByRole('main');
  if (window.location.hash === '#/tour') {
    await within(main).findByRole('heading', { level: 1, name: 'Tour' });
  }
  return main;
}
const next = () => screen.getByRole('button', { name: 'Next' });
const previous = () => screen.getByRole('button', { name: 'Previous' });
/** The one section heading shown, and the position text beside the buttons. */
function shown(main: HTMLElement) {
  // By selector: `main` is hidden from role queries while the Help dialog is open.
  const headings = main.querySelectorAll('h2');
  expect(headings).toHaveLength(1);
  return {
    title: headings[0]?.textContent,
    position: main.querySelector('[role="status"]')?.textContent,
  };
}
/** Each section's text and hrefs, walking the tour with Next. */
function walk(main: HTMLElement) {
  return TITLES.map((_, i) => {
    if (i > 0) fireEvent.click(next());
    return {
      text: main.textContent,
      hrefs: [...main.querySelectorAll('[href]')].map((a) => a.getAttribute('href') ?? ''),
    };
  });
}

describe('Tour (ticket 0348)', () => {
  it('opens on section 1 inside the app shell, with no current Sections tab (AC1, AC2)', async () => {
    const main = await mount();
    expect(within(main).getByRole('heading', { level: 1, name: 'Tour' })).toBeInTheDocument();
    expect(shown(main)).toEqual({ title: TITLES[0], position: `1 of 11: ${TITLES[0] ?? ''}` });
    const nav = screen.getByRole('navigation', { name: 'Sections' });
    expect(within(nav).getAllByRole('link')).toHaveLength(7);
    expect(nav.querySelector('[aria-current]')).toBeNull();
    expect(within(nav).queryByText(/tour/i)).toBeNull();
    expect(document.title).toBe('Tour · orch');
    // Help stays on the tour.
    expect(screen.getByRole('button', { name: 'Help' })).toBeInTheDocument();
  });

  it('is linked from Home', async () => {
    window.location.hash = '#/';
    await mount();
    expect(await screen.findByRole('link', { name: /^Tour/ })).toHaveAttribute('href', '#/tour');
  });

  it('moves one section at a time with Next and Previous, disabled at the ends (AC3, AC4)', async () => {
    const main = await mount();
    expect(previous()).toBeDisabled();
    TITLES.forEach((title, i) => {
      if (i > 0) fireEvent.click(next());
      expect(shown(main)).toEqual({ title, position: `${String(i + 1)} of 11: ${title}` });
    });
    expect(next()).toBeDisabled();
    // Next became disabled under the focus: focus moved to the heading, never the body (AC5).
    for (let i = TITLES.length - 2; i >= 0; i--) {
      fireEvent.click(previous());
      expect(shown(main).title).toBe(TITLES[i]);
    }
    expect(previous()).toBeDisabled();
    expect(next()).toBeEnabled();
  });

  it('moves with the arrow keys, stops at both ends, and keeps focus off the body (AC4, AC5)', async () => {
    const main = await mount();
    const key = (k: string, init: KeyboardEventInit = {}, target: Element = document.body) =>
      fireEvent.keyDown(target, { key: k, ...init });
    // Opening the page moves no focus: the first Tab starts from the top of the document.
    expect(document.activeElement).toBe(document.body);
    key('ArrowLeft');
    expect(shown(main).position).toMatch(/^1 of 11/);
    TITLES.slice(1).forEach((title, i) => {
      key('ArrowRight');
      expect(shown(main)).toEqual({ title, position: `${String(i + 2)} of 11: ${title}` });
      expect(document.activeElement).not.toBe(document.body);
      expect(document.activeElement).toBe(within(main).getByRole('heading', { level: 2 }));
    });
    key('ArrowRight');
    expect(shown(main).position).toMatch(/^11 of 11/);
    key('ArrowLeft');
    expect(shown(main).position).toMatch(/^10 of 11/);
    // The new section's title and position are announced politely.
    const status = within(main).getByRole('status');
    expect(status).toHaveTextContent(`10 of 11: ${TITLES[9] ?? ''}`);
    // A modifier leaves the key to the browser.
    for (const mod of ['altKey', 'ctrlKey', 'metaKey', 'shiftKey']) {
      key('ArrowLeft', { [mod]: true });
      key('ArrowRight', { [mod]: true });
    }
    expect(shown(main).position).toMatch(/^10 of 11/);
    // So does a text field with the focus.
    const field = document.createElement('input');
    document.body.append(field);
    key('ArrowLeft', {}, field);
    field.remove();
    expect(shown(main).position).toMatch(/^10 of 11/);
  });

  it('ignores the arrow keys while the Help dialog is open (AC5)', async () => {
    const main = await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Help' }));
    const dialog = await screen.findByRole('dialog', { name: 'Help' });
    fireEvent.keyDown(dialog, { key: 'ArrowRight' });
    expect(shown(main).position).toMatch(/^1 of 11/);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => {
      expect(document.querySelector('[role="dialog"]')).toBeNull(); // gone after its fade
    });
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    expect(shown(main).position).toMatch(/^2 of 11/);
  });

  it('has one named, described diagram on every section but the results (AC6, AC7; ticket 0360 AC3)', async () => {
    const main = await mount();
    const diagrams: { labels: string[]; desc: string }[] = [];
    TITLES.forEach((title, i) => {
      if (i > 0) fireEvent.click(next());
      expect(within(main).queryAllByRole('img')).toHaveLength(title === 'Results so far' ? 0 : 1);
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
    });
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

  it('states all six non-goals with the measured overlap, and what is in place and next (AC8; ticket 0389 AC4, AC5)', async () => {
    const sections = walk(await mount());
    const boundary = sections[TITLES.indexOf('What it deliberately does not do')]?.text ?? '';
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
    const at = TITLES.indexOf('What is next');
    expect(at).toBe(TITLES.length - 1);
    const coming = sections[at]?.text ?? '';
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
    // Its digits are the position and the measured figures, never a ticket key.
    expect(coming).not.toMatch(/(?<![\d.])\d{4}(?![\d.])/);
  });

  it('says how orch differs from other AI coding tools, after the gates and before day to day (ticket 0389 AC1-AC3)', async () => {
    const main = await mount();
    const at = TITLES.indexOf('How it differs from other AI coding tools');
    expect(at).toBe(6);
    expect(TITLES[at - 1]).toBe('The gates and the evidence');
    expect(TITLES[at + 1]).toBe('Day to day');
    for (let i = 0; i < at; i++) fireEvent.click(next());
    expect(shown(main).position).toBe(`7 of 11: ${TITLES[at] ?? ''}`);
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
    expect(main.textContent).not.toMatch(/\b(?:best|better|worse|worst|rank\w*|scor\w*)\b/i);
  });

  it('says a stop comes with a brief and answers, and evidence can be asked for, in day to day (ticket 0389 AC6)', async () => {
    const main = await mount();
    for (let i = 0; i < TITLES.indexOf('Day to day'); i++) fireEvent.click(next());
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
    // The leads and list items of each section, without the drawings.
    const prose = TITLES.map((_, i) => {
      if (i > 0) fireEvent.click(next());
      return [...main.querySelectorAll('section > p, section li')]
        .map((e) => e.textContent)
        .join(' ');
    });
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
      // Within the defining section, nothing before the definition uses the word.
      const section = prose[defined] ?? '';
      expect(section.slice(0, section.search(definition)), word).not.toMatch(
        new RegExp(`\\b${word}`),
      );
    }
  });

  it('says what orch records, why, and where to read it, in text and in the diagram (ticket 0360 AC2)', async () => {
    const main = await mount();
    const at = TITLES.indexOf('What orch records, and why');
    expect(at).toBe(4);
    for (let i = 0; i < at; i++) fireEvent.click(next());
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
    for (const title of TITLES) {
      if (title !== TITLES[0]) fireEvent.click(next());
      const results = title === 'Results so far';
      if (results) await within(main).findAllByRole('heading', { level: 3 });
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
      for (const h of main.querySelectorAll('h3')) {
        iconOf(h, 'svg');
        counted.titles += 1;
      }
    }
    expect(counted.titles).toBe(5);
    expect(counted.items).toBeGreaterThanOrEqual(35);
    expect(counted.boxes).toBeGreaterThan(60);
    // The seven stages and Merged, each drawn at least once, each with its own icon.
    expect([...stageIcon.keys()].sort()).toEqual(
      stageLabels.filter((label) => label !== STAGES.done).sort(),
    );
    expect(new Set(stageIcon.values()).size).toBe(stageIcon.size);
  });

  it('names nothing specific, links nowhere, and reads the same for any database (AC9, AC10)', async () => {
    const main = await mount();
    const full = walk(main);
    expect(full).toHaveLength(11);
    for (const s of full) {
      for (const text of [s.text, ...s.hrefs]) {
        for (const pattern of [/job-[0-9a-f]{8}/, /github\.com\//, /#\d+/, /ticket \d+/i, /@\w/]) {
          expect(text).not.toMatch(pattern);
        }
        // A date is shown (ticket 0389); a ticket key never is.
        expect(text.replace(/\b\d{4}-\d{2}-\d{2}\b/g, '')).not.toMatch(/(?<!\d)\d{4}(?!\d)/);
        for (const value of NAMED) expect(text).not.toContain(value);
      }
      expect(s.hrefs.filter((h) => !h.startsWith('#'))).toEqual([]);
    }
    // The shared header's two elements are not on the tour, whatever the runner would say.
    await new Promise((r) => setTimeout(r, 200)); // several refresh intervals
    expect(screen.queryByRole('region', { name: 'Factory status' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.body.textContent).not.toContain(REBUILD);
    for (const value of NAMED) expect(document.body.textContent).not.toContain(value);
    // Only the results section reads, and only its three aggregate read models.
    for (const [input] of fetched.mock.calls) {
      expect(String(input)).toMatch(/^\/api\/(metrics|runs|agents)(\?|$)/);
    }

    cleanup();
    populated = false;
    expect(walk(await mount()).map((s) => s.text)).toEqual(full.map((s) => s.text));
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

  it('reads no API and sets no colour, size, weight, or pixel spacing of its own (AC10, AC11)', () => {
    // The results section alone reads, in its own module, and never on a poll.
    for (const source of [tourSource, iconsSource]) {
      expect(source).not.toMatch(/api\.ts|\bfetch\w*\(|usePolled/);
    }
    expect(resultsSource).not.toMatch(/usePolled|setInterval/);
    for (const source of [tourSource, resultsSource, iconsSource]) {
      expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/);
      expect(source).not.toMatch(
        /['"](?:black|white|red|green|blue|gray|grey|orange|yellow|purple)['"]/,
      );
      expect(source).not.toMatch(/font(?:Size|Weight)|font-(?:size|weight)|\d(?:px|rem|em)\b/);
      // The heading that takes the focus keeps the browser's focus ring.
      expect(source).not.toMatch(/outline:/);
    }
  });
});

describe('Tour: Results so far (ticket 0349)', () => {
  const NOW = Date.parse('2026-12-03T12:00:00.000Z'); // a Thursday: its week began on 30 November
  const MINUTE = 60_000;
  const CHARTS = [
    'Merged with no person involved',
    'Time from ticket start to merge',
    'Where the time goes',
    'Review: objections and confirmed catches',
    'Verification: runs, failures, flaky runs',
  ];
  /** The dated evidence under the charts (ticket 0389 AC7): the same for any database. */
  const SOURCE = 'Source: Completion review, 2026-11-29 to 2026-12-06, docs/completion.md.';
  const REVIEWED = [
    `89 of 89 merges were of the exact commit orch verified. ${SOURCE}`,
    'prevented 27 (',
    'detected 40 (',
    'not recorded 22 (',
    `70 of those 89 delivered tickets were changes to orch itself. ${SOURCE}`,
    'Scorecard against thresholds a person set on 2026-12-06: 3 met: unattended execution, 85.6% against at least 84% (target 90%); merge assurance; useful throughput, 0.59 against at least 0.5 tickets per active hour.',
    '1 not met: code quality, 5.6 corrective tickets per 100 merged jobs against at most 3.0, under review.',
    `4 not yet observable: queue liveness, recovery, discovered work, daily usability. ${SOURCE}`,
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
    for (let i = 0; i < TITLES.indexOf('Results so far'); i++) fireEvent.click(next());
    expect(shown(main).title).toBe('Results so far');
    return main;
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('draws five described charts with period, sample size, median and P90 on a seeded store (AC3, AC5, AC6)', async () => {
    serve(seeded);
    const main = await open();
    const charts = await within(main).findAllByRole('img');
    expect(charts.map((c) => c.querySelector('title')?.textContent)).toEqual(CHARTS);
    for (const c of charts) {
      expect(c.tagName.toLowerCase()).toBe('svg');
      expect(c).toHaveAccessibleName(/\S/);
      expect(c).toHaveAccessibleDescription(/\S/);
    }
    expect(
      within(main)
        .getAllByRole('heading', { level: 3 })
        .map((h) => h.textContent),
    ).toEqual(CHARTS);
    const text = main.textContent;
    for (const stated of [
      `${WEEKLY}. 4 of 8 jobs.`,
      'All merged tickets. 7 tickets.',
      'Median 1h 30m, P90 30h 0m',
      '12 tickets delivered by a merge of the exact commit orch verified',
      'Merges made before verification are not counted.',
      'All recorded jobs. 7 of 8 stage visits.',
      'All recorded reviews. 9 reviews.',
      'confirmed by a fix. All 2 reviewer role and model pairs',
      `${WEEKLY}. 3 of 13 runs failed, 1 flagged flaky.`,
      ...REVIEWED,
    ]) {
      expect(text).toContain(stated);
    }
    const [merged, time, stages, review, verification] = charts.map((c) => ({
      desc: c.querySelector('desc')?.textContent ?? '',
      labels: [...c.querySelectorAll('text')].map((t) => t.textContent),
    }));
    // A week under the minimum is a labelled gap: its counts, and no rate (AC4).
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

    // Nothing from the fixtures that names a job, ticket, PR, repository, branch, or session.
    for (const pattern of [/job-[0-9a-f]{8}/, /github\.com\//, /#\d+/, /ticket \d+/i, /@\w/]) {
      expect(text).not.toMatch(pattern);
    }
    for (const value of NAMED) expect(main.innerHTML).not.toContain(value);
    expect(main.querySelectorAll('[href]')).toHaveLength(0);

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
    // The section before has its own diagram (ticket 0360) and none of the charts.
    const before = within(main).queryAllByRole('img');
    expect(before).toHaveLength(1);
    expect(CHARTS).not.toContain(before[0]?.querySelector('title')?.textContent);
    fireEvent.click(next());
    expect(within(main).getAllByRole('img')).toHaveLength(5);
    expect(fetched).toHaveBeenCalledTimes(11);
  });

  it.each([
    ['an empty store', emptyStore],
    ['a reply with nothing in it', () => []],
  ])(
    'says "Not enough data yet" for every chart on %s, without an error (AC4, AC5)',
    async (_, answer) => {
      serve(answer);
      const main = await open();
      expect(await within(main).findAllByText('Not enough data yet (0 of 5 needed)')).toHaveLength(
        5,
      );
      expect(
        within(main)
          .getAllByRole('heading', { level: 3 })
          .map((h) => h.textContent),
      ).toEqual(CHARTS);
      expect(within(main).queryAllByRole('img')).toHaveLength(0);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(main.textContent).toContain(`${WEEKLY}. 0 of 0 jobs.`);
      expect(main.textContent).toContain('All merged tickets. 0 tickets.');
      expect(main.textContent).toContain('All recorded reviews. 0 reviews.');
      expect(main.textContent).toContain(
        '0 tickets delivered by a merge of the exact commit orch verified',
      );
      expect(main.textContent).toContain('Merges made before verification are not counted.');
      for (const dated of REVIEWED) expect(main.textContent).toContain(dated);
      expect(main.textContent).not.toContain('All 0');
      expect(main.textContent).not.toMatch(/NaN|undefined|null/);
    },
  );

  it('shows a chart under the minimum as text, never a figure (AC4)', async () => {
    serve((path, query) => (path === '/api/runs' ? seeded(path, query) : emptyStore(path)));
    const main = await open();
    expect(await within(main).findAllByRole('img')).toHaveLength(1);
    expect(within(main).getAllByText('Not enough data yet (0 of 5 needed)')).toHaveLength(4);
  });

  it('prints no median or P90 under the minimum, and one stage visit as singular (AC4)', async () => {
    serve((path) => {
      if (path === '/api/runs')
        return { tickets: [20, 45, 90].map((m) => ({ elapsedMs: m * MINUTE })) };
      if (path !== '/api/metrics') return emptyStore(path);
      return {
        ...week(0, 0, 0, 0, 0),
        stages: [{ stage: 'spec', totalMs: MINUTE, perVisit: dist(1, 1) }],
      };
    });
    const main = await open();
    expect(await within(main).findAllByText('Not enough data yet (3 of 5 needed)')).toHaveLength(1);
    expect(within(main).queryAllByRole('img')).toHaveLength(0);
    expect(main.textContent).toContain('All merged tickets. 3 tickets.');
    expect(main.textContent).not.toMatch(/Median|P90/);
    expect(main.textContent).toContain('All recorded jobs. 1 of 1 stage visit.');
  });

  it('says so when the read fails', async () => {
    serve(() => ({ error: { type: 'HttpError', message: 'no answer' } }), 500);
    await open();
    expect(await screen.findByRole('alert')).toHaveTextContent('no answer');
  });
});
