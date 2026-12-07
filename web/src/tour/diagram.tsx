/**
 * The drawing helpers of the carried-over Tour slides (ticket 0348, moved here by ticket 0390):
 * a described SVG diagram, its boxes, lines and arrows, and the icon list and lead paragraph the
 * slides' prose uses. Shared by the group modules; every value comes from the theme.
 */
import { Box, Typography } from '@mui/material';
import { type ReactNode, useId } from 'react';

import type { StepId } from '../../../src/server/types.ts';
import { DrawnIcon, Icon, type IconName } from '../tourIcons.tsx';

/** A diagram: an image named by its `<title>` and described, in full, by its `<desc>`. */
export function Diagram({
  name,
  desc,
  height,
  children,
}: {
  name: string;
  desc: string;
  height: number;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <Box
      component="svg"
      role="img"
      viewBox={`0 0 800 ${String(height)}`}
      aria-labelledby={`${id}-name`}
      aria-describedby={`${id}-desc`}
      // Text and strokes take the scheme's text colour. The type scales with the drawing: every
      // diagram is 800 units wide, so a label is the prose size on a projector and
      // body size in a narrow window.
      sx={{
        display: 'block',
        width: '100%',
        maxHeight: '45vh',
        my: 2,
        color: 'text.primary',
        fill: 'currentColor',
        typography: 'body1',
      }}
    >
      <title id={`${id}-name`}>{name}</title>
      <desc id={`${id}-desc`}>{desc}</desc>
      {children}
    </Box>
  );
}

export interface BoxSpec {
  x: number;
  y: number;
  w: number;
  h: number;
  icon: IconName;
  title?: string;
  lines?: string[];
  dashed?: boolean;
  /** Caption lines a size down, for a box too narrow for the diagram's own type. */
  small?: boolean;
}

/**
 * A box with its icon, a title, and caption lines under it; dashed marks a person's decision.
 * In a box of one row the icon sits left of the text, which centres in the rest; in a taller one
 * it takes the left end of the first row and the text keeps the whole width.
 */
export function Card({
  x,
  y,
  w,
  h,
  icon,
  title,
  lines = [],
  dashed = false,
  small = false,
}: BoxSpec) {
  const rows = (title === undefined ? 0 : 1) + lines.length;
  const rowY = (row: number) => y + (h * (row + 1)) / (rows + 1);
  const size = Math.min(18, h - 12);
  const mid = x + (w + (rows === 1 ? size + 8 : 0)) / 2;
  return (
    <Box
      component="g"
      textAnchor="middle"
      dominantBaseline="central"
      sx={small ? { typography: 'body2' } : undefined}
    >
      <rect
        x={x}
        y={y}
        width={w}
        height={h}
        fill="none"
        stroke="currentColor"
        strokeDasharray={dashed ? '6 4' : undefined}
      />
      <DrawnIcon name={icon} x={x + 6} y={rowY(0) - size / 2} size={size} />
      {title !== undefined && (
        <Box component="text" x={mid} y={rowY(0)} sx={{ typography: 'subtitle1' }}>
          {title}
        </Box>
      )}
      {lines.map((line, i) => (
        <text key={line} x={mid} y={rowY(i + (title === undefined ? 0 : 1))}>
          {line}
        </text>
      ))}
    </Box>
  );
}

export function Line({ from, to }: { from: [number, number]; to: [number, number] }) {
  return <line x1={from[0]} y1={from[1]} x2={to[0]} y2={to[1]} stroke="currentColor" />;
}

/** An arrowhead pointing right, its tip at `x`, `y`. */
export function Arrow({ x, y }: { x: number; y: number }) {
  return <path d={`M ${String(x)} ${String(y)} l -6 -4 v 8 z`} />;
}

/** Every label a box draws, as its diagram's description reads it. */
export const said = (box: BoxSpec) =>
  [...(box.title === undefined ? [] : [box.title]), ...(box.lines ?? [])].join(' ');

/** Boxes of one size in a row, `pitch` apart. */
export const across = (
  at: { x: number; y: number; w: number; h: number; pitch: number },
  boxes: Omit<BoxSpec, 'x' | 'y' | 'w' | 'h'>[],
): BoxSpec[] => boxes.map((b, i) => ({ ...b, x: at.x + i * at.pitch, y: at.y, w: at.w, h: at.h }));

export function Cards({ boxes }: { boxes: BoxSpec[] }) {
  return (
    <>
      {boxes.map((b) => (
        <Card key={said(b)} {...b} />
      ))}
    </>
  );
}

/** A row of boxes, each joined to the next by an arrow. */
export function Chain({ boxes }: { boxes: BoxSpec[] }) {
  return (
    <>
      {boxes.slice(1).map((b, i) => {
        const from = boxes[i];
        const y = b.y + b.h / 2;
        // A dashed edge breaks under an arrow tip, so stop short of it.
        const x = b.dashed ? b.x - 4 : b.x;
        return (
          from && (
            <g key={said(b)}>
              <Line from={[from.x + from.w, y]} to={[x, y]} />
              <Arrow x={x} y={y} />
            </g>
          )
        );
      })}
      <Cards boxes={boxes} />
    </>
  );
}

/** One icon per stage, the same wherever the stage is drawn. */
export const STAGE_ICON: Record<Exclude<StepId, 'done'>, IconName> = {
  spec: 'doc',
  build: 'code',
  simplify: 'scissors',
  review: 'magnifier',
  approve: 'checkCircle',
  pr: 'pullRequest',
  ci: 'play',
};
export const MERGED = { label: 'Merged', icon: 'merge' } as const;
/** Two rows of four, so a label keeps its size: the flow turns back under the first row. */
export const STEP = { perRow: 4, pitch: 200, w: 176, h: 66, x: 12, y: 5, rowPitch: 80 };

/** A box of a title and two lines, tall enough that no two of its rows touch. */
export const TALL = 78;

export function Points({ children }: { children: ReactNode }) {
  return (
    <Box
      component="ul"
      sx={{
        typography: 'h5',
        listStyle: 'none',
        m: 0,
        pl: 0,
        '& li': { display: 'flex', gap: 1.5, mb: 1.5 },
        // The icon sits on the item's first line.
        '& li > svg': { mt: 0.5 },
      }}
    >
      {children}
    </Box>
  );
}

/** A list item: its icon in place of the bullet. */
export function Point({ icon, children }: { icon: IconName; children: ReactNode }) {
  return (
    <li>
      <Icon name={icon} />
      <span>{children}</span>
    </li>
  );
}

export function Lead({ children }: { children: ReactNode }) {
  return (
    <Typography variant="h5" component="p" sx={{ mb: 2 }}>
      {children}
    </Typography>
  );
}
