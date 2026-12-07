// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { Box, ThemeProvider } from '@mui/material';
import { cleanup, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import { theme } from '../theme.ts';
import { Diagram, minDrawnWidth } from './diagram.tsx';
import { EvidenceExcerpt } from './EvidenceExcerpt.tsx';
import { MetricTile, MIN_SAMPLE } from './MetricTile.tsx';
import { RateChart, MIN_REVIEWS, rateText } from './RateChart.tsx';
import { REFERENCE } from './reference.ts';
import { TREATMENTS, Treatment, type TreatmentKind } from './semantics.tsx';
import { Slide } from './Slide.tsx';
import { SourceNote } from './SourceNote.tsx';

afterEach(() => {
  cleanup();
});

const show = (node: ReactNode) =>
  render(
    <ThemeProvider theme={theme} defaultMode="light">
      {node}
    </ThemeProvider>,
  );

/** The one element `selector` names; fails the test when there is none. */
function one(selector: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(selector);
  if (el === null) throw new Error(`nothing matches ${selector}`);
  return el;
}

describe('Diagram (ticket 0403)', () => {
  it('is never drawn so narrow that its smallest type is under 12px, and its frame scrolls', () => {
    expect(minDrawnWidth(800, 'body2')).toBeLessThan(800);

    show(
      <Diagram name="The system" desc="Every label." height={400}>
        <text>A label</text>
      </Diagram>,
    );
    const frame = screen.getByRole('group', { name: 'The system' });
    expect(frame).toHaveAttribute('tabindex', '0');
    expect(frame).toHaveStyle({ overflowX: 'auto' });
    // The rendered minimum is measured in a browser: e2e/dashboard.spec.ts, ticket 0403.
    const drawing = within(frame).getByRole('img', { name: 'The system' });
    expect(drawing.parentElement).toBe(frame);
  });
});

describe('Slide (ticket 0390 AC9)', () => {
  it('renders the headline, the takeaway, the visual, and the detail when given', () => {
    show(<Slide headline="A headline" takeaway="One line" visual={<p>Visual</p>} detail="More" />);
    expect(screen.getByRole('heading', { level: 2, name: 'A headline' })).toHaveAttribute(
      'tabindex',
      '-1',
    );
    expect(screen.getByRole('region', { name: 'A headline' })).toHaveTextContent(
      'A headlineOne lineVisualMore',
    );
    cleanup();
    show(<Slide headline="Bare" visual={<p>Only this</p>} />);
    expect(screen.getByRole('region', { name: 'Bare' })).toHaveTextContent(/^BareOnly this$/);
    expect(document.querySelector('[data-region="detail"]')).toBeNull();
  });
});

describe('MetricTile (ticket 0390 AC9, AC13)', () => {
  const tile = (props: Partial<Parameters<typeof MetricTile>[0]> = {}) =>
    show(
      <MetricTile
        label="Merged unattended"
        value={235}
        denominator={279}
        population="Finished controller-run jobs"
        period="Whole record"
        definition="Jobs the controller merged with no person."
        {...props}
      />,
    );

  it('shows the value, denominator, population, period, and a visible definition line with no button', () => {
    tile();
    const box = one('[data-metric="Merged unattended"]');
    expect(within(box).getByRole('heading', { level: 4 })).toHaveTextContent('Merged unattended');
    expect(box).toHaveTextContent('235 of 279 (84%)');
    expect(box).toHaveTextContent('Population: Finished controller-run jobs');
    expect(box).toHaveTextContent('Window: Whole record');
    expect(
      screen.getByText('Definition: Jobs the controller merged with no person.'),
    ).toBeVisible();
    expect(within(box).queryByRole('button')).toBeNull();
    expect(box.querySelector('[aria-expanded]')).toBeNull();
  });

  it.each([
    [
      'under the minimum sample',
      { value: 3, denominator: 4 },
      'Not enough data yet (4 of 5 needed)',
    ],
    [
      'a count under the minimum',
      { value: 4, denominator: undefined },
      'Not enough data yet (4 of 5 needed)',
    ],
    ['a missing value', { value: undefined }, 'Not recorded'],
    ['a null value', { value: null }, 'Not recorded'],
    ['a missing denominator', { denominator: null }, 'Not recorded'],
  ])('shows the unavailable treatment and no number for %s', (_, props, text) => {
    tile(props);
    const box = one('[data-metric="Merged unattended"]');
    expect(box.querySelector('[data-treatment="unavailable"]')).toHaveTextContent(text);
    // No figure: the only digits are the minimum and the sample it names.
    const figure = box.textContent.replace(text, '');
    expect(figure).not.toMatch(/\d/);
  });

  it('rounds the share down, so one short of all never reads 100%', () => {
    tile({ value: 298, denominator: 299 });
    expect(one('[data-metric="Merged unattended"]')).toHaveTextContent('298 of 299 (99%)');
  });

  it('shows a count with no denominator at the minimum', () => {
    tile({ value: MIN_SAMPLE, denominator: undefined });
    const box = one('[data-metric="Merged unattended"]');
    expect(box.querySelector('[data-treatment]')).toBeNull();
    expect(box).toHaveTextContent(/^Merged unattended5Population/);
  });

  it('compact: the figure first, then a short label and its period, with no heading or other line (ticket 0392)', () => {
    show(<MetricTile compact label="merged unattended" value={235} denominator={279} />);
    const box = one('[data-metric="merged unattended"]');
    expect(box).toHaveTextContent(/^235 of 279 \(84%\)merged unattended$/);
    expect(within(box).queryByRole('heading')).toBeNull();
    cleanup();
    show(<MetricTile compact label="tree matches" value={75} denominator={75} period="since X" />);
    expect(one('[data-metric="tree matches"]')).toHaveTextContent(
      /^75 of 75 \(100%\)tree matchessince X$/,
    );
  });

  it.each([
    ['a missing value', { value: undefined }, 'Not recorded'],
    ['a missing denominator', { value: 3, denominator: null }, 'Not recorded'],
    [
      'under the minimum sample',
      { value: 0, denominator: 0 },
      'Not enough data yet (0 of 5 needed)',
    ],
  ])('compact: shows the unavailable treatment and no number for %s', (_, props, text) => {
    show(<MetricTile compact label="live" {...props} />);
    const box = one('[data-metric="live"]');
    expect(box.querySelector('[data-treatment="unavailable"]')).toHaveTextContent(text);
    expect(box.textContent.replace(text, '')).not.toMatch(/\d/);
  });

  it('shows a given figure in place of the count, which is then only its sample (ticket 0392)', () => {
    show(<MetricTile compact label="time" value={7} figure="Median 1h 30m" />);
    expect(one('[data-metric="time"]')).toHaveTextContent(/^Median 1h 30mtime$/);
    cleanup();
    show(<MetricTile compact label="time" value={4} figure="Median 1h 30m" />);
    expect(one('[data-metric="time"]')).toHaveTextContent(
      /^Not enough data yet \(4 of 5 needed\)time$/,
    );
  });
});

describe('EvidenceExcerpt (ticket 0390 AC10)', () => {
  it('shows its excerpt through Markdown on the slide, its source, and its dashboard link, with no button', () => {
    show(
      <EvidenceExcerpt
        excerpt={'- one item\n\n```\na command\n```'}
        source="docs/tour.md"
        target="#/runs"
      />,
    );
    // Markdown: a list item and a code block, never the raw syntax, visible without a control.
    expect(screen.getByText('one item')).toBeVisible();
    expect(one('pre')).toHaveTextContent('a command');
    // A long command wraps rather than scrolling sideways.
    expect(getComputedStyle(one('pre')).whiteSpace).toBe('pre-wrap');
    expect(document.body).not.toHaveTextContent('```');
    expect(screen.getByText('Source: docs/tour.md')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Open in dashboard' })).toHaveAttribute(
      'href',
      '#/runs',
    );
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('links a job target through jobHref, and shows no link without a target', () => {
    show(
      <EvidenceExcerpt
        excerpt="text"
        source="s"
        target={{ job: 'job-0000000a', tab: 'Reviews' }}
      />,
    );
    expect(screen.getByRole('link', { name: 'Open in dashboard' })).toHaveAttribute(
      'href',
      '#/jobs/job-0000000a/reviews',
    );
    cleanup();
    show(<EvidenceExcerpt excerpt="text" source="s" />);
    expect(screen.getByText('text')).toBeVisible();
    expect(screen.queryByRole('link')).toBeNull();
  });
});

describe('SourceNote (ticket 0390 AC9)', () => {
  it('renders its text as a source', () => {
    show(<SourceNote>orch metrics --json</SourceNote>);
    expect(screen.getByText('Source: orch metrics --json')).toBeInTheDocument();
  });
});

describe('semantic treatments (ticket 0390 AC10)', () => {
  it('renders all eight, each with its own text label, an icon, and a palette role', () => {
    const kinds = Object.keys(TREATMENTS) as TreatmentKind[];
    expect(kinds).toHaveLength(8);
    show(
      <>
        {kinds.map((k) => (
          <Treatment key={k} kind={k} />
        ))}
      </>,
    );
    const labels = kinds.map((k) => {
      const el = one(`[data-treatment="${k}"]`);
      expect(el.querySelector('svg[aria-hidden="true"] path')).not.toBeNull();
      const color = TREATMENTS[k].color;
      expect(el.className).toContain(
        color === 'default'
          ? 'MuiChip-colorDefault'
          : `MuiChip-color${color[0]?.toUpperCase() ?? ''}${color.slice(1)}`,
      );
      return el.textContent;
    });
    expect(labels).toEqual([
      'Agent judgment',
      'Code-enforced gate',
      'Executed evidence',
      'Passing outcome',
      'Blocking finding',
      'Human decision',
      'Inferred relationship',
      'Unavailable or incomplete evidence',
    ]);
    expect(new Set(kinds.map((k) => TREATMENTS[k].icon)).size).toBe(8);
  });

  it('draws every label in the text colour, and the role colour only on the icon (4.5:1 for text)', () => {
    show(
      <>
        <Box data-probe="text" sx={{ color: 'text.primary' }} />
        <Box data-probe="warning" sx={{ color: 'warning.main' }} />
        <Treatment kind="humanDecision" />
        <Treatment kind="unavailable" />
      </>,
    );
    const color = (selector: string) => getComputedStyle(one(selector)).color;
    const text = color('[data-probe="text"]');
    expect(color('[data-treatment="humanDecision"] .MuiChip-label')).toBe(text);
    expect(color('[data-treatment="humanDecision"] > svg')).toBe(color('[data-probe="warning"]'));
    expect(color('[data-probe="warning"]')).not.toBe(text);
    expect(color('[data-treatment="unavailable"] .MuiChip-label')).toBe(text);
  });
});

describe('reference snapshot (ticket 0390 AC12)', () => {
  it('dates every figure once and gives each its population, window, definition, and command', () => {
    expect(REFERENCE.takenAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC$/);
    expect(REFERENCE.figures).toHaveLength(5);
    for (const f of REFERENCE.figures) {
      expect(Number.isInteger(f.value)).toBe(true);
      for (const part of [f.label, f.short, f.population, f.window, f.definition, f.command]) {
        expect(part.trim()).not.toBe('');
      }
      expect(f.command).toMatch(/^(?:orch metrics|gh pr list|orch job list) /);
    }
  });
});

describe('RateChart (ticket 0395 AC4)', () => {
  it('draws a bar per group of at least 20, and none for a smaller group, with x of n (p%)', () => {
    show(
      <RateChart
        name="Objections"
        context="Window a to b"
        noun="reviews"
        rows={[
          { label: 'Big', n: 5, of: 20 },
          { label: 'Small', n: 3, of: 19 },
        ]}
      />,
    );
    const chart = screen.getByRole('img', { name: 'Objections' });
    expect(chart).toHaveAccessibleDescription(
      'Window a to b. Big: 5 of 20 (25.0%); Small: 19 reviews, under 20: no bar.',
    );
    expect(
      [...chart.querySelectorAll('[data-bar]')].map((b) => b.getAttribute('data-bar')),
    ).toEqual(['Big']);
    expect(chart.querySelector('[data-bar]')).toHaveAttribute('width', String(0.25 * 440));
    // The small group shows its count, never a rate.
    expect(chart.textContent).toContain('19 reviews, under 20: no bar');
    expect(chart.textContent).not.toContain('3 of 19');
    expect(MIN_REVIEWS).toBe(20);
    expect(rateText(3, 151)).toBe('3 of 151 (2.0%)');
    // Below `md` it keeps a readable width in a named frame that scrolls, as a diagram does
    // (ticket 0403); the rendered size is measured in e2e/dashboard.spec.ts.
    const frame = screen.getByRole('group', { name: 'Objections' });
    expect(frame).toHaveAttribute('tabindex', '0');
    expect(frame).toHaveStyle({ overflowX: 'auto' });
    expect(chart.parentElement).toBe(frame);
  });
});
