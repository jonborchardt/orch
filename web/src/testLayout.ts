// Test helper for React Flow in jsdom; imported by `*.test.tsx` only.
import { vi } from 'vitest';

/** React Flow measures its container and nodes; jsdom has no layout, so observe nothing. */
export function stubResizeObserver() {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
}
