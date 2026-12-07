/**
 * Tour (`#/tour/<slide-id>`, tickets 0348 and 0390): a technical product demonstration of orch,
 * presented by the author or explored alone. This file is the shell: one slide per screen from
 * `tour/slides.ts`, each at its own address, so Back, Forward, a reload, and a link out and back
 * all land on the same slide; a grouped section navigator; Previous and Next and the arrow keys;
 * and presentation mode, whose state `App` holds because it hides the app bar. The slides live in
 * one module per group under `tour/`; the decision record
 * `docs/decisions/2026-12-06-tour-shows-real-evidence.md` and `docs/tour.md` say what a slide may
 * show: real, named, dated examples labelled as the author's installation, links into the
 * dashboard's own sections, and live results kept apart from the reference snapshot. Only the
 * results slide (`Results.tsx`) reads `/api`, once, when it is first shown.
 */
import {
  Box,
  Button,
  Drawer,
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
import { useEffect, useId, useRef, useState } from 'react';

import { Results } from './Results.tsx';
import { Slide } from './tour/Slide.tsx';
import { GROUPS, SLIDES } from './tour/slides.ts';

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

/** Help, an evidence dialog, or the navigator's drawer: each takes the arrows and Escape. */
const modalOpen = () => document.querySelector('[role="dialog"], .MuiModal-root') !== null;

function Navigator({ index, onPick }: { index: number; onPick?: () => void }) {
  return (
    <Box component="nav" aria-label="Tour slides">
      <LinearProgress
        variant="determinate"
        value={((index + 1) / SLIDES.length) * 100}
        aria-label="Tour progress"
        sx={{ mx: 2, my: 1 }}
      />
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
                  onClick={onPick}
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
  const navId = useId();
  const [navOpen, setNavOpen] = useState(false);
  // Beside the slide on a wide screen; behind a toggle on a narrow one and while presenting.
  const wide = useMediaQuery((t) => t.breakpoints.up('md'), { noSsr: true });
  const collapsed = !wide || presenting;

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      // Escape closes an open dialog or drawer first (MUI handles it there), then leaves the mode.
      if (e.key === 'Escape') {
        if (presenting && !modalOpen()) onPresent?.(false);
        return;
      }
      const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (step === 0) return;
      // The arrows belong to a text field while it has focus, and to a dialog or drawer while one
      // is open.
      if (e.target instanceof Element && e.target.closest('input, textarea, select')) return;
      if (modalOpen()) return;
      const to = Math.min(LAST, Math.max(0, index + step));
      if (to !== index) go(to);
    };
    window.addEventListener('keydown', on);
    return () => {
      window.removeEventListener('keydown', on);
    };
  }, [index, presenting, onPresent]);

  // Focus stays on the control that was used; when there is none (an arrow key from the page, a
  // button that just became disabled, or a navigator link that closed with its drawer), it goes
  // to the slide's heading, never to the body. Only on a slide change: opening the page leaves
  // focus where the browser put it.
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
        {collapsed && (
          <Button
            variant="outlined"
            size="large"
            aria-expanded={navOpen}
            aria-controls={navOpen ? navId : undefined}
            onClick={() => {
              setNavOpen(true);
            }}
          >
            Slides
          </Button>
        )}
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
      <Drawer
        open={collapsed && navOpen}
        onClose={() => {
          setNavOpen(false);
        }}
      >
        <Box id={navId}>
          <Navigator
            index={index}
            onPick={() => {
              setNavOpen(false);
            }}
          />
        </Box>
      </Drawer>
      <Box sx={{ display: 'flex', gap: 3, alignItems: 'flex-start' }}>
        {!collapsed && (
          <Box sx={{ flexShrink: 0, width: (t) => t.spacing(34) }}>
            <Navigator index={index} />
          </Box>
        )}
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Slide
            headline={slide.title}
            takeaway={slide.takeaway}
            headingRef={heading}
            visual={
              <>
                {slide.body}
                {/* Mounted on every slide so that it reads only once. */}
                <Results shown={slide.id === RESULTS_ID} />
              </>
            }
            detail={slide.detail}
          />
        </Box>
      </Box>
    </Box>
  );
}
