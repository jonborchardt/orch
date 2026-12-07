/**
 * A rate per group as horizontal bars (ticket 0395): each bar is `n` of `of` on a track that is
 * 100%, with its count and percent written beside it. A group under `MIN_REVIEWS` draws no bar,
 * only its count, as the Agents page compares no group under that size. The drawing is 800 units
 * wide, as the Tour's diagrams are, and named and described in full.
 */
import { Box } from '@mui/material';
import { useId } from 'react';

import { DrawingFrame, minDrawnWidth } from './diagram.tsx';

/** The minimum per group before two are compared: `MIN_SAMPLE` of `src/core/model-notes.ts`. */
export const MIN_REVIEWS = 20;

/** `x of n (p%)`, the percent to one decimal. */
export const rateText = (n: number, of: number) =>
  `${n.toLocaleString()} of ${of.toLocaleString()} (${((n / of) * 100).toFixed(1)}%)`;

/** The drawing's width in its own units, as the Tour's diagrams. */
const WIDTH = 800;
const ROW = 44;
const TRACK = { x: 110, w: 440, h: 24 };

export function RateChart({
  name,
  context,
  noun,
  rows,
}: {
  name: string;
  /** What every bar shares (the window, the roles), first in the description. */
  context: string;
  /** What `of` counts, plural: "reviews". */
  noun: string;
  rows: { label: string; n: number; of: number }[];
}) {
  const id = useId();
  const said = (r: (typeof rows)[number]) =>
    r.of < MIN_REVIEWS
      ? `${r.label}: ${r.of.toLocaleString()} ${noun}, under ${String(MIN_REVIEWS)}: no bar`
      : `${r.label}: ${rateText(r.n, r.of)}`;
  return (
    // Below `md` it keeps a diagram's minimum width (ticket 0403), at which its body1 type, larger
    // than the body2 the minimum is sized for, stays readable.
    <DrawingFrame name={name} minWidth={minDrawnWidth(WIDTH, 'body2')}>
      <Box
        component="svg"
        role="img"
        data-chart
        viewBox={`0 0 ${String(WIDTH)} ${String(rows.length * ROW + 4)}`}
        aria-labelledby={`${id}-name`}
        aria-describedby={`${id}-desc`}
        sx={{
          display: 'block',
          width: '100%',
          my: 2,
          color: 'text.primary',
          fill: 'currentColor',
          typography: 'body1',
        }}
      >
        <title id={`${id}-name`}>{name}</title>
        <desc id={`${id}-desc`}>{`${context}. ${rows.map(said).join('; ')}.`}</desc>
        {rows.map((r, i) => {
          const y = 2 + i * ROW;
          const mid = y + ROW / 2;
          const under = r.of < MIN_REVIEWS;
          return (
            <g key={r.label} dominantBaseline="central">
              <text x={2} y={mid}>
                {r.label}
              </text>
              {under ? (
                <text x={TRACK.x} y={mid}>
                  {`${r.of.toLocaleString()} ${noun}, under ${String(MIN_REVIEWS)}: no bar`}
                </text>
              ) : (
                <>
                  <rect
                    x={TRACK.x}
                    y={mid - TRACK.h / 2}
                    width={TRACK.w}
                    height={TRACK.h}
                    fill="none"
                    stroke="currentColor"
                  />
                  <Box component="g" sx={{ color: 'primary.main' }}>
                    <rect
                      data-bar={r.label}
                      x={TRACK.x}
                      y={mid - TRACK.h / 2}
                      width={(r.n / r.of) * TRACK.w}
                      height={TRACK.h}
                    />
                  </Box>
                  <text x={TRACK.x + TRACK.w + 12} y={mid}>
                    {rateText(r.n, r.of)}
                  </text>
                </>
              )}
            </g>
          );
        })}
      </Box>
    </DrawingFrame>
  );
}
