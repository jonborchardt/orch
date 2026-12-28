/**
 * Home (ticket 0258): what needs a person across every repository, as `GET /api/home` computed
 * it, a warning when this `orch ui` is older than the web build, the Tour's entry above what needs
 * you (ticket 0390), and links to the docs. The Factory status box and the build warning above it
 * are the shared header's.
 */
import { Alert, Box, Button, Chip, Link, List, ListItem, Stack, Typography } from '@mui/material';

import type { NeedsItem } from '../../src/server/types.ts';
import { Polled, usePolled } from './polled.tsx';
import { fetchHome } from './api.ts';
import { Logo } from './Logo.tsx';
import { logo, statusColor } from './theme.ts';

/** This project's docs on GitHub; nothing is fetched to build the links. */
const DOCS_BASE = 'https://github.com/jonborchardt/orch/blob/main/';
export const DOCS = [
  { label: 'README', path: 'README.md' },
  { label: 'Getting started', path: 'docs/getting-started.md' },
  { label: 'Workflow', path: 'docs/workflow.md' },
  { label: 'Dashboard', path: 'docs/dashboard.md' },
  { label: 'Decisions', path: 'docs/decisions.md' },
] as const;

const KIND = {
  'needs-human': { label: 'needs a decision', color: statusColor.needsHuman },
  'awaiting-acceptance': { label: 'awaiting acceptance', color: 'warning' },
  'person-merge': { label: 'merge by a person', color: 'warning' },
  'accept-policy': { label: 'accept policy', color: 'warning' },
  ticket: { label: 'ticket', color: 'default' },
  question: { label: 'question', color: 'warning' },
} as const satisfies Record<NeedsItem['kind'], { label: string; color: string }>;

/** The hash of a `chooseLink`, so the link opens on whatever port this dashboard runs. */
const hashOf = (link: string) => link.slice(link.indexOf('#'));

function Item({ n }: { n: NeedsItem }) {
  return (
    <ListItem disableGutters sx={{ display: 'block' }} data-needs={n.kind}>
      <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
        <Chip label={KIND[n.kind].label} color={KIND[n.kind].color} />
        <Link href={n.href}>
          {n.ref} {n.title}
        </Link>
        <Typography variant="body2" color="text.secondary">
          {n.repo}
        </Typography>
      </Stack>
      <Typography variant="body2" sx={{ mt: 0.5 }}>
        {n.text}
      </Typography>
      {(n.choices.length > 0 || n.finish.length > 0) && (
        <Stack direction="row" spacing={1.5} useFlexGap sx={{ mt: 0.5, flexWrap: 'wrap' }}>
          {n.choices.map((c) =>
            c.link === null ? (
              <Typography key={c.label} variant="body2" color="text.secondary">
                {c.label} (not available now): {c.effect}
              </Typography>
            ) : (
              <Link key={c.label} href={hashOf(c.link)} title={c.effect} variant="body2">
                {c.label}
              </Link>
            ),
          )}
          {n.finish.map((f) => (
            <Link key={f.label} href={f.href} variant="body2">
              {f.label}
            </Link>
          ))}
        </Stack>
      )}
    </ListItem>
  );
}

export function HomePage({ refreshMs = 4000 }: { refreshMs?: number }) {
  const { data, error } = usePolled(fetchHome, refreshMs);
  return (
    <Polled label="Home" error={error} loaded={data !== null}>
      {data?.dashboardStale && (
        <Alert severity="warning" sx={{ mb: 2 }} data-dashboard-stale>
          This dashboard server is older than the web build in web/dist: restart orch ui to load it.
        </Alert>
      )}
      {/* Where the page introduces orch: the stacked lockup inside its clear space. */}
      <Box sx={{ p: `${String(logo.stacked.clear)}px` }}>
        <Logo lockup="stacked" label="orch" />
      </Box>
      {/* The Tour's entry: prominent, above what needs you (ticket 0390). */}
      <Button variant="contained" size="large" href="#/tour" sx={{ mb: 3 }}>
        Tour: a guided walkthrough of orch
      </Button>
      <Typography variant="subtitle1" component="h2">
        Needs you
      </Typography>
      {data?.needs.length === 0 ? (
        <Typography color="text.secondary" role="status" sx={{ my: 1 }}>
          Nothing needs you.
        </Typography>
      ) : (
        <List aria-label="Needs you" dense>
          {data?.needs.map((n) => (
            <Item key={`${n.kind}:${n.ref}`} n={n} />
          ))}
        </List>
      )}
      <Box component="nav" aria-label="Docs" sx={{ mt: 3 }}>
        <Typography variant="subtitle1" component="h2">
          Docs
        </Typography>
        <Stack direction="row" spacing={2} useFlexGap sx={{ flexWrap: 'wrap', mt: 0.5 }}>
          {DOCS.map((d) => (
            <Link key={d.path} href={DOCS_BASE + d.path} target="_blank" rel="noreferrer noopener">
              {d.label}
            </Link>
          ))}
        </Stack>
      </Box>
    </Polled>
  );
}
