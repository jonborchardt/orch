/**
 * Tour (`#/tour/<slide-id>`, tickets 0348 and 0390): a technical product demonstration of orch,
 * presented by the author or explored alone. This file is the shell: one slide per screen from
 * `tour/slides.ts`, each at its own address, so Back, Forward, a reload, and a link out and back
 * all land on the same slide; a grouped section navigator, beside the slide on a wide screen and a
 * compact strip of numbered links above it on a narrow one or while presenting; Previous and Next
 * and the arrow keys; and presentation mode, whose state `App` holds because it hides the app bar.
 * Nothing in the Tour opens, expands, or hides content: what is worth saying is on the slide. The slides live in
 * one module per group under `tour/`; the decision record
 * `docs/decisions/2026-12-06-tour-shows-real-evidence.md` and `docs/tour.md` say what a slide may
 * show: real, named, dated examples labelled as the author's installation, links into the
 * dashboard's own sections, and live results kept apart from the reference snapshot. The results
 * slide (`Results.tsx`) reads `/api`, and two slides read through `tourReads.tsx`; each read
 * happens once, when its slide is first shown
 * (`docs/decisions/2026-12-06-tour-opening-reads-and-links.md`).
 */
import {
  Box,
  Button,
  LinearProgress,
  List,
  ListItem,
  ListItemButton,
  ListItemText,
  ListSubheader,
  Stack,
  Typography,
  useMediaQuery,
} from '@mui/material';
import { useEffect, useRef } from 'react';

import { Results } from './Results.tsx';
import { Slide } from './tour/Slide.tsx';
import { GROUPS, SLIDES } from './tour/slides.ts';
import { TourReads } from './tourReads.tsx';

const LAST = SLIDES.length - 1;
const RESULTS_ID = 'results';

/** The slide of an address's id; the first for none or an unknown one. */
const indexOf = (id: string | null) =>
  Math.max(
    0,
    SLIDES.findIndex((s) => s.id === id),
  );

/** A slide change is a history entry: the hash changes, and `App` passes the new id down. */
function go(i: number) {
  const slide = SLIDES[i];
  if (slide) window.location.hash = `#/tour/${slide.id}`;
}

/** The app's Help dialog, the one dialog over the Tour, takes the arrows and Escape. */
const dialogOpen = () => document.querySelector('[role="dialog"]') !== null;

/**
 * The grouped navigator. `compact`: one line per group, its name then a numbered link per slide,
 * in the page flow above the slide, so it never covers it; each link's name is "<n>. <title>".
 */
function Navigator({ index, compact }: { index: number; compact: boolean }) {
  const progress = (
    <LinearProgress
      variant="determinate"
      value={((index + 1) / SLIDES.length) * 100}
      aria-label="Tour progress"
      sx={{ mx: compact ? 0 : 2, my: 1 }}
    />
  );
  if (compact)
    return (
      <Box component="nav" aria-label="Tour slides" sx={{ mb: 2 }}>
        {progress}
        <Stack direction="row" spacing={2} useFlexGap sx={{ flexWrap: 'wrap' }}>
          {GROUPS.map((g) => (
            <Stack key={g.name} direction="row" spacing={0.5} sx={{ alignItems: 'center' }}>
              <Typography variant="body2" color="text.secondary" sx={{ mr: 0.5 }}>
                {g.name}
              </Typography>
              {g.slides.map((s) => {
                const i = SLIDES.indexOf(s);
                const n = String(i + 1);
                return (
                  <Button
                    key={s.id}
                    href={`#/tour/${s.id}`}
                    size="small"
                    variant={i === index ? 'contained' : 'outlined'}
                    aria-current={i === index ? 'step' : undefined}
                    aria-label={`${n}. ${s.title}`}
                    sx={{ minWidth: 0 }}
                  >
                    {n}
                  </Button>
                );
              })}
            </Stack>
          ))}
        </Stack>
      </Box>
    );
  return (
    <Box component="nav" aria-label="Tour slides">
      {progress}
      {GROUPS.map((g) => (
        <List key={g.name} dense subheader={<ListSubheader disableSticky>{g.name}</ListSubheader>}>
          {g.slides.map((s) => {
            const i = SLIDES.indexOf(s);
            return (
              <ListItem key={s.id} disablePadding>
                <ListItemButton
                  component="a"
                  href={`#/tour/${s.id}`}
                  selected={i === index}
                  aria-current={i === index ? 'step' : undefined}
                >
                  <ListItemText primary={`${String(i + 1)}. ${s.title}`} />
                </ListItemButton>
              </ListItem>
            );
          })}
        </List>
      ))}
    </Box>
  );
}

export function TourPage({
  slideId = null,
  presenting = false,
  onPresent,
}: {
  slideId?: string | null;
  presenting?: boolean;
  onPresent?: (on: boolean) => void;
}) {
  const index = indexOf(slideId);
  const slide = SLIDES[index];
  const heading = useRef<HTMLHeadingElement>(null);
  // Beside the slide on a wide screen; a compact strip above it on a narrow one and while presenting.
  const wide = useMediaQuery((t) => t.breakpoints.up('md'), { noSsr: true });
  const collapsed = !wide || presenting;

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      // Escape closes Help first (MUI handles it there), then leaves the mode.
      if (e.key === 'Escape') {
        if (presenting && !dialogOpen()) onPresent?.(false);
        return;
      }
      const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (step === 0) return;
      // The arrows belong to a text field while it has focus, and to Help while it is open.
      if (e.target instanceof Element && e.target.closest('input, textarea, select')) return;
      if (dialogOpen()) return;
      // From the address, not this render's index: a key pressed after a hash change but before
      // the re-render would otherwise step from the old slide and go nowhere.
      const at = indexOf(/^#\/tour\/([^/?]+)/.exec(window.location.hash)?.[1] ?? null);
      const to = Math.min(LAST, Math.max(0, at + step));
      if (to !== at) go(to);
    };
    window.addEventListener('keydown', on);
    return () => {
      window.removeEventListener('keydown', on);
    };
  }, [presenting, onPresent]);

  // Focus stays on the control that was used; when there is none (an arrow key from the page, or a
  // button that just became disabled), it goes to the slide's heading, never to the body. Only on
  // a slide change: opening the page leaves focus where the browser put it.
  const focused = useRef(index);
  useEffect(() => {
    if (focused.current === index) return;
    focused.current = index;
    const active = document.activeElement;
    if (
      active === null ||
      active === document.body ||
      (active instanceof HTMLButtonElement && active.disabled)
    ) {
      heading.current?.focus();
    }
  }, [index]);

  if (slide === undefined) return null;
  return (
    <Box sx={{ p: 2 }}>
      <Stack
        direction="row"
        spacing={2}
        useFlexGap
        sx={{ alignItems: 'center', flexWrap: 'wrap', mb: 2 }}
      >
        <Typography variant="h6" component="h1">
          Tour
        </Typography>
        <Button
          variant="outlined"
          size="large"
          disabled={index === 0}
          onClick={() => {
            go(index - 1);
          }}
        >
          Previous
        </Button>
        <Button
          variant="contained"
          size="large"
          disabled={index === LAST}
          onClick={() => {
            go(index + 1);
          }}
        >
          Next
        </Button>
        <Typography role="status" color="text.secondary">
          {String(index + 1)} of {String(SLIDES.length)}: {slide.title}
        </Typography>
        {/* One button for both, so the focus stays on it when the mode changes. */}
        <Button
          variant={presenting ? 'contained' : 'outlined'}
          size="large"
          sx={{ ml: 'auto' }}
          onClick={() => {
            onPresent?.(!presenting);
          }}
        >
          {presenting ? 'Exit presentation' : 'Present'}
        </Button>
      </Stack>
      {collapsed && <Navigator index={index} compact />}
      <Box sx={{ display: 'flex', gap: 3, alignItems: 'flex-start' }}>
        {!collapsed && (
          <Box sx={{ flexShrink: 0, width: (t) => t.spacing(34) }}>
            <Navigator index={index} compact={false} />
          </Box>
        )}
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Slide
            headline={slide.title}
            takeaway={slide.takeaway}
            headingRef={heading}
            visual={
              // The reads of a slide outlive it, so each happens once however often it is shown.
              <TourReads>
                {slide.body}
                {/* Mounted on every slide so that it reads only once. */}
                <Results shown={slide.id === RESULTS_ID} />
              </TourReads>
            }
            detail={slide.detail}
          />
        </Box>
      </Box>
    </Box>
  );
}
