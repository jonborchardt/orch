// Test helpers for the status regions of `Notice.tsx`; imported by `*.test.tsx` only.
import { screen } from '@testing-library/react';
import { expect } from 'vitest';

/** Status regions stay mounted, empty, between notices: the ones that are empty now. */
export const emptyRegions = () =>
  screen.queryAllByRole('status').filter((r) => r.textContent === '');

/** `text` is said once, in a region of `before` (the same node), with no live region inside it. */
export function expectSaidIn(before: HTMLElement[], text: string | RegExp) {
  const region = screen.getByText(text).closest<HTMLElement>('[role="status"]');
  expect(before).toContain(region);
  expect(region?.querySelector('[role="alert"], [role="status"]')).toBeNull();
}
