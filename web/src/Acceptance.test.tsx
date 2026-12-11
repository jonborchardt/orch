// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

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
import { afterEach, describe, expect, it, vi } from 'vitest';

import type {
  AcceptanceFileView,
  AcceptanceItemView,
  AcceptanceView,
  BoardRow,
  HomeView,
} from '../../src/server/types.ts';
import { AcceptancePanel } from './Acceptance.tsx';
import { HomePage } from './Home.tsx';
import { evidenceMaxHeight, theme } from './theme.ts';
import { ticketState } from './ticketState.ts';

configure({ asyncUtilTimeout: 10_000 });

const JOB = 'job-0000000a';
const HEAD = 'abcdef0123456789abcdef0123456789abcdef01';
const ANSWER = '## Proposed answer\n\nYes, opt-in.\n\n## Evidence\n\nThe survey says so.\n';

const file = (
  item: string,
  name: string,
  over: Partial<AcceptanceFileView>,
): AcceptanceFileView => ({
  path: `acceptance/${item}/${name}`,
  name,
  url: `/api/jobs/${JOB}/artifacts/acceptance/${item}/${name}`,
  mime: 'application/octet-stream',
  show: 'download',
  variant: null,
  bytes: 2048,
  sha256: 'ab'.repeat(32),
  ...over,
});
const item = (id: string, over: Partial<AcceptanceItemView>): AcceptanceItemView => ({
  id,
  kind: 'screenshot',
  target: null,
  instruction: `Look at ${id}`,
  source: 'ticket',
  state: 'pending',
  digest: id.padEnd(64, '0'),
  files: [],
  decision: null,
  expected: [`acceptance/${id}/<name>.png`],
  diff: false,
  ...over,
});
const image = { mime: 'image/png', show: 'image' } as const;
const text = { mime: 'text/plain; charset=utf-8', show: 'markdown' } as const;

const ITEMS: AcceptanceItemView[] = [
  item('a1', {
    instruction: 'Accept the empty state',
    files: [
      file('a1', 'dark.png', { ...image, variant: 'dark' }),
      file('a1', 'light.png', { ...image, variant: 'light' }),
    ],
  }),
  item('a2', {
    kind: 'video',
    instruction: 'The export flow',
    files: [
      file('a2', 'run.webm', { mime: 'video/webm', show: 'video' }),
      file('a2', 'transcript.md', text),
    ],
  }),
  item('a3', {
    kind: 'document',
    target: 'README.md',
    instruction: 'Is this wording right?',
    files: [file('a3', 'README.md', text)],
    diff: true,
  }),
  item('a4', {
    kind: 'question',
    instruction: 'Opt-in by default?',
    source: 'agent',
    files: [file('a4', 'answer.md', text)],
  }),
  item('a5', {
    kind: 'artifact',
    target: 'report.html',
    instruction: 'The generated report',
    state: 'accepted',
    files: [file('a5', 'report.html', {})],
    decision: {
      eventId: 9,
      item: 'a5',
      decision: 'accept',
      digest: 'a5'.padEnd(64, '0'),
      head: HEAD,
      note: 'fine',
      answer: null,
      actor: 'dashboard',
      source: 'dashboard',
      at: '2026-12-05T10:00:00.000Z',
    },
  }),
  item('a6', {
    instruction: 'A stale one',
    state: 'stale',
    files: [file('a6', 'shot.png', image)],
  }),
  item('a7', { instruction: 'A missing one', state: 'missing', digest: null }),
];
const view = (over: Partial<AcceptanceView> = {}): AcceptanceView => ({
  jobId: JOB,
  head: HEAD,
  items: ITEMS,
  awaiting: 6,
  waiting:
    '6 items await acceptance (a1 pending, a2 pending, a3 pending, a4 pending, a6 stale, a7 missing)',
  step: 'look at each in the panel and accept or reject it; a7 is not produced for this head yet: the job must produce it, and there is nothing to accept until then',
  open: true,
  ...over,
});

const TEXTS: Record<string, string> = {
  'transcript.md': 'The export runs start to finish.',
  'README.md': '# Export\n\nNew wording.',
  'answer.md': ANSWER,
};

function mockFetch(diff = { existed: true }) {
  const posts: unknown[] = [];
  const f = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url;
    const json = (body: unknown) =>
      Promise.resolve(
        new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } }),
      );
    if (url === '/api/session') return json({ csrf: 'tok' });
    if (url.endsWith('/diff')) {
      return json({
        target: 'README.md',
        base: 'b'.repeat(40),
        head: HEAD,
        existed: diff.existed,
        diff: diff.existed ? '-Old wording.\n+New wording.' : '',
      });
    }
    if (init?.method === 'POST') {
      posts.push(JSON.parse(init.body as string));
      return json({ job: {}, message: 'Recorded.' });
    }
    const name = url.split('/').at(-1) ?? '';
    return Promise.resolve(new Response(TEXTS[name] ?? '', { status: name in TEXTS ? 200 : 404 }));
  });
  vi.stubGlobal('fetch', f);
  return posts;
}

function mount(v: AcceptanceView | null, mode: 'light' | 'dark' = 'light', onDone = vi.fn()) {
  render(
    <ThemeProvider theme={theme} defaultMode={mode}>
      <AcceptancePanel view={v} onDone={onDone} />
    </ThemeProvider>,
  );
  return onDone;
}
const card = (id: string) => {
  const el = document.querySelector<HTMLElement>(`[data-item="${id}"]`);
  if (el === null) throw new Error(`no card ${id}`);
  return within(el);
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Status regions stay mounted, empty, between notices: the ones that are empty now. */
const emptyRegions = () => screen.queryAllByRole('status').filter((r) => r.textContent === '');

/** `text` is said once, in a region of `before` (the same node), with no live region inside it. */
function expectSaidIn(before: HTMLElement[], text: string | RegExp) {
  const region = screen.getByText(text).closest<HTMLElement>('[role="status"]');
  expect(before).toContain(region);
  expect(region?.querySelector('[role="alert"], [role="status"]')).toBeNull();
}

describe('acceptance panel', () => {
  it('renders nothing for a job without items', () => {
    mockFetch();
    mount(null);
    expect(screen.queryByTestId('acceptance')).not.toBeInTheDocument();
    cleanup();
    mount(view({ items: [], awaiting: 0, waiting: null, step: null }));
    expect(screen.queryByTestId('acceptance')).not.toBeInTheDocument();
  });

  it.each(['light', 'dark'] as const)(
    'shows one named card per item with its state in words (%s)',
    async (mode) => {
      mockFetch();
      mount(view(), mode);
      const panel = screen.getByRole('region', { name: 'Awaiting your acceptance' });
      expect(within(panel).getByTestId('acceptance-summary')).toHaveTextContent(
        '6 items await acceptance',
      );
      expect(within(panel).getByTestId('acceptance-summary')).toHaveTextContent('abcdef0');
      // Each card is an article named by its item and instruction.
      expect(screen.getAllByRole('article').map((a) => a.getAttribute('data-item'))).toEqual([
        'a1',
        'a2',
        'a3',
        'a4',
        'a5',
        'a6',
        'a7',
      ]);
      expect(screen.getByRole('article', { name: 'a1: Accept the empty state' })).toBeVisible();
      // State is text, never colour alone.
      expect(card('a1').getByText('pending')).toBeInTheDocument();
      expect(card('a1').getByTestId('acceptance-state')).toHaveTextContent(
        'Waits for your decision.',
      );
      expect(card('a5').getByText('accepted')).toBeInTheDocument();
      // When, as an age; the exact time is the title.
      expect(card('a5').getByTestId('acceptance-state')).toHaveTextContent(
        /^Accepted by dashboard .+ ago; note: fine.$/,
      );
      expect(card('a5').getByTestId('acceptance-state')).toHaveAttribute(
        'title',
        '2026-12-05T10:00:00.000Z',
      );
      expect(card('a6').getByText('stale')).toBeInTheDocument();
      expect(card('a6').getByTestId('acceptance-state')).toHaveTextContent(
        'The evidence changed since it was accepted',
      );
      expect(card('a7').getByText('missing')).toBeInTheDocument();
      expect(card('a7').getByText(/Expected: acceptance\/a7\//)).toBeInTheDocument();
      expect(card('a4').getByText(/proposed by the job/)).toBeInTheDocument();
      await card('a2').findByText('The export runs start to finish.');
    },
  );

  it('renders each kind in place: image pair with alt text, player with transcript, Markdown with its diff, question, download', async () => {
    mockFetch();
    mount(view());
    // Light and dark side by side, light first; alt is the instruction plus the variant.
    const shots = within(card('a1').getByTestId('acceptance-images')).getAllByRole('img');
    expect(shots.map((i) => i.getAttribute('alt'))).toEqual([
      'Accept the empty state (light)',
      'Accept the empty state (dark)',
    ]);
    expect(shots[0]).toHaveAttribute('src', `/api/jobs/${JOB}/artifacts/acceptance/a1/light.png`);
    expect(card('a6').getByRole('img')).toHaveAttribute('alt', 'A stale one');
    // Zoom: a button per image opens it at full size.
    fireEvent.click(
      card('a1').getByRole('button', { name: 'Zoom: Accept the empty state (dark)' }),
    );
    const zoom = await screen.findByRole('dialog', {
      name: 'Full size: Accept the empty state (dark)',
    });
    expect(within(zoom).getByRole('img')).toHaveAttribute(
      'src',
      `/api/jobs/${JOB}/artifacts/acceptance/a1/dark.png`,
    );
    fireEvent.click(within(zoom).getByRole('button', { name: 'Close' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    // A native player, named by the instruction, with its transcript rendered beside it.
    const video = card('a2').getByLabelText('The export flow');
    expect(video.tagName).toBe('VIDEO');
    expect(video).toHaveAttribute('controls');
    expect(video).toHaveAttribute('src', `/api/jobs/${JOB}/artifacts/acceptance/a2/run.webm`);
    expect(card('a2').getByRole('heading', { name: 'Transcript of the recording' })).toBeVisible();
    await card('a2').findByText('The export runs start to finish.');

    // A document: rendered Markdown, and the diff against the base when the file existed there.
    await card('a3').findByRole('heading', { name: 'Export' });
    expect(card('a3').getByText('New wording.')).toBeInTheDocument();
    expect(await card('a3').findByTestId('acceptance-diff')).toHaveTextContent('-Old wording.');
    // Focusable scrolling text is a named region (a bare <pre> may not carry aria-label).
    expect(card('a3').getByTestId('acceptance-diff')).toHaveAttribute('role', 'region');
    expect(card('a3').getByTestId('acceptance-diff')).toHaveAccessibleName(/^Diff of /);

    // A question: the proposed answer and its evidence.
    await card('a4').findByRole('heading', { name: 'Proposed answer' });
    expect(card('a4').getByText('Yes, opt-in.')).toBeInTheDocument();
    expect(card('a4').getByRole('heading', { name: 'Evidence' })).toBeInTheDocument();
    expect(card('a4').getByText('The survey says so.')).toBeInTheDocument();

    // Anything a browser must not render is a download link, never inline.
    const link = card('a5').getByRole('link', { name: 'Download report.html' });
    expect(link).toHaveAttribute('href', `/api/jobs/${JOB}/artifacts/acceptance/a5/report.html`);
    expect(link).toHaveAttribute('download', 'report.html');
    expect(card('a5').queryByRole('img')).not.toBeInTheDocument();
  });

  it('says a new document has nothing to compare with', async () => {
    mockFetch({ existed: false });
    mount(view());
    expect(await card('a3').findByTestId('acceptance-diff-new')).toHaveTextContent(
      'README.md is new',
    );
    expect(card('a3').queryByTestId('acceptance-diff')).not.toBeInTheDocument();
  });

  it('Accept and Reject are keyboard-reachable buttons, offered only where a decision is possible', () => {
    mockFetch();
    mount(view());
    for (const id of ['a1', 'a2', 'a3', 'a4', 'a6']) {
      for (const name of ['Accept', 'Reject']) {
        const b = card(id).getByRole('button', { name: `${name} ${id}` });
        expect(b.tagName).toBe('BUTTON');
        expect(b).toBeEnabled();
        expect(b).not.toHaveAttribute('tabindex', '-1');
        b.focus();
        expect(document.activeElement).toBe(b);
        // Named in context by its card's title.
        expect(b).toHaveAccessibleDescription(/^a\d: /);
      }
    }
    // Accepted: only Reject is left. Missing: nothing to decide.
    expect(card('a5').queryByRole('button', { name: /^Accept/ })).not.toBeInTheDocument();
    expect(card('a5').getByRole('button', { name: 'Reject a5' })).toBeEnabled();
    expect(card('a7').queryByRole('button', { name: /Accept|Reject/ })).not.toBeInTheDocument();
    cleanup();
    // A finished job: nothing is decided any more.
    mount(view({ open: false }));
    expect(screen.queryByRole('button', { name: /^(Accept|Reject)/ })).not.toBeInTheDocument();
    expect(screen.getByTestId('acceptance-summary')).toHaveTextContent('This job is finished');
  });

  it('Accept confirms in a dialog and posts the item with the digest on screen', async () => {
    const posts = mockFetch();
    const onDone = mount(view());
    const before = emptyRegions();
    fireEvent.click(card('a1').getByRole('button', { name: 'Accept a1' }));
    const dialog = await screen.findByRole('dialog', { name: 'Accept a1?' });
    expect(within(dialog).getByTestId('acceptance-effect')).toHaveTextContent(
      'Records that you accept this evidence',
    );
    expect(posts).toEqual([]);
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'both fine' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Accept' }));
    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(posts).toEqual([
      { action: 'accept-item', item: 'a1', digest: ITEMS[0]?.digest, reason: 'both fine' },
    ]);
    expect(await card('a1').findByRole('status')).toHaveTextContent('Recorded.');
    expectSaidIn(before, 'Recorded.');
    expect(before).toContain(card('a1').getByRole('status'));
  });

  it('keeps focus in the card after a decision removes the button that opened the dialog', async () => {
    mockFetch();
    const ui = (v: AcceptanceView) => (
      <ThemeProvider theme={theme}>
        <AcceptancePanel view={v} onDone={vi.fn()} />
      </ThemeProvider>
    );
    const { rerender } = render(ui(view()));
    const opener = card('a1').getByRole('button', { name: 'Accept a1' });
    opener.focus();
    fireEvent.click(opener);
    const dialog = await screen.findByRole('dialog', { name: 'Accept a1?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Accept' }));
    await card('a1').findByRole('status');
    const title = screen.getByRole('heading', { name: 'a1: Accept the empty state' });
    await waitFor(() => {
      expect(title).toHaveFocus();
    });
    // The poll brings the new state: Accept is gone, and focus is still inside the card.
    rerender(
      ui(view({ items: ITEMS.map((i) => (i.id === 'a1' ? { ...i, state: 'accepted' } : i)) })),
    );
    expect(card('a1').queryByRole('button', { name: /^Accept/ })).not.toBeInTheDocument();
    expect(document.querySelector('[data-item="a1"]')).toContainElement(
      document.activeElement as HTMLElement,
    );
    expect(document.activeElement).not.toBe(document.body);
  });

  it('Reject needs a note; a question may take your own answer instead', async () => {
    const posts = mockFetch();
    mount(view());
    fireEvent.click(card('a1').getByRole('button', { name: 'Reject a1' }));
    let dialog = await screen.findByRole('dialog', { name: 'Reject a1?' });
    const confirm = within(dialog).getByRole('button', { name: 'Reject' });
    expect(confirm).toBeDisabled();
    expect(within(dialog).queryByLabelText(/Your answer/)).not.toBeInTheDocument();
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'too dark' } });
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);
    await waitFor(() => {
      expect(posts).toHaveLength(1);
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    fireEvent.click(card('a4').getByRole('button', { name: 'Reject a4' }));
    dialog = await screen.findByRole('dialog', { name: 'Reject a4?' });
    expect(within(dialog).getByRole('button', { name: 'Reject' })).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText(/Your answer/), {
      target: { value: 'No: opt-out' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject' }));
    await waitFor(() => {
      expect(posts).toHaveLength(2);
    });
    expect(posts).toEqual([
      { action: 'reject-item', item: 'a1', digest: ITEMS[0]?.digest, reason: 'too dark' },
      { action: 'reject-item', item: 'a4', digest: ITEMS[3]?.digest, answer: 'No: opt-out' },
    ]);
  });

  it('repeats the buttons of each decidable item in plain rows above the cards', () => {
    mockFetch();
    // Mounted as the job page and the ticket page both do: `view` and `onDone`.
    mount(view());
    const quick = screen.getByTestId('acceptance-quick');
    const first = screen.getByRole('article', { name: 'a1: Accept the empty state' });
    expect(quick.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const rows = [...quick.querySelectorAll<HTMLElement>('[data-quick]')];
    // a7 is missing: nothing to decide.
    expect(rows.map((r) => r.getAttribute('data-quick'))).toEqual([
      'a1',
      'a2',
      'a3',
      'a4',
      'a5',
      'a6',
    ]);
    expect(within(quick).queryByRole('article')).not.toBeInTheDocument();
    expect(within(quick).queryByRole('heading')).not.toBeInTheDocument();
    for (const row of rows) {
      const names = within(row)
        .getAllByRole('button')
        .map((b) => b.textContent);
      const id = row.getAttribute('data-quick') ?? '';
      // Accepted: only Reject is left, as on the card.
      expect(names).toEqual(id === 'a5' ? ['Reject'] : ['Accept', 'Reject']);
      // The accessible name starts with the visible label and names the item.
      expect(within(row).getByRole('button', { name: `Reject ${id}` })).toBeInTheDocument();
      for (const b of within(row).getAllByRole('button')) {
        expect(b.tagName).toBe('BUTTON');
        expect(b).not.toHaveAttribute('tabindex', '-1');
        expect(b).toHaveAccessibleDescription(/^a\d: /);
      }
    }
    expect(within(quick).getAllByText('pending')).toHaveLength(4);
    expect(within(quick).getByText('stale')).toBeInTheDocument();
    cleanup();
    // A finished job, or nothing decidable: no summary.
    mount(view({ open: false }));
    expect(screen.queryByTestId('acceptance-quick')).not.toBeInTheDocument();
    cleanup();
    mount(view({ items: ITEMS.filter((i) => i.id === 'a7') }));
    expect(screen.queryByTestId('acceptance-quick')).not.toBeInTheDocument();
  });

  it('a summary button opens the dialog of its card and posts the same decision', async () => {
    const posts = mockFetch();
    const onDone = mount(view());
    const row = (id: string) => {
      const el = document.querySelector<HTMLElement>(`[data-quick="${id}"]`);
      if (el === null) throw new Error(`no summary row ${id}`);
      return within(el);
    };
    const before = emptyRegions();
    fireEvent.click(row('a1').getByRole('button', { name: 'Accept a1' }));
    let dialog = await screen.findByRole('dialog', { name: 'Accept a1?' });
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'both fine' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Accept' }));
    await waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(posts).toEqual([
      { action: 'accept-item', item: 'a1', digest: ITEMS[0]?.digest, reason: 'both fine' },
    ]);
    // The result and the focus land in the row that was used, not in the card further down.
    const status = await row('a1').findByRole('status');
    expect(status).toHaveTextContent('Recorded.');
    await waitFor(() => {
      expect(status).toHaveFocus();
    });
    expectSaidIn(before, 'Recorded.');
    expect(before).toContain(status);
    expect(card('a1').getByRole('status')).toBeEmptyDOMElement();

    // A decision opened from a card drops the summary's last result: one result line at a time.
    fireEvent.click(card('a2').getByRole('button', { name: 'Accept a2' }));
    dialog = await screen.findByRole('dialog', { name: 'Accept a2?' });
    // The region stays, empty.
    expect(status).toBeInTheDocument();
    expect(status).toBeEmptyDOMElement();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    fireEvent.click(row('a4').getByRole('button', { name: 'Reject a4' }));
    dialog = await screen.findByRole('dialog', { name: 'Reject a4?' });
    const confirm = within(dialog).getByRole('button', { name: 'Reject' });
    expect(confirm).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText(/Note/), { target: { value: 'not so' } });
    expect(confirm).toBeEnabled();
  });

  it('caps the evidence of each card in a named, focusable region that scrolls', async () => {
    mockFetch();
    mount(view());
    for (const id of ['a1', 'a3', 'a7']) {
      const region = card(id).getByRole('region', { name: /^Evidence for / });
      expect(region).toHaveAccessibleName(new RegExp(`^Evidence for ${id}: `));
      expect(region).toHaveAttribute('tabindex', '0');
      const style = getComputedStyle(region);
      expect(style.overflowY).toBe('auto');
      // jsdom resolves the theme's viewport height to a length.
      expect(evidenceMaxHeight).toMatch(/vh$/);
      expect(style.maxHeight).toMatch(/^\d/);
    }
    // The document's text and its diff are both inside; the buttons are not.
    const a3 = card('a3').getByRole('region', { name: /^Evidence for / });
    await within(a3).findByText('New wording.');
    expect(await within(a3).findByTestId('acceptance-diff')).toBeInTheDocument();
    expect(within(a3).queryByRole('button', { name: /Accept|Reject/ })).not.toBeInTheDocument();
    expect(
      within(card('a7').getByRole('region', { name: /^Evidence for / })).getByText(/Expected: /),
    ).toBeInTheDocument();
  });

  it('says so when every item is accepted', () => {
    mockFetch();
    mount(
      view({ items: ITEMS.filter((i) => i.id === 'a5'), awaiting: 0, waiting: null, step: null }),
    );
    expect(screen.getByRole('region', { name: 'Acceptance' })).toBeInTheDocument();
    expect(screen.getByTestId('acceptance-summary')).toHaveTextContent('Every item is accepted');
  });

  it('takes every colour, size, and font from the theme module', () => {
    // Vitest runs from the repository root.
    const source = readFileSync(join('web', 'src', 'Acceptance.tsx'), 'utf8');
    expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(source).not.toMatch(/rgba?\(/);
    expect(source).not.toMatch(/\d+px/);
    expect(source).not.toMatch(/fontSize: ['"\d]/);
    expect(source).not.toMatch(/fontWeight: \d/);
  });
});

describe('acceptance on Home and in the Tickets queue', () => {
  it('Home lists the job under an awaiting acceptance chip, linking to the panel', async () => {
    const needs: HomeView['needs'] = [
      {
        kind: 'awaiting-acceptance',
        repo: 'github.com/acme/alpha',
        ref: JOB,
        title: 'Shows a screen',
        href: `#/jobs/${JOB}?panel=acceptance`,
        text: '1 item awaits acceptance (a1 pending): look at each and accept or reject it; the merge waits until then.',
        choices: [],
        finish: [],
      },
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response(JSON.stringify({ needs, dashboardStale: false }), {
            headers: { 'Content-Type': 'application/json' },
          }),
        ),
      ),
    );
    render(
      <ThemeProvider theme={theme} defaultMode="light">
        <HomePage refreshMs={60_000} />
      </ThemeProvider>,
    );
    const row = await screen.findByText('awaiting acceptance');
    const entry = row.closest('[data-needs="awaiting-acceptance"]');
    expect(entry).not.toBeNull();
    expect(within(entry as HTMLElement).getByRole('link')).toHaveAttribute(
      'href',
      `#/jobs/${JOB}?panel=acceptance`,
    );
    expect(entry).toHaveTextContent('1 item awaits acceptance (a1 pending)');
  });

  it('a ticket whose finished job waits for acceptance says so, from the server count', () => {
    const t = {
      status: 'in-progress',
      ready: false,
      blockedBy: [],
      activeJob: null,
      duplicateOf: null,
      waitingOn: [],
    } satisfies Parameters<typeof ticketState>[0];
    const row = (awaitingAcceptance: number) =>
      ({
        id: JOB,
        liveness: 'completed',
        pr: { state: 'ready' },
        awaitingAcceptance,
      }) as unknown as BoardRow;
    expect(ticketState(t, row(2))).toMatchObject({
      label: 'awaiting acceptance',
      describe: `Job ${JOB} finished; 2 acceptance item(s) wait for a person before its PR merges.`,
    });
    expect(ticketState(t, row(0)).label).toBe('awaiting integration');
  });
});
