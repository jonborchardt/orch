import type { UsageRange } from '../../src/server/types.ts';

// The Runs Period and Usage range choices, outside the lazy Runs and Usage chunks so App's URL
// parsers validate against the same lists without loading those pages (ticket 0516).

/** Runs Period values (days); `''` is all history. */
export const PERIODS = [
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
];

/** Usage ranges in hours; the first is the default. */
export const RANGES: { hours: UsageRange; label: string }[] = [
  { hours: 24, label: '24 hours' },
  { hours: 168, label: '7 days' },
  { hours: 720, label: '30 days' },
];
