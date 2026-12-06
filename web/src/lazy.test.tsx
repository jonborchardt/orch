// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { ThemeProvider } from '@mui/material';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from './App.tsx';
import { theme } from './theme.ts';

// Its own file so the lazy chunks are not yet loaded: a page or glossary loaded once in a file
// renders at once from then on (ticket 0380).

beforeEach(() => {
  // Never answers: the pages stay at their own loading state, which is all this file reads.
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Promise(() => undefined)),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.location.hash = '';
});

function mount() {
  render(
    <ThemeProvider theme={theme} defaultMode="light">
      <App refreshMs={60_000} />
    </ThemeProvider>,
  );
}

describe('Lazy pages and help (ticket 0380)', () => {
  it('shows a labelled loading bar in main while a lazy page loads, then the page', async () => {
    window.location.hash = '#/runs';
    mount();
    const main = screen.getByRole('main');
    // The fallback, inside the page padding, with the app bar and Sections nav rendered.
    const bar = within(main).getByRole('progressbar', { name: 'Loading page' });
    expect(bar.parentElement).toHaveStyle({ padding: '16px' });
    expect(screen.getByRole('navigation', { name: 'Sections' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Runs' })).toHaveAttribute('aria-current', 'page');
    // Then the page.
    expect(await within(main).findByRole('heading', { name: 'Runs' })).toBeInTheDocument();
    expect(within(main).queryByRole('progressbar', { name: 'Loading page' })).toBeNull();
  });

  it('shows a reload alert, not a blank page, when a lazy chunk fails to load', async () => {
    // A tab open across a rebuild asks for an old chunk name and the import rejects.
    vi.doMock('./Usage.tsx', () => {
      throw new Error('Failed to fetch dynamically imported module');
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    window.location.hash = '#/usage';
    mount();
    const main = screen.getByRole('main');
    const alert = await within(main).findByRole('alert');
    expect(alert).toHaveTextContent('This page could not load. Reload the dashboard.');
    expect(within(alert).getByRole('button', { name: 'Reload' })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Sections' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Usage' })).toHaveAttribute('aria-current', 'page');
    vi.doUnmock('./Usage.tsx');
    vi.restoreAllMocks();
  });

  it('renders the ? at once and loads its glossary on the first open', async () => {
    mount();
    const button = screen.getByRole('button', { name: 'Help' });
    fireEvent.click(button);
    const help = await screen.findByRole('dialog', { name: 'Help' });
    expect(await within(help).findByRole('heading', { name: 'Stages' })).toBeInTheDocument();
    await waitFor(() => {
      expect(within(help).queryByRole('progressbar', { name: 'Loading help' })).toBeNull();
    });
  });
});
