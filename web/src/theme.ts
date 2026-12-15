import { createTheme } from '@mui/material';

/**
 * The dashboard's one source of colour, type, spacing, and shape. Components take values from here
 * (palette role names, `typography`, `spacing`, or the exports below) and never add their own.
 * The values are MUI's defaults as the dashboard has always rendered them, stated so later work
 * changes them in one place.
 */

export const fonts = {
  sans: 'system-ui, "Segoe UI", Roboto, sans-serif',
  mono: 'monospace',
} as const;

/** The three weights in use. MUI has no 600 token (its `fontWeightMedium` is 500). */
export const weight = { regular: 400, semibold: 600, bold: 700 } as const;

/** Sizes outside the typography variants: code blocks, the progress line, inline code. */
export const textSize = { code: '12px', progress: '0.875rem', inlineCode: '0.92em' } as const;

/** The widest a line of prose runs: about 70 characters of its own type. */
export const measure = '70ch';

/** The most an acceptance item's evidence takes before it scrolls inside its card. */
export const evidenceMaxHeight = '50vh';

/**
 * The logo's rendered sizes in pixels, per lockup (docs/brand.md): the asset's own ratio (260:100,
 * 150:165), at or above its minimum width (104, 64), and `clear`, the least space kept free on
 * each side: a quarter of the icon's diameter at that size.
 */
export const logo = {
  horizontal: { width: 104, height: 40, clear: 10 },
  stacked: { width: 120, height: 132, clear: 20 },
} as const;

/** Visually hidden, still read by assistive technology (a `style` or an `sx` value). */
export const visuallyHidden = {
  position: 'absolute',
  width: '1px',
  height: '1px',
  margin: '-1px',
  padding: 0,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
  border: 0,
} as const;

/**
 * The ticket page's factory map (FlowGraph.tsx), hand placed in pixels: a card and a reviewer
 * card, the four columns' left edges, the five rows' tops, the pass strips under a card (a fixed
 * band of `strips` rows that scrolls when a step has more older passes), the reviewers' frame, the
 * buses the reviewer lines fan out from and join, the horizontal runs in the gaps between rows,
 * the runs round the left and the right, a line's lanes on a card's side (fractions of its
 * height), the arrowhead, the stroke widths (an untaken loop is wider than an untaken forward line
 * so its dash reads; the last taken send-back is the widest), the dash of
 * an untaken forward line and each send-back loop's own dash, an untaken loop's opacity, the
 * opacity of a line dimmed while another is highlighted, a line's click target and focus ring
 * widths, the legend's line sample, and the current card's ring. Nothing is laid out at run time.
 */
export const flowGrid = {
  width: 1288,
  height: 1168,
  card: { width: 220, height: 104 },
  reviewer: { width: 168, pitch: 200 },
  cols: [48, 364, 680, 996],
  rows: [48, 288, 528, 748, 964],
  strip: 48,
  strips: 1,
  frame: { left: 32, top: 712, width: 1200, height: 204, labelX: 148, labelY: 732, radius: 8 },
  bus: { fan: 696, gate: 936 },
  gap1: [224, 256],
  gap2: [456, 480, 504],
  bottom: 1140,
  left: 24,
  right: 1264,
  lane: { forward: 0.35, middle: 0.5, back: 0.7, early: 0.3, late: 0.6, side: 0.85 },
  arrow: { length: 8, half: 4 },
  stroke: { untaken: 1.5, untakenLoop: 2, taken: 2.5, last: 4, hit: 14, focus: 8 },
  dash: '6 4',
  loopDash: { changes: '12 4', fix: '4 4', repair: '10 3 2 3', rework: 'none', escalate: '6 2' },
  untakenOpacity: 0.7,
  dim: 0.25,
  legend: { width: 40, height: 12 },
  label: { gap: 6, halo: 4 },
  ring: 3,
  bar: 3,
  playMs: 900,
} as const;

/** The actor line of a map card: small capitals, bold. */
export const flowActorText = {
  fontVariantCaps: 'all-small-caps',
  fontWeight: weight.bold,
} as const;

/** The map's five send-back loops, each drawn in its own colour and dash. */
export type FlowLoop = 'changes' | 'fix' | 'repair' | 'rework' | 'escalate';

/**
 * The map's colours, per scheme: each actor's (its card's top bar, ring, and actor line), the
 * reviewers' frame, a forward line by state (untaken gray, taken dark, the last taken blue), each
 * send-back loop's own colour, the same in every state, and a step not reached yet: its text, its
 * card's border and top bar, and the lines into it, drawn opaque so the focus rings stay at full
 * strength. Every line into a reached step is at least 3:1 on the page, an untaken loop at
 * `flowGrid.untakenOpacity`. A step not reached yet sits further back: its text, and the labels of
 * the lines into it, at least 3:1 on the page and the reviewers' frame; those lines at least 2:1
 * and fainter than an untaken forward line, since the faded card they point to and their name also
 * say the step is not reached.
 */
export interface FlowPalette extends Record<FlowLoop, string> {
  claude: string;
  orch: string;
  github: string;
  you: string;
  frame: string;
  frameBorder: string;
  untaken: string;
  taken: string;
  last: string;
  unreachedText: string;
  unreachedBorder: string;
  unreachedLine: string;
}

declare module '@mui/material/styles' {
  interface Palette {
    flow: FlowPalette;
  }
  interface PaletteOptions {
    flow?: FlowPalette;
  }
}

const FLOW_LIGHT: FlowPalette = {
  claude: '#6941c6',
  orch: '#175cd3',
  github: '#067647',
  you: '#b54708',
  frame: '#f4f0fd',
  frameBorder: '#d6bbfb',
  untaken: '#7d8593',
  taken: '#344054',
  last: '#1570ef',
  changes: '#c11574',
  fix: '#c4320a',
  repair: '#0e7090',
  rework: '#d92d20',
  escalate: '#6938ef',
  unreachedText: '#80858e',
  unreachedBorder: '#a3a8b0',
  unreachedLine: '#a3a8b0',
};
const FLOW_DARK: FlowPalette = {
  claude: '#b692f6',
  orch: '#84caff',
  github: '#75e0a7',
  you: '#fdb022',
  frame: '#1d1530',
  frameBorder: '#53389e',
  untaken: '#5f6b7a',
  taken: '#d0d5dd',
  last: '#53b1fd',
  changes: '#f670c7',
  fix: '#fd853a',
  repair: '#22ccee',
  rework: '#f97066',
  escalate: '#a48afb',
  unreachedText: '#666d7a',
  unreachedBorder: '#4b5260',
  unreachedLine: '#4b5260',
};

/** The one mapping from a job's state to its colour (a palette role). */
export const statusColor = {
  needsHuman: 'error',
  running: 'primary',
  failed: 'error',
  completed: 'success',
} as const;

/** Compact developer-tool theme with native light and dark schemes (following the OS). */
export const theme = createTheme({
  cssVariables: { colorSchemeSelector: 'data' },
  colorSchemes: {
    light: {
      palette: {
        primary: { main: '#1976d2', light: '#42a5f5', dark: '#1565c0' },
        secondary: { main: '#9c27b0', light: '#ba68c8', dark: '#7b1fa2' },
        error: { main: '#d32f2f', light: '#ef5350', dark: '#c62828' },
        // White on this orange is 3.1:1; dark text on a filled chip meets AA 4.5:1.
        warning: {
          main: '#ed6c02',
          light: '#ff9800',
          dark: '#e65100',
          contrastText: 'rgba(0, 0, 0, 0.87)',
        },
        info: { main: '#0288d1', light: '#03a9f4', dark: '#01579b' },
        success: { main: '#2e7d32', light: '#4caf50', dark: '#1b5e20' },
        text: {
          primary: 'rgba(0, 0, 0, 0.87)',
          secondary: 'rgba(0, 0, 0, 0.6)',
          disabled: 'rgba(0, 0, 0, 0.38)',
        },
        background: { default: '#fff', paper: '#fff' },
        divider: 'rgba(0, 0, 0, 0.12)',
        flow: FLOW_LIGHT,
      },
    },
    dark: {
      palette: {
        primary: { main: '#90caf9', light: '#e3f2fd', dark: '#42a5f5' },
        secondary: { main: '#ce93d8', light: '#f3e5f5', dark: '#ab47bc' },
        // White on this red is 3.7:1; dark text on a filled chip meets AA 4.5:1.
        error: {
          main: '#f44336',
          light: '#e57373',
          dark: '#d32f2f',
          contrastText: 'rgba(0, 0, 0, 0.87)',
        },
        warning: { main: '#ffa726', light: '#ffb74d', dark: '#f57c00' },
        info: { main: '#29b6f6', light: '#4fc3f7', dark: '#0288d1' },
        success: { main: '#66bb6a', light: '#81c784', dark: '#388e3c' },
        text: {
          primary: '#fff',
          secondary: 'rgba(255, 255, 255, 0.7)',
          disabled: 'rgba(255, 255, 255, 0.5)',
        },
        background: { default: '#121212', paper: '#121212' },
        divider: 'rgba(255, 255, 255, 0.12)',
        flow: FLOW_DARK,
      },
    },
  },
  typography: {
    fontSize: 13,
    htmlFontSize: 16,
    fontFamily: fonts.sans,
    fontWeightRegular: weight.regular,
    fontWeightMedium: 500,
    fontWeightBold: weight.bold,
    button: { textTransform: 'none' },
    // The three heading treatments: a page's title, a section of it, and a heading inside a
    // section. A heading takes one of these as its `variant` and adds no size or weight of its own.
    h6: { fontWeight: weight.semibold },
    subtitle1: { fontWeight: weight.semibold },
    subtitle2: { fontWeight: weight.semibold },
  },
  spacing: 8,
  shape: { borderRadius: 4 },
  components: {
    MuiTable: { defaultProps: { size: 'small' } },
    MuiTableCell: { styleOverrides: { root: { padding: '4px 8px' } } },
    MuiChip: {
      defaultProps: { size: 'small' },
      styleOverrides: {
        // A chip's text changes colour at once when it turns filled or outlined, so its background
        // must too: fading it leaves white text on a near-white chip, about 1.1:1, for the fade.
        root: ({ theme: t }) => ({ transition: t.transitions.create('box-shadow') }),
      },
    },
    MuiButton: { defaultProps: { size: 'small' } },
    MuiTextField: { defaultProps: { size: 'small' } },
  },
});

/** The smallest size, in pixels, at which a drawing's label is still readable. */
const READABLE = 12;

/**
 * The least scale a drawing may take: at it, text of `variant`, sized in the drawing's own units,
 * renders at the smallest readable size. The type is in rem, so this holds at the browser's
 * default root size.
 */
export const readableScale = (variant: 'body2' | 'caption'): number =>
  READABLE /
  (parseFloat(String(theme.typography[variant].fontSize)) * theme.typography.htmlFontSize);
