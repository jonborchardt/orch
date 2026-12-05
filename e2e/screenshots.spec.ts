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

      // The Tour, one shot per section; the results charts once they have drawn or said why not.
      await open('#/tour', (p) => expect(p.getByRole('heading', { name: 'Tour' })).toBeVisible());
      for (let section = 1; section <= 10; section++) {
        await expect(page.getByRole('main').getByRole('status').first()).toContainText(
          `${String(section)} of 10`,
        );
        if (section === 8) {
          await expect(page.getByRole('heading', { level: 3 })).toHaveCount(5);
        }
        await shot(`tour-${String(section)}`);
        if (section < 10) await page.getByRole('button', { name: 'Next' }).click();
      }
    });
  }
}
