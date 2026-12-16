// @vitest-environment jsdom
import {
  Chip,
  decomposeColor,
  getContrastRatio,
  type Palette,
  recomposeColor,
  type Theme,
  ThemeProvider,
} from '@mui/material';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { STATE } from './format.ts';
import { flowGrid, fonts, logo, statusColor, theme, weight } from './theme.ts';

// Values captured from the theme on main before it moved out of main.tsx (ticket 0166): the move
// states MUI's defaults explicitly and must not change what the dashboard renders.
/** `colour` at `opacity` over `background`, as the browser paints it. */
const over = (background: string, colour: string, opacity: number) => {
  const b = decomposeColor(background).values;
  const values = decomposeColor(colour).values.map((v, i) =>
    Math.round(v * opacity + (b[i] ?? 0) * (1 - opacity)),
  ) as [number, number, number];
  return recomposeColor({ type: 'rgb', values });
};

const PALETTE = {
  light: {
    primary: '#1976d2',
    error: '#d32f2f',
    warning: '#ed6c02',
    success: '#2e7d32',
    info: '#0277bd',
    text: 'rgba(0, 0, 0, 0.87)',
    background: '#fff',
  },
  dark: {
    primary: '#90caf9',
    error: '#f44336',
    warning: '#ffa726',
    success: '#66bb6a',
    info: '#29b6f6',
    text: '#fff',
    background: '#121212',
  },
} as const;

describe('dashboard theme', () => {
  it('resolves to the palette the dashboard has always rendered, light and dark', () => {
    // With cssVariables the resolved schemes exist at runtime; `Theme` does not type them.
    const schemes = (
      theme as Theme & { colorSchemes: Record<'light' | 'dark', { palette: Palette }> }
    ).colorSchemes;
    for (const mode of ['light', 'dark'] as const) {
      const p = schemes[mode].palette;
      const want = PALETTE[mode];
      expect({
        primary: p.primary.main,
        error: p.error.main,
        warning: p.warning.main,
        success: p.success.main,
        info: p.info.main,
        text: p.text.primary,
        background: p.background.default,
      }).toEqual(want);
    }
  });

  it('keeps the type scale, weights, spacing, and shape', () => {
    expect(theme.typography.fontSize).toBe(13);
    expect(theme.typography.fontFamily).toBe('system-ui, "Segoe UI", Roboto, sans-serif');
    expect(fonts.sans).toBe(theme.typography.fontFamily);
    expect(fonts.mono).toBe('monospace');
    expect(theme.typography.fontWeightRegular).toBe(400);
    expect(theme.typography.fontWeightMedium).toBe(500);
    expect(theme.typography.fontWeightBold).toBe(700);
    expect(weight).toEqual({ regular: 400, semibold: 600, bold: 700 });
    expect(theme.spacing(1)).toBe('var(--mui-spacing, 8px)');
    expect(theme.shape.borderRadius).toBe(4);
  });

  it('sets buttons, tabs, and toggles in sentence case', () => {
    expect(theme.typography.button.textTransform).toBe('none');
  });

  it('defines the three heading treatments once: same weight, MUI sizes', () => {
    for (const variant of ['h6', 'subtitle1', 'subtitle2'] as const) {
      expect(theme.typography[variant].fontWeight).toBe(weight.semibold);
    }
    // 13/14 of MUI's sizes, as before: only the weight is the dashboard's own.
    expect(theme.typography.h6.fontSize).toBe('1.1607142857142858rem');
    expect(theme.typography.subtitle1.fontSize).toBe('0.9285714285714286rem');
    expect(theme.typography.subtitle2.fontSize).toBe('0.8125rem');
  });

  it('sets chip, button, and field size and table density for every page', () => {
    expect(theme.components?.MuiChip?.defaultProps?.size).toBe('small');
    expect(theme.components?.MuiButton?.defaultProps?.size).toBe('small');
    expect(theme.components?.MuiTextField?.defaultProps?.size).toBe('small');
    expect(theme.components?.MuiTable?.defaultProps?.size).toBe('small');
    expect(theme.components?.MuiTableCell?.styleOverrides?.root).toEqual({ padding: '4px 8px' });
  });

  // Ticket 0477: the chip transition, see theme.ts.
  it('changes a chip background at once', () => {
    render(
      <ThemeProvider theme={theme}>
        <Chip data-testid="chip" label="0 stale" color="warning" variant="outlined" />
      </ThemeProvider>,
    );
    const style = getComputedStyle(screen.getByTestId('chip'));
    expect(style.transition).toContain('box-shadow');
    expect(style.transition).not.toContain('background-color');
  });

  it('sizes the logo at or above its minimums, in ratio, with its clear space (docs/brand.md)', () => {
    const { horizontal: h, stacked: s } = logo;
    expect(h.width).toBeGreaterThanOrEqual(104);
    expect(h.width / h.height).toBeCloseTo(260 / 100);
    expect(s.width).toBeGreaterThanOrEqual(64);
    expect(s.width / s.height).toBeCloseTo(150 / 165);
    // A quarter of the icon's diameter: the icon is 100 of the lockup's 260 or 150 units wide.
    expect(h.clear).toBeGreaterThanOrEqual(((h.width * 100) / 260) * 0.25);
    expect(s.clear).toBeGreaterThanOrEqual(((s.width * 100) / 150) * 0.25);
    // The app bar's padding and gaps (1.5 spacing units in App.tsx) are the header's clear space.
    expect(theme.spacing(1.5)).toBe('calc(1.5 * var(--mui-spacing, 8px))');
    expect(1.5 * 8).toBeGreaterThanOrEqual(h.clear);
  });

  it('maps the four job states to the colours they have always had', () => {
    expect(statusColor).toEqual({
      needsHuman: 'error',
      running: 'primary',
      failed: 'error',
      completed: 'success',
    });
    expect(STATE.running.color).toBe('primary');
    expect(STATE.blocked.color).toBe('error');
    expect(STATE.failed.color).toBe('error');
    expect(STATE.completed.color).toBe('success');
  });

  it('gives the factory map text 4.5:1 and its lines 3:1 on what they are drawn on, light and dark', () => {
    const schemes = (
      theme as Theme & { colorSchemes: Record<'light' | 'dark', { palette: Palette }> }
    ).colorSchemes;
    for (const mode of ['light', 'dark'] as const) {
      const p = schemes[mode].palette;
      const paper = p.background.paper;
      // The actor lines and the output line on a card; the reviewers' label on its frame.
      const pairs: [string, string, string][] = [
        ['claude', p.flow.claude, paper],
        ['orch', p.flow.orch, paper],
        ['github', p.flow.github, paper],
        ['you', p.flow.you, paper],
        ['output', p.primary.main, paper],
        ['frame label', p.flow.claude, p.flow.frame],
      ];
      for (const [name, fg, bg] of pairs) {
        expect([mode, name, getContrastRatio(fg, bg) >= 4.5]).toEqual([mode, name, true]);
      }
      // Every forward line, taken or not, is a graphic: at least 3:1 on the page.
      for (const name of ['untaken', 'taken', 'last'] as const) {
        expect([mode, name, getContrastRatio(p.flow[name], paper) >= 3]).toEqual([
          mode,
          name,
          true,
        ]);
      }
      // Each send-back loop too, also untaken: its colour at the untaken opacity over the page.
      const loops = ['changes', 'fix', 'repair', 'rework', 'escalate'] as const;
      for (const name of loops) {
        const faded = over(paper, p.flow[name], flowGrid.untakenOpacity);
        expect([mode, name, getContrastRatio(faded, paper) >= 3]).toEqual([mode, name, true]);
      }
      expect(new Set(loops.map((l) => p.flow[l])).size).toBe(loops.length);
      // The reviewers' lines run over their frame.
      for (const name of ['untaken', 'taken', 'last'] as const) {
        expect([mode, name, getContrastRatio(p.flow[name], p.flow.frame) >= 3]).toEqual([
          mode,
          name,
          true,
        ]);
      }
    }
  });
  it('draws a step not reached yet further back: its text 4.5:1, its lines 2:1, light and dark', () => {
    const schemes = (
      theme as Theme & { colorSchemes: Record<'light' | 'dark', { palette: Palette }> }
    ).colorSchemes;
    for (const mode of ['light', 'dark'] as const) {
      const p = schemes[mode].palette;
      const paper = p.background.paper;
      // One colour for every text on a faded card (title, actor, purpose, output, pass) and every
      // faded line label; reviewer cards and their labels sit on the frame.
      const text = p.flow.unreachedText;
      for (const [name, bg] of [
        ['paper', paper],
        ['frame', p.flow.frame],
      ] as const) {
        expect([mode, name, getContrastRatio(text, bg) >= 4.5]).toEqual([mode, name, true]);
        expect([mode, name, getContrastRatio(p.flow.unreachedLine, bg) >= 2]).toEqual([
          mode,
          name,
          true,
        ]);
      }
      expect(getContrastRatio(p.flow.unreachedLine, paper)).toBeLessThan(
        getContrastRatio(p.flow.untaken, paper),
      );
      expect(getContrastRatio(text, paper)).toBeLessThan(getContrastRatio(p.text.primary, paper));
    }
  });

  // Ticket 0524: outlined info chips draw text in info.main; filled ones draw contrastText on it.
  it('gives info text 4.5:1 on the page and on a filled info chip, light and dark', () => {
    const schemes = (
      theme as Theme & { colorSchemes: Record<'light' | 'dark', { palette: Palette }> }
    ).colorSchemes;
    for (const mode of ['light', 'dark'] as const) {
      const { info, background } = schemes[mode].palette;
      expect([mode, 'on paper', getContrastRatio(info.main, background.paper) >= 4.5]).toEqual([
        mode,
        'on paper',
        true,
      ]);
      expect([mode, 'on chip', getContrastRatio(info.contrastText, info.main) >= 4.5]).toEqual([
        mode,
        'on chip',
        true,
      ]);
    }
  });
});
