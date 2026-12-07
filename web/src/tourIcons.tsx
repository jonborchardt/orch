/**
 * The Tour's icons (ticket 0360): line drawings on a 24-unit grid, each one path, drawn in the
 * text colour. Decoration only: every icon is hidden from assistive technology, and the text
 * beside it says what it stands for. No icon package is installed, and none is needed for these.
 */
import { SvgIcon } from '@mui/material';

const CIRCLE = 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z';

const ICONS = {
  accessibility:
    'M12 6a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z M5 8.5h14 M12 8.5v6l-3.5 6.5 M12 14.5l3.5 6.5',
  arrow: 'M4 12h16 M14 6l6 6-6 6',
  award: 'M12 14a5 5 0 1 0 0-10 5 5 0 0 0 0 10z M9 13.5 7.5 21l4.5-2.5 4.5 2.5-1.5-7.5',
  ban: `${CIRCLE} M5.6 5.6l12.8 12.8`,
  bars: 'M3 20h18 M6 20v-8 M12 20V5 M18 20v-11',
  bell: 'M6 17v-6a6 6 0 0 1 12 0v6l1.5 2h-15z M10 21.5h4',
  bolt: 'M13 2 5 14h6l-1 8 8-12h-6z',
  branch:
    'M6 7.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z M6 21.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z ' +
    'M18 9.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z M6 7.5v9 M18 9.5c0 4-12 2-12 7',
  chat: 'M4 5h16v11H10l-5 4v-4H4z',
  check: 'M4 12.5l5 5L20 6.5',
  chevronDown: 'M6 9l6 6 6-6',
  checkCircle: `${CIRCLE} M8 12l3 3 5-6`,
  clock: `${CIRCLE} M12 7v5l3.5 2`,
  cloud: 'M7 18a4 4 0 0 1-.5-8A6 6 0 0 1 18 9.5a4.2 4.2 0 0 1-.5 8.5z',
  code: 'M8 7l-5 5 5 5 M16 7l5 5-5 5 M14 4l-4 16',
  commit: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M2 12h6 M16 12h6',
  database:
    'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3z M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6 ' +
    'M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
  dice: 'M4 4h16v16H4z M8.5 8.5h.01 M15.5 8.5h.01 M12 12h.01 M8.5 15.5h.01 M15.5 15.5h.01',
  doc: 'M6 3h8l4 4v14H6z M14 3v4h4 M9 12h6 M9 16h6',
  flag: 'M5 21V4h13l-3 4.5 3 4.5H5',
  funnel: 'M4 5h16l-6 7v6l-4 2v-8z',
  hammer: 'M6 4h9l3 3h-5v3H6z M9.5 10v10',
  hourglass: 'M6 3h12 M6 21h12 M7 3c0 5 5 6 5 9s-5 4-5 9 M17 3c0 5-5 6-5 9s5 4 5 9',
  inbox: 'M3 13l3-8h12l3 8v6H3z M3 13h5l1 3h6l1-3h5',
  laptop: 'M5 5h14v10H5z M2 19h20',
  layers: 'M12 3l9 5-9 5-9-5z M3 13l9 5 9-5',
  layout: 'M3 4h18v16H3z M3 9h18 M9 9v11',
  list: 'M8 6h12 M8 12h12 M8 18h12 M4 6h.01 M4 12h.01 M4 18h.01',
  lock: 'M6 11h12v9H6z M8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  loop: 'M4 12a8 8 0 0 1 14-5.3 M20 4v4h-4 M20 12a8 8 0 0 1-14 5.3 M4 20v-4h4',
  magnifier: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z M21 21l-5-5',
  merge:
    'M6 8.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z M6 20.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z ' +
    'M18 14.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z M6 8.5v7 M6 8.5c0 3.5 3 3.5 9.5 3.5',
  monitor: 'M3 4h18v12H3z M8 20h8 M12 16v4',
  parallel: 'M4 8h13 M14 5l3 3-3 3 M4 16h13 M14 13l3 3-3 3',
  pencil: 'M4 20l1-4L16 5l3 3L8 19z M14 7l3 3',
  people:
    'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z M2.5 20c0-3.5 3-5.5 6.5-5.5s6.5 2 6.5 5.5 ' +
    'M16 4.2a3.5 3.5 0 0 1 0 6.6 M18 14.8c2.2.6 3.5 2.4 3.5 5.2',
  person: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M4 21c0-4 3.5-6 8-6s8 2 8 6',
  play: `${CIRCLE} M10 8.5v7l6-3.5z`,
  pointer: 'M5 3l14 7-6 2-2 6z',
  pullRequest:
    'M6 8.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z M6 20.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z ' +
    'M18 20.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z M6 8.5v7 M18 15.5V10a4 4 0 0 0-4-4h-3 ' +
    'M13 3.5 10.5 6 13 8.5',
  question: `${CIRCLE} M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.4-1 .9-1 1.7 M12 16.5v.5`,
  receipt: 'M6 3h12v18l-3-2-3 2-3-2-3 2z M9 8h6 M9 12h6',
  scale: 'M12 4v16 M7 20h10 M5 7h14 M5 7l-2.5 6h5z M19 7l-2.5 6h5z',
  scissors:
    'M6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M20 4 8.1 15.9 ' +
    'M14.5 14.5 20 20 M8.1 8.1 12 12',
  shield: 'M12 3l8 3v6c0 4.5-3.2 8-8 9-4.8-1-8-4.5-8-9V6z',
  sliders: 'M4 7h10 M18 7h2 M16 5v4 M4 17h2 M10 17h10 M8 15v4',
  sparkle: 'M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2z',
  star: 'M12 3l2.7 5.8 6.3.8-4.6 4.4 1.2 6.3L12 17.2 6.4 20.3l1.2-6.3L3 9.6l6.3-.8z',
  target: `${CIRCLE} M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z`,
  terminal: 'M3 5h18v14H3z M7 10l3 2.5L7 15 M12.5 15H17',
  undo: 'M8 6 3 11l5 5 M3 11h11a5 5 0 0 1 0 10h-2',
} as const;

export type IconName = keyof typeof ICONS;

function Stroke({ name }: { name: IconName }) {
  return (
    <path
      d={ICONS[name]}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  );
}

/** Beside prose: a list item or a chart title. */
export function Icon({ name }: { name: IconName }) {
  return (
    <SvgIcon aria-hidden="true">
      <Stroke name={name} />
    </SvgIcon>
  );
}

/** Inside a drawing: `size` units square, its top left corner at `x`, `y`. */
export function DrawnIcon({
  name,
  x,
  y,
  size,
}: {
  name: IconName;
  x: number;
  y: number;
  size: number;
}) {
  return (
    <svg aria-hidden="true" x={x} y={y} width={size} height={size} viewBox="0 0 24 24">
      <Stroke name={name} />
    </svg>
  );
}
