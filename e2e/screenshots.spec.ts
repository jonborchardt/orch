/**
 * Opt-in: full-page screenshots of every dashboard section over the seeded data, for reading a
 * look-and-feel change before and after. Skipped unless ORCH_SCREENSHOT_DIR names the directory to
 * write `<page>-<light|dark>-<800|1440>.png` into, so `npm run test:e2e` is unaffected.
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, type Page, test } from '@playwright/test';

import { type E2eState, STATE_ENV } from './global-setup.ts';

const dir = process.env['ORCH_SCREENSHOT_DIR'] ?? '';

const state = (): E2eState => {
  const file = process.env[STATE_ENV];
  if (!file) throw new Error('global-setup did not run: no ' + STATE_ENV + ' in the environment');
  return JSON.parse(readFileSync(file, 'utf8')) as E2eState;
};

test.skip(!dir, 'set ORCH_SCREENSHOT_DIR to capture screenshots');
test.use({ baseURL: state().url });

/** The Tour's slides in order: the six of ticket 0392, the three of ticket 0394, then four carried over. */
const TOUR_SLIDES = [
  'beyond-coding',
  'what-orch-is',
  'already-operating',
  'how-it-works',
  'more-than-a-prompt',
  'what-it-records',
  'landscape',
  'alternatives',
  'assurance-alternatives',
  'day-to-day',
  'results',
  'non-goals',
  'next',
];

for (const scheme of ['light', 'dark'] as const) {
  for (const width of [800, 1440]) {
    test(`screenshots: ${scheme} at ${String(width)}px`, async ({ page }) => {
      test.setTimeout(180_000);
      mkdirSync(dir, { recursive: true });
      await page.emulateMedia({ colorScheme: scheme });
      await page.setViewportSize({ width, height: 900 });
      const shot = async (name: string): Promise<void> => {
        await page.screenshot({
          path: join(dir, `${name}-${scheme}-${String(width)}.png`),
          fullPage: true,
          animations: 'disabled',
        });
      };
      const open = async (hash: string, ready: (p: Page) => Promise<void>): Promise<void> => {
        await page.goto(`/${hash}`);
        await ready(page);
      };

      await open('#/jobs', (p) =>
        expect(p.getByRole('table', { name: 'Factory jobs' })).toBeVisible(),
      );
      await shot('board');

      // One seeded job, every tab it can open (an unavailable tab is aria-disabled).
      await open(`#/jobs/${state().ids.completed}`, (p) =>
        expect(p.getByRole('tablist', { name: 'Job sections' })).toBeVisible(),
      );
      const tabs = page.getByRole('tablist', { name: 'Job sections' }).getByRole('tab');
      const count = await tabs.count();
      for (let i = 0; i < count; i++) {
        const tab = tabs.nth(i);
        if ((await tab.getAttribute('aria-disabled')) === 'true') continue;
        const id = (await tab.getAttribute('id')) ?? `tab-${String(i)}`;
        await tab.click();
        await expect(tab).toHaveAttribute('aria-selected', 'true');
        await shot(`job-${id.replace(/^tab-/, '').toLowerCase()}`);
      }

      await open('#/tickets', (p) =>
        expect(p.getByRole('link', { name: 'Seeded ticket two' })).toBeVisible(),
      );
      await shot('tickets');
      await page.getByRole('link', { name: 'Seeded ticket two' }).click();
      await expect(page.getByRole('heading', { name: 'Seeded ticket two' })).toBeVisible();
      await shot('ticket');

      for (const section of ['', 'repos', 'usage', 'agents', 'runs']) {
        await open(`#/${section}`, (p) => expect(p.getByRole('progressbar')).toHaveCount(0));
        await shot(section || 'home');
      }

      // The Tour, one shot per slide by its address (ticket 0390); the results charts once they
      // have drawn or said why not. At 1440 the navigator is beside every slide, at 800 the strip.
      await open('#/tour', (p) =>
        expect(p.getByRole('heading', { level: 1, name: 'Tour' })).toBeVisible(),
      );
      const main = page.getByRole('main');
      for (const [i, id] of TOUR_SLIDES.entries()) {
        await page.goto(`/#/tour/${id}`);
        await expect(main.getByRole('status').first()).toContainText(`${String(i + 1)} of 13`);
        if (id === 'results') await expect(main.getByRole('heading', { level: 4 })).toHaveCount(11);
        await shot(`tour-${id}`);
      }
      // The navigator as the always-visible strip at the narrow width.
      if (width < 900) {
        await page.goto('/#/tour/how-it-works');
        await expect(page.getByRole('navigation', { name: 'Tour slides' })).toBeVisible();
        await shot('tour-navigator-strip');
      }
      // Presentation mode on a slide with a drawing: the strip above the slide.
      await page.goto('/#/tour/how-it-works');
      await main.getByRole('button', { name: 'Present' }).click();
      await expect(page.getByRole('banner')).toHaveCount(0);
      await expect(page.getByRole('navigation', { name: 'Tour slides' })).toBeVisible();
      await shot('tour-presentation');
      await main.getByRole('button', { name: 'Exit presentation' }).click();
      // The results slide scrolled to the Reference installation's on-slide evidence excerpt.
      await page.goto('/#/tour/results');
      const excerpt = main.getByText('Source: docs/tour.md');
      await excerpt.scrollIntoViewIfNeeded();
      await expect(excerpt).toBeInViewport();
      await page.screenshot({
        path: join(dir, `tour-evidence-excerpt-${scheme}-${String(width)}.png`),
        animations: 'disabled',
      });
    });

    test(`screenshots: ${scheme} at ${String(width)}px, the Tour's results on an empty installation`, async ({
      page,
    }) => {
      mkdirSync(dir, { recursive: true });
      await page.emulateMedia({ colorScheme: scheme });
      await page.setViewportSize({ width, height: 900 });
      // Every live read answers empty, as on a fresh installation.
      await page.route('**/api/metrics**', (route) => route.fulfill({ json: {} }));
      await page.route('**/api/runs**', (route) => route.fulfill({ json: { tickets: [] } }));
      await page.route('**/api/agents**', (route) => route.fulfill({ json: { byModel: {} } }));
      await page.goto('/#/tour/results');
      const live = page.getByRole('region', { name: 'This installation' });
      await expect(live.getByText(/^Not enough data yet/)).toHaveCount(5);
      await expect(page.getByRole('region', { name: 'Reference installation' })).toBeVisible();
      await page.screenshot({
        path: join(dir, `tour-results-empty-${scheme}-${String(width)}.png`),
        fullPage: true,
        animations: 'disabled',
      });
      // Already operating (ticket 0392) on the same empty installation: three unavailable values.
      await page.goto('/#/tour/already-operating');
      await expect(live.getByText('Not recorded')).toHaveCount(3);
      await page.screenshot({
        path: join(dir, `tour-already-operating-empty-${scheme}-${String(width)}.png`),
        fullPage: true,
        animations: 'disabled',
      });
    });
  }
}

// The Landscape group (ticket 0394): its three slides at 1440x900 and 1280x720 in the light
// theme, the two comparison slides at 390px, and the matrix in the dark theme.
test('screenshots: the Landscape group of the Tour', async ({ page }) => {
  test.setTimeout(120_000);
  mkdirSync(dir, { recursive: true });
  const main = page.getByRole('main');
  const sizes: [scheme: 'light' | 'dark', width: number, height: number, ids: string[]][] = [
    ['light', 1440, 900, ['landscape', 'alternatives', 'assurance-alternatives']],
    ['light', 1280, 720, ['landscape', 'alternatives', 'assurance-alternatives']],
    ['light', 390, 844, ['alternatives', 'assurance-alternatives']],
    ['dark', 1440, 900, ['alternatives']],
  ];
  for (const [scheme, width, height, ids] of sizes) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width, height });
    for (const id of ids) {
      await page.goto(`/#/tour/${id}`);
      await expect(main.getByRole('status').first()).toContainText(
        `${String(TOUR_SLIDES.indexOf(id) + 1)} of 13`,
      );
      await page.screenshot({
        path: join(dir, `tour-${id}-${scheme}-${String(width)}x${String(height)}.png`),
        fullPage: true,
        animations: 'disabled',
      });
    }
  }
});

// The six opening slides (ticket 0392) as a projector shows them: 1920x1080, light theme. The
// loop above captures the same slides at 1440x900.
test('screenshots: light at 1920x1080, the opening slides of the Tour', async ({ page }) => {
  mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 1920, height: 1080 });
  const main = page.getByRole('main');
  for (const [i, id] of TOUR_SLIDES.slice(0, 6).entries()) {
    await page.goto(`/#/tour/${id}`);
    await expect(main.getByRole('status').first()).toContainText(`${String(i + 1)} of 13`);
    if (id === 'already-operating') {
      await expect(
        main.getByRole('region', { name: 'This installation' }).locator('[data-metric]'),
      ).toHaveCount(3);
    }
    await page.screenshot({
      path: join(dir, `tour-${id}-light-1920.png`),
      fullPage: true,
      animations: 'disabled',
    });
  }
});
