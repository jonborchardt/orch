// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { Box, ThemeProvider } from '@mui/material';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import { theme } from '../theme.ts';
import { EvidenceDisclosure } from './EvidenceDisclosure.tsx';
import { MetricTile, MIN_SAMPLE } from './MetricTile.tsx';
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

/** A native button takes the focus and is pressed by Enter and Space in every browser. */
function keyboardOperable(el: HTMLElement) {
  expect(el.tagName).toBe('BUTTON');
  expect(el).not.toHaveAttribute('tabindex', '-1');
  el.focus();
  expect(document.activeElement).toBe(el);
}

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

  it('shows the value, denominator, population and period, and a definition that opens by keyboard', async () => {
    tile();
    const box = one('[data-metric="Merged unattended"]');
    expect(within(box).getByRole('heading', { level: 4 })).toHaveTextContent('Merged unattended');
    expect(box).toHaveTextContent('235 of 279 (84%)');
    expect(box).toHaveTextContent('Population: Finished controller-run jobs');
    expect(box).toHaveTextContent('Window: Whole record');
    const summary = screen.getByRole('button', { name: 'Definition of Merged unattended' });
    expect(summary).toHaveAttribute('aria-expanded', 'false');
    keyboardOperable(summary);
    fireEvent.click(summary);
    await waitFor(() => {
      expect(summary).toHaveAttribute('aria-expanded', 'true');
    });
    expect(screen.getByText('Jobs the controller merged with no person.')).toBeVisible();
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

  it('shows a count with no denominator at the minimum', () => {
    tile({ value: MIN_SAMPLE, denominator: undefined });
    const box = one('[data-metric="Merged unattended"]');
    expect(box.querySelector('[data-treatment]')).toBeNull();
    expect(box).toHaveTextContent(/^Merged unattended5Population/);
  });
});

describe('EvidenceDisclosure (ticket 0390 AC9)', () => {
  it('opens with its button, shows the excerpt through Markdown, its source and dashboard link, and closes with Escape', async () => {
    show(
      <EvidenceDisclosure
        label="Show the evidence"
        title="The evidence"
        excerpt={'- one item\n\n```\na command\n```'}
        source="docs/tour.md"
        target="#/runs"
      />,
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    const open = screen.getByRole('button', { name: 'Show the evidence' });
    expect(open).toHaveAttribute('aria-haspopup', 'dialog');
    keyboardOperable(open);
    fireEvent.click(open);
    const dialog = await screen.findByRole('dialog', { name: 'The evidence' });
    // Markdown: a list item and a code block, never the raw syntax.
    expect(within(dialog).getByText('one item')).toBeInTheDocument();
    expect(dialog.querySelector('pre')).toHaveTextContent('a command');
    // A long command wraps rather than scrolling sideways, so a keyboard reader sees all of it.
    expect(getComputedStyle(one('[role="dialog"] pre')).whiteSpace).toBe('pre-wrap');
    expect(dialog).not.toHaveTextContent('```');
    expect(dialog).toHaveTextContent('Source: docs/tour.md');
    expect(within(dialog).getByRole('link', { name: 'Open in dashboard' })).toHaveAttribute(
      'href',
      '#/runs',
    );
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    // Close is a button in the dialog as well.
    fireEvent.click(open);
    const again = await screen.findByRole('dialog', { name: 'The evidence' });
    keyboardOperable(within(again).getByRole('button', { name: 'Close' }));
    fireEvent.click(within(again).getByRole('button', { name: 'Close' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('links a job target through jobHref, and shows no link without a target', async () => {
    show(
      <EvidenceDisclosure
        label="Job"
        title="A job"
        excerpt="text"
        source="s"
        target={{ job: 'job-0000000a', tab: 'Reviews' }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Job' }));
    const dialog = await screen.findByRole('dialog', { name: 'A job' });
    expect(within(dialog).getByRole('link', { name: 'Open in dashboard' })).toHaveAttribute(
      'href',
      '#/jobs/job-0000000a/reviews',
    );
    cleanup();
    show(<EvidenceDisclosure label="None" title="No link" excerpt="text" source="s" />);
    fireEvent.click(screen.getByRole('button', { name: 'None' }));
    const plain = await screen.findByRole('dialog', { name: 'No link' });
    expect(within(plain).queryByRole('link')).toBeNull();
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
    expect(REFERENCE.figures.length).toBeGreaterThanOrEqual(3);
    for (const f of REFERENCE.figures) {
      expect(Number.isInteger(f.value)).toBe(true);
      for (const part of [f.label, f.population, f.window, f.definition, f.command]) {
        expect(part.trim()).not.toBe('');
      }
      expect(f.command).toMatch(/^(?:orch metrics|gh pr list) /);
    }
  });
});
