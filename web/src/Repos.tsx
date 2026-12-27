/**
 * The Repos tab (ticket 0258): one row per known repository, as `GET /api/repos/overview` read it
 * on open or Refresh, with its controller from the shared runner poll. Stop next and Stop file
 * the runner-state stop request; Start and Resume only copy the command to run in a terminal
 * (decision 2026-11-28-dashboard-files-controller-stops). Pause and Resume hold or release a
 * repository's open tickets and stop nothing (decision 2026-12-09-pause-stops-only-new-work). A
 * repository's detail lists its tickets, jobs, and runs.
 */
import {
  Alert,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  LinearProgress,
  Link,
  Stack,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material';
import { useCallback, useEffect, useState } from 'react';

import type {
  BoardRow,
  ControllerStatus,
  RepoRow,
  ReposOverview,
  RunnerStatus,
  RunsView,
  TicketList,
} from '../../src/server/types.ts';
import { CiChip, PrPhaseChip } from './Ci.tsx';
import { Notice, StatusRegion } from './Notice.tsx';
import { UNAVAILABLE } from './polled.tsx';
import { toClipboard } from './Status.tsx';
import {
  errorText,
  fetchBoard,
  fetchReposOverview,
  fetchRuns,
  fetchTickets,
  postRepoMerge,
  postRepoPause,
  postStop,
} from './api.ts';
import { ticketHref } from './ticketState.ts';
import { statusColor } from './theme.ts';

const RUNNER_COLOR = { running: statusColor.running, interrupted: 'warning' } as const;

/** A path as one shell argument: double-quoted when it contains whitespace. */
const shellArg = (p: string) => (/\s/.test(p) ? `"${p}"` : p);
const repoHref = (identity: string) => `#/repos/${encodeURIComponent(identity)}`;

/** One repository row's controller: the runner poll's entry for a slot that overlaps it. */
const controllerOf = (row: RepoRow, runner: RunnerStatus | null) =>
  runner?.controllers.find((c) => c.key !== null && row.slotKeys.includes(c.key)) ?? null;

/** A `null` key is the unscoped slot, which overlaps every repository (`scopesOverlap`). */
function ControllerCell({ c }: { c: ControllerStatus | null }) {
  if (c === null) return <Chip label="idle" data-runner="idle" />;
  const wholeQueue = c.key === null;
  return (
    <Stack spacing={0.5} sx={{ alignItems: 'flex-start' }}>
      <Chip
        label={wholeQueue ? `${c.state} (whole-queue controller)` : c.state}
        color={RUNNER_COLOR[c.state]}
        data-runner={c.state}
      />
      {c.current && (
        <Typography variant="body2">
          ticket <Link href={ticketHref(Number(c.current.ticket))}>{c.current.ticket}</Link>
          {c.current.job && (
            <>
              {' · '}
              <Link href={`#/jobs/${c.current.job}`}>{c.current.job}</Link>
              {c.current.stage && ` at ${c.current.stage}`}
            </>
          )}
        </Typography>
      )}
      {c.stop.now && <Chip color="warning" label="stop requested: now" />}
      {c.stop.next && <Chip color="warning" label="stop requested: after this ticket" />}
    </Stack>
  );
}

const WHOLE_QUEUE = 'the whole-queue controller (every repository)';

/** Stop next and Stop for a running slot, Resume for an interrupted one, else Start. */
function ControllerButtons({
  c,
  name,
  checkout,
  reason,
  canStart,
  onStop,
  onCopy,
}: {
  c: ControllerStatus | null;
  name: string;
  checkout: string | null;
  reason: string | null;
  canStart: boolean;
  onStop: (c: ControllerStatus, which: 'next' | 'now') => void;
  onCopy: (command: string) => void;
}) {
  if (c?.state === 'running') {
    // The whole-queue slot is one controller for every repository: its buttons say so on any row.
    const whole = c.key === null;
    const suffix = whole ? ' (whole queue)' : '';
    return (
      <Stack direction="row" spacing={0.5}>
        <Button
          aria-label={
            whole
              ? 'Stop next (whole queue): stops the controller for every repository'
              : `Stop next for ${name}`
          }
          onClick={() => {
            onStop(c, 'next');
          }}
        >
          Stop next{suffix}
        </Button>
        <Button
          color="error"
          aria-label={
            whole ? 'Stop (whole queue): stops the controller for every repository' : `Stop ${name}`
          }
          onClick={() => {
            onStop(c, 'now');
          }}
        >
          Stop{suffix}
        </Button>
      </Stack>
    );
  }
  const interrupted = c?.state === 'interrupted';
  let command: string | null = null;
  if (c && interrupted) {
    command =
      c.key === null ? 'orch resume' : checkout && `orch resume --repo ${shellArg(checkout)}`;
  } else if (canStart && checkout) {
    command = `orch start --repo ${shellArg(checkout)}`;
  }
  if (!command) {
    return interrupted || canStart ? (
      <Typography variant="body2" color="text.secondary">
        No checkout: {reason}
      </Typography>
    ) : null;
  }
  const verb = interrupted ? 'Resume' : 'Start';
  return (
    <Button
      aria-label={`Copy ${verb.toLowerCase()} command for ${name}`}
      onClick={() => {
        onCopy(command);
      }}
    >
      {verb}
    </Button>
  );
}

function MergeSwitch({ row, onChange }: { row: RepoRow; onChange: (on: boolean) => void }) {
  // Enabling needs a checkout to check the identity against; disabling never does.
  const blocked = !row.autoMerge && row.checkout === null;
  const why = `merge-why-${row.identity}`;
  return (
    <>
      <Switch
        checked={row.autoMerge}
        disabled={blocked}
        onChange={(e) => {
          onChange(e.target.checked);
        }}
        slotProps={{
          input: {
            'aria-label': `Auto-merge for ${row.identity}`,
            'aria-describedby': blocked ? why : undefined,
          },
        }}
      />
      {blocked && (
        <Typography id={why} variant="caption" color="text.secondary" sx={{ display: 'block' }}>
          Cannot enable without a checkout.
        </Typography>
      )}
    </>
  );
}

function Confirm({
  title,
  text,
  action,
  color = 'primary',
  onCancel,
  onConfirm,
}: {
  title: string;
  text: string;
  action: string;
  color?: 'primary' | 'error';
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog
      open
      onClose={onCancel}
      aria-labelledby="repos-confirm-title"
      aria-describedby="repos-confirm-text"
      maxWidth="sm"
      fullWidth
    >
      <DialogTitle id="repos-confirm-title">{title}</DialogTitle>
      <DialogContent>
        <DialogContentText id="repos-confirm-text">{text}</DialogContentText>
      </DialogContent>
      <DialogActions>
        <Button onClick={onCancel} autoFocus>
          Cancel
        </Button>
        <Button variant="contained" color={color} onClick={onConfirm}>
          {action}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** The word for a Pause or Resume request in flight, on the button and in the status notice. */
const doing = (toPaused: boolean) => (toPaused ? 'Pausing' : 'Resuming');

type Pending =
  | { kind: 'stop'; c: ControllerStatus }
  | { kind: 'merge'; row: RepoRow }
  | { kind: 'pause'; row: RepoRow }
  | null;

function ReposTable({
  data,
  runner,
  reload,
}: {
  data: ReposOverview;
  runner: RunnerStatus | null;
  reload: () => void;
}) {
  const [pending, setPending] = useState<Pending>(null);
  /** The last request's result. */
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [copied, setCopied] = useState<{ command: string; ok: boolean } | null>(null);
  /**
   * The repositories whose Pause or Resume request is in flight, each with the state it asked
   * for: each one's button waits, and each has its own status line until its own answer.
   */
  const [pausing, setPausing] = useState<ReadonlyMap<string, boolean>>(new Map());
  const whole = runner?.controllers.find((c) => c.key === null) ?? null;

  const run = (p: Promise<{ message: string }>, after?: () => void) => {
    p.then(
      (r) => {
        setNotice({ ok: true, text: r.message });
        after?.();
      },
      (err: unknown) => {
        setNotice({ ok: false, text: errorText(err) });
      },
    );
  };
  const stopNow = (c: ControllerStatus, which: 'next' | 'now') => {
    run(postStop({ action: 'stop', which, slot: c.key }));
  };
  const setMerge = (row: RepoRow, enabled: boolean) => {
    run(postRepoMerge({ repo: row.identity, enabled }), reload);
  };
  const setPaused = (row: RepoRow, paused: boolean) => {
    // The button stays enabled, so it keeps keyboard focus; a second click posts nothing.
    if (pausing.has(row.identity)) return;
    setPausing((m) => new Map(m).set(row.identity, paused));
    // An earlier result has been shown; this request's own answer is the next one.
    setNotice(null);
    run(
      postRepoPause({ repo: row.identity, paused }).finally(() => {
        // Only this repository's: another row's request may still be in flight.
        setPausing((m) => new Map([...m].filter(([id]) => id !== row.identity)));
      }),
      reload,
    );
  };
  const onStop = (c: ControllerStatus, which: 'next' | 'now') => {
    if (which === 'now') setPending({ kind: 'stop', c });
    else stopNow(c, 'next');
  };
  const onCopy = (command: string) => {
    void toClipboard(command).then((ok) => {
      setCopied({ command, ok });
    });
  };

  return (
    <>
      <StatusRegion>
        {notice && (
          <Notice severity={notice.ok ? 'success' : 'error'} sx={{ mb: 1 }}>
            {notice.text}
          </Notice>
        )}
      </StatusRegion>
      {/* Announced until its own answer: the button's changed name alone may go unread. */}
      <StatusRegion>
        {[...pausing].map(([identity, toPaused]) => (
          <Notice key={identity} severity="info" sx={{ mb: 1 }}>
            {`${doing(toPaused)} development on ${identity}…`}
          </Notice>
        ))}
      </StatusRegion>
      <StatusRegion>
        {copied && (
          <Notice severity={copied.ok ? 'info' : 'warning'} sx={{ mb: 1 }} data-copied>
            {copied.ok
              ? 'Copied. Run this in a terminal: '
              : 'Could not copy; copy it yourself and run it in a terminal: '}
            <code>{copied.command}</code>
          </Notice>
        )}
      </StatusRegion>
      <TableContainer sx={{ overflowX: 'auto' }}>
        <Table aria-label="Repositories">
          <TableHead>
            <TableRow>
              {[
                'Repository',
                'Controller',
                'Tickets',
                'Open PRs',
                'factory.json',
                'Auto-merge',
                'Verify flakes (7 days)',
                'Actions',
              ].map((h) => (
                <TableCell key={h}>{h}</TableCell>
              ))}
            </TableRow>
          </TableHead>
          <TableBody>
            {whole && (
              <TableRow data-repo="">
                <TableCell>Every repository</TableCell>
                <TableCell>
                  <ControllerCell c={whole} />
                </TableCell>
                <TableCell colSpan={5} />
                <TableCell>
                  <ControllerButtons
                    c={whole}
                    name="every repository"
                    checkout={null}
                    reason={null}
                    canStart={false}
                    onStop={onStop}
                    onCopy={onCopy}
                  />
                </TableCell>
              </TableRow>
            )}
            {data.rows.map((row) => {
              const c = controllerOf(row, runner);
              // In flight the button stays enabled and focused; its label and name say it waits.
              const busy = pausing.has(row.identity);
              const verb = busy ? doing(!row.paused) : row.paused ? 'Resume' : 'Pause';
              return (
                <TableRow key={row.identity} data-repo={row.identity}>
                  <TableCell>
                    <Link href={repoHref(row.identity)}>{row.identity}</Link>
                    {row.paused && (
                      <Chip
                        label="paused"
                        color="warning"
                        variant="outlined"
                        data-paused
                        sx={{ ml: 1, color: 'text.primary' }}
                      />
                    )}
                    <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                      {row.checkout ??
                        (row.checkoutReason ? `No checkout: ${row.checkoutReason}` : 'No checkout')}
                    </Typography>
                    {row.jobCheckout && (
                      <Typography
                        variant="caption"
                        color="text.secondary"
                        sx={{ display: 'block' }}
                        data-job-checkout
                      >
                        {row.jobCheckout.refused === null
                          ? `Jobs are created from ${row.jobCheckout.path}`
                          : `No ticket job is created: jobCheckouts names ${row.jobCheckout.path}, which ${row.jobCheckout.refused}`}
                      </Typography>
                    )}
                  </TableCell>
                  <TableCell>
                    <ControllerCell c={c ?? whole} />
                  </TableCell>
                  <TableCell>
                    {`${String(row.tickets.ready)} ready · ${String(row.tickets.inProgress)} in progress · ${String(row.tickets.blocked)} blocked`}
                  </TableCell>
                  <TableCell>
                    {row.prs.length === 0
                      ? 'none'
                      : row.prs.map((p) => (
                          <Stack
                            key={p.jobId}
                            direction="row"
                            spacing={0.5}
                            useFlexGap
                            sx={{ alignItems: 'center', flexWrap: 'wrap', mb: 0.5 }}
                          >
                            <Link href={`#/jobs/${p.jobId}`}>{p.jobId}</Link>
                            <PrPhaseChip phase={p.phase} />
                            <CiChip ci={p.ci} compact secondary />
                          </Stack>
                        ))}
                  </TableCell>
                  <TableCell data-readiness>
                    {row.readiness === null ? (
                      // A refused jobCheckouts entry is a fact to fix, not a check that could not run;
                      // the job-checkout caption gives the reason (ticket 0738). A job checkout that
                      // did not answer Git is a check that could not run, so it stays Unavailable.
                      row.jobCheckout?.refused &&
                      !row.jobCheckout.refused.startsWith('did not answer Git') ? (
                        <Chip
                          label="not ready"
                          color="warning"
                          variant="outlined"
                          sx={{ color: 'text.primary' }}
                        />
                      ) : (
                        UNAVAILABLE
                      )
                    ) : (
                      <>
                        <Chip
                          label={row.readiness.status}
                          color={row.readiness.ready ? 'success' : 'warning'}
                          variant="outlined"
                          sx={{ color: 'text.primary' }}
                        />
                        {(!row.readiness.ready || row.readiness.next) && (
                          <Typography variant="caption" sx={{ display: 'block' }}>
                            {row.readiness.detail}
                            {row.readiness.next && ` Next: ${row.readiness.next}`}
                          </Typography>
                        )}
                      </>
                    )}
                  </TableCell>
                  <TableCell>
                    <MergeSwitch
                      row={row}
                      onChange={(on) => {
                        if (on) setPending({ kind: 'merge', row });
                        else setMerge(row, false);
                      }}
                    />
                  </TableCell>
                  <TableCell>
                    {row.flake.runs === 0
                      ? UNAVAILABLE
                      : `${String(row.flake.flaky)} of ${String(row.flake.runs)} runs`}
                  </TableCell>
                  <TableCell>
                    <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center' }}>
                      <ControllerButtons
                        c={c ?? (whole?.state === 'running' ? whole : null)}
                        name={row.identity}
                        checkout={row.checkout}
                        reason={row.checkoutReason}
                        canStart={c === null && whole === null && row.tickets.ready > 0}
                        onStop={onStop}
                        onCopy={onCopy}
                      />
                      <Button
                        aria-label={`${verb} development on ${row.identity}`}
                        aria-busy={busy || undefined}
                        onClick={() => {
                          if (row.paused) setPaused(row, false);
                          else if (!busy) setPending({ kind: 'pause', row });
                        }}
                      >
                        {busy ? `${verb}…` : verb}
                      </Button>
                    </Stack>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </TableContainer>
      {pending?.kind === 'stop' && (
        <Confirm
          title={
            pending.c.key === null
              ? `Stop ${WHOLE_QUEUE}?`
              : `Stop the controller for ${pending.c.scope}?`
          }
          text={
            (pending.c.key === null
              ? 'This stops the one controller working on every repository, not just this one. '
              : '') +
            'The controller ends its Claude session now. The job is kept as it is, and orch ' +
            'resume continues it from a terminal.'
          }
          action="Stop"
          color="error"
          onCancel={() => {
            setPending(null);
          }}
          onConfirm={() => {
            stopNow(pending.c, 'now');
            setPending(null);
          }}
        />
      )}
      {pending?.kind === 'pause' && (
        <Confirm
          title={`Pause development on ${pending.row.identity}?`}
          text={
            'No open ticket of this repository is started until you resume it, including ' +
            'tickets filed meanwhile. Jobs in progress continue: a job already started, and a ' +
            "controller's current ticket, run to their outcome. Nothing is stopped or cancelled."
          }
          action="Pause"
          onCancel={() => {
            setPending(null);
          }}
          onConfirm={() => {
            setPaused(pending.row, true);
            setPending(null);
          }}
        />
      )}
      {pending?.kind === 'merge' && (
        <Confirm
          title={`Enable auto-merge for ${pending.row.identity}?`}
          text={
            "The controller and orch job merge may then merge this repository's verified PRs " +
            'without a click. Every merge check still applies.'
          }
          action="Enable"
          onCancel={() => {
            setPending(null);
          }}
          onConfirm={() => {
            setMerge(pending.row, true);
            setPending(null);
          }}
        />
      )}
    </>
  );
}

/** One repository's tickets, jobs, and runs, each with a link to its section. */
function RepoDetail({ identity }: { identity: string }) {
  const [state, setState] = useState<{
    tickets: TicketList;
    jobs: BoardRow[];
    runs: RunsView;
  } | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    Promise.all([fetchTickets('all', identity), fetchBoard(identity), fetchRuns(identity)]).then(
      ([tickets, jobs, runs]) => {
        setState({ tickets, jobs, runs });
      },
      setError,
    );
  }, [identity]);
  if (error !== null) return <Alert severity="error">{errorText(error)}</Alert>;
  if (state === null) return <LinearProgress aria-label="Loading repository" />;
  const { tickets, jobs, runs } = state;
  return (
    <>
      <Typography variant="subtitle1" component="h2">
        Tickets ({String(tickets.total)}) <Link href="#/tickets">All tickets</Link>
      </Typography>
      <Box component="ul" aria-label="Repository tickets" sx={{ mt: 0.5 }}>
        {tickets.tickets.map((t) => (
          <li key={t.id}>
            <Link href={ticketHref(t.id)}>
              {t.key} {t.title}
            </Link>{' '}
            ({t.status})
          </li>
        ))}
      </Box>
      <Typography variant="subtitle1" component="h2" sx={{ mt: 2 }}>
        Jobs ({String(jobs.length)}){' '}
        <Link href={`#/jobs?repo=${encodeURIComponent(identity)}`}>On the Jobs board</Link>
      </Typography>
      <Box component="ul" aria-label="Repository jobs" sx={{ mt: 0.5 }}>
        {jobs.map((j) => (
          <li key={j.id}>
            <Link href={`#/jobs/${j.id}`}>
              {j.id} {j.title}
            </Link>{' '}
            ({j.stage}, {j.liveness})
          </li>
        ))}
      </Box>
      <Typography variant="subtitle1" component="h2" sx={{ mt: 2 }}>
        Runs <Link href="#/runs">All runs</Link>
      </Typography>
      <Typography variant="body2" role="group" aria-label="Repository runs">
        {`${String(runs.total)} jobs: ${String(runs.completed)} completed, ${String(runs.cancelled)} cancelled, ${String(runs.active)} active; completion rate ${runs.completionRate === null ? UNAVAILABLE : `${(runs.completionRate * 100).toFixed(1)}%`}.`}
      </Typography>
    </>
  );
}

export function ReposPage({
  identity,
  runner,
}: {
  /** The repository whose detail is shown; null for the table. */
  identity: string | null;
  /** The shared header's runner poll: each row's controller state. */
  runner: RunnerStatus | null;
}) {
  const [data, setData] = useState<ReposOverview | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const load = useCallback(() => {
    setLoading(true);
    fetchReposOverview()
      .then(
        (d) => {
          setData(d);
          setError(null);
        },
        (err: unknown) => {
          setError(err);
        },
      )
      .finally(() => {
        setLoading(false);
      });
  }, []);
  useEffect(load, [load]);
  const known = identity === null ? null : data?.rows.find((r) => r.identity === identity);
  return (
    <Box sx={{ p: 2 }}>
      <Stack direction="row" spacing={2} sx={{ alignItems: 'center', mb: 1 }}>
        <Typography variant="h6" component="h1">
          {identity === null ? (
            'Repos'
          ) : (
            <>
              <Link href="#/repos">Repos</Link> / {identity}
            </>
          )}
        </Typography>
        {identity === null && (
          <Button onClick={load} disabled={loading}>
            Refresh
          </Button>
        )}
      </Stack>
      {error !== null && (
        <Alert severity="error" role="alert" sx={{ mb: 1 }}>
          {errorText(error)}
        </Alert>
      )}
      {data === null ? (
        error === null && <LinearProgress aria-label="Loading Repos" />
      ) : identity === null ? (
        <ReposTable data={data} runner={runner} reload={load} />
      ) : known ? (
        <RepoDetail key={identity} identity={identity} />
      ) : (
        <Typography role="status" color="text.secondary">
          No repository {identity} is known here.
        </Typography>
      )}
    </Box>
  );
}
