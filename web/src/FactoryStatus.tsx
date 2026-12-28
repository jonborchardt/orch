/**
 * The shared header's Factory status box: what `orch status` prints, read-only, from `App`'s one
 * `GET /api/runner` poll, with when it last answered. There is no control and no Retry here; the
 * Repos tab files stop requests, and controllers are started and resumed from the CLI.
 */
import { Alert, Box, Chip, Link, Paper, Stack, Tooltip, Typography } from '@mui/material';
import { useEffect, useState } from 'react';

import type { ControllerStatus, RunnerStatus } from '../../src/server/types.ts';
import { errorText } from './api.ts';
import { ago } from './format.ts';
import { ticketHref } from './ticketState.ts';
import { statusColor, weight } from './theme.ts';

const RUNNER_COLOR = { running: statusColor.running, interrupted: 'warning' } as const;
const ROW_SX = { alignItems: 'center', flexWrap: 'wrap', overflowWrap: 'anywhere' } as const;

/** One controller: its state, scope, each ticket in flight with its job, stop requests, and what it does next. */
function ControllerLine({ c }: { c: ControllerStatus }) {
  // One ticket in flight is `current`, shown as it always was; two are listed in admission order.
  const two = c.inFlight.length > 1;
  const entries = two ? c.inFlight : c.current ? [c.current] : [];
  return (
    <Box role="group" aria-label={`Controller for ${c.scope}`} data-controller={c.scope}>
      <Stack direction="row" spacing={1} useFlexGap sx={ROW_SX}>
        <Typography sx={{ fontWeight: weight.bold }}>Factory</Typography>
        <Chip label={c.state} color={RUNNER_COLOR[c.state]} data-runner={c.state} />
        <Typography color="text.secondary">
          {c.mode === 'ticket'
            ? `one ticket (orch do) in ${c.scope}`
            : c.mode === 'queue'
              ? `queue of ${c.scope}`
              : c.scope}
        </Typography>
        {entries.map((cur) => (
          <Typography key={cur.ticket} data-ticket={cur.ticket}>
            ticket <Link href={ticketHref(Number(cur.ticket))}>{cur.ticket}</Link>
            {cur.job && (
              <>
                {' · '}
                <Link href={`#/jobs/${cur.job}`}>{cur.job}</Link>
                {cur.stage && ` at ${cur.stage}`}
                {cur.status && ` (${cur.status})`}
              </>
            )}
            {cur.repo && ` · ${cur.repo}`}
            {cur.waiting && ` · waiting for ${cur.waiting === 'human' ? 'a person' : cur.waiting}`}
            {two && cur.childPid !== null && ' · has the Claude session'}
          </Typography>
        ))}
        {c.stop.now && <Chip color="warning" label="stop requested: now" />}
        {c.stop.next && (
          <Chip
            color="warning"
            label={
              two ? 'stop requested: after these tickets' : 'stop requested: after this ticket'
            }
          />
        )}
      </Stack>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
        {c.next}
      </Typography>
    </Box>
  );
}

export function FactoryStatus({
  runner,
  error,
  updatedAt,
  refreshMs,
}: {
  /** `usePolled`'s last good value, error, and success time for `fetchRunner`. */
  runner: RunnerStatus | null;
  error: unknown;
  updatedAt: number | null;
  refreshMs: number;
}) {
  // The tick lives here, not in App, so only this box re-renders each second.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(t);
    };
  }, []);

  if (runner === null && error === null) return null;
  const iso = updatedAt === null ? null : new Date(updatedAt).toISOString();
  const at =
    iso === null ? null : (
      <time dateTime={iso} title={iso}>
        {ago(iso, now)}
      </time>
    );
  const hung = error === null && updatedAt !== null && now - updatedAt > 3 * refreshMs;
  const retries = `retries every ${String(refreshMs / 1000)} s.`;
  const warn = error !== null || hung;
  // The last session's sentence stays on one line; the whole of it is a tooltip on hover and
  // keyboard focus (ticket 0757).
  const last = runner?.last;
  const lastWhen = last ? ago(last.at, now) : '';
  const lastRest = last
    ? `${last.reason} (${String(last.completed)} of ${String(last.attempted)} attempted tickets done, ${last.scope}).`
    : '';
  return (
    // While warning, the Alert is the frame; the outer border would double it.
    <Paper
      component="section"
      aria-label="Factory status"
      variant={warn ? 'elevation' : 'outlined'}
      elevation={0}
      sx={{ m: 1, p: 1 }}
    >
      {warn && (
        // Not an alert: it repeats every poll and is advice about freshness. The live region is
        // only the static sentence; the ticking time sits outside it so it is not re-announced.
        <Alert
          severity="warning"
          role="none"
          data-warning
          icon={<span aria-hidden="true">⚠</span>}
          sx={{ mb: runner ? 1 : 0 }}
        >
          <span role="status">
            {error !== null
              ? `Factory status could not be read: ${errorText(error)}; `
              : 'Not updating: the last request has not answered; '}
            {retries}
          </span>
          {at && <> Last updated {at}.</>}
        </Alert>
      )}
      {runner && (
        <>
          {runner.controllers.length === 0 ? (
            <Stack direction="row" spacing={1} useFlexGap sx={ROW_SX}>
              <Typography sx={{ fontWeight: weight.bold }}>Factory</Typography>
              <Chip label="idle" data-runner="idle" />
              <Typography variant="body2" color="text.secondary">
                {/* The same sentence as IDLE_NEXT in src/ops/run.ts; web/ imports only types. */}
                Nothing is running. orch start resumes a stranded in-progress ticket first, then
                takes the next ready one.
              </Typography>
            </Stack>
          ) : (
            <Stack spacing={1} sx={{ mb: 0.5 }}>
              {runner.controllers.map((c) => (
                <ControllerLine key={c.scope} c={c} />
              ))}
            </Stack>
          )}
          {last && (
            // describeChild: the tooltip describes the line (a <p> must not carry aria-label). A
            // node title, not a string, so MUI adds no native title to the closed line.
            <Tooltip describeChild title={<>{`Last session ended ${lastWhen}: ${lastRest}`}</>}>
              <Typography variant="body2" color="text.secondary" noWrap tabIndex={0}>
                Last session ended <time dateTime={last.at}>{lastWhen}</time>: {lastRest}
              </Typography>
            </Tooltip>
          )}
          {at && !warn && (
            <Typography variant="caption" component="p" color="text.secondary">
              Updated {at}
            </Typography>
          )}
        </>
      )}
    </Paper>
  );
}
