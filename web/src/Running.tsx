/**
 * The header's running dots (ticket 0519): a red ring and "Idle" when nothing runs, else one green
 * dot per live controller or Claude Code session and "N running". Each dot's tooltip says what it
 * is and for how long; a controller's dot opens Runs. Display only: it starts or stops nothing.
 */
import { Box, Tooltip, Typography } from '@mui/material';

import type { RunningView } from '../../src/server/types.ts';
import { weight } from './theme.ts';

const SESSION_NOTE = 'Seen through the checkout hook: a session shows once it edits a file.';

/** `42 min`, `3 h 05 min`; `<1 min` under a minute. */
export function span(ms: number): string {
  const m = Math.floor(Math.max(0, ms) / 60_000);
  if (m < 1) return '<1 min';
  if (m < 60) return `${String(m)} min`;
  return `${String(Math.floor(m / 60))} h ${String(m % 60).padStart(2, '0')} min`;
}

const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

interface Dot {
  key: string;
  name: string;
  title: string;
  lines: string[];
  href?: string;
}

const CHILD: Record<string, string> = {
  agent: 'waiting for a Claude slot',
  ci: 'waiting for CI',
  merge: 'waiting to merge',
  human: 'waiting for a person',
};

function dotsOf(view: RunningView, now: number): Dot[] {
  const since = (iso: string | null) => (iso === null ? 0 : now - Date.parse(iso));
  return [
    ...view.controllers.map((c) => ({
      key: `c:${c.key ?? ''}`,
      name: `orch controller for ${c.scope}`,
      title: `${c.mode === 'ticket' ? 'orch do' : 'orch start'} · ${c.scope}`,
      lines: [
        c.startedAt === null
          ? 'Running'
          : `Running ${span(since(c.startedAt))}, since ${clock(c.startedAt)}`,
        ...(c.inFlight.length === 0
          ? []
          : [
              `Tickets: ${c.inFlight
                .map(
                  (t) =>
                    `${t.ticket} (${t.childAlive ? 'Claude running' : (CHILD[t.waiting ?? ''] ?? 'starting')})`,
                )
                .join(', ')}`,
            ]),
      ],
      href: '#/runs',
    })),
    ...view.sessions.map((s) => ({
      key: `s:${s.session}:${s.checkout}`,
      name: `Claude Code session in ${s.checkout}`,
      title: `Claude Code session · ${s.checkout}`,
      lines: [
        `Active ${span(since(s.claimedAt))}, last activity ${span(since(s.activeAt))} ago`,
        SESSION_NOTE,
      ],
    })),
  ];
}

function idleDot(idle: RunningView['idle'], now: number): Dot {
  const { since, source, last } = idle;
  const head =
    since === null
      ? 'Nothing running · no session seen'
      : `Nothing running for ${span(now - Date.parse(since))}`;
  const lines: string[] = [];
  if (source === 'session' && since !== null)
    lines.push(`Last: a Claude Code session ended ${clock(since)}`);
  if (last !== null) {
    lines.push(
      `${source === 'controller' ? 'Last' : 'Last controller'}: orch controller for ${last.scope} ended ${clock(last.at)}`,
      `(${last.reason}, ${String(last.completed)} of ${String(last.attempted)} tickets completed)`,
    );
  }
  if (since === null) lines.push(SESSION_NOTE);
  return { key: 'idle', name: `Idle: ${head}`, title: head, lines };
}

/** Each dot's target size in px; the pill has no vertical padding, so its height stays the same. */
const TARGET = 24;

const focusRing = {
  '&:focus-visible': { outline: '2px solid', outlineColor: 'text.primary', outlineOffset: 2 },
} as const;

/** The pill; with no answer yet (or on the Tour) only its place, which keeps Help and GitHub right. */
export function Running({ view }: { view: RunningView | null }) {
  if (view === null) return <Box sx={{ ml: 'auto' }} />;
  const now = Date.now();
  const dots = dotsOf(view, now);
  const idle = dots.length === 0;
  const shown = idle ? [idleDot(view.idle, now)] : dots;
  const label = idle ? 'Idle' : `${String(dots.length)} running`;
  return (
    <Box
      role="group"
      aria-label={idle ? label : `${label}: ${dots.map((d) => d.name).join(', ')}`}
      data-running={dots.length}
      sx={{
        ml: 'auto',
        display: 'inline-flex',
        alignItems: 'center',
        pl: 0.25,
        pr: 1,
        border: 1,
        borderColor: 'divider',
        borderRadius: 4,
      }}
    >
      {shown.map((d) => (
        <Tooltip
          key={d.key}
          describeChild
          title={
            <>
              <Box component="span" sx={{ display: 'block', fontWeight: weight.bold }}>
                {d.title}
              </Box>
              {d.lines.map((l) => (
                <Box component="span" key={l} sx={{ display: 'block' }}>
                  {l}
                </Box>
              ))}
            </>
          }
        >
          <Box
            component={d.href ? 'a' : 'span'}
            href={d.href}
            role={d.href ? undefined : 'img'}
            tabIndex={0}
            aria-label={d.name}
            data-dot={idle ? 'idle' : d.href ? 'controller' : 'session'}
            sx={{
              // A 24 px target (WCAG 2.2 2.5.8) around the 10 px dot drawn inside it.
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: TARGET,
              height: TARGET,
              borderRadius: '50%',
              cursor: d.href ? 'pointer' : 'default',
              ...focusRing,
            }}
          >
            <Box
              component="span"
              sx={{
                width: '0.625rem',
                height: '0.625rem',
                borderRadius: '50%',
                ...(idle ? { border: 2, borderColor: 'error.main' } : { bgcolor: 'success.main' }),
              }}
            />
          </Box>
        </Tooltip>
      ))}
      <Typography variant="body2" component="span" aria-hidden sx={{ ml: 0.75 }}>
        {label}
      </Typography>
    </Box>
  );
}
