/**
 * The drawing helpers of the Tour's slides (tickets 0348, 0390, 0392): a described SVG diagram,
 * its boxes, lines, arrows and labels, and the icon list, lead paragraph, panel and columns the
 * slides' prose uses. Shared by the group modules; every value comes from the theme.
 */
import {
  Box,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material';
import { type ReactNode, useId } from 'react';

import type { StepId } from '../../../src/server/types.ts';
import { readableScale, visuallyHidden } from '../theme.ts';
import { DrawnIcon, Icon, type IconName } from '../tourIcons.tsx';
import { TREATMENTS, type TreatmentKind } from './semantics.tsx';

/**
 * The least width, in pixels, a drawing `units` wide is drawn at: the width at which its smallest
 * type (`variant`, sized in the drawing's units) is still readable.
 */
export const minDrawnWidth = (units: number, variant: 'body2' | 'caption'): number =>
  Math.ceil(units * readableScale(variant));

/**
 * The frame of a drawing. Below the `md` breakpoint the drawing is never narrower than `minWidth`
 * or shorter than `minHeight`, and where the slide is narrower the frame scrolls sideways (by
 * touch, or by the arrow keys once Tab has reached it) and the page does not. A line under the
 * frame says so, shown exactly where the frame cuts the drawing off: by a container query, since
 * the drawing's edge alone reads as a fault.
 */
export function DrawingFrame({
  name,
  minWidth,
  minHeight,
  children,
}: {
  name: string;
  minWidth: number;
  minHeight?: number;
  children: ReactNode;
}) {
  return (
    // The drawing's width is the frame's affair: it never widens a grid track or the page.
    <Box sx={{ containerType: 'inline-size' }}>
      <Box
        role="group"
        aria-label={name}
        tabIndex={0}
        data-drawing-frame
        sx={(theme) => ({
          overflowX: 'auto',
          '& > svg': {
            minWidth,
            minHeight,
            [theme.breakpoints.up('md')]: { minWidth: 0, minHeight: 0 },
          },
        })}
      >
        {children}
      </Box>
      <Typography
        variant="body2"
        color="text.secondary"
        data-scroll-cue
        sx={(theme) => ({
          display: 'none',
          [theme.breakpoints.down('md')]: {
            [`@container (width < ${String(minWidth)}px)`]: { display: 'block' },
          },
        })}
      >
        Scroll sideways to see the whole drawing.
      </Typography>
    </Box>
  );
}

/** Every diagram is this many units wide. */
const DIAGRAM_WIDTH = 800;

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
  // The smallest type a diagram draws is a `Label` or a `small` card.
  const minWidth = minDrawnWidth(DIAGRAM_WIDTH, 'body2');
  return (
    <DrawingFrame
      name={name}
      minWidth={minWidth}
      minHeight={Math.ceil((minWidth * height) / DIAGRAM_WIDTH)}
    >
      <Box
        component="svg"
        role="img"
        viewBox={`0 0 ${String(DIAGRAM_WIDTH)} ${String(height)}`}
        aria-labelledby={`${id}-name`}
        aria-describedby={`${id}-desc`}
        // Text and strokes take the scheme's text colour. The type scales with the drawing, so a
        // label is the prose size on a projector and shrinks with the window. Below the `md`
        // breakpoint it stops at the minimum drawn width, where the smallest label is still
        // readable: a narrower window keeps that width and the frame scrolls sideways, and the
        // height cap gives way to the same minimum.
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
    </DrawingFrame>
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
  /** The kind of claim the box makes: its outline takes the treatment's palette role. */
  treatment?: TreatmentKind;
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
  treatment,
}: BoxSpec) {
  const rows = (title === undefined ? 0 : 1) + lines.length;
  const rowY = (row: number) => y + (h * (row + 1)) / (rows + 1);
  const size = Math.min(18, h - 12);
  const mid = x + (w + (rows === 1 ? size + 8 : 0)) / 2;
  const role = treatment === undefined ? 'default' : TREATMENTS[treatment].color;
  return (
    <Box
      component="g"
      textAnchor="middle"
      dominantBaseline="central"
      data-treatment={treatment}
      sx={{
        ...(small && { typography: 'body2' }),
        // The role colours the box's edge only; the text keeps the text colour, and the box says its kind in words.
        ...(role !== 'default' && { '& > rect': { color: `${role}.main` } }),
      }}
    >
      <rect
        x={x}
        y={y}
        width={w}
        height={h}
        fill="none"
        stroke="currentColor"
        strokeWidth={treatment === undefined ? undefined : 2}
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

/**
 * A line through `points` with an arrowhead at its end, pointing the way the last leg runs.
 * Dashed is the way to a person; `tone` is a palette role (rework is drawn in `error`).
 */
export function Flow({
  points,
  dashed = false,
  tone,
}: {
  points: [number, number][];
  dashed?: boolean;
  tone?: 'error' | 'warning' | undefined;
}) {
  const tip = points.at(-1);
  const from = points.at(-2);
  if (tip === undefined || from === undefined) return null;
  const angle = (Math.atan2(tip[1] - from[1], tip[0] - from[0]) * 180) / Math.PI;
  return (
    <Box component="g" sx={tone === undefined ? undefined : { color: `${tone}.main` }}>
      <polyline
        points={points.map((p) => p.join(',')).join(' ')}
        fill="none"
        stroke="currentColor"
        strokeDasharray={dashed ? '6 4' : undefined}
      />
      <g transform={`rotate(${String(angle)} ${String(tip[0])} ${String(tip[1])})`}>
        <Arrow x={tip[0]} y={tip[1]} />
      </g>
    </Box>
  );
}

/** Lines of a label a size down. */
const LABEL_LINE = 16;

/** A label beside an arrow or a boundary: one text of one or more lines, read as one phrase. */
export function Label({
  x,
  y,
  lines,
  anchor = 'start',
}: {
  x: number;
  y: number;
  lines: string[];
  anchor?: 'start' | 'middle' | 'end';
}) {
  return (
    <Box
      component="text"
      textAnchor={anchor}
      dominantBaseline="central"
      sx={{ typography: 'body2' }}
    >
      {lines.map((line, i) => (
        <tspan key={line} x={x} y={y + i * LABEL_LINE}>
          {line}
          {i < lines.length - 1 ? ' ' : ''}
        </tspan>
      ))}
    </Box>
  );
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
/** Two rows of four, so a label keeps its size: the flow turns back under the first row. */
export const STEP = { perRow: 4, pitch: 200, w: 176, h: 66, x: 12, y: 5, rowPitch: 80 };

/** A box of a title and two lines, tall enough that no two of its rows touch. */
export const TALL = 78;

/** `dense`: the body size, for a list beside another or under a drawing. */
export function Points({ children, dense = false }: { children: ReactNode; dense?: boolean }) {
  return (
    <Box
      component="ul"
      sx={{
        typography: dense ? 'body1' : 'h5',
        listStyle: 'none',
        m: 0,
        pl: 0,
        '& li': { display: 'flex', gap: 1.5, mb: dense ? 0.5 : 1.5 },
        // The icon sits on the item's first line.
        '& li > svg': { mt: dense ? 0 : 0.5 },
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

/** One line at the foot of a slide that leads into the next group. */
export function Bridge({ children }: { children: ReactNode }) {
  return (
    <Typography color="text.secondary" sx={{ my: 2 }} data-bridge>
      {children}
    </Typography>
  );
}

export function Lead({ children }: { children: ReactNode }) {
  return (
    <Typography variant="h5" component="p" sx={{ mb: 2 }}>
      {children}
    </Typography>
  );
}

/** A bordered box of prose: one of several things shown side by side. */
export function Panel({ children }: { children: ReactNode }) {
  return <Box sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 2 }}>{children}</Box>;
}

/**
 * A table in the slide's reading size, whose cells wrap anywhere to fit a narrow screen. The
 * `whole` column breaks between words only, and its header never breaks. With `stack`, below the
 * `md` breakpoint each row becomes a block of its cells, each under its column's name, so a wide
 * table reflows instead of scrolling. The header row is then only visually hidden, and the rows
 * and cells carry explicit roles (the callers' `role="row"`, `"rowheader"` and `"cell"`), so the
 * table keeps its semantics at every width.
 */
export function Grid({
  name,
  columns,
  whole,
  stack = false,
  children,
}: {
  name: string;
  columns: string[];
  whole?: string;
  stack?: boolean;
  children: ReactNode;
}) {
  const block = { xs: 'block', md: 'table-cell' };
  return (
    <TableContainer sx={{ my: 2 }}>
      <Table
        size="small"
        role="table"
        aria-label={name}
        sx={(theme) => ({
          '& td, & th': { overflowWrap: 'anywhere', typography: 'body1' },
          '& thead th': { typography: 'subtitle1' },
          ...(whole !== undefined && {
            [`& tr > :nth-child(${String(columns.indexOf(whole) + 1)})`]: {
              overflowWrap: 'break-word',
            },
          }),
          ...(stack && {
            // Column and row names break between words only.
            '& thead th, & tr > :first-child': { overflowWrap: 'break-word' },
            '& thead, & thead th': { [theme.breakpoints.down('md')]: visuallyHidden },
            '& tbody tr': { display: { xs: 'block', md: 'table-row' } },
            '& tbody th, & tbody td': {
              display: block,
              borderBottomStyle: { xs: 'none', md: 'solid' },
            },
            '& tbody tr > :first-child': { borderTop: { xs: 1, md: 0 }, borderColor: 'divider' },
            ...Object.fromEntries(
              columns.map((c, i) => [
                `& tbody tr > :nth-child(${String(i + 1)})::before`,
                {
                  content: { xs: JSON.stringify(c), md: 'none' },
                  display: 'block',
                  color: 'text.secondary',
                  typography: 'caption',
                },
              ]),
            ),
          }),
        })}
      >
        <TableHead role="rowgroup">
          <TableRow role="row">
            {columns.map((c) => (
              <TableCell
                key={c}
                role="columnheader"
                sx={c === whole ? { whiteSpace: 'nowrap' } : undefined}
              >
                {c}
              </TableCell>
            ))}
          </TableRow>
        </TableHead>
        <TableBody>{children}</TableBody>
      </Table>
    </TableContainer>
  );
}

/** Panels side by side on a wide screen, stacked on a narrow one. */
export function Columns({ count, children }: { count: number; children: ReactNode }) {
  return (
    <Box
      sx={{
        display: 'grid',
        gridTemplateColumns: { xs: '1fr', md: `repeat(${String(count)}, 1fr)` },
        gap: 2,
        my: 2,
      }}
    >
      {children}
    </Box>
  );
}
