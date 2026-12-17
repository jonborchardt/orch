import { readFileSync } from 'node:fs';

import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Locator, type Page, test } from '@playwright/test';

import { type E2eState, seedOlderEscalation, STATE_ENV } from './global-setup.ts';

/** This run's seeded ids and server URL, written by global-setup under its own scratch home. */
const state = (): E2eState => {
  const file = process.env[STATE_ENV];
  if (!file) throw new Error('global-setup did not run: no ' + STATE_ENV + ' in the environment');
  return JSON.parse(readFileSync(file, 'utf8')) as E2eState;
};

// The server picked its port at startup; every page in this file talks to that server only.
test.use({ baseURL: state().url });

test('job board shows every repository and job with honest liveness', async ({ page }) => {
  await page.goto('/#/jobs');
  const table = page.getByRole('table', { name: 'Factory jobs' });
  await expect(table).toBeVisible();
  await expect(table.getByRole('row')).toHaveCount(11); // header + 10 jobs
  // Repository, Session, and Branch / worktree are hidden until chosen from the Columns menu.
  await expect(table.getByRole('columnheader', { name: 'Repository' })).toHaveCount(0);
  await expect(table.getByRole('columnheader', { name: 'Session' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Columns' }).click();
  await page.getByRole('checkbox', { name: 'Repository column' }).check();
  await page.keyboard.press('Escape');
  await expect(table.getByText('github.com/acme/alpha').first()).toBeVisible();
  await expect(table.getByText('github.com/acme/beta').first()).toBeVisible();
  await expect(table.locator('[data-state="stale"]')).toHaveText('◌ stale');
  await expect(table.locator('[data-state="running"]').first()).toHaveText('● running');
  await expect(table.getByText('running (lease live)')).toHaveCount(0);
  await expect(table.getByText('last reported running')).toHaveCount(0);
  await expect(table.getByText('needs human').first()).toBeVisible();
  await expect(page.getByText('2 running')).toBeVisible();
  await expect(page.getByText('1 stale')).toBeVisible();
  // One verdict rollup per row; reviewers are in its tooltip. The blocking chip is the current
  // round's only, so round 2 under review does not wear round 1's `2 blocking`.
  await expect(table.getByText('1/3, 2 pending')).toBeVisible();
  await expect(table.getByText('2 blocking')).toHaveCount(0);
  // CI chips always name the commit the verdict was read for; the repairs budget is a round count,
  // so it sits in the Round column, never in PR / CI.
  await expect(table.getByText('CI failing @f1e2d3c')).toBeVisible();
  await expect(table.getByText('CI pending @a1b2c3d')).toBeVisible();
  await expect(table.getByText('CI none @b2c3d4e')).toBeVisible();
  const headers = await table.getByRole('columnheader').allTextContents();
  const repaired = table.getByRole('row').filter({ hasText: 'repairs 1/1' });
  await expect(repaired).toHaveCount(1);
  const cell = (label: string) =>
    repaired.getByRole('cell').nth(headers.findIndex((h) => h.startsWith(label)));
  await expect(cell('Round')).toContainText('repairs 1/1');
  await expect(cell('PR / CI')).toContainText('CI failing @d4e5f60');
  await expect(cell('PR / CI')).not.toContainText('repairs');
  await expect(table.getByText(/CI still failing after 1 of 1 repair cycles/)).toBeVisible();
  await expect(table.getByText(/GitHub reports no checks for the PR head/)).toBeVisible();
  // Why a job stopped is on the board, and cancelled is never dressed as a success.
  await expect(table.getByText(/Approver escalated: a human must decide/)).toBeVisible();
  await expect(table.getByText(/decided against it/)).toBeVisible();
  await expect(table.getByText(/required check "test" failed twice/)).toBeVisible();
  await expect(table.locator('[data-state="cancelled"]')).toHaveText(/cancelled/);
  await expect(table.locator('[data-state="cancelled"]')).not.toHaveClass(/colorSuccess/);
  await expect(table.locator('[data-state="completed"]')).toHaveClass(/colorSuccess/);
  // Completed on GitHub's verdict, CI later failing: the label claims no outcome beyond completed.
  await expect(table.locator('[data-state="completed"]')).toHaveAttribute(
    'data-outcome',
    'completed',
  );
  await expect(table.locator('[data-state="completed"]')).toHaveText('✓ completed');
  // Resume is offered for the stale (lapsed lease), failed (released), and unowned jobs only; the
  // blocked job's session still holds a live lease, so the board says so instead.
  await expect(table.getByRole('button', { name: /Copy resume command/ })).toHaveCount(5);
  await expect(
    table.getByText(/Resume unavailable: session claude-20261113-0800-1d2e/),
  ).toBeVisible();
});

test('filters by repository and status', async ({ page }) => {
  await page.goto('/#/jobs');
  await page.getByLabel('Repository').selectOption('github.com/acme/beta');
  const table = page.getByRole('table', { name: 'Factory jobs' });
  await expect(table.getByRole('row')).toHaveCount(3);
  await page.getByLabel('Show').selectOption('needs human');
  await expect(table.getByRole('row')).toHaveCount(2);
  await expect(table.getByText('Rate limiting for public API')).toBeVisible();
  await page.getByLabel('Repository').selectOption({ label: 'All repositories' });
  await page.getByLabel('Show').selectOption('cancelled');
  await expect(table.getByRole('row')).toHaveCount(2);
  await expect(table.getByText('Migrate to pnpm')).toBeVisible();
});

test('job detail exposes spec, reviews, long findings, decision, events, and links', async ({
  page,
}) => {
  const { ids } = state();
  await page.goto(`/#/jobs/${ids.completed}`);
  await expect(page.getByRole('heading', { name: 'Export reports as CSV' })).toBeVisible();
  // Not at needs-human: no approver decision or blocking-findings block.
  await expect(page.getByTestId('decision-summary')).toHaveCount(0);
  await expect(page.getByTestId('blocking-findings')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Open PR on GitHub' })).toHaveAttribute(
    'href',
    'https://github.com/acme/alpha/pull/41',
  );
  // Counts with one meaning each: two review rounds; round 2's consolidation recorded BLOCKING: 0.
  await expect(page.getByRole('tab', { name: 'Reviews (2 rounds)', exact: true })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Findings (0 blocking)', exact: true })).toBeVisible();
  await expect(page.getByTestId('tab-unavailable')).toHaveCount(0);
  await page.getByRole('tab', { name: 'Spec' }).click();
  await expect(page.getByText('Users can download any report as a CSV file.')).toBeVisible();
  await page.getByRole('tab', { name: 'Reviews' }).click();
  // The heading's text content includes its blocking chip ("Round 1blocking 2"): prefix match.
  await expect(page.getByText(/^Round 1/)).toBeVisible();
  await expect(page.getByText(/^Round 2 \(current\)/)).toBeVisible();
  // Reviewers are collapsed: the header shows the verdict, the body only once expanded.
  await expect(page.locator('[data-marker="VERDICT"]')).toHaveCount(0);
  const reviewer = page.getByRole('button', { name: /^security/ }).first();
  await expect(reviewer).toHaveAttribute('aria-expanded', 'false');
  await reviewer.click();
  await expect(reviewer).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('[data-marker="VERDICT"]').first()).toBeVisible();
  await page.getByRole('tab', { name: 'Findings' }).click();
  await expect(page.getByText('finding 24 of round 2')).toBeVisible();
  await expect(page.locator('[data-marker="BLOCKING"]').first()).toBeVisible();
  await page.getByRole('tab', { name: 'Decision' }).click();
  await expect(page.locator('[data-marker="DECISION"]')).toContainText('APPROVE');
  await page.getByRole('tab', { name: 'Events' }).click();
  await expect(
    page.getByRole('table', { name: 'Events' }).getByText('job.completed'),
  ).toBeVisible();
  // The attached claude-code session's synthetic transcript, its subagent merged in by time.
  await page.getByRole('tab', { name: 'Session', exact: true }).click();
  const timeline = page.getByRole('list', { name: 'Session timeline' });
  await expect(timeline.getByRole('listitem')).toHaveCount(3);
  await expect(timeline.getByRole('listitem').first()).toContainText('Launching the builder.');
  await expect(timeline.getByRole('listitem').nth(1)).toContainText('builder: Build round 1');
  await expect(timeline.getByRole('listitem').nth(1)).toContainText('Edit src/export.ts');
  await expect(page.getByTestId('session-subagents')).toContainText('running');
  await page.getByRole('tab', { name: 'Verification' }).click();
  // Seeded jobs have no worktree, so the evidence panel says so instead of inventing a run.
  await expect(page.getByText('No worktree; nothing verified.')).toBeVisible();
  await page.getByRole('tab', { name: 'PR' }).click();
  // Delivered on GitHub's verdict for f1e2d3c; the later failing observation is shown for that
  // same commit, never dressed up as the completion.
  await expect(page.getByTestId('ci-panel')).toContainText('CI failing @f1e2d3c');
  await expect(page.getByTestId('completion')).toHaveText(
    'Completed: required checks passed for f1e2d3c.',
  );
  // Finished jobs have no live controls and nothing to resume; they can only be archived.
  await expect(page.getByRole('button', { name: 'Archive' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cancel job' })).toHaveCount(0);
  await expect(page.getByTestId('resume')).toHaveCount(0);
});

test('a fresh job explains its unavailable tabs, and the keyboard cannot open them', async ({
  page,
}) => {
  const { ids } = state();
  await page.goto(`/#/jobs/${ids.fresh}`);
  await expect(page.getByRole('heading', { name: 'Add health endpoint' })).toBeVisible();
  const block = page.getByTestId('tab-unavailable');
  await expect(block).toBeVisible();
  await expect(block).toHaveText(
    'Not available yet: Spec needs spec.md (spec stage). Build needs build.md (build stage). ' +
      'Decision needs decision.md (approve stage). PR needs an opened PR or pr.md (pr stage).',
  );
  const overview = page.getByRole('tab', { name: 'Overview' });
  const spec = page.getByRole('tab', { name: 'Spec', exact: true });
  await expect(spec).toHaveAttribute('aria-disabled', 'true');
  await expect(spec).toHaveAccessibleDescription('Spec needs spec.md (spec stage).');
  await expect(page.getByRole('tab', { name: 'Reviews (0 rounds)', exact: true })).toBeVisible();
  // Playwright will not click an aria-disabled element unless forced; a user still can.
  await spec.click({ force: true });
  await expect(overview).toHaveAttribute('aria-selected', 'true');
  await spec.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Space');
  await expect(overview).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tabpanel')).toHaveAttribute('id', 'panel-Overview');
  // Arrow keys skip Spec and Build.
  await overview.focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Reviews (0 rounds)', exact: true })).toBeFocused();
});

test('a finished job can be archived, found under Show: archived, and unarchived', async ({
  page,
}) => {
  const { ids } = state();
  const title = 'Export reports as CSV';
  await page.goto(`/#/jobs/${ids.completed}`);
  await page.getByRole('button', { name: 'Archive' }).click();
  // A session that claimed it again to observe CI holds its lease; a plain confirm takes it over.
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('checkbox')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Archive' }).click();
  await expect(page.getByRole('status').filter({ hasText: /./ })).toContainText('Job archived');
  await expect(page.getByRole('button', { name: 'Unarchive' })).toBeVisible();

  await page.goto('/#/jobs');
  const table = page.getByRole('table', { name: 'Factory jobs' });
  await expect(table.getByRole('row')).toHaveCount(10); // header + 9 unarchived jobs
  await expect(table.getByText(title)).toHaveCount(0);
  await page.getByLabel('Show').selectOption('archived');
  await expect(table.getByRole('row')).toHaveCount(2);
  await expect(table.getByText(title)).toBeVisible();
  await expect(table.getByText('archived', { exact: true })).toBeVisible();

  // Unarchive so later tests see the seeded board.
  await table.getByRole('link', { name: title }).click();
  await page.getByRole('button', { name: 'Unarchive' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Unarchive' }).click();
  await expect(page.getByRole('status').filter({ hasText: /./ })).toContainText('Job unarchived');
  // A hash change back to the board keeps Show: archived; the default view lists it again.
  await page.goto('/#/jobs');
  await page.getByLabel('Show').selectOption('current');
  await expect(table.getByRole('row')).toHaveCount(11);
  await expect(table.getByText(title)).toBeVisible();
});

/** Archive a finished job from its board row, find it under Show: archived, and unarchive it. */
async function archiveFromRow(page: Page): Promise<void> {
  // A plain Cancel / Archive confirm; the board always takes over a finished job's lease.
  const title = 'Migrate to pnpm';
  await page.goto('/#/jobs');
  const table = page.getByRole('table', { name: 'Factory jobs' });
  const rowOf = (t: string) => table.getByRole('row').filter({ hasText: t });
  // Only finished rows offer Archive: the completed and the cancelled job.
  await expect(table.getByRole('button', { name: /^Archive / })).toHaveCount(2);
  await expect(rowOf('Fix login redirect loop').getByRole('button')).toHaveCount(0);
  // The row's button names its job: "Archive <title> (<id>)".
  await rowOf(title)
    .getByRole('button', { name: new RegExp(`^Archive ${title} [(]job-[0-9a-f]{8}[)]$`) })
    .click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('textbox')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Archive' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(table.getByText(title)).toHaveCount(0);
  await expect(table.getByRole('row')).toHaveCount(10);

  await page.getByRole('combobox', { name: 'Show' }).selectOption('archived');
  await expect(table.getByRole('row')).toHaveCount(2);
  await rowOf(title)
    .getByRole('button', { name: new RegExp(`^Unarchive ${title} [(]job-[0-9a-f]{8}[)]$`) })
    .click();
  await page.getByRole('dialog').getByRole('button', { name: 'Unarchive' }).click();
  // Nothing is archived any more: the archived view is empty.
  await expect(table).toHaveCount(0);
  await expect(page.getByText('No jobs match these filters.')).toBeVisible();
  await page.getByRole('combobox', { name: 'Show' }).selectOption('current');
  await expect(table.getByRole('row')).toHaveCount(11);
  await expect(table.getByText(title)).toBeVisible();
}

test('archives and unarchives from the board row', async ({ page }) => {
  await archiveFromRow(page);
});

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
const must = (b: Box | null): Box => {
  if (!b) throw new Error('element has no bounding box');
  return b;
};
const union = (a: Box, b: Box): Box => {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
};
const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const overlapsVertically = (a: Box, b: Box) => a.y < b.y + b.height && b.y < a.y + a.height;
/** Fully inside the viewport horizontally (the page may scroll vertically). */
async function withinWidth(page: Page, l: Locator): Promise<void> {
  await l.scrollIntoViewIfNeeded();
  const b = must(await l.boundingBox());
  const width = page.viewportSize()?.width ?? 0;
  expect(b.x, 'left edge inside the viewport').toBeGreaterThanOrEqual(0);
  expect(b.x + b.width, 'right edge inside the viewport').toBeLessThanOrEqual(width);
}

const WIDTHS = [800, 1000, 1440];

for (const width of WIDTHS) {
  test(`Job filters row at ${String(width)}px: labels on screen, controls apart`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/#/jobs');
    await expect(page.getByRole('table', { name: 'Factory jobs' })).toBeVisible();
    // Measure only once everything above the row has rendered, so the row is not still moving.
    await expect(page.getByRole('region', { name: 'Factory status' })).toBeVisible();
    await expect(page.getByLabel('Summary').getByRole('button').first()).toBeVisible();
    // The app bar holds no filter; the Job filters row below it does (ticket 0493).
    await expect(page.locator('header label')).toHaveCount(0);
    const row = page.getByRole('search', { name: 'Job filters' });
    // Field roots, in row order, each with its shrunk label (which sits above the field).
    const names = ['Filter', 'Repository', 'Show'];
    const controls: Box[] = [];
    for (const [i, name] of names.entries()) {
      const label = must(
        await row
          .locator('label')
          .filter({ hasText: new RegExp(`^${name}$`) })
          .boundingBox(),
      );
      expect(label.y, `${name} label top`).toBeGreaterThanOrEqual(0);
      expect(label.x + label.width, `${name} label right`).toBeLessThanOrEqual(width);
      const field = must(await row.locator('.MuiFormControl-root').nth(i).boundingBox());
      controls.push(union(field, label));
    }
    const others = [
      must(await page.getByRole('link', { name: 'orch', exact: true }).boundingBox()),
      must(await page.getByLabel('Summary').boundingBox()),
    ];
    for (const [i, a] of controls.entries()) {
      for (const b of [...controls.slice(i + 1), ...others]) {
        expect(overlaps(a, b), `${String(names[i])} overlaps another element`).toBe(false);
      }
    }
    if (width === 800) {
      const show = must(await page.getByRole('combobox', { name: 'Show' }).boundingBox());
      const filter = must(await page.getByRole('searchbox', { name: 'Filter' }).boundingBox());
      const repo = must(await page.getByRole('combobox', { name: 'Repository' }).boundingBox());
      expect(overlapsVertically(show, filter) || overlapsVertically(show, repo)).toBe(true);
    }
  });
}

for (const width of [800, 1000]) {
  for (const optIn of [false, true]) {
    test(`board at ${String(width)}px${optIn ? ' with opt-in columns' : ''} keeps PR / CI and Actions on screen`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      // Repository, Session, and Branch / worktree switched on: nothing hidden from the menu.
      if (optIn)
        await page.addInitScript({
          content: `localStorage.setItem('orch.board.hiddenColumns', '[]');`,
        });
      await page.goto('/#/jobs');
      const table = page.getByRole('table', { name: 'Factory jobs' });
      await expect(table.getByRole('row')).toHaveCount(11);
      for (const name of ['Job', 'Status'])
        await expect(table.getByRole('columnheader', { name })).toBeVisible();
      for (const name of ['PR / CI', 'Actions']) {
        const h = table.getByRole('columnheader', { name });
        await expect(h).toBeVisible();
        await withinWidth(page, h);
      }
      // The table's container (no DOM lib here, so the check is passed as an expression).
      const overflow: unknown = await page.evaluate(
        `(() => { const c = document.querySelector('table[aria-label="Factory jobs"]').parentElement;
          return c.scrollWidth - c.clientWidth; })()`,
      );
      expect(overflow).toBe(0);
    });
  }
}

for (const width of [390, 800]) {
  test(`detail header at ${String(width)}px keeps its summary inside the viewport`, async ({
    page,
  }) => {
    const { ids } = state();
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/#/jobs/${ids.completed}`);
    const header = page.getByTestId('job-header');
    await expect(header.getByRole('heading', { name: 'Export reports as CSV' })).toBeVisible();
    const branch = header.getByRole('link', {
      name: `factory/${ids.completed}-export-reports-as-csv`,
    });
    await expect(branch).toHaveAttribute(
      'href',
      `https://github.com/acme/alpha/tree/factory/${ids.completed}-export-reports-as-csv`,
    );
    for (const l of [
      header.getByRole('heading', { name: 'Export reports as CSV' }),
      header.locator('[data-state]'),
      header.getByRole('img', { name: /^Progress:/ }),
      branch,
      header.getByRole('link', { name: 'PR #41' }),
    ])
      await withinWidth(page, l);
  });
}

for (const width of [800, 1440]) {
  test(`events tab at ${String(width)}px keeps a long payload inside the page`, async ({
    page,
  }) => {
    const { ids } = state();
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/#/jobs/${ids.completed}`);
    await page.getByRole('tab', { name: /^Events/ }).click();
    const table = page.getByRole('table', { name: 'Events' });
    // No DOM lib here, so page checks are passed as expressions.
    const pageFits = (): Promise<unknown> =>
      page.evaluate('document.documentElement.scrollWidth <= window.innerWidth');
    // Every event is listed under the default filter, and none widens the page.
    await expect(page.getByLabel('Type')).toHaveValue('');
    expect(await pageFits()).toBe(true);
    const row = table.getByRole('row').filter({ hasText: 'kind=long-payload' });
    await expect(row).toHaveCount(1);
    const payload = row.locator('pre');
    await expect(payload).toBeHidden();
    await row.locator('summary').click();
    await expect(payload).toBeVisible();
    await expect(payload).toContainText('"kind": "long-payload"');
    expect(await pageFits()).toBe(true);
    // The long lines scroll inside the expander, which stays inside the viewport.
    const scrolls: unknown = await page.evaluate(
      `(() => { const p = document.querySelector('table[aria-label="Events"] details[open] pre');
        return p.scrollWidth > p.clientWidth; })()`,
    );
    expect(scrolls).toBe(true);
    await withinWidth(page, payload);
    // The filter narrows to one type.
    await page.getByLabel('Type').selectOption('job.note');
    await expect(table.getByRole('row')).toHaveCount(2);
    expect(await pageFits()).toBe(true);
  });
}

test('board at 1440px renders every default column', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#/jobs');
  const table = page.getByRole('table', { name: 'Factory jobs' });
  for (const name of [
    'Job',
    'Stage',
    'Status',
    'Round',
    'Reviews',
    'Elapsed',
    'Updated',
    'PR / CI',
    'Actions',
  ])
    await expect(table.getByRole('columnheader', { name })).toBeVisible();
  await withinWidth(page, table.getByRole('columnheader', { name: 'Actions' }));
});

test('every board action is reachable at 800px', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 900 });
  await page.goto('/#/jobs');
  const table = page.getByRole('table', { name: 'Factory jobs' });
  await expect(table.getByRole('row')).toHaveCount(11);
  await withinWidth(page, page.getByRole('button', { name: 'Columns' }));
  const groups = [
    table.getByRole('button', { name: /^(Archive|Unarchive) / }),
    table.getByRole('button', { name: /Copy resume command/ }),
    table.getByRole('link', { name: /^PR #\d+$/ }),
  ];
  for (const group of groups) {
    const n = await group.count();
    expect(n).toBeGreaterThan(0);
    for (let i = 0; i < n; i++) {
      await expect(group.nth(i)).toBeVisible();
      await withinWidth(page, group.nth(i));
    }
  }
  await archiveFromRow(page);
});

test('the board loads without a 404 or console error and links the brand favicons', async ({
  page,
}) => {
  const missing: string[] = [];
  const errors: string[] = [];
  page.on('response', (r) => {
    if (r.status() === 404) missing.push(r.url());
  });
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.goto('/#/jobs');
  await expect(page.getByRole('table', { name: 'Factory jobs' })).toBeVisible();
  await expect(page).toHaveTitle(/orch$/);
  for (const scheme of ['light', 'dark']) {
    const icon = page.locator(`link[rel="icon"][media="(prefers-color-scheme: ${scheme})"]`);
    await expect(icon).toHaveAttribute('href', `./brand/orch-favicon-${scheme}.svg`);
    const res = await page.request.get(`/brand/orch-favicon-${scheme}.svg`);
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toContain('image/svg+xml');
  }
  expect(missing).toEqual([]);
  expect(errors).toEqual([]);
});

test('deep links load: the Tour fetches its lazy chunk, a ticket renders (ticket 0380)', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  const chunk = page.waitForResponse((r) => /\/assets\/Tour-[^/]*\.js$/.test(r.url()));
  await page.goto('/#/tour');
  expect((await chunk).status()).toBe(200);
  await expect(page.getByRole('heading', { level: 1, name: 'Tour' })).toBeVisible();
  await page.goto('about:blank');
  await page.goto('/#/tickets/2');
  await expect(page.getByRole('heading', { name: 'Seeded ticket two' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('board controls appear only on the board', async ({ page }) => {
  const { ids } = state();
  await page.goto('/#/jobs');
  const filter = page.getByRole('searchbox', { name: 'Filter' });
  await filter.fill('pnpm');
  // A hash change, not a reload: the filter state lives in the page.
  const go = (hash: string) => page.evaluate(`location.hash = ${JSON.stringify(hash)}`);
  await go(`#/jobs/${ids.completed}`);
  await expect(page.getByRole('heading', { name: 'Export reports as CSV' })).toBeVisible();
  await expect(filter).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Repository' })).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Show' })).toHaveCount(0);
  await go('#/jobs');
  await expect(filter).toHaveValue('pnpm');
  await expect(page.getByRole('combobox', { name: 'Show' })).toBeVisible();
});

test('filters by text and sorts by a header', async ({ page }) => {
  await page.goto('/#/jobs');
  const table = page.getByRole('table', { name: 'Factory jobs' });
  await expect(table.getByRole('row')).toHaveCount(11);
  const filter = page.getByRole('searchbox', { name: 'Filter' });
  await filter.fill('pnpm');
  await expect(table.getByRole('row')).toHaveCount(2);
  await expect(table.getByText('Migrate to pnpm')).toBeVisible();
  // Combines with Show: no cancelled job matches "csv".
  await filter.fill('csv');
  await expect(table.getByRole('row')).toHaveCount(2);
  await page.getByRole('combobox', { name: 'Show' }).selectOption('cancelled');
  await expect(table).toHaveCount(0);
  await filter.fill('');
  await expect(table.getByRole('row')).toHaveCount(2);
  await page.getByRole('combobox', { name: 'Show' }).selectOption('current');
  await expect(table.getByRole('row')).toHaveCount(11);

  const job = table.getByRole('columnheader', { name: 'Job' });
  await job.getByRole('button').click();
  await expect(job).toHaveAttribute('aria-sort', 'ascending');
  await expect(table.getByRole('row').nth(1)).toContainText('Add health endpoint');
  await job.getByRole('button').click();
  await expect(job).toHaveAttribute('aria-sort', 'descending');
  await expect(table.getByRole('row').last()).toContainText('Add health endpoint');
});

test('a board URL with Show and sort survives a reload (ticket 0007)', async ({ page }) => {
  // A board URL from before Home (ticket 0258) lands on the same settings under #/jobs.
  await page.goto('/#/?show=finished&sort=job:desc');
  await expect(page).toHaveURL(/#\/jobs\?show=finished&sort=job:desc$/);
  for (const pass of ['load', 'reload']) {
    if (pass === 'reload') await page.reload();
    await expect(page.getByRole('combobox', { name: 'Show' })).toHaveValue('finished');
    await expect(
      page.getByRole('table', { name: 'Factory jobs' }).getByRole('columnheader', { name: 'Job' }),
    ).toHaveAttribute('aria-sort', 'descending');
  }
});

test('Home and Repos (ticket 0258): what needs you, docs, and one row per repository', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page).toHaveTitle('Home · orch');
  await expect(page.getByRole('heading', { name: 'Needs you' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Docs' }).getByRole('link')).toHaveCount(5);
  await page
    .getByRole('navigation', { name: 'Sections' })
    .getByRole('link', { name: 'Repos' })
    .click();
  const table = page.getByRole('table', { name: 'Repositories' });
  await expect(table.getByRole('link', { name: 'github.com/acme/beta' })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Models' })).toHaveCount(0);
  // Ticket 0513: the model table is on the Agents page.
  await page
    .getByRole('navigation', { name: 'Sections' })
    .getByRole('link', { name: 'Agents' })
    .click();
  await expect(page.getByRole('table', { name: 'Models' })).toBeVisible();
});

test('a reviewer link survives a reload (ticket 0007)', async ({ page }) => {
  const { ids } = state();
  await page.goto(`/#/jobs/${ids.completed}/reviews/1/security`);
  for (const pass of ['load', 'reload']) {
    if (pass === 'reload') await page.reload();
    await expect(page.getByRole('tab', { name: /^Reviews/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(
      page.locator('#review-round-1').getByRole('button', { name: /^security/ }),
    ).toHaveAttribute('aria-expanded', 'true');
    await expect(
      page.locator('#review-round-2').getByRole('button', { name: /^security/ }),
    ).toHaveAttribute('aria-expanded', 'false');
  }
});

test('a stopped job explains itself and offers recovery, not approval', async ({ page }) => {
  const { ids } = state();
  await page.goto(`/#/jobs/${ids.failed}`);
  await expect(page.getByRole('heading', { name: 'Retry flaky uploads' })).toBeVisible();
  await expect(page.getByText('Stage failed.')).toBeVisible();
  const summary = page.getByTestId('status-summary');
  await expect(summary).toContainText('Stage failed.');
  await expect(summary).toContainText('required check "test" failed twice');
  await expect(page.getByTestId('status-next')).toContainText(
    "Resume from a Claude Code session in the job's checkout.",
  );
  await expect(page.getByRole('button', { name: /^Resume at / })).toHaveCount(0);
  // The copy button is beside the summary, once; the command's particulars wait in Details.
  const copy = page.getByRole('button', { name: /Copy resume command/ });
  await expect(copy).toHaveCount(1);
  await expect(copy).toBeVisible();
  const resume = page.getByTestId('resume');
  await expect(resume).toBeHidden();
  await page.getByRole('button', { name: 'Details' }).click();
  await expect(resume).toBeVisible();
  await expect(resume).toContainText(`/factory resume ${ids.failed}`);
  await expect(resume).toContainText('Copying does not resume anything');
  await expect(resume.getByRole('link', { name: 'Open checkout in VS Code' })).toHaveAttribute(
    'href',
    /^vscode:\/\/file\//,
  );
  // The approver's escalation is a real decision gate: Resume is the primary control there.
  await page.goto(`/#/jobs/${ids.blocked}`);
  await expect(page.getByText('Decision needed.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Resume at approve' })).toHaveClass(
    /MuiButton-contained/,
  );
  await expect(page.getByTestId('status-next')).toContainText(
    'Resume at approve or Request rework',
  );
  // The approver's decision is above the Controls: marker and Rationale only.
  const decision = page.getByTestId('decision-summary');
  await expect(decision).toContainText('ESCALATE');
  await expect(decision).toContainText('AC2 needs a deployment to verify');
  await expect(decision).not.toContainText('Examined');
  await expect(decision).not.toContainText('Scope changes');
  const decisionBox = await decision.boundingBox();
  const controlsBox = await page.getByText('Controls', { exact: true }).boundingBox();
  expect(decisionBox && controlsBox && decisionBox.y < controlsBox.y).toBe(true);
  // Its newest consolidation records BLOCKING: 0; the marker is trusted over tagged lines.
  await expect(page.getByTestId('blocking-findings')).toContainText('no blocking findings');
  // Its session holds a live lease, so no resume command is advertised; the holder is named.
  await page.getByRole('button', { name: 'Details' }).click();
  await expect(page.getByTestId('resume')).toHaveCount(0);
  await expect(page.getByTestId('resume-unavailable')).toContainText('claude-20261113-0800-1d2e');
});

test('controls cannot bypass workflow rules, and never claim to wake a session', async ({
  page,
}) => {
  const { ids } = state();
  // The reviewing job has a live lease: an action without a forced takeover is refused.
  await page.goto(`/#/jobs/${ids.reviewing}`);
  await expect(page.getByText(/Actions will be refused/)).toBeVisible();
  await expect(page.getByTestId('status-next')).toContainText(
    'Continue from, or wait for, session claude-20261113-0900-ab12.',
  );
  await expect(page.getByTestId('decision-summary')).toHaveCount(0);
  await expect(page.getByTestId('blocking-findings')).toHaveCount(0);
  // A live lease also means no resume command is advertised; the holder is named instead.
  await page.getByRole('button', { name: 'Details' }).click();
  await expect(page.getByTestId('resume-unavailable')).toContainText('claude-20261113-0900-ab12');
  await page.getByRole('button', { name: 'Request rework' }).click();
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('dialog').getByText(/live lease/)).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();

  // The human-blocked job can be resumed at its stage; the result says to resume a session.
  await page.goto(`/#/jobs/${ids.blocked}`);
  await page.getByRole('button', { name: 'Resume at approve' }).click();
  await page.getByLabel(/Reason/).fill('Deployment check done by hand');
  await page.getByRole('button', { name: 'Confirm' }).click();
  const status = page.getByRole('status').filter({ hasText: /./ });
  await expect(status).toContainText('No session is running it');
  await expect(status).toContainText(`orch factory resume ${ids.blocked}`);
  await expect(page.locator('[data-state="idle"]')).toBeVisible();
  await expect(page.getByText('Waiting for a session.')).toBeVisible();

  // Board reflects the change on refresh.
  await page.goto('/#/jobs');
});

test('CI escalations: close-out is offered only where the workflow allows it', async ({ page }) => {
  const { ids } = state();
  // Repairs exhausted on a failing check: the state and the budget are explained, but completing
  // the job by hand is not on offer, and rework is not promoted either.
  await page.goto(`/#/jobs/${ids.ciExhausted}`);
  await expect(page.getByText('CI stopped.')).toBeVisible();
  const summary = page.getByTestId('status-summary');
  await expect(summary).toContainText('CI stopped.');
  await expect(summary).toContainText('CI still failing for d4e5f60; 1 of 1 repairs used.');
  await expect(page.getByTestId('status-next')).toContainText('repair budget is spent');
  await expect(page.getByTestId('ci-guidance')).toHaveCount(0);
  // Details is collapsed: the CLI form, the checkout, and the session line appear only on expand.
  const details = page.getByRole('button', { name: 'Details' });
  await expect(details).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText(/Equivalent CLI/)).toBeHidden();
  await expect(page.getByText(/the checkout this job was started from/)).toBeHidden();
  await expect(page.getByTestId('session').or(page.getByTestId('session-none'))).toBeHidden();
  await details.click();
  await expect(details).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByText(/Equivalent CLI/)).toBeVisible();
  await expect(page.getByText(/the checkout this job was started from/)).toBeVisible();
  await expect(page.getByTestId('session').or(page.getByTestId('session-none'))).toBeVisible();
  await expect(page.getByRole('button', { name: 'Accept delivery' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Request rework' })).toHaveClass(
    /MuiButton-outlined/,
  );
  await page.getByRole('tab', { name: 'PR' }).click();
  const panel = page.getByTestId('ci-panel');
  await expect(panel).toContainText('CI failing @d4e5f60');
  // The budget is stated once, in the CI line; the CI chip carries no round count.
  await expect(panel).not.toContainText('Repairs used:');
  await expect(panel).not.toContainText('repairs 1/1');
  await expect(panel).toContainText('CI still failing for d4e5f60; 1 of 1 repairs used.');
  await expect(panel.getByRole('link', { name: 'GitHub log' })).toHaveAttribute(
    'href',
    'https://github.com/acme/alpha/actions/runs/9/job/901',
  );
  await expect(panel).toContainText('ci/d4e5f60/test.log');
  // The saved log opens through the artifact route, in a new tab that passes the Host guard.
  const saved = panel.getByRole('link', { name: 'Saved log ci/d4e5f60/test.log' });
  await expect(saved).toHaveAttribute(
    'href',
    `/api/jobs/${ids.ciExhausted}/artifacts/ci/d4e5f60/test.log`,
  );
  await expect(saved).toHaveAttribute('target', '_blank');
  await expect(saved).toHaveAttribute('rel', 'noreferrer noopener');
  const [logTab] = await Promise.all([page.context().waitForEvent('page'), saved.click()]);
  await logTab.waitForLoadState();
  await expect(logTab.locator('body')).toContainText('FAIL tests/export.test.ts for d4e5f60');
  await logTab.close();
  // The PR head is a commit link on the github.com repository.
  await expect(panel.getByRole('link', { name: 'Commit d4e5f607 on GitHub' })).toHaveAttribute(
    'href',
    'https://github.com/acme/alpha/commit/d4e5f60718293041',
  );

  // No checks at all: a human may close it out, with a reason, and the result says so.
  await page.goto(`/#/jobs/${ids.ciNone}`);
  await expect(page.getByText(/GitHub reports no checks for the PR head/).first()).toBeVisible();
  await expect(page.getByTestId('close-out-caution')).toContainText('human close-out');
  await page.getByRole('button', { name: 'Accept delivery' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: 'Confirm' })).toBeDisabled();
  await dialog.getByLabel(/Reason/).fill('Repository has no CI; reviewed the PR by hand');
  await dialog.getByRole('button', { name: 'Confirm' }).click();
  const status = page.getByRole('status').filter({ hasText: /./ });
  await expect(status).toContainText('Delivery accepted by a human');
  await expect(status).toContainText('Nothing was merged or marked ready');
  await expect(page.locator('[data-state="completed"]')).toBeVisible();
  await expect(page.locator('[data-state="completed"]')).toHaveAttribute('data-outcome', 'human');
  await expect(page.getByTestId('completion')).toContainText('Completed by human close-out');
  await expect(page.getByText('human close-out').first()).toBeVisible();
  await page.goto('/#/jobs');
});

test('keyboard: job links are reachable with Tab and open with Enter', async ({ page }) => {
  const { ids } = state();
  await page.goto('/#/jobs');
  const link = page.getByRole('link', { name: 'Add health endpoint' });
  await link.focus();
  await expect(link).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`#/jobs/${ids.fresh}$`));
  await expect(page.getByRole('heading', { name: 'Add health endpoint' })).toBeVisible();
});

test('API refuses cross-origin mutations even from the browser', async ({ page }) => {
  const { ids } = state();
  await page.goto('/#/jobs');
  const result = await page.evaluate(async (id) => {
    const r = await fetch(`/api/jobs/${id}/actions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'cancel' }),
    });
    return { status: r.status, body: (await r.json()) as { error: { message: string } } };
  }, ids.fresh);
  expect(result.status).toBe(403);
  expect(result.body.error.message).toContain('CSRF');
});

test('tickets: the queue lists the seeded tickets, one opens, and the list comes back', async ({
  page,
}) => {
  await page.goto('/#/jobs');
  // The shared header shows the factory's status on every section, not only on Tickets.
  const status = page.getByRole('region', { name: 'Factory status' });
  await expect(status).toContainText('idle');
  await page.goto('/#/runs');
  await expect(status).toContainText('idle');
  await page.goto('/#/jobs');
  await page
    .getByRole('navigation', { name: 'Sections' })
    .getByRole('link', { name: 'Tickets' })
    .click();
  await expect(page).toHaveURL(/#\/tickets$/);
  const table = page.getByRole('table', { name: 'Tickets' });
  await expect(table.getByRole('row')).toHaveCount(3); // header + 2 tickets
  await expect(page.getByRole('region', { name: 'Factory status' })).toContainText('idle');
  await expect(table.getByText('depends on 0001, which is open')).toBeVisible();
  await table.getByRole('link', { name: 'Seeded ticket two' }).click();
  await expect(page).toHaveURL(/#\/tickets\/2$/);
  await expect(page.getByRole('heading', { name: 'Seeded ticket two' })).toBeVisible();
  // The dependency is a link to the other ticket, whose checklist renders as a read-only box.
  await page.getByRole('region', { name: 'Links' }).getByRole('link', { name: /0001/ }).click();
  await expect(page.getByRole('heading', { name: 'Seeded ticket one' })).toBeVisible();
  await expect(page.getByRole('checkbox')).toBeDisabled();
  await page.getByRole('link', { name: '← Tickets' }).click();
  await expect(table.getByRole('row')).toHaveCount(3);
  // The dependency is removed by the button named after it; nothing later reads it.
  await table.getByRole('link', { name: 'Seeded ticket two' }).click();
  const dependsOn = page
    .getByRole('region', { name: 'Links' })
    .getByText('Depends on', { exact: true })
    .locator('..');
  await expect(dependsOn).toContainText('0001');
  // From the keyboard: Enter on the focused native button, and focus then stays in the row.
  await page.getByRole('button', { name: 'Remove dependency on 0001' }).press('Enter');
  await expect(dependsOn).toHaveText('Depends onnone');
  await expect(dependsOn).toBeFocused();
  await expect(page).toHaveURL(/#\/tickets\/2$/);
  // The existing section is one click away and unchanged.
  await page
    .getByRole('navigation', { name: 'Sections' })
    .getByRole('link', { name: 'Jobs' })
    .click();
  await expect(page.getByRole('table', { name: 'Factory jobs' })).toBeVisible();
});

// Last: it adds a job, and the checks above count the seeded ten.
test('a needs-human job without recorded choices offers the default ones, primary first', async ({
  page,
}) => {
  const id = seedOlderEscalation(state().home);
  await page.goto(`/#/jobs/${id}`);
  const block = page.getByTestId('choices');
  const buttons = block.getByRole('button');
  await expect(buttons.first()).toHaveText('Send back to build');
  await expect(buttons.first()).toHaveClass(/MuiButton-contained/);
  await expect(block.getByRole('button', { name: 'Cancel' })).toHaveClass(/MuiButton-outlined/);
  await expect(page.getByTestId('after-action')).toContainText(
    `After an answer, no session is running it; resume it from a Claude Code session with: orch factory resume ${id}`,
  );
  await buttons.first().click();
  const dialog = page.getByRole('dialog', { name: 'Send back to build' });
  await dialog.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('status').filter({ hasText: /./ })).toContainText(
    'Answered "Send back to build"',
  );
  const job = (await (await page.request.get(`/api/jobs/${id}`)).json()) as {
    job: { stage: string; status: string };
  };
  expect(job.job).toMatchObject({ stage: 'build', status: 'pending' });
});

// After the one above: it adds a job too.
test('a ?choose= link opens that choice to confirm and performs nothing until Confirm', async ({
  page,
}) => {
  const id = seedOlderEscalation(state().home);
  const stage = async () =>
    ((await (await page.request.get(`/api/jobs/${id}`)).json()) as { job: { stage: string } }).job
      .stage;
  const posts: string[] = [];
  page.on('request', (r) => {
    if (r.method() !== 'GET') posts.push(r.url());
  });

  // What is needed and one button per choice lead the page, above the fold and the Escalation.
  await page.goto(`/#/jobs/${id}`);
  const block = page.getByTestId('choices');
  await expect(page.getByTestId('needed')).toContainText('The approver asks a person to decide');
  await expect(page.getByTestId('needed')).toBeInViewport();
  for (const name of ['Send back to build', 'Retry approve', 'Cancel']) {
    await expect(block.getByRole('button', { name })).toBeInViewport();
  }
  const top = await block.boundingBox();
  const escalation = await page.getByRole('region', { name: 'Escalation' }).boundingBox();
  expect(top && escalation && top.y < escalation.y).toBe(true);

  await page.goto(`/#/jobs/${id}?choose=1`);
  const dialog = page.getByRole('dialog', { name: 'Retry approve' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Confirm' })).toHaveCount(1);
  // Opening the link did nothing: the job still waits and no request but GETs was sent.
  expect(await stage()).toBe('needs-human');
  expect(posts).toEqual([]);

  await dialog.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('status').filter({ hasText: /./ })).toContainText(
    'Answered "Retry approve"',
  );
  expect(posts).toHaveLength(1);
  expect(await stage()).toBe('approve');
});

/** The Tour's thirteen slides in presentation order (`REGISTRY` of `web/src/tour/slides.ts`). */
const TOUR_SLIDES = [
  'beyond-coding',
  'what-orch-is',
  'using-orch',
  'how-it-works',
  'more-than-a-prompt',
  'what-it-records',
  'already-operating',
  'delivery-data',
  'guarantees-end',
  'landscape',
  'alternatives',
  'what-you-can-do',
  'what-changes',
];
const TOUR_GROUPS = ['Why', 'How', 'In practice', 'Where it fits', 'Wrap-up'];

/** Every element of the slide ends inside the page. A drawing wider than the page scrolls inside
 * its frame (ticket 0403), so only what a frame holds is exempt: the frame itself must fit. */
const MAIN_FITS =
  "[...document.querySelectorAll('main *')].every((e) => e.parentElement?.closest('[data-drawing-frame]') || e.getBoundingClientRect().right <= window.innerWidth + 0.5)";

// Tour (tickets 0360, 0395, 0396): at a projector's sizes, a laptop's, a narrow window's and a
// phone's, every slide fits the width, and no label of a drawing (the three diagrams and the
// delivery-data chart) collides with another or leaves it.
for (const [width, height] of [
  [1920, 1080],
  [1440, 900],
  [1280, 720],
  [800, 900],
  [390, 844],
] as const) {
  test(`tour at ${String(width)}x${String(height)}: no section overflows, no drawing label collides or is clipped`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.goto('/#/tour');
    const main = page.getByRole('main');
    const status = main.getByRole('status').first();
    // At 390px the app bar's Sections row is wider than the page on every section of the
    // dashboard, so there the whole page is measured while presenting, which hides the app bar.
    if (width === 390) {
      await main.getByRole('button', { name: 'Present' }).click();
      await expect(page.getByRole('banner')).toHaveCount(0);
    }
    /** Fails if a label of the drawing touches another or leaves it; `least` labels at minimum. */
    const checkLabels = async (drawing: Locator, least: number): Promise<void> => {
      const name = (await drawing.locator('title').textContent()) ?? '';
      const frame = must(await drawing.boundingBox());
      const labels: { text: string; box: Box }[] = [];
      for (const label of await drawing.locator('text').all()) {
        // Half a pixel of slack for rounding; anything more is a collision or a clip.
        const box = must(await label.boundingBox());
        labels.push({
          text: (await label.textContent()) ?? '',
          box: { x: box.x + 0.5, y: box.y + 0.5, width: box.width - 1, height: box.height - 1 },
        });
      }
      // Every drawing drew its labels: none passes for want of text.
      expect(labels.length, name).toBeGreaterThanOrEqual(least);
      const problems: string[] = [];
      labels.forEach((l, i) => {
        const inside = union(frame, l.box);
        if (inside.width > frame.width || inside.height > frame.height) {
          problems.push(`"${l.text}" leaves the drawing`);
        }
        for (const other of labels.slice(i + 1)) {
          if (overlaps(l.box, other.box)) problems.push(`"${l.text}" touches "${other.text}"`);
        }
      });
      expect(problems, name).toEqual([]);
    };
    // Every slide by its address (ticket 0390), in order.
    for (const [i, id] of TOUR_SLIDES.entries()) {
      const section = i + 1;
      await page.goto(`/#/tour/${id}`);
      await expect(status).toContainText(`${String(section)} of 13`);
      expect(
        await page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'),
        `section ${String(section)} fits the width`,
      ).toBe(true);
      expect(
        await page.evaluate(MAIN_FITS),
        `section ${String(section)} ends inside the page`,
      ).toBe(true);
      // No drawing is cut off on a wide window, so none says it scrolls (ticket 0403).
      if (width >= 1280) await expect(main.locator('[data-scroll-cue]:visible')).toHaveCount(0);
      // The system, the failures of using-orch, and the lifecycle: their diagrams' labels.
      if ([2, 3, 4].includes(section)) {
        await checkLabels(main.getByRole('img'), 10);
      }
      // delivery-data's two charts (reviewer objections, builder first-pass): a name and a
      // figure per bar.
      if (section === 8) {
        await expect(main.getByRole('img')).toHaveCount(2);
        for (const chart of await main.getByRole('img').all()) await checkLabels(chart, 4);
      }
    }
  });
}

// Tour shell (ticket 0390): slide addresses, the navigator, presentation mode, and links out.
test('tour: Next, Next, then Back, Forward and a reload keep the slide (AC3)', async ({ page }) => {
  await page.goto('/#/tour');
  const main = page.getByRole('main');
  const heading = main.getByRole('heading', { level: 2 });
  const status = main.getByRole('status').first();
  await expect(status).toContainText('1 of 13');
  await main.getByRole('button', { name: 'Next' }).click();
  await expect(page).toHaveURL(/#\/tour\/what-orch-is$/);
  await expect(heading).toHaveText(/^orch is a local control plane/);
  await main.getByRole('button', { name: 'Next' }).click();
  await expect(page).toHaveURL(/#\/tour\/using-orch$/);
  await expect(heading).toHaveText(/^What I do to get a ticket delivered/);
  await page.goBack();
  await expect(page).toHaveURL(/#\/tour\/what-orch-is$/);
  await expect(heading).toHaveText(/^orch is a local control plane/);
  await page.goForward();
  await expect(page).toHaveURL(/#\/tour\/using-orch$/);
  await expect(heading).toHaveText(/^What I do to get a ticket delivered/);
  await page.reload();
  await expect(heading).toHaveText(/^What I do to get a ticket delivered/);
  await expect(status).toContainText('3 of 13');
});

/** The smallest rendered size, in pixels, of the text in the `n`th drawing of the slide. */
const smallestLabel = (n: number): string =>
  `(() => { const svg = [...document.querySelectorAll('main svg[role="img"]')].filter((s) => s.querySelector(':scope > title'))[${String(n)}]; const scale = svg.getScreenCTM()?.a ?? 0; const sizes = [...svg.querySelectorAll('text')].map((t) => parseFloat(getComputedStyle(t).fontSize) * scale); return sizes.length === 0 ? 0 : Math.min(...sizes); })()`;

// Ticket 0403: a drawing's type is sized in the drawing's own units, so the rendered size is the
// computed size times the drawing's on-screen scale. Below its minimum drawn width a drawing
// keeps its size and its frame scrolls.
test('tour at 390px: every diagram and chart label renders at 12px or more (ticket 0403)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/#/tour');
  const main = page.getByRole('main');
  const drawn: Record<string, number> = {};
  for (const [i, id] of TOUR_SLIDES.entries()) {
    await page.goto(`/#/tour/${id}`);
    await expect(main.getByRole('status').first()).toContainText(`${String(i + 1)} of 13`);
    const drawings = await main.locator('svg[role="img"]:has(> title)').all();
    drawn[id] = drawings.length;
    for (const [n, drawing] of drawings.entries()) {
      const name = `${id}: ${(await drawing.locator('title').textContent()) ?? ''}`;
      const smallest = await page.evaluate<number>(smallestLabel(n));
      expect(smallest, name).toBeGreaterThanOrEqual(12);
      // Its frame is named, takes the keyboard's focus, and fits the page: it scrolls, not the page.
      const frame = drawing.locator('xpath=..');
      await expect(frame, name).toHaveAttribute('tabindex', '0');
      await expect(frame, name).toHaveAccessibleName(/\S/);
      await frame.focus();
      await expect(frame, name).toBeFocused();
      const box = must(await frame.boundingBox());
      expect(box.x + box.width, name).toBeLessThanOrEqual(390.5);
      await expect(frame, name).toHaveCSS('overflow-x', 'auto');
      // Cut off at the frame's edge, the drawing says it scrolls, in type as readable as its own.
      const cue = frame.locator('xpath=following-sibling::*[@data-scroll-cue]');
      await expect(cue, name).toBeVisible();
      await expect(cue, name).toHaveText('Scroll sideways to see the whole drawing.');
    }
    // Opt-in, as e2e/screenshots.spec.ts: the narrow slide as drawn, for a person to read.
    const shots = process.env['ORCH_SCREENSHOT_DIR'];
    if (shots && drawings.length > 0) {
      await page.screenshot({ path: `${shots}/tour-${id}-390.png`, fullPage: true });
    }
  }
  // Every drawing on main was measured: none passes for want of a drawing.
  expect(drawn).toMatchObject({
    'what-orch-is': 1,
    'how-it-works': 1,
    'using-orch': 1,
    'delivery-data': 2,
  });
});

// Ticket 0396: presenting at 1280x720 is the shortest window a room uses. The lifecycle drawing is
// taller than the window's height cap allows, so it opts out of the cap; its smallest caption is
// checked there.
test('tour presenting at 1280x720: every how-it-works diagram label renders at 12px or more (ticket 0396)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/#/tour/how-it-works');
  const main = page.getByRole('main');
  await main.getByRole('button', { name: 'Present' }).click();
  await expect(page.getByRole('banner')).toHaveCount(0);
  await expect(main.locator('svg[role="img"]:has(> title)')).toHaveCount(1);
  expect(await page.evaluate<number>(smallestLabel(0))).toBeGreaterThanOrEqual(12);
});

test('tour at 390px: the navigator is a numbered strip above the slide that jumps by keyboard (AC4)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/#/tour/how-it-works');
  const main = page.getByRole('main');
  const heading = main.getByRole('heading', { level: 2 });
  await expect(main.getByRole('status').first()).toContainText('4 of 13');
  await expect(main.getByRole('button', { name: 'Slides' })).toHaveCount(0);
  await expect(main.getByRole('button', { name: 'Previous' })).toBeVisible();
  await expect(main.getByRole('button', { name: 'Next' })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Tour slides' });
  await expect(nav).toBeVisible();
  for (const group of TOUR_GROUPS) {
    await expect(nav.getByText(group, { exact: true })).toBeVisible();
  }
  await expect(nav.getByRole('link')).toHaveCount(13);
  const current = nav.locator('[aria-current="step"]');
  await expect(current).toHaveText('4');
  await expect(current).toHaveAccessibleName(/^4\. A full job moves forward/);
  // The strip sits clear of the slide's heading.
  expect(overlaps(must(await nav.boundingBox()), must(await heading.boundingBox()))).toBe(false);
  // The slide fits the width (the app bar's Sections row is wider than 390px on every section).
  expect(await page.evaluate(MAIN_FITS)).toBe(true);
  // Tab to a later slide's link, then Enter follows it.
  const target = nav.getByRole('link', { name: /^10\. Where different tools/ });
  await expect(target).toHaveText('10');
  const focusedHref = () => page.evaluate("document.activeElement?.getAttribute('href') ?? null");
  await main.getByRole('button', { name: 'Previous' }).focus();
  for (let i = 0; i < 20 && (await focusedHref()) !== '#/tour/landscape'; i++) {
    await page.keyboard.press('Tab');
  }
  await expect(target).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#\/tour\/landscape$/);
  await expect(heading).toHaveText(/^Where different tools/);
  await expect(nav).toBeVisible();
  await expect(current).toHaveText('10');
});

// The Landscape group (ticket 0394): its tables fit the slide on a projector, and reflow at 390px.
test('tour landscape: the matrix fits at 1280x720 and every table reflows at 390px (AC9)', async ({
  page,
}) => {
  const main = page.getByRole('main');
  const fits = () => page.evaluate('document.documentElement.scrollWidth <= window.innerWidth');
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/#/tour/alternatives');
  const matrix = main.getByRole('table', {
    name: 'How other tools coordinate agents and govern delivery',
  });
  await expect(matrix).toBeVisible();
  const slide = must(await main.locator('section').boundingBox());
  const box = must(await matrix.boundingBox());
  expect(box.x + box.width).toBeLessThanOrEqual(slide.x + slide.width + 0.5);
  expect(await fits()).toBe(true);
  // The delivery-decision table breaks no word across two lines: each word of each of its cells,
  // in every column, is drawn in one piece (a hyphen is a place to break).
  await page.goto('/#/tour/landscape');
  await expect(
    main.getByRole('table', { name: 'Where different tools put the delivery decision' }),
  ).toBeVisible();
  const words = await page.evaluate<{ seen: number; broken: string[] }>(`(() => {
    const out = { seen: 0, broken: [] };
    const table = document.querySelector('main table[aria-label="Where different tools put the delivery decision"]');
    const texts = document.createTreeWalker(table.tBodies[0], NodeFilter.SHOW_TEXT);
    for (let text = texts.nextNode(); text; text = texts.nextNode()) {
      for (const m of text.data.matchAll(/[^\\s-]+/g)) {
        const range = document.createRange();
        range.setStart(text, m.index);
        range.setEnd(text, m.index + m[0].length);
        out.seen += 1;
        if (range.getClientRects().length > 1) out.broken.push(m[0]);
      }
    }
    return out;
  })()`);
  // Six rows of three cells: none passes for want of text.
  expect(words.seen).toBeGreaterThan(50);
  expect(words.broken).toEqual([]);
  expect(await fits()).toBe(true);
  // Table text is the slides' reading size, never the dashboard's smaller table size.
  const sizes = await page.evaluate<number[]>(
    "[...document.querySelectorAll('main table th, main table td')].map((c) => parseFloat(getComputedStyle(c).fontSize))",
  );
  expect(Math.min(...sizes)).toBeGreaterThanOrEqual(14);
  // No source note on the Landscape slides.
  await expect(main.getByText(/^Source: /)).toHaveCount(0);
  // At 390px the app bar's Sections row is wider than the page on every section, so the whole page
  // is checked in presentation mode, which hides the app bar, and the slide itself in both.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/#/tour/landscape');
  await main.getByRole('button', { name: 'Present' }).click();
  await expect(page.getByRole('banner')).toHaveCount(0);
  for (const id of ['landscape', 'alternatives']) {
    await page.goto(`/#/tour/${id}`);
    await expect(main.getByRole('table').first()).toBeVisible();
    await expect(page.getByRole('banner')).toHaveCount(0);
    expect(await fits(), id).toBe(true);
    expect(await page.evaluate(MAIN_FITS), id).toBe(true);
    // Every cell of every table is inside the page and shows all its text: reflowed, not clipped.
    const clipped =
      await page.evaluate(`[...document.querySelectorAll('main table td, main table tbody th')]
      .filter((c) => c.getBoundingClientRect().right > window.innerWidth + 0.5
        || c.scrollWidth > c.clientWidth + 1
        || c.closest('.MuiTableContainer-root').scrollWidth > c.closest('.MuiTableContainer-root').clientWidth + 1)
      .map((c) => c.textContent)`);
    expect(clipped, id).toEqual([]);
  }
  // Stacked, the two wide tables keep their table, column-header, row and cell semantics.
  for (const [id, name, columns] of [
    ['landscape', 'Where different tools put the delivery decision', 3],
    ['alternatives', 'How other tools coordinate agents and govern delivery', 3],
  ] as const) {
    await page.goto(`/#/tour/${id}`);
    const table = main.getByRole('table', { name });
    await expect(table).toBeVisible();
    await expect(table.getByRole('columnheader')).toHaveCount(columns);
    const rows = table.getByRole('row');
    expect(await rows.count(), id).toBeGreaterThan(1);
    await expect(rows.nth(1).getByRole('rowheader')).toHaveCount(1);
    await expect(rows.nth(1).getByRole('cell')).toHaveCount(columns - 1);
  }
});

test('tour at 1440px: the navigator stays beside the slide', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#/tour/what-it-records');
  const nav = page.getByRole('navigation', { name: 'Tour slides' });
  await expect(nav).toBeVisible();
  await expect(page.getByRole('main').getByRole('button', { name: 'Slides' })).toHaveCount(0);
  // Beside: the list's right edge is left of the heading.
  const heading = page.getByRole('main').getByRole('heading', { level: 2 });
  const list = must(await nav.boundingBox());
  expect(list.x + list.width).toBeLessThanOrEqual(must(await heading.boundingBox()).x);
  await nav.getByRole('link', { name: /^2\. orch is a local control plane/ }).click();
  await expect(page).toHaveURL(/#\/tour\/what-orch-is$/);
  await expect(nav.locator('[aria-current="step"]')).toHaveText(
    /^2\. orch is a local control plane/,
  );
});

// What it records (ticket 0392): the example job is on the author's installation only, so here
// its read is a 404 and the one link left is the pull request on GitHub.
test('tour: what-it-records shows only the pull request link where the example job is absent', async ({
  page,
}) => {
  const read = page.waitForResponse((r) => r.url().endsWith('/api/jobs/job-16793858'));
  await page.goto('/#/tour/what-it-records');
  expect((await read).status()).toBe(404);
  const main = page.getByRole('main');
  await expect(main.getByRole('table').getByRole('row')).toHaveCount(12);
  const links = main.locator('section a');
  await expect(links).toHaveCount(1);
  await expect(links).toHaveText('example');
  await expect(links).toHaveAttribute('href', 'https://github.com/jonborchardt/orch/pull/281');
  await expect(main.getByRole('alert')).toHaveCount(0);
});

// Already operating (ticket 0392): plain words, no tiles, and no live region.
test('tour: already-operating says it is not a demo, with no tiles', async ({ page }) => {
  await page.goto('/#/tour/already-operating');
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { level: 2 })).toHaveText('Not a demo');
  await expect(main.locator('[data-metric]')).toHaveCount(0);
  await expect(main.getByRole('region', { name: 'This installation' })).toHaveCount(0);
  await expect(main.getByText('Reference installation')).toHaveCount(0);
});

test('tour: presentation mode hides the app bar and shows the strip; Exit and Escape restore it (AC6)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#/tour');
  const main = page.getByRole('main');
  const heading = main.getByRole('heading', { level: 2 });
  await expect(page.getByRole('banner')).toBeVisible();
  await main.getByRole('button', { name: 'Present' }).click();
  await expect(page.getByRole('banner')).toHaveCount(0);
  const exit = main.getByRole('button', { name: 'Exit presentation' });
  await expect(exit).toBeVisible();
  await expect(exit).toBeFocused();
  await main.getByRole('button', { name: 'Next' }).click();
  await expect(page).toHaveURL(/#\/tour\/what-orch-is$/);
  await page.keyboard.press('ArrowRight');
  await expect(page).toHaveURL(/#\/tour\/using-orch$/);
  // The strip, with nothing to open, even on a wide screen.
  const nav = page.getByRole('navigation', { name: 'Tour slides' });
  await expect(nav).toBeVisible();
  await expect(main.getByRole('button', { name: 'Slides' })).toHaveCount(0);
  await nav.getByRole('link', { name: /^9\. orch enforces the delivery process/ }).click();
  await expect(heading).toHaveText(/^orch enforces the delivery process/);
  await expect(page.getByRole('banner')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('banner')).toBeVisible();
  await expect(page).toHaveURL(/#\/tour\/guarantees-end$/);
  await main.getByRole('button', { name: 'Present' }).click();
  await expect(page.getByRole('banner')).toHaveCount(0);
  await main.getByRole('button', { name: 'Exit presentation' }).click();
  await expect(page.getByRole('banner')).toBeVisible();
  await expect(main.getByRole('button', { name: 'Present' })).toBeFocused();
});

// The owner's rule: nothing in the Tour opens, expands, or hides content.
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
  '[title]',
].join(', ');
for (const [mode, width] of [
  ['390px', 390],
  ['1440px', 1440],
  ['presenting', 1440],
] as const) {
  test(`tour ${mode}: no slide has an expandable element or a title attribute (AC9)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/#/tour');
    const main = page.getByRole('main');
    if (mode === 'presenting') {
      await main.getByRole('button', { name: 'Present' }).click();
      await expect(page.getByRole('banner')).toHaveCount(0);
    }
    for (const [i, id] of TOUR_SLIDES.entries()) {
      await page.goto(`/#/tour/${id}`);
      await expect(main.getByRole('status').first()).toContainText(`${String(i + 1)} of 13`);
      if (mode === 'presenting') await expect(page.getByRole('banner')).toHaveCount(0);
      expect(await main.locator(EXPANDABLE).count(), id).toBe(0);
    }
  });
}

test('tour: Back from a link into the dashboard returns to the same slide (AC7)', async ({
  page,
}) => {
  await page.goto('/#/tour/using-orch');
  const main = page.getByRole('main');
  await main.getByRole('link', { name: 'Jobs', exact: true }).click();
  await expect(page).toHaveURL(/#\/jobs$/);
  await expect(
    page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Jobs' }),
  ).toHaveAttribute('aria-current', 'page');
  await page.goBack();
  await expect(page).toHaveURL(/#\/tour\/using-orch$/);
  await expect(main.getByRole('heading', { level: 2 })).toHaveText(
    /^What I do to get a ticket delivered/,
  );
});

// The later slides through the navigator, in order, each with what it is for; using-orch links
// only to pages, and what-changes only to the repository.
test('tour: the later slides open from the navigator', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#/tour/what-it-records');
  const main = page.getByRole('main');
  const nav = page.getByRole('navigation', { name: 'Tour slides' });
  const heading = main.getByRole('heading', { level: 2 });
  const slides: [n: number, id: string, headline: RegExp][] = [
    [7, 'already-operating', /^Not a demo$/],
    [8, 'delivery-data', /^The delivery record changed which models/],
    [9, 'guarantees-end', /^orch enforces the delivery process/],
    [12, 'what-you-can-do', /^What you can do with orch$/],
    [13, 'what-changes', /^What changes when you can hand off delivery/],
  ];
  for (const [n, id, headline] of slides) {
    await nav.getByRole('link', { name: new RegExp(`^${String(n)}\\. `) }).click();
    await expect(page).toHaveURL(new RegExp(`#/tour/${id}$`));
    await expect(heading).toHaveText(headline);
    await expect(main.getByRole('status').first()).toContainText(`${String(n)} of 13`);
  }
  await expect(main.getByRole('region', { name: 'This installation' })).toHaveCount(0);
  await page.goto('/#/tour/delivery-data');
  await expect(main.getByRole('img', { name: /^Reviewer objection rate/ })).toBeVisible();
  await page.goto('/#/tour/using-orch');
  await expect(main.locator('section a')).toHaveCount(4);
  await page.goto('/#/tour/what-changes');
  for (const a of await main.locator('section a[target="_blank"]').all()) {
    await expect(a).toHaveAttribute('rel', 'noopener');
  }
  await expect(main.locator('section a[target="_blank"]')).toHaveCount(1);
});

// Ticket 0396: the Tour's heading outline. One h2 per slide, the headline, and no level skipped
// from the page's h1 down.
test('tour: every slide has one h2 and skips no heading level', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#/tour');
  const main = page.getByRole('main');
  for (const [i, id] of TOUR_SLIDES.entries()) {
    await page.goto(`/#/tour/${id}`);
    await expect(main.getByRole('status').first()).toContainText(`${String(i + 1)} of 13`);
    const levels = await page.evaluate<number[]>(
      "[...document.querySelectorAll('main :is(h1, h2, h3, h4, h5, h6)')].map((h) => Number(h.tagName.slice(1)))",
    );
    expect(levels.slice(0, 2), id).toEqual([1, 2]);
    expect(
      levels.filter((l) => l === 2),
      id,
    ).toHaveLength(1);
    levels.forEach((level, n) => {
      expect(level - (levels[n - 1] ?? 0), `${id}: heading ${String(n + 1)}`).toBeLessThanOrEqual(
        1,
      );
    });
  }
});

// Ticket 0396: axe finds no WCAG 2.2 A or AA violation on any slide, in either theme. Scoped to
// `main`, the Tour's own content: the app bar belongs to the dashboard shell and has its own scan
// below.
//
// The scan runs with motion removed. Axe reads a colour as it is at that instant, and a control
// that is changing state has no settled colour: Previous, leaving its disabled grey on the second
// slide, is read at 2:1 on the way to its own 4.6:1 when the transition is slowed. So the page asks for reduced motion,
// every transition and animation is switched off for the scan, and the scan still waits for any
// animation left. Nothing a rule looks at is excluded.
const NO_MOTION =
  '*, *::before, *::after { transition: none !important; animation: none !important; }';
const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
for (const scheme of ['light', 'dark'] as const) {
  test(`tour ${scheme}: axe finds no WCAG A or AA violation on any slide`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#/tour');
    await page.addStyleTag({ content: NO_MOTION });
    const main = page.getByRole('main');
    const status = main.getByRole('status').first();
    // Everything is scanned before the one assertion, so a failure lists every violation with
    // its element and axe's own reason.
    const found: string[] = [];
    const scan = async (where: string): Promise<void> => {
      await page.evaluate('Promise.all(document.getAnimations().map((a) => a.finished))');
      const { violations } = await new AxeBuilder({ page })
        .include('main')
        .withTags(WCAG_TAGS)
        .analyze();
      for (const v of violations) {
        for (const n of v.nodes)
          found.push(`${where}: ${v.id}: ${n.html} (${n.failureSummary ?? ''})`);
      }
    };
    for (const [i, id] of TOUR_SLIDES.entries()) {
      await page.goto(`/#/tour/${id}`);
      await expect(status).toContainText(`${String(i + 1)} of 13`);
      await scan(id);
    }
    // The two other layouts, each drawn from its own markup: presenting, with the navigator as a
    // strip above the slide, and a phone's width, where a wide table is stacked.
    await main.getByRole('button', { name: 'Present' }).click();
    await expect(page.getByRole('banner')).toHaveCount(0);
    await scan('presenting');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/#/tour/landscape');
    await expect(status).toContainText('10 of 13');
    await scan('landscape at 390px');
    expect(found).toEqual([]);
  });
}

// Ticket 0477: axe on the app bar, the whole banner with nothing excluded, in both themes, and
// (ticket 0493) on the Job filters row below it. A
// Summary chip is filled where its count is not zero and outlined at zero, so the bar is scanned
// under All repositories and under each repository the control offers, and the test fails unless
// every coloured chip was scanned at zero somewhere. Each scan follows a reload, so the counts on
// screen are that repository's own and never the previous one's while a fetch is out.
const ZERO_CHIPS = ['0 running', '0 stale', '0 need human', '0 failed'];
for (const scheme of ['light', 'dark'] as const) {
  test(`app bar ${scheme}: axe finds no WCAG A or AA violation, chips filled and outlined`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 800, height: 900 });
    await page.goto('/#/jobs');
    const chips = page.getByLabel('Summary').getByRole('button');
    await expect(chips.first()).toHaveText(/^\d+ /);
    const repos = await page.getByLabel('Repository').locator('option').allTextContents();
    expect(repos.length).toBeGreaterThan(1);
    const found: string[] = [];
    const seen = new Set<string>();
    for (const repo of repos) {
      await page.getByLabel('Repository').selectOption({ label: repo });
      await page.reload();
      await page.addStyleTag({ content: NO_MOTION });
      await expect(chips.first()).toHaveText(/^\d+ /);
      await expect(page.getByLabel('Repository').locator('option:checked')).toHaveText(repo);
      for (const label of await chips.allTextContents()) seen.add(label);
      await page.evaluate('Promise.all(document.getAnimations().map((a) => a.finished))');
      const { violations } = await new AxeBuilder({ page })
        .include('header')
        .include('[role="search"][aria-label="Job filters"]')
        .withTags(WCAG_TAGS)
        .analyze();
      for (const v of violations) {
        for (const n of v.nodes)
          found.push(`${repo}: ${v.id}: ${n.html} (${n.failureSummary ?? ''})`);
      }
    }
    expect(found).toEqual([]);
    expect(
      ZERO_CHIPS.filter((label) => !seen.has(label)),
      'chips never scanned outlined',
    ).toEqual([]);
  });
}

// Ticket 0477: a chip turns filled or outlined when its count crosses zero. Its text takes the new
// colour at once, so a background that fades leaves white text on a near-white chip for the
// length of the fade (axe read 1.13:1). Motion is left on here: this reads the property itself.
test('app bar: a Summary chip changes its background at once, with its text', async ({ page }) => {
  await page.goto('/#/jobs');
  const chips = page.getByLabel('Summary').getByRole('button');
  await expect(chips.first()).toHaveText(/^\d+ /);
  for (const chip of await chips.all())
    await expect(chip).not.toHaveCSS('transition-property', /background-color|all/);
});

// Ticket 0396: the progress bar slides to its new length, except for a reader who asked for
// reduced motion.
test('tour: the progress bar does not animate under reduced motion', async ({ page }) => {
  const bar = page.getByRole('progressbar', { name: 'Tour progress' }).locator('span');
  await page.goto('/#/tour');
  await expect(bar).not.toHaveCSS('transition-duration', '0s');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(bar).toHaveCSS('transition-duration', '0s');
  await expect(bar).toHaveCSS('transition-property', 'none');
});

// Ticket 0396: the keyboard's own path, never a scripted focus. Next, a navigator link and an
// arrow key each move one slide and leave a visible focus on the new slide's heading, in the
// page and while presenting.
test('tour: Tab and Enter work Next, the navigator and presentation mode, and focus lands on the new heading', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#/tour');
  const main = page.getByRole('main');
  const heading = main.getByRole('heading', { level: 2 });
  const nav = page.getByRole('navigation', { name: 'Tour slides' });
  const tabTo = async (target: Locator, key: 'Tab' | 'Shift+Tab' = 'Tab'): Promise<void> => {
    // By its text while stepping; the last line is the check that it is this very element.
    const text = await target.textContent();
    for (let i = 0; i < 80; i++) {
      if ((await page.evaluate('document.activeElement?.textContent ?? null')) === text) break;
      await page.keyboard.press(key);
    }
    await expect(target).toBeFocused();
  };
  const landed = async (id: string, headline: RegExp): Promise<void> => {
    await expect(page).toHaveURL(new RegExp(`#/tour/${id}$`));
    await expect(heading).toHaveText(headline);
    await expect(heading).toBeFocused();
    await expect(main.locator('h2:focus-visible'), id).toHaveCount(1);
  };
  await tabTo(main.getByRole('button', { name: 'Next' }));
  await page.keyboard.press('Enter');
  await landed('what-orch-is', /^orch is a local control plane/);
  // The navigator beside the slide: its links are before the heading in the Tab order.
  await tabTo(nav.getByRole('link', { name: /^5\. Agents make judgments/ }), 'Shift+Tab');
  await page.keyboard.press('Enter');
  await landed('more-than-a-prompt', /^Agents make judgments/);
  await page.keyboard.press('ArrowRight');
  await landed('what-it-records', /^You can trace a merged change/);
  // Presenting: the same three ways, with the navigator as the strip above the slide.
  await tabTo(main.getByRole('button', { name: 'Present' }), 'Shift+Tab');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('banner')).toHaveCount(0);
  await expect(main.getByRole('button', { name: 'Exit presentation' })).toBeFocused();
  await tabTo(main.getByRole('button', { name: 'Next' }), 'Shift+Tab');
  await page.keyboard.press('Enter');
  await landed('already-operating', /^Not a demo$/);
  await tabTo(
    nav.getByRole('link', { name: /^9\. orch enforces the delivery process/ }),
    'Shift+Tab',
  );
  await page.keyboard.press('Enter');
  await landed('guarantees-end', /^orch enforces the delivery process/);
  await page.keyboard.press('ArrowLeft');
  await landed('delivery-data', /^The delivery record changed which models/);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('banner')).toBeVisible();
});

// Ticket 0396: the Tour changes nothing. Every slide is opened and every link on it followed,
// the "example" links included: the example job's read is answered with a seeded job's detail,
// as on the author's installation, so they are shown. Links out of the dashboard are not
// followed; each opens a new tab.
test('tour: walking every slide and following every link issues only GET requests', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const requests: string[] = [];
  page.on('request', (r) => requests.push(`${r.method()} ${new URL(r.url()).pathname}`));
  const detail = await page.request.get(`/api/jobs/${state().ids.completed}`);
  expect(detail.ok()).toBe(true);
  const body = await detail.text();
  await page.route('**/api/jobs/job-16793858', (route) =>
    route.fulfill({ contentType: 'application/json', body }),
  );
  await page.goto('/#/tour');
  const main = page.getByRole('main');
  const followed: string[] = [];
  let external = 0;
  for (const [i, id] of TOUR_SLIDES.entries()) {
    await page.goto(`/#/tour/${id}`);
    await expect(main.getByRole('status').first()).toContainText(`${String(i + 1)} of 13`);
    // The slide's links once the read of the example job has answered: ten example links and the pull request's.
    if (id === 'what-it-records') await expect(main.locator('section a')).toHaveCount(11);
    // Four links to pages of the dashboard: Tickets, Jobs, Tickets, Home.
    if (id === 'using-orch') await expect(main.locator('section a')).toHaveCount(4);
    const hrefs = await page.evaluate<string[]>(
      "[...new Set([...document.querySelectorAll('main section a')].map((a) => a.getAttribute('href') ?? ''))]",
    );
    for (const href of hrefs) {
      const link = main.locator(`section a[href="${href}"]`).first();
      if (!href.startsWith('#')) {
        await expect(link, href).toHaveAttribute('target', '_blank');
        await expect(link, href).toHaveAttribute('rel', 'noopener');
        external += 1;
        continue;
      }
      const before = requests.length;
      await link.click();
      await expect(page, href).toHaveURL((url) => url.hash === href);
      // The destination rendered while the recorder was attached: the factory status is not
      // read on the Tour and is read by every other section as soon as it is shown.
      await expect.poll(() => requests.slice(before), href).toContain('GET /api/runner');
      followed.push(href);
      await page.goBack();
      await expect(page).toHaveURL(new RegExp(`#/tour/${id}$`));
      await expect(main.getByRole('status').first()).toContainText(`${String(i + 1)} of 13`);
    }
  }
  // The walk left the Tour and came back: the links were followed, not only counted.
  // At least 14 distinct same-origin links across the 12 slides.
  expect(followed.length).toBeGreaterThanOrEqual(14);
  // The links out: the pull request, docs/landscape.md under both Landscape slides, and the
  // repository.
  expect(external).toBe(4);
  expect(requests).toContain('GET /api/jobs/job-16793858');
  expect(requests.filter((r) => !r.startsWith('GET '))).toEqual([]);
});

// Ticket 0507: axe `target-size` (WCAG 2.2 2.5.8) on the fitted factory map. The ticket page's
// flow is answered from a fixture: the seeded ticket's own map, with the builder on its third pass
// (two older strips, so one sits scrolled in the band) and spec on its second.
for (const scheme of ['light', 'dark'] as const) {
  test(`factory map ${scheme}: fitted pass strips meet the 24px target size`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 1600, height: 900 });
    const real = await page.request.get('/api/tickets/2/flow');
    expect(real.ok()).toBe(true);
    const flow = (await real.json()) as {
      graph: { nodes: { id: string; state: string; passes: unknown[] }[]; current: string | null };
    };
    const pass = (round: number, result: string) => ({
      round,
      result,
      startedAt: '2026-01-01T00:00:00.000Z',
      endedAt: '2026-01-01T00:01:00.000Z',
    });
    const passes: Record<string, unknown[]> = {
      spec: [pass(1, 'spec.md'), pass(2, 'spec.md')],
      build: [pass(1, 'committed'), pass(2, 'committed'), pass(3, 'committed')],
    };
    flow.graph.nodes = flow.graph.nodes.map((n) =>
      n.id in passes ? { ...n, state: 'reached', passes: passes[n.id] ?? [] } : n,
    );
    await page.route('**/api/tickets/2/flow*', (route) => route.fulfill({ json: flow }));
    await page.goto('/#/tickets/2');
    await page.addStyleTag({ content: NO_MOTION });
    const map = page.getByRole('region', { name: 'Factory map' });
    const strips = map.getByRole('button', { name: /: bring this pass forward/ });
    await expect(strips).toHaveCount(3);
    // The fit has run: the viewport is scaled below 1.
    await expect(map.locator('.react-flow__viewport')).toHaveAttribute('style', /scale\(0\.\d+\)/);
    for (const strip of await strips.all()) {
      const b = await strip.boundingBox();
      expect(b?.width).toBeGreaterThanOrEqual(24);
      expect(b?.height).toBeGreaterThanOrEqual(24);
    }
    await page.evaluate('Promise.all(document.getAnimations().map((a) => a.finished))');
    const { violations } = await new AxeBuilder({ page })
      .include('[role="region"][aria-label="Factory map"]')
      .withTags(WCAG_TAGS)
      .analyze();
    const found = violations
      .filter((v) => v.id === 'target-size')
      .flatMap((v) => v.nodes.map((n) => `${n.html} (${n.failureSummary ?? ''})`));
    expect(found).toEqual([]);
  });
}
